import {
  bareHost,
  coverageOutcome,
  isMutedCoverage,
  isOwnedDomainCoverage,
  mapLimited,
  mentionEvidenceType,
} from "./intelligenceRunQuality";
import { audienceReadingIdentity, duplicateAudienceReadingIds } from "./audienceMeasurements";
// Client-side orchestration for the Control Center collectors.
// Deterministic ranking always works; AI reranking is a bonus layer.

import { db, type AudienceReading, type StreamItem, type StreamKind, type UserSettings, type WatchTerm } from "@/lib/db";
import {
  collectAudience,
  collectIndustry,
  collectMentions,
  rankStories,
} from "@/lib/controlCenter.functions";
import { expectCloudRecordsCreated, markCloudRecordDirty, queueCloudPush, writeInBackground } from "@/lib/cloudSync";
import { buildIntelligenceCapture, captureIdentityOf } from "./intelligenceCapture";
import { linkMentionFindingsToTask } from "./decisions";
import { groupWatchTerms, watchIdentityKey, watchSubjectKey } from "./watchTerms";
import { stableBootstrapId } from "./bootstrapIdentity";
import { groupFeedSources } from "./intelligencePresentation";
import { buildNicheProfiles, compileTopics, mentionIdentityRelevance, scoreStory, type CompiledTopics, type NicheProfile } from "./intelligenceScore";
import { feedSourceEvidence, feedTopics } from "./trendSources";
import { beyondIndustryRetention, INDUSTRY_RETENTION_DAYS } from "./trendRetention";
import {
  attributedArticle,
  canonicalWebUrl,
  isTrustedAudienceReading,
  matchIdentity,
} from "@/lib/intelligenceQuality";

function chunksOf<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function writeCollectorHealth(
  id: string,
  label: string,
  status: "ok" | "stale" | "error" | "not-configured" | "syncing",
  detail: string,
  error?: string,
) {
  const now = new Date().toISOString();
  const previous = await db.syncHealth.get(id);
  await db.syncHealth.put({
    id,
    label,
    status,
    lastAttemptAt: now,
    lastSuccessAt: status === "ok" ? now : previous?.lastSuccessAt,
    detail,
    error,
  });
  markCloudRecordDirty("syncHealth", id);
}

/**
 * Intelligence server functions verify Cloudflare Access at the origin. A
 * refused call means no provider was contacted, so say so instead of reporting
 * a generic outage. Without Access or MC_OWNER_PASSCODE (local dev, Lovable
 * preview) collection fails closed by design.
 */
export function accessBlockedMessage(error: unknown): string | null {
  if (!(error instanceof Error) || !/Cloudflare Access/.test(error.message)) return null;
  return /not configured/i.test(error.message)
    ? "Sign in through Cloudflare Access to refresh. Access is not configured for this deployment, so no provider was contacted."
    : "Sign in through Cloudflare Access to refresh. No provider was contacted.";
}

export function canonicalUrl(raw: string): string {
  return canonicalWebUrl(raw);
}

/** Local importance model: recency + source weight + topic hits. */
function verifyMentionAgainstText(
  term: { term: string; type: string; anchors?: string[]; negatives?: string[]; aliases?: string[] },
  text: string,
  sourceUrl?: string,
) {
  return matchIdentity({ ...term, text, sourceUrl });
}

export function localScore(
  item: { title: string; summary?: string; publishedAt: string; dateBasis?: string },
  topics: readonly string[] | CompiledTopics = [],
  now = Date.now(),
  profiles: readonly NicheProfile[] = [],
  extraRelevance = 0,
): number {
  // Relevance-first review priority (see intelligenceScore.ts). Scores describe
  // review priority only, never credibility; undated stories get no fresh boost.
  // Mentions pass their verified-identity relevance as extraRelevance.
  return scoreStory(item, { topics, profiles, extraRelevance }, now).score;
}

/** Dedupe identity of a stream row; its stream-v2 hash is the row id for new rows. */
function streamKeyOf(watches: WatchTerm[]) {
  const identities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
  const mentionIdentity = (item: { sourceId?: string; matchedTerm?: string }) => identities.get(item.sourceId || "") || item.sourceId || item.matchedTerm || "";
  return (kind: StreamKind, item: { url: string; sourceId?: string; matchedTerm?: string }) => JSON.stringify([kind, canonicalUrl(item.url), kind === "mention" ? mentionIdentity(item) : ""]);
}

/**
 * Retention-only identity of a mention under its rule's subject (term and type,
 * without anchors or exclusions). A pruned mention is tombstoned under this key
 * as well, so editing the rule's anchors or exclusions cannot bring it back.
 */
function subjectKeyOf(watches: WatchTerm[]) {
  const subjects = new Map(watches.map(watch => [watch.id, watchSubjectKey(watch)]));
  return (item: { url: string; sourceId?: string; matchedTerm?: string }) =>
    JSON.stringify(["mention", canonicalUrl(item.url), subjects.get(item.sourceId || "") || item.sourceId || item.matchedTerm || ""]);
}

type StreamIdentity = { url: string; alternateUrls?: string[]; sourceId?: string; matchedTerm?: string };
const MAX_ALTERNATE_URLS = 5;
/** The item's own URL and the URLs of other copies of the same article merged into it. */
function urlsOf(item: StreamIdentity): string[] {
  return [...new Set([item.url, ...(item.alternateUrls ?? []).slice(0, MAX_ALTERNATE_URLS)].filter(Boolean))];
}

/** Every tombstone id an item is blocked under: each of its URLs, and for a mention also under its rule's subject. */
async function tombstoneIdsOf(
  kind: StreamKind,
  item: StreamIdentity,
  streamKey: ReturnType<typeof streamKeyOf>,
  subjectKey: ReturnType<typeof subjectKeyOf>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const url of urlsOf(item)) {
    ids.push(await stableBootstrapId("stream-v2", streamKey(kind, { ...item, url })));
    if (kind === "mention") ids.push(await stableBootstrapId("stream-v2-subject", subjectKey({ ...item, url })));
  }
  return ids;
}

