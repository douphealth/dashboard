import { coverageOutcome, isOwnedDomainCoverage, mapLimited } from "./intelligenceRunQuality";
import { audienceReadingIdentity, duplicateAudienceReadingIds } from "./audienceMeasurements";
// Client-side orchestration for the Control Center collectors.
// Deterministic ranking always works; AI reranking is a bonus layer.

import { db, genId, type StreamItem, type StreamKind } from "@/lib/db";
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

export async function persistCollectedItems(
  kind: StreamKind,
  incoming: Omit<StreamItem, "id" | "kind" | "status" | "discoveredAt">[],
) {
  if (!incoming.length) return 0;
  const watches = kind === "mention" ? await db.watchTerms.toArray() : [];
  const identities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
  const mentionIdentity = (item: { sourceId?: string; matchedTerm?: string }) => identities.get(item.sourceId || "") || item.sourceId || item.matchedTerm || "";
  const keyOf = (item: { url: string; sourceId?: string; matchedTerm?: string }) => JSON.stringify([kind, canonicalUrl(item.url), kind === "mention" ? mentionIdentity(item) : ""]);
  // Finish cryptographic identities before opening a transaction; a native
  // promise inside IndexedDB could otherwise close its transaction early.
  const prepared = await Promise.all(incoming.filter(item => item.title && item.url).map(async raw => {
    const item = attributedArticle(raw), key = keyOf(item);
    return { item, key, id: await stableBootstrapId("stream-v2", key) };
  }));
  const fresh = await db.transaction("rw", db.streamItems, async () => {
    const existing = (await db.streamItems.toArray()).filter(item => item.kind === kind);
    const seen = new Set(existing.map(keyOf));
    const added: StreamItem[] = [];
    for (const { item, key, id } of prepared) {
      if (seen.has(key)) continue;
      seen.add(key);
      added.push({ ...item, id, kind, status: "active", discoveredAt: new Date().toISOString() });
    }
    if (added.length) await db.streamItems.bulkAdd(added);
    return added;
  });
  if (!fresh.length) return 0;
  fresh.forEach((f) => markCloudRecordDirty("streamItems", f.id));
  queueCloudPush();
  return fresh.length;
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
      markCloudRecordDirty("streamItems", r.id);
    }
    if (ranked.length) queueCloudPush();
  } catch {
    /* deterministic scores stay in place */
  }
}

