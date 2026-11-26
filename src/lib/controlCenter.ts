import { coverageOutcome, isOwnedDomainCoverage, mapLimited } from "./intelligenceRunQuality";
// Client-side orchestration for the Control Center collectors.
// Deterministic ranking always works; AI reranking is a bonus layer.

import { db, genId, type AudienceReading, type StreamItem, type StreamKind, type UserSettings, type WatchTerm } from "@/lib/db";
import {
  collectAudience,
  collectIndustry,
  collectMentions,
  rankStories,
} from "@/lib/controlCenter.functions";
import { markCloudRecordDirty, queueCloudPush } from "@/lib/cloudSync";
import { buildIntelligenceCapture } from "./intelligenceCapture";
import { groupWatchTerms, watchIdentityKey } from "./watchTerms";
import { stableBootstrapId } from "./bootstrapIdentity";
import { groupFeedSources } from "./intelligencePresentation";
import {
  attributedArticle,
  canonicalWebUrl,
  containsExactPhrase,
  isTrustedAudienceReading,
  matchIdentity,
  normalizeIntelText,
} from "@/lib/intelligenceQuality";

const LAST_RUN_KEY = "mc-cc-last-run";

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
  term: { term: string; type: string; anchors?: string[]; negatives?: string[] },
  text: string,
  sourceUrl?: string,
) {
  return matchIdentity({ ...term, text, sourceUrl });
}

export function localScore(
  item: { title: string; summary?: string; publishedAt: string; dateBasis?: string },
  topics: string[] = [],
  now = Date.now(),
): number {
  const published = Date.parse(item.publishedAt);
  const dated = item.dateBasis !== "discovered" && Number.isFinite(published) && published <= now + 5 * 60_000;
  const ageDays = dated ? Math.max(0, (now - published) / 86_400_000) : Infinity;
  const recency = dated ? 55 * Math.pow(0.5, ageDays / 4) : 0;
  const hay = `${item.title} ${item.summary ?? ""}`;
  const uniqueTopics = [...new Set(topics.map(normalizeIntelText).filter(Boolean))];
  const topicHits = uniqueTopics.filter(topic => containsExactPhrase(hay, topic)).length;
  // Duplicate configurations cannot multiply relevance. Scores describe review
  // priority only, never credibility; stale/undated stories receive no fresh boost.
  const relevance = Math.min(25, topicHits * 8);
  const signal = /\b(launch(?:es|ed)?|acquisition|funding|outage|breach|update[sd]?|release[sd]?|ban(?:ned)?|lawsuit|price[sd]?)\b/i.test(item.title) ? 10 : 0;
  return Math.max(0, Math.min(100, Math.round(10 + recency + relevance + signal)));
}

/** Dedupe identity of a stream row; its stream-v2 hash is the row id for new rows. */
function streamKeyOf(watches: WatchTerm[]) {
  const identities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
  const mentionIdentity = (item: { sourceId?: string; matchedTerm?: string }) => identities.get(item.sourceId || "") || item.sourceId || item.matchedTerm || "";
  return (kind: StreamKind, item: { url: string; sourceId?: string; matchedTerm?: string }) => JSON.stringify([kind, canonicalUrl(item.url), kind === "mention" ? mentionIdentity(item) : ""]);
}

/**
 * Tombstones live in two synced settings rows so Trends churn can never evict
 * a mention the owner archived. Mention (and other non-trend) tombstones are
 * permanent: id → prunedAt. Trend tombstones map id → the last time a feed
 * still listed the story, and are dropped only once no feed has listed it for
 * STREAM_RETENTION.trendTombstoneUnseenDays.
 */
const STREAM_TOMBSTONE_ROW = "intelligence-stream-tombstones";
const TREND_TOMBSTONE_ROW = "intelligence-trend-tombstones";
const tombstoneRowFor = (kind: StreamKind) => (kind === "industry" ? TREND_TOMBSTONE_ROW : STREAM_TOMBSTONE_ROW);

