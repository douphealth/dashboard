/**
 * Fold what the email Worker collected while the app was closed into the morning email.
 * Pure: the same rules as the app (verified mentions only, own sites and muted publishers out,
 * identity-verified audience readings only) are applied later by the briefing model itself.
 * As in the app (applyCollected.ts), today's sources and rules decide: a trend source or watch
 * rule switched off or deleted since the Worker ran adds nothing.
 */
import type { FeedSource, WatchTerm } from "@/lib/db";
import { groupFeedSources } from "@/lib/intelligencePresentation";
import { canonicalWebUrl } from "@/lib/intelligenceQuality";
import type { BriefingSource } from "@/lib/morningBriefing/model";
import { groupWatchTerms } from "@/lib/watchTermIdentity";
import { siteHealthAlerts } from "./siteHealth";
import type { BingHostDigest, CollectedBundle } from "./results";

type Rec = Record<string, unknown>;
const HOUR_MS = 3_600_000;
/** Collected feeds older than this no longer stand in for reading feeds at send time. */
export const FRESH_FEEDS_MS = 12 * HOUR_MS;
/** Site and search findings older than this are not reported as current. */
const FRESH_CHECK_MS = 48 * HOUR_MS;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** Same profile URL, ignoring case and a trailing slash. */
export const sameProfileUrl = (a?: string, b?: string) =>
  !!a && !!b && a.trim().toLowerCase().replace(/\/+$/, "") === b.trim().toLowerCase().replace(/\/+$/, "");
const fresh = (at: string | undefined, now: Date, maxAgeMs: number) => {
  const t = Date.parse(at || "");
  return Number.isFinite(t) && now.getTime() - t <= maxAgeMs && t <= now.getTime() + 5 * 60_000;
};
const texts = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** Ids the Worker files stories under: enabled trend sources, grouped as the app groups them. */
function enabledFeedIds(source: Pick<BriefingSource, "feedSources">) {
  const rows = (source.feedSources ?? []).filter((row) => str(row.id) && typeof row.url === "string")
    .map((row) => ({ ...row, topics: texts(row.topics) }) as unknown as FeedSource);
  return new Set(groupFeedSources(rows).filter((group) => group.enabled === true).map((group) => group.id));
}

/** Ids the Worker files mentions under: enabled watch rules, grouped as on the Mentions page. */
function enabledWatchIds(source: Pick<BriefingSource, "watchTerms">) {
  const rows = (source.watchTerms ?? []).filter((row) => str(row.id) && typeof row.term === "string")
    .map((row) => ({ ...row, anchors: texts(row.anchors), negatives: texts(row.negatives) }) as unknown as WatchTerm);
  return new Set(groupWatchTerms(rows).filter((group) => group.enabled === true).map((group) => group.id));
}

/**
 * The saved data plus the Worker's mentions and audience readings. A mention already saved in the
 * app (in any state, under any of its URLs) is not added again, so an archived one stays archived,
 * and one found by a rule paused or deleted since is left out, as the app leaves it out.
 */