/**
 * Tombstones live in two synced settings rows so Trends churn can never evict
 * a mention the owner archived. Mention (and other non-trend) tombstones are
 * permanent: id → prunedAt. Trend tombstones map id → a time they are held
 * until: the last time a feed still listed the story, or for a dated story the
 * point where the collector's own retention window starts skipping it. They
 * are dropped once that time is STREAM_RETENTION.trendTombstoneUnseenDays old.
 */
const STREAM_TOMBSTONE_ROW = "intelligence-stream-tombstones";
const TREND_TOMBSTONE_ROW = "intelligence-trend-tombstones";
const tombstoneRowFor = (kind: StreamKind) => (kind === "industry" ? TREND_TOMBSTONE_ROW : STREAM_TOMBSTONE_ROW);

/**
 * `revive` is for an explicit owner save (Research "Save to Monitor" or
 * "Capture"): it lifts a retention tombstone on the item and stores it again
 * with a fresh discovery time. Collectors never pass it, so a feed or search
 * provider that still lists a pruned row cannot bring it back.
 *
 * An item may carry the time it was first found elsewhere (the email Worker's
 * first sighting); it is kept as the discovery time instead of "now", so an
 * item merged later is not presented as new twice.
 */
export async function persistCollectedItems(
  kind: StreamKind,
  incoming: (Omit<StreamItem, "id" | "kind" | "status" | "discoveredAt"> & { discoveredAt?: string })[],
  options: { revive?: boolean } = {},
) {
  if (!incoming.length) return 0;
  const watches = kind === "mention" ? await db.watchTerms.toArray() : [];
  const streamKey = streamKeyOf(watches);
  const subjectKey = subjectKeyOf(watches);
  const keyOf = (item: { url: string; sourceId?: string; matchedTerm?: string }) => streamKey(kind, item);
  const keysOf = (item: StreamIdentity) => urlsOf(item).map(url => keyOf({ ...item, url }));
  // Finish cryptographic identities before opening a transaction; a native
  // promise inside IndexedDB could otherwise close its transaction early.
  const prepared = await Promise.all(incoming.filter(item => item.title && item.url).map(async raw => {
    const item = attributedArticle(raw);
    const blockers = await tombstoneIdsOf(kind, item, streamKey, subjectKey);
    // The first blocker is the stream-v2 id of the item's own URL: its row id.
    return { item, keys: keysOf(item), id: blockers[0], blockers };
  }));
  const now = Date.now();
  // Collected rows have stable ids (stream-v2), so another device may already hold the
  // same story or mention, archived or read: their creates are journaled fill-only and
  // never replace that copy on this browser's first connect. A Research save that
  // revives a removed story is the owner's own action and goes up whole.
  let releaseCreates = () => {};
  const { added: fresh, wrote } = await db.transaction("rw", db.streamItems, db.settings, async () => {
    // Rows removed by retention stay removed: a feed or search provider that
    // still lists them must not bring them back as new.
    const tombstoneRow = await db.settings.get(tombstoneRowFor(kind));
    const tombstones = tombstoneRow?.streamTombstones ?? {};
    const existing = await db.streamItems.where("kind").equals(kind).toArray();
    // Every URL of a stored row counts, so a copy of the same article found
    // later through another provider is not stored as a new row.
    const seen = new Set(existing.flatMap(keysOf));
    const priorEvidence = new Map<string, StreamItem>();
    if (kind === "mention" && prepared.some(p=>p.item.articleProof)) {
      for (const row of existing) for (const key of keysOf(row)) priorEvidence.set(key, row);
    }
    const added: StreamItem[] = [];
    const stillListed: string[] = [];
    const revived: string[] = [];
    for (const { item, keys, id, blockers } of prepared) {
      const blocked = blockers.filter(blocker => tombstones[blocker]);
      if (blocked.length) {
        if (!options.revive) { stillListed.push(...blocked); continue; }
        revived.push(...blocked);
      }
      if (keys.some(key => seen.has(key))) {
        // A later publisher check can upgrade a pending hit. Never replace the owner's status, notes or read state.
        if (item.articleProof) for (const row of new Set(keys.map(key=>priorEvidence.get(key)))) {
          if (!row || row.articleProof || row.matchedTerm !== item.matchedTerm) continue;
          const { articleProof, discoveryProvider, verification, verificationReason, confidence, matchedAnchors } = item;
          const fields = { articleProof, discoveryProvider, verification, verificationReason, confidence, matchedAnchors };
          await writeInBackground([db.streamItems], () => db.streamItems.update(row.id, fields));
          markCloudRecordDirty("streamItems", row.id, "put", Object.keys(fields), { background: true });
          row.articleProof = articleProof;
        }
        continue;
      }
      keys.forEach(key => seen.add(key));
      const foundAt = Date.parse(item.discoveredAt || "");
      const discoveredAt = Number.isFinite(foundAt) && foundAt <= now && !options.revive ? new Date(foundAt).toISOString() : new Date(now).toISOString();
      added.push({ ...item, id, kind, status: "active", discoveredAt });
    }
    if (added.length) {
      if (!options.revive) releaseCreates = expectCloudRecordsCreated("streamItems", added.map(row => row.id));
      await db.streamItems.bulkAdd(added);
    }
    // A trend tombstone is kept while a feed still lists its story; record that
    // at most once a week so a refresh does not rewrite the synced row each time.
    const refreshBefore = new Date(now - STREAM_RETENTION.trendTombstoneSeenRefreshDays * DAY_MS).toISOString();
    const refresh = kind === "industry" ? [...new Set(stillListed)].filter(id => tombstones[id] < refreshBefore) : [];
    if (!refresh.length && !revived.length) return { added, wrote: false };
    const listedAt = new Date(now).toISOString();
    const merged = { ...tombstones };
    for (const id of refresh) merged[id] = listedAt;
    for (const id of revived) delete merged[id];
    await db.settings.put({ ...(tombstoneRow ?? {}), id: tombstoneRowFor(kind), streamTombstones: merged } as UserSettings);
    return { added, wrote: true };
  }).finally(() => releaseCreates());
  // The cloud-sync database hook already journals each added row and the tombstone row.
  if (fresh.length || wrote) queueCloudPush();
  return fresh.length;
}

