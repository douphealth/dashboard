import { canonicalWebUrl, PUBLISHER_SUFFIX, publisherHost } from "./intelligenceQuality";

export type SearchStory = {
  title: string; url: string; summary?: string; publishedAt?: string;
  source?: string; sourceUrl?: string; corroborationCount?: number;
  evidenceLevel?: "high" | "medium" | "limited"; evidenceReason?: string;
  relevanceScore?: number;
  retrievalProvider?: "dataforseo" | "google-news" | "bing-news";
  retrievalProviders?: Array<"dataforseo" | "google-news" | "bing-news">;
};
const strength = (story: SearchStory) => story.evidenceLevel === "high" ? 2 : story.evidenceLevel === "medium" ? 1 : 0;

/** Normalised headline + publisher + day; null when too short to be a safe identity. */
export function titleKey(story: SearchStory): string | null {
  const title = story.title
    .toLowerCase()
    .replace(PUBLISHER_SUFFIX, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (title.length < 25) return null;
  const day = story.publishedAt ? story.publishedAt.slice(0, 10) : "";
  // Providers label one publisher differently ("Example Daily" vs its host).
  const source = (story.sourceUrl ? publisherHost({ sourceUrl: story.sourceUrl }) : "") || (story.source || "").toLowerCase().trim();
  return title + "|" + source + "|" + day;
}

/** Article identity, provenance and topic relevance are independent signals. */
export function mergeResearchStories(stories: SearchStory[]): SearchStory[] {
  const merged = new Map<string, SearchStory>();
  const titleIndex = new Map<string, string>();
  for (const story of stories) {
    // Invalid or future publish dates are not credible evidence; undated items are kept.
    if (story.publishedAt) {
      const published = Date.parse(story.publishedAt);
      if (!Number.isFinite(published) || published > Date.now() + 300_000) continue;
    }
    const urlKey = canonicalWebUrl(story.url);
    // Syndicated copies of one story (same headline, same publisher, same day) merge too.
    const tKey = titleKey(story);
    const key = merged.has(urlKey) ? urlKey : (tKey && titleIndex.get(tKey)) || urlKey;
    if (tKey && !titleIndex.has(tKey)) titleIndex.set(tKey, key);
    const existing = merged.get(key);
    if (!existing) { merged.set(key, { ...story }); continue; }
    const stronger = strength(story) > strength(existing) ? story : existing;
    const other = stronger === story ? existing : story;
    merged.set(key, {
      ...other, ...stronger,
      summary: stronger.summary || other.summary,
      publishedAt: stronger.publishedAt || other.publishedAt,
      source: stronger.source || other.source,
      sourceUrl: stronger.sourceUrl || other.sourceUrl,
      relevanceScore: Math.max(existing.relevanceScore || 0, story.relevanceScore || 0),
      corroborationCount: Math.max(existing.corroborationCount || 0, story.corroborationCount || 0),
      retrievalProviders: [...new Set([...existing.retrievalProviders || [], ...story.retrievalProviders || [], ...existing.retrievalProvider ? [existing.retrievalProvider] : [], ...story.retrievalProvider ? [story.retrievalProvider] : []])],
    });
  }
  return [...merged.values()].sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0) || strength(b) - strength(a) || (b.publishedAt || "").localeCompare(a.publishedAt || ""));
}

export function matchesResearchEvidence(story: SearchStory, filter: "all" | "medium" | "high"): boolean {
  return filter === "all" || strength(story) >= (filter === "high" ? 2 : 1);
}

export function isRecentPublication(value: string | undefined, days: number, now = Date.now()): boolean {
  const time = Date.parse(value || "");
  return Number.isFinite(time) && time >= now - days * 86_400_000 && time <= now + 300_000;
}