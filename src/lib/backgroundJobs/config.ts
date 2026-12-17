/**
 * The email Worker's collection settings, derived from the owner's synced records when the
 * browser refreshes the email snapshot. Pure and Worker-safe (no database, no sync).
 *
 * Only what collection needs is copied: source and site names and URLs, watch-rule settings and
 * profile URLs. Website passwords, hosting logins, notes and credentials never enter it.
 */
import type { AudienceAccount, FeedSource, StreamItem, WatchTerm, Website } from "@/lib/db";
import { groupFeedSources } from "@/lib/intelligencePresentation";
import { bareHost } from "@/lib/intelligenceRunQuality";
import { groupWatchTerms } from "@/lib/watchTermIdentity";
import { nicheStarterSources } from "@/lib/trendSources";
import type { CollectConfig } from "./results";

type BackupRecords = Record<string, { data: Record<string, unknown> | null; deleted: boolean } | undefined>;

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const strings = (value: unknown, max: number) =>
  (Array.isArray(value) ? value : []).filter((v): v is string => typeof v === "string" && !!v.trim()).slice(0, max);
const webUrl = (value: unknown) => (/^https?:\/\//i.test(str(value)) ? str(value) : "");

function rowsOf<T>(records: BackupRecords, table: string): T[] {
  const prefix = `${table}::`;
  const rows: T[] = [];
  for (const [key, record] of Object.entries(records)) {
    if (!key.startsWith(prefix) || !record || record.deleted || !record.data || typeof record.data !== "object") continue;
    rows.push(record.data as T);
  }
  return rows;
}

export function buildCollectConfig(records: BackupRecords, now: Date): CollectConfig {
  const feedRows = rowsOf<FeedSource>(records, "feedSources").filter((row) => str(row.id) && webUrl(row.url));
  const feeds = groupFeedSources(feedRows.map((row) => ({ ...row, topics: strings(row.topics, 20) })))
    // Explicitly enabled only, as in the app. No saved feed URL means discovery, which stays in the app.
    .filter((group) => group.enabled === true && webUrl(group.feedUrl))
    .slice(0, 200)
    .map((group) => ({
      id: group.id, name: str(group.name).slice(0, 200), url: webUrl(group.url), feedUrl: webUrl(group.feedUrl),
      topics: strings(group.topics, 20), memberIds: group.memberIds, lastCheckedAt: str(group.lastCheckedAt) || undefined,
    }));

  const websites = rowsOf<Website>(records, "websites").filter((row) => str(row.id));
  const watchRows = rowsOf<WatchTerm>(records, "watchTerms")
    .filter((row) => str(row.id) && str(row.term) && ["name", "brand", "handle", "domain"].includes(row.type));
  const watches = groupWatchTerms(watchRows)
    .filter((group) => group.enabled === true)
    // A personal name without an identity anchor is refused by the collector anyway.
    .filter((group) => group.type !== "name" || strings(group.anchors, 24).length > 0)
    .slice(0, 200)
    .map((group) => ({
      target: group.type === "domain" ? bareHost(str(group.term)) : bareHost(websites.find(s => s.id === group.websiteId)?.url),
      id: group.id, term: str(group.term).slice(0, 180), type: group.type,
      anchors: strings(group.anchors, 24), negatives: strings(group.negatives, 24), aliases: strings(group.aliases, 4),
      mutedHosts: [...new Set(group.records.flatMap((row) => strings(row.mutedHosts, 50)))].slice(0, 50),
      memberIds: group.memberIds,
      lastCheckedAt: str(group.lastCheckedAt) || undefined,
      lastPaidAt: group.records.map((row) => str(row.lastPaidAt)).filter(Boolean).sort().at(-1),
    }));

  const audience = rowsOf<AudienceAccount>(records, "audienceAccounts")
    .filter((row) => str(row.id) && str(row.platform) && webUrl(row.url))
    .slice(0, 200)
    .map((row) => ({ id: row.id, platform: str(row.platform), url: webUrl(row.url), lastCheckedAt: str(row.lastCheckedAt) || undefined }));

  const sites = websites
    .filter((row) => row.status === "active" && webUrl(row.url))
    .slice(0, 100)
    .map((row) => ({ id: row.id, name: str(row.name).slice(0, 120), url: webUrl(row.url),
      topic: nicheStarterSources([{ id: row.id, name: str(row.name), niche: str(row.niche), category: str(row.category) }], now.toISOString())[0]?.topics?.[0]?.slice(0, 100),
    }));
  const ownedHosts = [...new Set(websites.map((row) => bareHost(str(row.url))).filter(Boolean))].slice(0, 100);

  const rules = new Map(watches.flatMap(w => w.memberIds.map(id=>[id,w.id] as const)));
  const pending = rowsOf<StreamItem>(records, "streamItems")
    .filter(row => row.kind==="mention" && row.status==="active" && !row.articleProof && rules.has(row.sourceId || "") &&
      ["tracked-feed","bing-web","google-news","multi-provider","dataforseo"].includes(str(row.evidenceType)) &&
      webUrl(row.url) && Date.parse(row.discoveredAt)>+now-30*86_400_000)
    .sort((a,b)=>b.discoveredAt.localeCompare(a.discoveredAt)).slice(0,200)
    .map(row=>({termId:rules.get(row.sourceId!)!,url:webUrl(row.url),title:str(row.title).slice(0,300),
      firstSeenAt:row.discoveredAt,provider:str(row.evidenceType)}));
  return { version: 1, at: now.toISOString(), feeds, watches, audience, sites, ownedHosts, pending };
}