// ─── Retention ────────────────────────────────────────────────────────────────
const DAY_MS = 86_400_000;
export const STREAM_RETENTION = {
  /** Archived rows, and trend stories already read, are kept this long after discovery. */
  reviewedDays: 90,
  /** Unreviewed trend stories older than this are no longer news. Mentions are never aged out. */
  staleTrendDays: INDUSTRY_RETENTION_DAYS,
  /**
   * At most this many trend stories are kept; the oldest beyond it are pruned.
   * Pruning starts only once the count passes the cap by a tenth, so the
   * tombstone row is not rewritten on every refresh.
   */
  maxIndustryItems: 2_000,
  /**
   * A trend tombstone is dropped once no feed has listed its story for this
   * long. A dated story's tombstone is also held until its publication date
   * leaves the staleTrendDays window, where the collector skips it anyway, so a
   * feed that was paused or failing while the time passed cannot bring it back.
   */
  trendTombstoneUnseenDays: 30,
  /** "Still listed" is recorded at most this often per trend tombstone. */
  trendTombstoneSeenRefreshDays: 7,
  /** Size bound for the trend row; the stories unlisted longest go first. Mention tombstones are never evicted. */
  maxTrendTombstones: 20_000,
  /** Audience readings older than this are kept at one per account, provider and day. */
  audienceDetailDays: 30,
} as const;

/**
 * Time a pruned trend story's tombstone is held until (before the unseen
 * window starts counting). An undated story is held from its pruning; a dated
 * one until publishedAt + (staleTrendDays - trendTombstoneUnseenDays), so it is
 * released exactly when beyondIndustryRetention starts skipping it at the
 * collector. Time a feed was paused or failing therefore never counts.
 */
function trendHeldUntil(row: StreamItem, now: number): string {
  const published = row.dateBasis === "published" ? Date.parse(row.publishedAt) : NaN;
  const holdMs = (STREAM_RETENTION.staleTrendDays - STREAM_RETENTION.trendTombstoneUnseenDays) * DAY_MS;
  // A future publication date (bad feed data) is clamped to now.
  const until = Number.isFinite(published) ? Math.min(published, now) + holdMs : now;
  return new Date(Math.max(until, now)).toISOString();
}

/** Canonical source URLs recorded on intelligence capture tasks ("Source: <url>"), read once per prune. */
function capturedSourceLookup() {
  let sources: Promise<Set<string>> | null = null;
  return async (row: StreamItem) => {
    sources ??= db.tasks.toArray().then(tasks => new Set(tasks.flatMap(task => {
      if (!task.tags?.includes("intelligence")) return [];
      const source = /^Source: (\S+)/m.exec(task.description || "")?.[1];
      return source ? [canonicalUrl(source)] : [];
    })));
    const captured = await sources;
    return urlsOf(row).some(url => captured.has(canonicalUrl(url)));
  };
}

let pruneFlight: Promise<{ removed: number }> | null = null;
/**
 * Bound streamItems without losing anything the owner acted on: rows linked to
 * a finding (Decision.sourceRef) or captured as a task are never pruned. Ages
 * use discoveredAt, never publishedAt. Each pruned identity is tombstoned in a
 * synced settings row so a provider that still returns it cannot re-add it,
 * and the deletes reach other devices through the cloud-sync journal hook.
 */
export function pruneIntelligenceHistory(options: { now?: number; maxIndustryItems?: number } = {}) {
  if (!pruneFlight) pruneFlight = pruneOnce(options).finally(() => { pruneFlight = null; });
  return pruneFlight;
}
async function pruneOnce({ now = Date.now(), maxIndustryItems = STREAM_RETENTION.maxIndustryItems }: { now?: number; maxIndustryItems?: number }) {
  const reviewedCutoff = new Date(now - STREAM_RETENTION.reviewedDays * DAY_MS).toISOString();
  const staleCutoff = new Date(now - STREAM_RETENTION.staleTrendDays * DAY_MS).toISOString();
  const old = await db.streamItems.where("discoveredAt").below(reviewedCutoff).toArray();
  const doomed = new Map<string, StreamItem>();
  for (const row of old) {
    const reviewed = row.status === "archived" || (row.kind !== "mention" && row.read === true);
    const staleTrend = row.kind !== "mention" && row.discoveredAt < staleCutoff;
    if (reviewed || staleTrend) doomed.set(row.id, row);
  }
  if (await db.streamItems.where("kind").equals("industry").count() > maxIndustryItems + Math.floor(maxIndustryItems / 10)) {
    const trends = (await db.streamItems.where("kind").equals("industry").toArray())
      .sort((a, b) => b.discoveredAt.localeCompare(a.discoveredAt) || a.id.localeCompare(b.id));
    for (const row of trends.slice(maxIndustryItems)) doomed.set(row.id, row);
  }
  const prunedAt = new Date(now).toISOString();
  const permanentIds: string[] = [];
  const trendIds: Array<[id: string, heldUntil: string]> = [];
  if (doomed.size) {
    const linked = new Set((await db.decisions.toArray()).map(decision => decision.sourceRef).filter(Boolean));
    const watches = await db.watchTerms.toArray();
    const watchIdentities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
    const streamKey = streamKeyOf(watches);
    const subjectKey = subjectKeyOf(watches);
    const capturedSource = capturedSourceLookup();
    for (const row of doomed.values()) {
      const captureIds = [await stableBootstrapId("intel-capture-v2", captureIdentityOf(watchIdentities, row)), `intel-capture-${row.id}`];
      // A mention's capture id includes its rule's anchors and exclusions, so
      // after a rule edit the capture is found by its recorded source URL.
      const captured = (await db.tasks.bulkGet(captureIds)).some(Boolean) || (row.kind === "mention" && await capturedSource(row));
      if (linked.has(row.id) || captured) { doomed.delete(row.id); continue; }
      const ids = await tombstoneIdsOf(row.kind, row, streamKey, subjectKey);
      if (row.kind !== "industry") permanentIds.push(...ids);
      else for (const id of ids) trendIds.push([id, trendHeldUntil(row, now)]);
    }
  }

  const unseenCutoff = new Date(now - STREAM_RETENTION.trendTombstoneUnseenDays * DAY_MS).toISOString();
  const wrote = await db.transaction("rw", db.streamItems, db.settings, async () => {
    if (doomed.size) await db.streamItems.bulkDelete([...doomed.keys()]);
    let changed = false;
    // Mentions the owner archived: never capped or expired, so evergreen search
    // results cannot come back however many trend stories are pruned.
    if (permanentIds.length) {
      const row = await db.settings.get(STREAM_TOMBSTONE_ROW);
      const merged: Record<string, string> = { ...(row?.streamTombstones ?? {}) };
      for (const id of permanentIds) merged[id] = prunedAt;
      await db.settings.put({ ...(row ?? {}), id: STREAM_TOMBSTONE_ROW, streamTombstones: merged } as UserSettings);
      changed = true;
    }
    // Trend stories: held while a feed still lists them (persistCollectedItems
    // records that), dropped once none has for trendTombstoneUnseenDays.
    const row = await db.settings.get(TREND_TOMBSTONE_ROW);
    const before = row?.streamTombstones ?? {};
    const merged: Record<string, string> = { ...before };
    for (const [id, heldUntil] of trendIds) if (!(merged[id] >= heldUntil)) merged[id] = heldUntil;
    const kept = Object.entries(merged).filter(([, listedAt]) => listedAt >= unseenCutoff)
      .sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0])).slice(0, STREAM_RETENTION.maxTrendTombstones);
    if (trendIds.length || kept.length !== Object.keys(before).length) {
      await db.settings.put({ ...(row ?? {}), id: TREND_TOMBSTONE_ROW, streamTombstones: Object.fromEntries(kept) } as UserSettings);
      changed = true;
    }
    return changed;
  });
  if (doomed.size || wrote) queueCloudPush();
  return { removed: doomed.size };
}