export async function persistCollectedItems(
  kind: StreamKind,
  incoming: Omit<StreamItem, "id" | "kind" | "status" | "discoveredAt">[],
) {
  if (!incoming.length) return 0;
  const watches = kind === "mention" ? await db.watchTerms.toArray() : [];
  const streamKey = streamKeyOf(watches);
  const keyOf = (item: { url: string; sourceId?: string; matchedTerm?: string }) => streamKey(kind, item);
  // Finish cryptographic identities before opening a transaction; a native
  // promise inside IndexedDB could otherwise close its transaction early.
  const prepared = await Promise.all(incoming.filter(item => item.title && item.url).map(async raw => {
    const item = attributedArticle(raw), key = keyOf(item);
    return { item, key, id: await stableBootstrapId("stream-v2", key) };
  }));
  const now = Date.now();
  const { added: fresh, refreshed } = await db.transaction("rw", db.streamItems, db.settings, async () => {
    // Rows removed by retention stay removed: a feed or search provider that
    // still lists them must not bring them back as new.
    const tombstoneRow = await db.settings.get(tombstoneRowFor(kind));
    const tombstones = tombstoneRow?.streamTombstones ?? {};
    const existing = await db.streamItems.where("kind").equals(kind).toArray();
    const seen = new Set(existing.map(keyOf));
    const added: StreamItem[] = [];
    const stillListed: string[] = [];
    for (const { item, key, id } of prepared) {
      if (tombstones[id]) { stillListed.push(id); continue; }
      if (seen.has(key)) continue;
      seen.add(key);
      added.push({ ...item, id, kind, status: "active", discoveredAt: new Date(now).toISOString() });
    }
    if (added.length) await db.streamItems.bulkAdd(added);
    // A trend tombstone is kept while a feed still lists its story; record that
    // at most once a week so a refresh does not rewrite the synced row each time.
    const refreshBefore = new Date(now - STREAM_RETENTION.trendTombstoneSeenRefreshDays * DAY_MS).toISOString();
    const refresh = kind === "industry" ? stillListed.filter(id => tombstones[id] < refreshBefore) : [];
    if (refresh.length) {
      const listedAt = new Date(now).toISOString();
      const merged = { ...tombstones };
      for (const id of refresh) merged[id] = listedAt;
      await db.settings.put({ ...(tombstoneRow ?? {}), id: TREND_TOMBSTONE_ROW, streamTombstones: merged } as UserSettings);
    }
    return { added, refreshed: refresh.length > 0 };
  });
  if (!fresh.length) {
    if (refreshed) queueCloudPush();
    return 0;
  }
  // The cloud-sync database hook already journals each added row.
  queueCloudPush();
  return fresh.length;
}

// ─── Retention ────────────────────────────────────────────────────────────────
const DAY_MS = 86_400_000;
export const STREAM_RETENTION = {
  /** Archived rows, and trend stories already read, are kept this long after discovery. */
  reviewedDays: 90,
  /** Unreviewed trend stories older than this are no longer news. Mentions are never aged out. */
  staleTrendDays: 180,
  /**
   * At most this many trend stories are kept; the oldest beyond it are pruned.
   * Pruning starts only once the count passes the cap by a tenth, so the
   * tombstone row is not rewritten on every refresh.
   */
  maxIndustryItems: 2_000,
  /** A trend tombstone is dropped once no feed has listed its story for this long. */
  trendTombstoneUnseenDays: 30,
  /** "Still listed" is recorded at most this often per trend tombstone. */
  trendTombstoneSeenRefreshDays: 7,
  /** Size bound for the trend row; the stories unlisted longest go first. Mention tombstones are never evicted. */
  maxTrendTombstones: 20_000,
  /** Audience readings older than this are kept at one per account, provider and day. */
  audienceDetailDays: 30,
} as const;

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
  const permanentIds: string[] = [];
  const trendIds: string[] = [];
  if (doomed.size) {
    const linked = new Set((await db.decisions.toArray()).map(decision => decision.sourceRef).filter(Boolean));
    const watches = await db.watchTerms.toArray();
    const watchIdentities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
    const streamKey = streamKeyOf(watches);
    for (const row of doomed.values()) {
      const captureIds = [await stableBootstrapId("intel-capture-v2", captureIdentityOf(watchIdentities, row)), `intel-capture-${row.id}`];
      const captured = (await db.tasks.bulkGet(captureIds)).some(Boolean);
      if (linked.has(row.id) || captured) { doomed.delete(row.id); continue; }
      (row.kind === "industry" ? trendIds : permanentIds).push(await stableBootstrapId("stream-v2", streamKey(row.kind, row)));
    }
  }

  const prunedAt = new Date(now).toISOString();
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
    for (const id of trendIds) merged[id] = prunedAt;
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
/**
 * `retryDiscovery` is for the owner's own "Refresh feeds": it tries sources
 * whose feed discovery is paused, since a short outage or challenge page can
 * look like a page without a feed. Automatic refreshes respect the pause.
 */
