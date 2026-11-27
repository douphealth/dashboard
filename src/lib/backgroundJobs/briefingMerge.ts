/**
 * Fold what the email Worker collected while the app was closed into the morning email.
 * Pure: the same rules as the app (verified mentions only, own sites and muted publishers out,
 * identity-verified audience readings only) are applied later by the briefing model itself.
 */
import { canonicalWebUrl } from "@/lib/intelligenceQuality";
import type { BriefingSource } from "@/lib/morningBriefing/model";
import type { CollectedBundle } from "./results";

type Rec = Record<string, unknown>;
const HOUR_MS = 3_600_000;
/** Collected feeds older than this no longer stand in for reading feeds at send time. */
export const FRESH_FEEDS_MS = 12 * HOUR_MS;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** Same profile URL, ignoring case and a trailing slash. */
export const sameProfileUrl = (a?: string, b?: string) =>
  !!a && !!b && a.trim().toLowerCase().replace(/\/+$/, "") === b.trim().toLowerCase().replace(/\/+$/, "");
const fresh = (at: string | undefined, now: Date, maxAgeMs: number) => {
  const t = Date.parse(at || "");
  return Number.isFinite(t) && now.getTime() - t <= maxAgeMs && t <= now.getTime() + 5 * 60_000;
};

/**
 * The saved data plus the Worker's mentions and audience readings. A mention already saved in the
 * app (in any state, under any of its URLs) is not added again, so an archived one stays archived.
 */
export function mergeCollectedIntoSource(source: BriefingSource, bundle: CollectedBundle | null | undefined): BriefingSource {
  if (!bundle) return source;
  const stored = new Set(source.streamItems.flatMap((n) => [str(n.url), ...(Array.isArray(n.alternateUrls) ? n.alternateUrls as string[] : [])])
    .map((url) => canonicalWebUrl(str(url))).filter(Boolean));
  const mentions: Rec[] = [];
  for (const item of bundle.mentions?.items ?? []) {
    const urls = [item.url, ...(item.alternateUrls ?? [])].map((url) => canonicalWebUrl(url)).filter(Boolean);
    if (!urls.length || urls.some((url) => stored.has(url))) continue;
    urls.forEach((url) => stored.add(url));
    mentions.push({
      kind: "mention", status: "active", read: false,
      title: item.title, url: item.url, source: item.source || "Publisher unavailable", sourceUrl: item.sourceUrl, summary: item.summary,
      // The Worker's first sighting is when the owner could first have known.
      publishedAt: item.publishedAt || item.firstSeenAt, dateBasis: item.publishedAt ? "published" : "discovered",
      discoveredAt: item.firstSeenAt, sourceId: item.termId, matchedTerm: item.term,
      verification: item.verification, confidence: item.confidence,
    });
  }
  const readingIds = new Set((source.audienceReadings ?? []).map((r) => JSON.stringify([str(r.accountId), str(r.capturedAt)])));
  const profileUrls = new Map((source.audienceAccounts ?? []).map((a) => [str(a.id), str(a.url)]));
  const readings = (bundle.audience?.readings ?? [])
    // A reading taken from a URL the profile no longer has is another account's number.
    .filter((r) => sameProfileUrl(r.sourceUrl, profileUrls.get(r.accountId)) && !readingIds.has(JSON.stringify([r.accountId, r.capturedAt]))) as unknown as Rec[];
  return {
    ...source,
    streamItems: mentions.length ? [...source.streamItems, ...mentions] : source.streamItems,
    audienceReadings: readings.length ? [...(source.audienceReadings ?? []), ...readings] : source.audienceReadings,
  };
}

/**
 * Stories the Worker read from the owner's feeds in the last 12 hours, in the shape of the
 * send-time top-up. Null when there is nothing fresh, so the email reads feeds itself instead.
 */
export function collectedNews(bundle: CollectedBundle | null | undefined, now: Date): Rec[] | null {
  const feeds = bundle?.feeds;
  if (!feeds || !fresh(feeds.at, now, FRESH_FEEDS_MS)) return null;
  return feeds.items.map((item) => ({
    kind: "industry", status: "active", title: item.title, url: item.url, source: item.source || "", sourceUrl: item.sourceUrl,
    summary: item.summary, publishedAt: item.publishedAt, dateBasis: "published", discoveredAt: item.firstSeenAt,
  }));
}