let industryFlight: Promise<Awaited<ReturnType<typeof collectIndustryOnce>>> | null = null;
export function runIndustryCollector(useAi = false) {
  if (!industryFlight) industryFlight = collectIndustryOnce(useAi).finally(() => { industryFlight = null; });
  return industryFlight;
}
async function collectIndustryOnce(useAi: boolean) {
  const sources = groupFeedSources(await db.feedSources.toArray()).filter((s) => s.enabled);
  if (!sources.length) {
    await writeCollectorHealth("feeds", "Trends", "not-configured", "No enabled trend sources.");
    queueCloudPush();
    return { added: 0, errors: [] as string[], checked: 0, total: 0 };
  }
  const results: Awaited<ReturnType<typeof collectIndustry>>["results"] = [];
  for (const batch of chunksOf(sources, 4)) {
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
    results.push(...response.results);
    } catch { for (const source of batch) results.push({ sourceId: source.id, feedUrl: null, items: [], error: "Feed service unavailable. Other batches can still refresh." }); }
  }

  const allTopics = sources.flatMap((s) => s.topics ?? []);
  const errors: string[] = [];
  const payload: any[] = [];
  const now = new Date().toISOString();

  for (const r of results) {
    const src = sources.find((s) => s.id === r.sourceId);
    if (src) {
      for (const id of src.memberIds) {
        await db.feedSources.update(id, {
          lastCheckedAt: now,
          feedUrl: r.feedUrl ?? src.feedUrl,
          lastError: r.error ?? undefined,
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
  const checked = results.filter(r => !r.error && sources.some(s => s.id === r.sourceId)).length;
  await writeCollectorHealth(
    "feeds",
    "Trends",
    !checked ? "error" : errors.length ? "stale" : "ok",
    `${checked}/${sources.length} enabled feeds returned readable data; ${added} new stories.`,
    errors.length ? errors.slice(0, 3).join(" · ") : undefined,
  );
  queueCloudPush();
  return { added, errors, checked, total: sources.length };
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
  for (const batch of chunksOf(terms, 3)) {
    try {
      const response = await collectMentions({ data: { terms: batch.map(t => ({ id: t.id, term: t.term, type: t.type, anchors: t.anchors, negatives: t.negatives })) } });
      results.push(...response.results);
    } catch (error) {
      for (const t of batch) results.push({ termId: t.id, term: t.term, items: [], checked: false,
        candidates: 0, excludedOwned: 0, rejected: 0, partial: true, providers: [], fetchedAt: new Date().toISOString(), cached: false,
        error: error instanceof Error ? error.message : "Coverage service unavailable" });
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
  const checked = results.filter(r => r.checked).length;
  const matched = new Set(payload.map(i => `${i.sourceId}:${canonicalUrl(i.url)}`)).size;
  const failed = terms.length - checked;
  const outcome = coverageOutcome(terms.length, failed, matched);
  const partial = errors.length > 0 && checked > 0;
  await writeCollectorHealth("mentions", "Mentions", outcome === "not-configured" ? "not-configured" : outcome === "unavailable" ? "error" : partial || outcome === "partial" ? "stale" : "ok",
    `${checked}/${terms.length} watch terms checked; ${matched} matching results; ${added} newly stored. Identity matching is not fact-checking.`, errors.join(" · ") || undefined);
  queueCloudPush();
  return { added, errors, checked, failed, matched, total: terms.length, partial, outcome, details: results.map(r => ({ termId: r.termId, term: r.term, checked: r.checked, matches: r.items.length, candidates: r.candidates, excludedOwned: r.excludedOwned, error: r.error, cached: r.cached, providers: r.providers })) };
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

async function collectAudienceOnce(ids?: string[]) {
  await removeLegacyAudienceDuplicates();
  const wanted = ids ? new Set(ids) : null;
  const accounts = (await db.audienceAccounts.toArray()).filter(a => !wanted || wanted.has(a.id));
  const batches = await mapLimited(chunksOf(accounts, AUDIENCE_BATCH_SIZE), AUDIENCE_PARALLEL_CALLS, async batch => {
    try {
      return (await collectAudience({ data: { accounts: batch.map(a => ({ id: a.id, platform: a.platform, url: a.url })) } })).readings;
    } catch {
      return batch.map(account => ({ accountId: account.id, followers: null, posts: null, status: "unavailable" as const, method: "none" as const, provider: "Audience service", confidence: "low" as const, evidence: "Audience service did not respond. Previous verified readings are retained.", action: "Retry and inspect provider configuration.", errorCode: "service-unavailable", approximate: false, identityVerified: false, capturedAt: new Date().toISOString(), sourceUrl: account.url, metricSemantics: "unavailable" as const }));
    }
  });
  const readings: Awaited<ReturnType<typeof collectAudience>>["readings"] = batches.flat();
  let succeeded = 0;
  for (const reading of readings) {
    const trusted = isTrustedAudienceReading(reading);
    const account = accounts.find(a => a.id === reading.accountId);
    if (trusted) {
      succeeded++;
      // One reading per profile identity per UTC day. Every device derives the same id, so
      // cloud sync converges. The id depends on capturedAt's UTC day, so the last refresh of
      // the day wins that day's row; this is intended. Earlier days are never overwritten.
      const day = reading.capturedAt.slice(0, 10);
      const identity = JSON.stringify(audienceReadingIdentity(reading));
      const id = await stableBootstrapId("audience-reading-v1", JSON.stringify([...audienceReadingIdentity(reading), day]));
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
  const unavailable = readings.length - succeeded;
  const details = readings.map(r => ({ ...r, label: accounts.find(a => a.id === r.accountId)?.handle || r.accountId }));
  await writeCollectorHealth("audience", "Audience", !accounts.length ? "not-configured" : !succeeded ? "error" : unavailable ? "stale" : "ok",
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

export async function captureStreamItem(id: string, memberIds: string[] = [id]): Promise<"created" | "exists" | "trash"> {
  const saved = await db.streamItems.get(id);
  if (!saved) throw new Error("This story is no longer saved. Refresh the stream before capturing it.");
  const watches = saved.kind === "mention" ? await db.watchTerms.toArray() : [];
  const watchIdentities = new Map(watches.map(watch => [watch.id, watchIdentityKey(watch)]));
  const identityOf = (item: StreamItem) => JSON.stringify([
    item.kind, canonicalUrl(item.url), item.kind === "mention"
      ? watchIdentities.get(item.sourceId || "") || item.sourceId || normalizeIntelText(item.matchedTerm || "")
      : "",
  ]);
  const captureIdentity = identityOf(saved);
  const stableId = await stableBootstrapId("intel-capture-v2", captureIdentity);
  const result = await db.transaction("rw", db.streamItems, db.tasks, async () => {
    const item = await db.streamItems.get(id);
    if (!item) throw new Error("This story is no longer saved. Refresh the stream before capturing it.");
    const task = { ...buildIntelligenceCapture(attributedArticle(item)), id: stableId };
    // Legacy duplicates can have different archive states, so the visible group's
    // aliases alone cannot prove whether this article was already captured.
    // Match the full mention-rule identity to retain distinct branded follow-ups.
    const historicalAliases = (await db.streamItems.toArray())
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