export function runIndustryCollector(useAi = false, options: { retryDiscovery?: boolean } = {}) {
  if (!industryFlight) industryFlight = collectIndustryOnce(useAi, options.retryDiscovery === true).finally(() => { industryFlight = null; });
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
            topics: source.topics,
          })),
        },
      });
      return response.results;
    } catch (error) {
      accessBlocked = accessBlockedMessage(error) ?? accessBlocked;
      return batch.map(source => ({ sourceId: source.id, feedUrl: null, items: [], error: accessBlockedMessage(error) ?? "Feed service unavailable. Other batches can still refresh." }));
    }
  });
  for (const batch of batches) results.push(...batch);

  const allTopics = sources.flatMap((s) => s.topics ?? []);
  const errors: string[] = [];
  const payload: any[] = [];
  const now = new Date().toISOString();

  for (const r of results) {
    const src = sources.find((s) => s.id === r.sourceId);
    if (src) {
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
    for (const item of r.items) {
      const sourcePublishedAt = item.publishedAt;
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
        score: localScore({ ...item, publishedAt, dateBasis: sourcePublishedAt ? "published" : "discovered" }, allTopics),
        verification: src ? "feed" : "topic-search",
        confidence: src ? "high" : "medium",
        evidenceType: src
          ? "direct-feed"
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
export function runMentionCollector(useAi = false) {
  if (!mentionFlight) mentionFlight = collectMentionsOnce(useAi).finally(() => { mentionFlight = null; });
  return mentionFlight;
}
async function collectMentionsOnce(_useAi: boolean) {
  const terms = groupWatchTerms(await db.watchTerms.toArray()).filter(t => t.enabled);
  const errors: string[] = [];
  const results: Awaited<ReturnType<typeof collectMentions>>["results"] = [];
  let accessBlocked: string | null = null;
  for (const batch of chunksOf(terms, 3)) {
    try {
      const response = await collectMentions({ data: { terms: batch.map(t => ({ id: t.id, term: t.term, type: t.type, anchors: t.anchors, negatives: t.negatives })) } });
      results.push(...response.results);
    } catch (error) {
      accessBlocked = accessBlockedMessage(error) ?? accessBlocked;
      for (const t of batch) results.push({ termId: t.id, term: t.term, items: [], checked: false,
        candidates: 0, excludedOwned: 0, rejected: 0, partial: true, providers: [], fetchedAt: new Date().toISOString(), cached: false,
        error: accessBlockedMessage(error) ?? (error instanceof Error ? error.message : "Coverage service unavailable") });
    }
  }
  const now = new Date().toISOString();
  const payload: Omit<StreamItem, "id" | "kind" | "status" | "discoveredAt">[] = [];
  for (const result of results) {
    const watch = terms.find(t => t.id === result.termId);
    for (const id of watch?.memberIds || [result.termId]) {
      await db.watchTerms.update(id, { lastCheckedAt: now,
        lastSuccessAt: result.checked ? result.fetchedAt : watch?.lastSuccessAt, lastError: result.error || undefined });
      markCloudRecordDirty("watchTerms", id);
    }
    if (result.error) errors.push(`${result.term}: ${result.error}`);
    for (const item of result.items) payload.push({ ...item, source: item.source || "Publisher unavailable",
      sourceId: result.termId, matchedTerm: result.term, publishedAt: item.publishedAt || result.fetchedAt,
      dateBasis: item.publishedAt ? "published" : "discovered", score: localScore({ ...item, publishedAt: item.publishedAt || result.fetchedAt, dateBasis: item.publishedAt ? "published" : "discovered" }),
      evidenceType: item.retrievalProviders?.length > 1 ? "multi-news"
        : item.retrievalProviders?.includes("Google News RSS") ? "google-news"
        : item.retrievalProviders?.includes("DataForSEO web search") ? "dataforseo"
        : undefined });
  }
  const cutoff = Date.now() - 30 * 86_400_000;
  const stories = (await db.streamItems.where("kind").equals("industry").toArray()).filter(i => i.status === "active" && i.evidenceType === "direct-feed" && i.dateBasis === "published" && Date.parse(i.publishedAt) >= cutoff);
  for (const term of terms) for (const story of stories) {
    if (isOwnedDomainCoverage(term, story)) continue;
    const identity = verifyMentionAgainstText(term, `${story.title} ${story.summary || ""}`, story.sourceUrl);
    if (!identity) continue;
    payload.push({ title: story.title, url: story.url, source: story.source, sourceUrl: story.sourceUrl,
      sourceId: term.id, matchedTerm: term.term, summary: story.summary, publishedAt: story.publishedAt,
      dateBasis: "published", score: localScore(story), verification: identity.verification,
      verificationReason: identity.reason, confidence: identity.confidence, matchedAnchors: identity.matchedAnchors, evidenceType: "tracked-feed" });
  }
  const added = await persistCollectedItems("mention", payload);
  await pruneIntelligenceHistory().catch(() => undefined);
  const checked = results.filter(r => r.checked).length;
  const matched = new Set(payload.map(i => `${i.sourceId}:${canonicalUrl(i.url)}`)).size;
  const failed = terms.length - checked;
  const outcome = coverageOutcome(terms.length, failed, matched);
  const partial = errors.length > 0 && checked > 0;
  if (!checked && accessBlocked) await writeCollectorHealth("mentions", "Mentions", "error", accessBlocked, accessBlocked);
  else await writeCollectorHealth("mentions", "Mentions", outcome === "not-configured" ? "not-configured" : outcome === "unavailable" ? "error" : partial || outcome === "partial" ? "stale" : "ok",
    `${checked}/${terms.length} watch terms checked; ${matched} matching results; ${added} newly stored. Identity matching is not fact-checking.`, errors.join(" · ") || undefined);
  queueCloudPush();
  return { added, errors, checked, failed, matched, total: terms.length, partial, outcome, details: results.map(r => ({ termId: r.termId, term: r.term, checked: r.checked, matches: r.items.length, candidates: r.candidates, excludedOwned: r.excludedOwned, error: r.error, cached: r.cached, providers: r.providers })) };
}

let audienceFlight: Promise<Awaited<ReturnType<typeof collectAudienceOnce>>> | null = null;
export function runAudienceCollector() {
  if (!audienceFlight) audienceFlight = collectAudienceOnce().finally(() => { audienceFlight = null; });
  return audienceFlight;
}
async function collectAudienceOnce() {
  const accounts = await db.audienceAccounts.toArray();
  const readings: Awaited<ReturnType<typeof collectAudience>>["readings"] = [];
  let accessBlocked: string | null = null;
  for (const batch of chunksOf(accounts, 3)) {
    try {
    const response = await collectAudience({ data: { accounts: batch.map(a => ({ id: a.id, platform: a.platform, url: a.url })) } });
    readings.push(...response.readings);
    } catch (error) {
      const blocked = accessBlockedMessage(error);
      accessBlocked = blocked ?? accessBlocked;
      for (const account of batch) readings.push({ accountId: account.id, followers: null, posts: null, status: "unavailable", method: "none", provider: "Audience service", confidence: "low", evidence: blocked ? `${blocked} Previous verified readings are retained.` : "Audience service did not respond. Previous verified readings are retained.", action: blocked ? "Open Mission Control through its Cloudflare Access URL, or unlock with the owner passcode, then refresh." : "Retry and inspect provider configuration.", errorCode: blocked ? "access-required" : "service-unavailable", approximate: false, identityVerified: false, capturedAt: new Date().toISOString(), sourceUrl: account.url, metricSemantics: "unavailable" });
    }
  }
  let succeeded = 0;
  for (const reading of readings) {
    const trusted = isTrustedAudienceReading(reading);
    const account = accounts.find(a => a.id === reading.accountId);
    if (trusted) {
      succeeded++;
      const prior = await db.audienceReadings.where("accountId").equals(reading.accountId).toArray();
      const recent = prior.filter(p => isTrustedAudienceReading(p) && p.provider === reading.provider && p.providerAccountId === reading.providerAccountId && p.metricSemantics === reading.metricSemantics && Date.parse(reading.capturedAt) >= Date.parse(p.capturedAt) && Date.parse(reading.capturedAt) - Date.parse(p.capturedAt) < 12 * 3_600_000).sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))[0];
      const record = { ...reading, id: recent?.id || genId() };
      await db.audienceReadings.put(record);
      markCloudRecordDirty("audienceReadings", record.id);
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
  else await writeCollectorHealth("audience", "Audience", !accounts.length ? "not-configured" : !succeeded ? "error" : unavailable ? "stale" : "ok",
    `${succeeded}/${readings.length} profiles returned a current verified metric.`, unavailable ? details.filter(r => !isTrustedAudienceReading(r)).map(r => `${r.label}: ${r.evidence}`).join(" · ") : undefined);
  queueCloudPush();
  return { updated: readings.length, succeeded, unavailable, details };
}

export async function runAllCollectors(useAi = false) {
  const [industry, mentions, audience] = await Promise.all([
    runIndustryCollector(useAi).catch(() => ({ added: 0, errors: ["Industry collector failed"], checked: 0, total: 0 })),
    runMentionCollector(useAi).catch(() => ({ added: 0, errors: ["Mention collector failed"], checked: 0, total: 0, failed: 0 })),
    runAudienceCollector().catch(() => ({ updated: 0, succeeded: 0, unavailable: 0, error: "Audience collector failed" })),
  ]);
  const checked = industry.checked + mentions.checked + audience.succeeded;
  const total = industry.total + mentions.total + audience.updated;
  const errors = [...industry.errors, ...mentions.errors, ...("error" in audience ? [audience.error] : []), ...(audience.unavailable ? [`${audience.unavailable} audience profiles unavailable`] : [])];
  const outcome = errors.length ? checked > 0 ? "partial" : "unavailable" : total ? "complete" : "not-configured";
  const attemptedAt = new Date().toISOString();
  try { localStorage.setItem(LAST_RUN_KEY, attemptedAt); } catch { /* Optional last-attempt display only. */ }
  return { industry, mentions, audience, errors, outcome, attemptedAt };
}

export function lastCollectorRun(): string | null {
  try {
    return localStorage.getItem(LAST_RUN_KEY);
  } catch {
    return null;
  }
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

function captureIdentityOf(watchIdentities: ReadonlyMap<string, string>, item: StreamItem) {
  return JSON.stringify([
    item.kind, canonicalUrl(item.url), item.kind === "mention"
      ? watchIdentities.get(item.sourceId || "") || item.sourceId || normalizeIntelText(item.matchedTerm || "")
      : "",
  ]);
}

export async function captureStreamItem(id: string, memberIds: string[] = [id]): Promise<"created" | "exists" | "trash"> {
  const saved = await db.streamItems.get(id);
  if (!saved) throw new Error("This story is no longer saved. Refresh the stream before capturing it.");
  const watches = saved.kind === "mention" ? await db.watchTerms.toArray() : [];
  const watchIdentities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
  const identityOf = (item: StreamItem) => captureIdentityOf(watchIdentities, item);
  const captureIdentity = identityOf(saved);
  const stableId = await stableBootstrapId("intel-capture-v2", captureIdentity);
  const result = await db.transaction("rw", db.streamItems, db.tasks, async () => {
    const item = await db.streamItems.get(id);
    if (!item) throw new Error("This story is no longer saved. Refresh the stream before capturing it.");
    const task = { ...buildIntelligenceCapture(attributedArticle(item)), id: stableId };
    // Legacy duplicates can have different archive states, so the visible group's
    // aliases alone cannot prove whether this article was already captured.
    // Match the full mention-rule identity to retain distinct branded follow-ups.
    // The identity includes the kind, so only rows of the same kind can match.
    const historicalAliases = (await db.streamItems.where("kind").equals(item.kind).toArray())
      .filter(row => identityOf(row) === captureIdentity).map(row => row.id);
    const aliases = [...new Set([id, ...memberIds, ...historicalAliases])];
    for (const captureId of [stableId, ...aliases.map(value => `intel-capture-${value}`)]) {
      const existing = await db.tasks.get(captureId);
      if (existing) return { taskId: captureId, outcome: existing.deletedAt ? "trash" as const : "exists" as const };
    }
    await db.tasks.add(task);
    return { taskId: task.id, outcome: "created" as const };
  });
  if (result.outcome === "created") {
    markCloudRecordDirty("tasks", result.taskId);
    queueCloudPush();
  }
  return result.outcome;
}