/** Older audience history keeps one like-for-like reading per account and day (the latest). */
export async function downsampleAudienceReadings(now = Date.now()): Promise<number> {
  const cutoff = new Date(now - STREAM_RETENTION.audienceDetailDays * DAY_MS).toISOString();
  const old = await db.audienceReadings.where("capturedAt").below(cutoff).toArray();
  const latest = new Map<string, AudienceReading>();
  const extra: string[] = [];
  for (const reading of old.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.id.localeCompare(b.id))) {
    // Trust is part of the key, so a later unverified reading never displaces the day's trusted point.
    const day = JSON.stringify([reading.accountId, reading.capturedAt.slice(0, 10), reading.provider ?? "", reading.providerAccountId ?? "", reading.metricSemantics ?? "", reading.status, isTrustedAudienceReading(reading)]);
    if (latest.has(day)) extra.push(reading.id);
    else latest.set(day, reading);
  }
  if (!extra.length) return 0;
  await db.audienceReadings.bulkDelete(extra);
  queueCloudPush();
  return extra.length;
}

async function aiRerank(kind: StreamKind, context?: string) {
  const items = (await db.streamItems.where("kind").equals(kind).toArray())
    .filter((i) => i.status === "active" && !i.aiSummary)
    .sort((a, b) => b.score - a.score)
    .slice(0, 25);
  if (!items.length) return;
  try {
    const { ranked } = await rankStories({
      data: {
        context,
        stories: items.map((i) => ({
          id: i.id,
          title: i.title,
          source: i.source,
          summary: i.summary,
        })),
      },
    });
    for (const r of ranked) {
      const target = items.find((i) => i.id === r.id);
      if (!target) continue;
      await db.streamItems.update(r.id, {
        score: r.score || target.score,
        aiSummary: r.summary || undefined,
      });
    }
    if (ranked.length) queueCloudPush();
  } catch {
    /* deterministic scores stay in place */
  }
}

let industryFlight: Promise<Awaited<ReturnType<typeof collectIndustryOnce>>> | null = null;
const industryListeners = new Set<(running: boolean) => void>();
/** Lets a page show the busy state of a collection started elsewhere (e.g. in the background). */
export function onIndustryCollectorChange(listener: (running: boolean) => void): () => void {
  industryListeners.add(listener);
  listener(Boolean(industryFlight));
  return () => { industryListeners.delete(listener); };
}
/**
 * `retryDiscovery` is for the owner's own "Refresh feeds": it tries sources
 * whose feed discovery is paused, since a short outage or challenge page can
 * look like a page without a feed. Automatic refreshes respect the pause.
 */
