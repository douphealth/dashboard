// Bounded, read-only top-up for the morning email. If the app was not opened
// since yesterday, the backed-up Trends stories are stale; reading a few saved
// feeds at send time keeps "Worth reading" current. Nothing is written back:
// the next collection in the app stores stories with their stable identities.

import { readSourceFeed, type RawItem } from "./controlCenter.server";
import { canonicalWebUrl } from "./intelligenceQuality";

type Rec = Record<string, unknown>;
type Reader = (url: string, feedUrl?: string) => Promise<{ feedUrl: string; items: RawItem[] }>;

export const TOP_UP_SOURCE_LIMIT = 6;
const ITEMS_PER_SOURCE = 40;

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function trendTopUpCandidates(
  feedSources: readonly Rec[],
  opts: { now: Date; read?: Reader; limit?: number } = { now: new Date() },
): Promise<Rec[]> {
  const read = opts.read ?? readSourceFeed;
  const seen = new Set<string>();
  // Only sources with a saved, already-verified feed URL: no discovery crawl here.
  const eligible = feedSources
    .filter(
      // Explicitly enabled only, the same rule the in-app collector uses.
      (source) => source && source.enabled === true && str(source.url) && str(source.feedUrl),
    )
    .filter((source) => {
      const key = canonicalWebUrl(str(source.feedUrl));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    // Stalest first: recently collected sources are already in the backup.
    .sort((a, b) => str(a.lastCheckedAt).localeCompare(str(b.lastCheckedAt)))
    .slice(0, opts.limit ?? TOP_UP_SOURCE_LIMIT);

  const discoveredAt = opts.now.toISOString();
  const settled = await Promise.allSettled(
    eligible.map(async (source) => {
      const { items } = await read(str(source.url), str(source.feedUrl));
      return (
        items
          .slice(0, ITEMS_PER_SOURCE)
          // Undated items cannot be shown as fresh news.
          .filter((item) => item.title && item.url && item.publishedAt)
          .map((item): Rec => ({
            kind: "industry",
            status: "active",
            title: item.title,
            url: item.url,
            source: item.source || str(source.name),
            sourceUrl: item.sourceUrl || str(source.url),
            summary: item.summary,
            publishedAt: item.publishedAt,
            dateBasis: "published",
            discoveredAt,
          }))
      );
    }),
  );
  return settled.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
}