export function mergeCollectedIntoSource(source: BriefingSource, bundle: CollectedBundle | null | undefined): BriefingSource {
  if (!bundle) return source;
  const stored = new Set(source.streamItems.flatMap((n) => [str(n.url), ...(Array.isArray(n.alternateUrls) ? n.alternateUrls as string[] : [])])
    .map((url) => canonicalWebUrl(str(url))).filter(Boolean));
  const watches = bundle.mentions?.items.length ? enabledWatchIds(source) : new Set<string>();
  const mentions: Rec[] = [];
  for (const item of bundle.mentions?.items ?? []) {
    if (!watches.has(item.termId)) continue;
    const urls = [item.url, ...(item.alternateUrls ?? [])].map((url) => canonicalWebUrl(url)).filter(Boolean);
    if (!urls.length || urls.some((url) => stored.has(url))) continue;
    urls.forEach((url) => stored.add(url));
    mentions.push({
      kind: "mention", status: "active", read: false,
      title: item.title, url: item.url, source: item.source || "Publisher unavailable", sourceUrl: item.sourceUrl, summary: item.summary,
      // The Worker's first sighting is when the owner could first have known.
      publishedAt: item.publishedAt || item.firstSeenAt, dateBasis: item.publishedAt ? "published" : "discovered",
      discoveredAt: item.firstSeenAt, sourceId: item.termId, matchedTerm: item.term,
      verification: item.verification, confidence: item.confidence, articleProof: item.articleProof,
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
 * send-time top-up, from sources still enabled in `source`. Null when there is nothing fresh, so
 * the email reads feeds itself instead.
 */
export function collectedNews(bundle: CollectedBundle | null | undefined, now: Date, source: Pick<BriefingSource, "feedSources">): Rec[] | null {
  const feeds = bundle?.feeds;
  if (!feeds || !fresh(feeds.at, now, FRESH_FEEDS_MS)) return null;
  const enabled = enabledFeedIds(source);
  return feeds.items.filter((item) => enabled.has(item.sourceId)).map((item) => ({
    kind: "industry", status: "active", title: item.title, url: item.url, source: item.source || "", sourceUrl: item.sourceUrl,
    summary: item.summary, publishedAt: item.publishedAt, dateBasis: "published", discoveredAt: item.firstSeenAt,
  }));
}

/** Week-on-week drops worth a line in the email. Small sites are left out: noise, not news. */
export function bingDropAlerts(hosts: readonly BingHostDigest[], names: ReadonlyMap<string, string> = new Map()) {
  const out: { label: string; detail?: string; tone: "amber"; drop: number }[] = [];
  for (const d of hosts) {
    if (d.error) continue;
    const name = names.get(d.host) || d.host;
    if (d.previousClicks >= 20 && d.clicks <= d.previousClicks * 0.75) {
      const drop = Math.round((1 - d.clicks / d.previousClicks) * 100);
      out.push({ label: `Search: ${name} Bing clicks -${drop}% week on week`, detail: `${d.clicks} vs ${d.previousClicks} clicks (${d.range.start} to ${d.range.end})`, tone: "amber", drop });
    } else if (d.previousImpressions >= 500 && d.impressions <= d.previousImpressions * 0.75) {
      const drop = Math.round((1 - d.impressions / d.previousImpressions) * 100);
      out.push({ label: `Search: ${name} Bing impressions -${drop}% week on week`, detail: `${d.impressions} vs ${d.previousImpressions} impressions (${d.range.start} to ${d.range.end})`, tone: "amber", drop });
    }
  }
  return out.sort((a, b) => b.drop - a.drop).map(({ drop: _drop, ...line }) => line);
}

/** Red site-health lines first (confirmed failures only), then search drops. */
export function collectedAlerts(bundle: CollectedBundle | null | undefined, source: Pick<BriefingSource, "websites">, now: Date) {
  const lines: { label: string; detail?: string; tone: "red" | "amber" | "blue"; section?: string }[] = [];
  const health = bundle?.siteHealth;
  if (health) {
    const active = new Set(source.websites.filter((w) => w.status === "active").map((w) => str(w.id)));
    const sites = siteHealthAlerts(Object.values(health.sites)
      // A site paused or archived since, or a stale check, is not a current alert.
      .filter((site) => (!active.size || active.has(site.websiteId)) && fresh(site.checkedAt, now, FRESH_CHECK_MS)));
    // Every confirmed failure counts, but the email keeps room for the rest of the day.
    lines.push(...(sites.length > 3
      ? [...sites.slice(0, 2), { label: `${sites.length - 2} more confirmed site problems`, detail: sites.slice(2).map((l) => l.label).join(" · ").slice(0, 200), tone: "red" as const }]
      : sites).map((line) => ({ ...line, section: "websites" })));
  }
  const bing = bundle?.bing;
  if (bing && fresh(bing.at, now, FRESH_CHECK_MS)) {
    const names = new Map<string, string>();
    for (const w of source.websites) {
      try { names.set(new URL(str(w.url)).hostname.replace(/^www\./, "").toLowerCase(), str(w.name)); } catch { /* not a URL */ }
    }
    lines.push(...bingDropAlerts(Object.values(bing.hosts).filter((d) => fresh(d.checkedAt, now, FRESH_CHECK_MS)), names).slice(0, 2)
      .map((line) => ({ ...line, section: "seo" })));
  }
  return lines;
}