export function runIndustryCollector(useAi = false, options: { retryDiscovery?: boolean } = {}) {
  if (!industryFlight) {
    industryFlight = collectIndustryOnce(useAi, options.retryDiscovery === true).finally(() => {
      industryFlight = null;
      industryListeners.forEach((listener) => listener(false));
    });
    industryListeners.forEach((listener) => listener(true));
  }
  return industryFlight;
}
const DISCOVERY_RETRY_MS = 24 * 3_600_000;
const DISCOVERY_FAILED = /No readable RSS\/Atom feed found/;
async function collectIndustryOnce(useAi: boolean, retryDiscovery = false) {
  const rows = await db.feedSources.toArray();
  const sources = groupFeedSources(rows).filter((s) => s.enabled);
  if (!sources.length) {
    await writeCollectorHealth("feeds", "Trends", "not-configured", "No enabled trend sources.");
    queueCloudPush();
    return { added: 0, errors: [] as string[], checked: 0, total: 0, accessBlocked: null as string | null };
  }
  const results: Awaited<ReturnType<typeof collectIndustry>>["results"] = [];
  let accessBlocked: string | null = null;
  // A source whose page advertised no feed is not rediscovered on every refresh
  // (up to 6 s + 6 × 4.5 s each time); it is retried after 24 hours.
  const rowById = new Map(rows.map(row => [row.id, row]));
  const discoveryPausedUntil = (source: (typeof sources)[number]) => {
    if (source.feedUrl) return 0;
    const failedAt = Math.max(0, ...source.memberIds.map(id => Date.parse(rowById.get(id)?.discoveryFailedAt || "") || 0));
    return failedAt ? failedAt + DISCOVERY_RETRY_MS : 0;
  };
  const paused = new Set<string>();
  // Sources in a batch that Cloudflare Access refused: no provider was contacted.
  const refused = new Set<string>();
  for (const source of retryDiscovery ? [] : sources) {
    const until = discoveryPausedUntil(source);
    if (until <= Date.now()) continue;
    paused.add(source.id);
    results.push({ sourceId: source.id, feedUrl: null, items: [],
      error: `No RSS/Atom feed was found on this page; automatic discovery resumes after ${new Date(until).toLocaleString()}. Add the publisher's exact feed URL.` });
  }
  // Batches run concurrently (three at a time), so refresh time no longer grows
  // with every source and one slow feed delays only its own batch.
  const batches = await mapLimited(chunksOf(sources.filter(source => !paused.has(source.id)), 4), 3, async batch => {
    try {
      const response = await collectIndustry({
        data: {
          sources: batch.map((source) => ({
            id: source.id,
            name: source.name,
            url: source.url,
            feedUrl: source.feedUrl,
            topics: feedTopics(source.topics),
          })),
        },
      });
      return response.results;
    } catch (error) {
      const blocked = accessBlockedMessage(error);
      if (blocked) {
        accessBlocked = blocked;
        batch.forEach(source => refused.add(source.id));
      }
      return batch.map(source => ({ sourceId: source.id, feedUrl: null, items: [], error: blocked ?? "Feed service unavailable. Other batches can still refresh." }));
    }
  });
  for (const batch of batches) results.push(...batch);

  // Topics and niche profiles are prepared once, not per story.
  const allTopics = compileTopics(sources.flatMap((s) => s.topics ?? []));
  const profiles = buildNicheProfiles(await db.websites.toArray());
  const errors: string[] = [];
  const payload: any[] = [];
  const now = new Date().toISOString();

  for (const r of results) {
    const src = sources.find((s) => s.id === r.sourceId);
    // A refused call is not a check: stamping it would mark the feed fresh on
    // every synced device and stop background collection for six hours. The
    // refusal is recorded only in this device's collector health.
    if (src && !refused.has(src.id)) {
      const discoveryFailed = !r.feedUrl && !src.feedUrl && !!r.error && DISCOVERY_FAILED.test(r.error);
      for (const id of src.memberIds) {
        await db.feedSources.update(id, {
          lastCheckedAt: now,
          feedUrl: r.feedUrl ?? src.feedUrl,
          lastError: r.error ?? undefined,
          // A paused source keeps its original failure time so the 24 h retry still happens.
          ...(paused.has(src.id) ? {} : { discoveryFailedAt: discoveryFailed ? now : undefined }),
        });
        markCloudRecordDirty("feedSources", id);
      }
    }
    if (r.error) errors.push(`${src?.name || r.sourceId}: ${r.error}`);
    // Google News / Bing searches are aggregators, not direct publisher evidence.
    const evidence = src ? feedSourceEvidence(src) : null;
    for (const item of r.items) {
      const sourcePublishedAt = item.publishedAt;
      // Older than retention: it may have been archived and pruned already.
      if (beyondIndustryRetention(sourcePublishedAt)) continue;
      const publishedAt = sourcePublishedAt ?? now;
      payload.push({
        title: item.title,
        url: item.url,
        source: item.source ?? src?.name ?? "",
        sourceUrl: item.sourceUrl,
        sourceId: src?.id,
        summary: item.summary,
        publishedAt,
        dateBasis: sourcePublishedAt ? "published" : "discovered",
        score: localScore({ ...item, publishedAt, dateBasis: sourcePublishedAt ? "published" : "discovered" }, allTopics, Date.now(), profiles),
        verification: evidence ? evidence.verification : "topic-search",
        confidence: evidence ? evidence.confidence : "medium",
        evidenceType: evidence
          ? evidence.evidenceType
          : Array.isArray((item as any).retrievalProviders) && (item as any).retrievalProviders.length > 1
            ? "multi-news"
            : (item as any).retrievalProvider === "bing-news"
              ? "bing-news"
              : (item as any).retrievalProvider === "dataforseo"
                ? "dataforseo"
                : "google-news",
      });
    }
  }

  const added = await persistCollectedItems("industry", payload);
  if (useAi && added) await aiRerank("industry");
  await pruneIntelligenceHistory().catch(() => undefined);
  const checked = results.filter(r => !r.error && sources.some(s => s.id === r.sourceId)).length;
  if (!checked && accessBlocked) await writeCollectorHealth("feeds", "Trends", "error", accessBlocked, accessBlocked);
  else await writeCollectorHealth(
    "feeds",
    "Trends",
    !checked ? "error" : errors.length ? "stale" : "ok",
    `${checked}/${sources.length} enabled feeds returned readable data; ${added} new stories.`,
    errors.length ? errors.slice(0, 3).join(" · ") : undefined,
  );
  queueCloudPush();
  return { added, errors, checked, total: sources.length, accessBlocked: checked ? null : accessBlocked };
}

