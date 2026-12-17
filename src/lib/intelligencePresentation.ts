import type { FeedSource, StreamItem } from "./db";
import {
  attributedArticle,
  canonicalWebUrl,
  articleSignature,
  isGoogleNewsUrl,
  isSameArticleSignature,
  type ArticleSignature,
  normalizeIntelText,
} from "./intelligenceQuality";

export type FeedSourceGroup = FeedSource & { memberIds: string[]; duplicateCount: number };
export type StreamItemGroup = StreamItem & { memberIds: string[]; duplicateCount: number };

/** View-only grouping keeps legacy/cloud records intact and preserves pause choices. */
export function groupFeedSources(records: FeedSource[]): FeedSourceGroup[] {
  const groups = new Map<string, FeedSource[]>();
  for (const record of records) {
    const topicIdentity = [...new Set((record.topics || []).map(normalizeIntelText).filter(Boolean))].sort();
    const key = JSON.stringify([canonicalWebUrl(record.url), topicIdentity, record.enabled]);
    const members = groups.get(key) || [];
    members.push(record); groups.set(key, members);
  }
  return [...groups.values()].map(members => {
    const ordered = [...members].sort((a, b) => a.id.localeCompare(b.id));
    const latest = [...ordered].sort((a, b) => (b.lastCheckedAt || "").localeCompare(a.lastCheckedAt || ""))[0];
    const topics = new Map<string, string>();
    for (const row of ordered) for (const value of row.topics || []) {
      const key = normalizeIntelText(value);
      if (key && !topics.has(key)) topics.set(key, value.trim());
    }
    return {
      ...ordered[0],
      topics: [...topics.values()],
      feedUrl: latest.feedUrl || ordered.find(row => row.feedUrl)?.feedUrl,
      lastCheckedAt: latest.lastCheckedAt,
      lastError: latest.lastError,
      memberIds: ordered.map(row => row.id),
      duplicateCount: ordered.length - 1,
    };
  });
}

/** Collapse exact article identities only, retaining distinct statuses and watch rules. */
export function deduplicateStreamItems(
  records: StreamItem[],
  watchIdentities?: ReadonlyMap<string, string>,
): StreamItemGroup[] {
  const groups = new Map<string, StreamItem[]>();
  const scopes = new Map<string, string>();
  for (const record of records) {
    const identity = record.kind === "mention"
      ? watchIdentities?.get(record.sourceId || "") || record.sourceId || normalizeIntelText(record.matchedTerm || "")
      : "";
    const key = JSON.stringify([record.kind, canonicalWebUrl(record.url), identity, record.status]);
    const members = groups.get(key) || [];
    members.push(record); groups.set(key, members);
    scopes.set(key, JSON.stringify([record.kind, identity, record.status]));
  }
  // A Google News copy (opaque URL, " - Publisher" title) and the publisher URL of
  // the same mention are one article: same rule, status, publisher and headline.
  // Only groups sharing a scope and publisher host are compared, and each row's
  // comparison form is built once.
  const dated = (item: StreamItem) => ({ ...item, publishedAt: item.dateBasis === "published" ? item.publishedAt : undefined });
  const signatures = new Map<string, ArticleSignature[]>();
  const buckets = new Map<string, string[]>();
  for (const key of [...groups.keys()]) {
    const members = groups.get(key)!;
    if (members[0].kind !== "mention") continue;
    const own = members.map(member => articleSignature(dated(member)));
    const hosts = [...new Set(own.map(signature => signature.host).filter(Boolean))];
    const bucketKeys = hosts.map(host => `${scopes.get(key)}|${host}`);
    const target = bucketKeys
      .flatMap(bucket => buckets.get(bucket) || [])
      .find(candidate => signatures.get(candidate)!.some(a => own.some(b => isSameArticleSignature(a, b))));
    if (target) {
      groups.get(target)!.push(...members);
      signatures.get(target)!.push(...own);
      groups.delete(key);
    } else {
      signatures.set(key, own);
    }
    const owner = target || key;
    for (const bucket of bucketKeys) {
      const list = buckets.get(bucket) || [];
      if (!list.includes(owner)) list.push(owner);
      buckets.set(bucket, list);
    }
  }
  return [...groups.values()].map(members => {
    const evidence = (item: StreamItem) =>
      (item.articleProof?.outcome === "body" ? 16 : item.articleProof ? 8 : 0) +
      (item.evidenceType === "direct-feed" || item.evidenceType === "tracked-feed" ? 4 : 0) +
      (item.dateBasis === "published" ? 2 : 0) + (item.summary ? 1 : 0);
    const ordered = [...members].sort((a, b) => evidence(b) - evidence(a) || a.id.localeCompare(b.id));
    const lead = ordered[0];
    // Keep the best-evidenced record, but link to the publisher, not the aggregator.
    const direct = isGoogleNewsUrl(lead.url) ? ordered.find(row => !isGoogleNewsUrl(row.url)) : undefined;
    return {
      ...attributedArticle(direct ? { ...lead, url: direct.url, title: direct.title, summary: direct.summary || lead.summary } : lead),
      discoveredAt: ordered.map(row => row.discoveredAt).filter(Boolean).sort()[0] || ordered[0].discoveredAt,
      memberIds: ordered.map(row => row.id).sort(),
      duplicateCount: ordered.length - 1,
    };
  });
}