let mentionFlight: Promise<Awaited<ReturnType<typeof collectMentionsOnce>>> | null = null;
/** `staleOnly` (auto-scan on open) re-checks only rules not checked in the last 6 hours. */
export function runMentionCollector(useAi = false, options: { staleOnly?: boolean } = {}) {
  if (!mentionFlight) mentionFlight = collectMentionsOnce(useAi, options).finally(() => { mentionFlight = null; });
  return mentionFlight;
}
const MENTION_STALE_MS = 6 * 3_600_000;
const PAID_LOOKUP_INTERVAL_MS = 24 * 3_600_000;
async function collectMentionsOnce(_useAi: boolean, options: { staleOnly?: boolean } = {}) {
  const startedAt = Date.now();
  const enabled = groupWatchTerms(await db.watchTerms.toArray()).filter(t => t.enabled);
  const terms = options.staleOnly
    ? enabled.filter(t => !(startedAt - Date.parse(t.lastCheckedAt || "") <= MENTION_STALE_MS))
    : enabled;
  if (options.staleOnly && !terms.length) {
    return { added: 0, errors: [] as string[], checked: 0, failed: 0, matched: 0, unverified: 0, total: 0, partial: false,
      outcome: "complete" as ReturnType<typeof coverageOutcome>, details: [] };
  }
  // Every portfolio site is owned: its pages are never external coverage.
  const ownedHosts = [...new Set((await db.websites.toArray()).map(site => bareHost(site.url || "")).filter(Boolean))].slice(0, 100);
  const lastPaid = (t: (typeof terms)[number]) =>
    t.records.map(r => r.lastPaidAt || "").filter(Boolean).sort().at(-1);
  // At most one paid lookup per rule per day, whichever isolate serves it.
  const allowPaid = (t: (typeof terms)[number]) => !(startedAt - Date.parse(lastPaid(t) || "") < PAID_LOOKUP_INTERVAL_MS);
  const errors: string[] = [];
  type MentionResult = Awaited<ReturnType<typeof collectMentions>>["results"][number];
  // Six rules per call, two calls at a time (the server runs three rules at once and
  // limits each RSS host to two requests in flight).
  let accessBlocked: string | null = null;
  const refused = new Set<string>();
  const batches = await mapLimited(chunksOf(terms, 6), 2, async (batch): Promise<MentionResult[]> => {
    try {
      const response = await collectMentions({ data: { ownedHosts, terms: batch.map(t => ({ id: t.id, term: t.term, type: t.type,
        anchors: t.anchors, negatives: t.negatives, aliases: t.aliases?.slice(0, 4), mutedHosts: t.mutedHosts?.slice(0, 50),
        allowPaid: allowPaid(t) })) } });
      return response.results;
    } catch (error) {
      const blocked = accessBlockedMessage(error);
      if (blocked) {
        accessBlocked = blocked;
        batch.forEach(t => refused.add(t.id));
      }
      return batch.map(t => ({ termId: t.id, term: t.term, items: [], checked: false,
        candidates: 0, excludedOwned: 0, rejected: 0, unverified: 0, muted: 0, rejectedSamples: [], partial: true, providers: [],
        fetchedAt: new Date().toISOString(), cached: false, cacheAgeMinutes: 0, paidUsed: false,
        error: blocked ?? (error instanceof Error ? error.message : "Coverage service unavailable") }));
    }
  });
  const results = batches.flat();
  const now = new Date().toISOString();
  const payload: Omit<StreamItem, "id" | "kind" | "status" | "discoveredAt">[] = [];
  for (const result of results) {
    const watch = terms.find(t => t.id === result.termId);
    // A refused call is not a check (see collectIndustryOnce); keep the rule stale.
    for (const id of refused.has(result.termId) ? [] : watch?.memberIds || [result.termId]) {
      await db.watchTerms.update(id, { lastCheckedAt: now,
        lastSuccessAt: result.checked ? result.fetchedAt : watch?.lastSuccessAt, lastError: result.error || undefined,
        ...(result.paidUsed ? { lastPaidAt: now } : {}) });
      markCloudRecordDirty("watchTerms", id);
    }
    if (result.error) errors.push(`${result.term}: ${result.error}`);
    for (const item of result.items) payload.push({ ...item, source: item.source || "Publisher unavailable",
      sourceId: result.termId, matchedTerm: result.term, publishedAt: item.publishedAt || result.fetchedAt,
      dateBasis: item.publishedAt ? "published" : "discovered", score: localScore({ ...item, publishedAt: item.publishedAt || result.fetchedAt, dateBasis: item.publishedAt ? "published" : "discovered" }, [], Date.now(), [], mentionIdentityRelevance(item)),
      evidenceType: mentionEvidenceType(item.retrievalProviders) });
  }
  const cutoff = Date.now() - 30 * 86_400_000;
  const stories = (await db.streamItems.where("kind").equals("industry").toArray()).filter(i => i.status === "active" && i.evidenceType === "direct-feed" && i.dateBasis === "published" && Date.parse(i.publishedAt) >= cutoff);
  for (const term of terms) for (const story of stories) {
    if (isOwnedDomainCoverage(term, story, ownedHosts) || isMutedCoverage(story, term.mutedHosts)) continue;
    const identity = verifyMentionAgainstText(term, `${story.title} ${story.summary || ""}`, story.sourceUrl);
    // Niche feeds are full of descriptive Title Case headlines; unverified spaced names stay out.
    if (!identity || identity.confidence === "low") continue;
    payload.push({ title: story.title, url: story.url, source: story.source, sourceUrl: story.sourceUrl,
      sourceId: term.id, matchedTerm: term.term, summary: story.summary, publishedAt: story.publishedAt,
      dateBasis: "published", score: localScore(story), verification: "search-only",
      verificationReason: "Tracked feed matched. Publisher body not yet confirmed.", confidence: "low", matchedAnchors: [], evidenceType: "tracked-feed" });
  }
  const added = await persistCollectedItems("mention", payload);
  await pruneIntelligenceHistory().catch(() => undefined);
  const checked = results.filter(r => r.checked).length;
  const verified = payload.filter(i => i.confidence !== "low");
  const matched = new Set(verified.map(i => `${i.sourceId}:${canonicalUrl(i.url)}`)).size;
  const unverified = new Set(payload.filter(i => i.confidence === "low").map(i => `${i.sourceId}:${canonicalUrl(i.url)}`)).size;
  const failed = terms.length - checked;
  const outcome = coverageOutcome(terms.length, failed, matched);
  const partial = errors.length > 0 && checked > 0;
  if (!checked && accessBlocked) await writeCollectorHealth("mentions", "Mentions", "error", accessBlocked, accessBlocked);
  else await writeCollectorHealth("mentions", "Mentions", outcome === "not-configured" ? "not-configured" : outcome === "unavailable" ? "error" : partial || outcome === "partial" ? "stale" : "ok",
    `${checked}/${terms.length} watch terms checked; ${matched} matching results${unverified ? `; ${unverified} unverified search hits` : ""}; ${added} newly stored. Identity matching is not fact-checking.`, errors.join(" · ") || undefined);
  const details = results.map(r => ({ termId: r.termId, term: r.term, checked: r.checked, matches: r.items.filter(i => i.confidence !== "low").length,
    unverified: r.unverified ?? 0, candidates: r.candidates, excludedOwned: r.excludedOwned, rejected: r.rejected ?? 0,
    rejectedSamples: r.rejectedSamples ?? [], muted: r.muted ?? 0, error: r.error, cached: r.cached,
    cacheAgeMinutes: r.cacheAgeMinutes ?? 0, providers: r.providers }));
  const report = { added, errors, checked, failed, matched, unverified, total: terms.length, partial, outcome, details };
  // Scan details outlive this page visit: keep the last report on the health row.
  await db.syncHealth.update("mentions", { report: JSON.stringify({ ...report, at: now, staleOnly: Boolean(options.staleOnly) }) });
  queueCloudPush();
  return report;
}

let audienceFlight: Promise<Awaited<ReturnType<typeof collectAudienceOnce>>> | null = null;
/** Refresh every tracked profile, or only `ids` (stale profiles, one card). */
export function runAudienceCollector(ids?: string[]) {
  if (!audienceFlight) audienceFlight = collectAudienceOnce(ids).finally(() => { audienceFlight = null; });
  return audienceFlight;
}
// Each profile can make several provider subrequests with retries, so keep each
// server call small and run at most two at once (Pages Functions limits).
const AUDIENCE_BATCH_SIZE = 10;
const AUDIENCE_PARALLEL_CALLS = 2;
const AUDIENCE_DEDUPE_MARKER = "mc-audience-reading-dedupe-v1";

/**
 * One-time removal of legacy same-day duplicate readings (random ids from before per-day ids).
 * Limitation: legacy duplicates pulled from another device after this device's marker is set are
 * not swept here. They are still removed when a new reading for the same identity and day is
 * written, and the 20h comparison rule keeps them out of the growth delta meanwhile.
 */
async function removeLegacyAudienceDuplicates() {
  try { if (localStorage.getItem(AUDIENCE_DEDUPE_MARKER)) return; } catch { /* Storage unavailable: the cleanup is idempotent. */ }
  const duplicates = duplicateAudienceReadingIds(await db.audienceReadings.toArray());
  if (duplicates.length) {
    await db.audienceReadings.bulkDelete(duplicates);
    duplicates.forEach(id => markCloudRecordDirty("audienceReadings", id, "delete"));
  }
  try { localStorage.setItem(AUDIENCE_DEDUPE_MARKER, new Date().toISOString()); } catch { /* Runs again next time; harmless. */ }
}

/** Per-day id of a trusted reading, the same on every device (and for the email Worker's readings). */
export function audienceReadingId(reading: Pick<AudienceReading, "accountId" | "capturedAt" | "provider" | "providerAccountId" | "verifiedHandle" | "metricSemantics">) {
  return stableBootstrapId("audience-reading-v1", JSON.stringify([...audienceReadingIdentity(reading), reading.capturedAt.slice(0, 10)]));
}

async function collectAudienceOnce(ids?: string[]) {
  await removeLegacyAudienceDuplicates();
  const wanted = ids ? new Set(ids) : null;
  const accounts = (await db.audienceAccounts.toArray()).filter(a => !wanted || wanted.has(a.id));
  let accessBlocked: string | null = null;
  const refused = new Set<string>();
  const batches = await mapLimited(chunksOf(accounts, AUDIENCE_BATCH_SIZE), AUDIENCE_PARALLEL_CALLS, async batch => {
    try {
      return (await collectAudience({ data: { accounts: batch.map(a => ({ id: a.id, platform: a.platform, url: a.url })) } })).readings;
    } catch (error) {
      const blocked = accessBlockedMessage(error);
      if (blocked) {
        accessBlocked = blocked;
        batch.forEach(account => refused.add(account.id));
      }
      return batch.map(account => ({ accountId: account.id, followers: null, posts: null, status: "unavailable" as const, method: "none" as const, provider: "Audience service", confidence: "low" as const, evidence: blocked ? `${blocked} Previous verified readings are retained.` : "Audience service did not respond. Previous verified readings are retained.", action: blocked ? "Open Mission Control through its Cloudflare Access URL, or unlock with the owner passcode, then refresh." : "Retry and inspect provider configuration.", errorCode: blocked ? "access-required" : "service-unavailable", approximate: false, identityVerified: false, capturedAt: new Date().toISOString(), sourceUrl: account.url, metricSemantics: "unavailable" as const }));
    }
  });
  const readings: Awaited<ReturnType<typeof collectAudience>>["readings"] = batches.flat();
  let succeeded = 0;
  for (const reading of readings) {
    // A refused call is not a check (see collectIndustryOnce): the profile keeps
    // its last real status and stays due for a refresh.
    if (refused.has(reading.accountId)) continue;
    const trusted = isTrustedAudienceReading(reading);
    const account = accounts.find(a => a.id === reading.accountId);
    if (trusted) {
      succeeded++;
      // One reading per profile identity per UTC day. Every device derives the same id, so
      // cloud sync converges. The id depends on capturedAt's UTC day, so the last refresh of
      // the day wins that day's row; this is intended. Earlier days are never overwritten.
      const day = reading.capturedAt.slice(0, 10);
      const identity = JSON.stringify(audienceReadingIdentity(reading));
      const id = await audienceReadingId(reading);
      const prior = await db.audienceReadings.where("accountId").equals(reading.accountId).toArray();
      const legacySameDay = prior.filter(p => p.id !== id && isTrustedAudienceReading(p) && p.capturedAt.slice(0, 10) === day && JSON.stringify(audienceReadingIdentity(p)) === identity).map(p => p.id);
      const record = { ...reading, id };
      await db.audienceReadings.put(record);
      markCloudRecordDirty("audienceReadings", record.id);
      if (legacySameDay.length) {
        await db.audienceReadings.bulkDelete(legacySameDay);
        legacySameDay.forEach(legacyId => markCloudRecordDirty("audienceReadings", legacyId, "delete"));
      }
    }
    await db.audienceAccounts.update(reading.accountId, { lastCheckedAt: reading.capturedAt,
      lastStatus: trusted ? "ok" : reading.status === "ok" ? "unavailable" : reading.status,
      lastEvidence: reading.evidence, lastAction: reading.action, lastError: trusted ? undefined : reading.errorCode || "metric-unavailable",
      lastSuccessAt: trusted ? reading.capturedAt : account?.lastSuccessAt });
    markCloudRecordDirty("audienceAccounts", reading.accountId);
  }
  await downsampleAudienceReadings().catch(() => undefined);
  const unavailable = readings.length - succeeded;
  const details = readings.map(r => ({ ...r, label: accounts.find(a => a.id === r.accountId)?.handle || r.accountId }));
  if (!succeeded && accessBlocked) await writeCollectorHealth("audience", "Audience", "error", accessBlocked, accessBlocked);
  else if (wanted) {
    // A refresh of some profiles (one card, or only the stale ones) says nothing
    // about the others, so the collector's state covers every profile: it is ok,
    // and records a complete success, only when every profile is current.
    const all = await db.audienceAccounts.toArray();
    const failing = all.filter(a => a.lastStatus !== "ok");
    const current = all.length - failing.length;
    await writeCollectorHealth("audience", "Audience", !all.length ? "not-configured" : !current ? "error" : failing.length ? "stale" : "ok",
      `${current}/${all.length} profiles have a current verified metric; this refresh checked ${readings.length}.`,
      failing.length ? failing.map(a => `${a.handle || a.id}: ${a.lastEvidence || (a.lastCheckedAt ? "Metric unavailable." : "Not checked yet.")}`).join(" · ") : undefined);
  } else await writeCollectorHealth("audience", "Audience", !accounts.length ? "not-configured" : !succeeded ? "error" : unavailable ? "stale" : "ok",
    `${succeeded}/${readings.length} profiles returned a current verified metric.`, unavailable ? details.filter(r => !isTrustedAudienceReading(r)).map(r => `${r.label}: ${r.evidence}`).join(" · ") : undefined);
  queueCloudPush();
  // Like Trends: say why nothing was checked when Access refused every call.
  return { updated: readings.length, succeeded, unavailable, details, accessBlocked: succeeded ? null : accessBlocked };
}

async function setStreamItemsStatus(ids: string[], status: StreamItem["status"]) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return;
  const changed = await db.transaction("rw", db.streamItems, async () => {
    const updated: string[] = [];
    for (const id of unique) {
      if (await db.streamItems.update(id, { status })) updated.push(id);
    }
    return updated;
  });
  changed.forEach(id => markCloudRecordDirty("streamItems", id));
  if (changed.length) queueCloudPush();
}

export const archiveStreamItems = (ids: string[]) => setStreamItemsStatus(ids, "archived");
export const restoreStreamItems = (ids: string[]) => setStreamItemsStatus(ids, "active");
export const archiveStreamItem = (id: string) => archiveStreamItems([id]);
export const restoreStreamItem = (id: string) => restoreStreamItems([id]);

export async function captureStreamItem(id: string, memberIds: string[] = [id], intent?: "request-link"): Promise<"created" | "exists" | "trash"> {
  const saved = await db.streamItems.get(id);
  if (!saved) throw new Error("This story is no longer saved. Refresh the stream before capturing it.");
  const watches = saved.kind === "mention" ? await db.watchTerms.toArray() : [];
  const watchIdentities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
  const identityOf = (item: StreamItem) => captureIdentityOf(watchIdentities, item);
  const captureIdentity = identityOf(saved);
  const stableId = await stableBootstrapId("intel-capture-v2", captureIdentity);
  const websiteId = watches.find(watch => watch.id === saved.sourceId)?.websiteId || "";
  const result = await db.transaction("rw", db.streamItems, db.tasks, async () => {
    const item = await db.streamItems.get(id);
    if (!item) throw new Error("This story is no longer saved. Refresh the stream before capturing it.");
    const task = { ...buildIntelligenceCapture(attributedArticle(item), undefined, websiteId), id: stableId };
    if (intent === "request-link") {
      const match = item.articleProof;
      if (item.kind !== "mention" || match?.outcome !== "body" || !match.sentence || match.linked !== false || !match.target)
        throw new Error("A verified, unlinked mention is required.");
      task.title = "Request link from " + item.source + " to " + match.target;
      task.description = [item.url, "Matched sentence: " + match.sentence,
        "Check the article again and review the publisher’s contact policy. If appropriate, draft a request for attribution to " + match.target + ". Nothing has been sent."].join("\n\n");
    }
    // Legacy duplicates can have different archive states, so the visible group's
    // aliases alone cannot prove whether this article was already captured.
    // Match the full mention-rule identity to retain distinct branded follow-ups.
    // The identity includes the kind, so only rows of the same kind can match.
    const sameKind = await db.streamItems.where("kind").equals(item.kind).toArray();
    const historical = sameKind.filter(row => identityOf(row) === captureIdentity);
    const aliases = [...new Set([id, ...memberIds, ...historical.map(row => row.id)])];
    const members = sameKind.filter(row => memberIds.includes(row.id));
    const urls = [...new Set([item, ...historical, ...members].map(row => row.url).filter(Boolean))];
    for (const captureId of [stableId, ...aliases.map(value => `intel-capture-${value}`)]) {
      const existing = await db.tasks.get(captureId);
      if (existing) return { taskId: captureId, outcome: existing.deletedAt ? "trash" as const : "exists" as const, urls };
    }
    await db.tasks.add(task);
    return { taskId: task.id, outcome: "created" as const, urls };
  });
  if (result.outcome === "created") {
    markCloudRecordDirty("tasks", result.taskId);
    queueCloudPush();
  }
  // The same article's finding now has its follow-up: one mention, one task.
  if (saved.kind === "mention" && result.outcome !== "trash")
    await linkMentionFindingsToTask(result.urls, result.taskId).catch(() => 0);
  return result.outcome;
}
