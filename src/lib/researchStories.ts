import { attributedArticle, canonicalWebUrl, PUBLISHER_SUFFIX, publisherHost } from "./intelligenceQuality";

export type SearchStory = {
  title: string; url: string; summary?: string; publishedAt?: string;
  source?: string; sourceUrl?: string; corroborationCount?: number;
  evidenceLevel?: "high" | "medium" | "limited"; evidenceReason?: string;
  relevanceScore?: number;
  retrievalProvider?: "dataforseo" | "google-news" | "bing-news";
  retrievalProviders?: Array<"dataforseo" | "google-news" | "bing-news">;
};
const strength = (story: SearchStory) => story.evidenceLevel === "high" ? 2 : story.evidenceLevel === "medium" ? 1 : 0;

/**
 * Normalised headline + publisher identities; empty when the headline is too
 * short to be safe. Both the publisher host and the publisher name are used:
 * Google News and Bing spell the name differently for one article, while the
 * host agrees; an unresolved redirect has no host but keeps the name. The day
 * is not part of the key (providers can date one article either side of UTC
 * midnight); use `samePublicationWindow` before merging on a key match.
 */
export function titleKeys(story: SearchStory): string[] {
  const title = story.title
    .toLowerCase()
    .replace(PUBLISHER_SUFFIX, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (title.length < 25) return [];
  const host = publisherHost(story);
  const name = (story.source || "").toLowerCase().trim();
  return [...new Set([host && `host:${host}`, name && `name:${name}`].filter(Boolean))].map((publisher) => title + "|" + publisher);
}

/** Normalised headline + publisher; null when too short to be a safe identity. */
export function titleKey(story: SearchStory): string | null {
  return titleKeys(story)[0] ?? null;
}

/** Same rule as Mentions' article matching: dates within 36 hours, or either date unknown. */
const SAME_ARTICLE_WINDOW_MS = 36 * 3_600_000;
export function samePublicationWindow(left?: string, right?: string): boolean {
  const a = Date.parse(left || "");
  const b = Date.parse(right || "");
  return !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) <= SAME_ARTICLE_WINDOW_MS;
}

export function isSearchRedirect(url: string): boolean {
  try { return new URL(url).hostname.toLowerCase() === "news.google.com"; } catch { return false; }
}

/** Article identity, provenance and topic relevance are independent signals. */
export function mergeResearchStories(stories: SearchStory[]): SearchStory[] {
  const merged = new Map<string, SearchStory>();
  // Every story seen under a headline key, so a copy whose date rules out the
  // first candidate can still merge with a later one.
  const titleIndex = new Map<string, string[]>();
  for (const story of stories) {
    // Invalid or future publish dates are not credible evidence; undated items are kept.
    if (story.publishedAt) {
      const published = Date.parse(story.publishedAt);
      if (!Number.isFinite(published) || published > Date.now() + 300_000) continue;
    }
    const urlKey = canonicalWebUrl(story.url);
    // Syndicated copies of one story (same headline and publisher, published
    // within 36 hours) merge too.
    const tKeys = titleKeys(story);
    const titleMatch = tKeys
      .flatMap((value) => titleIndex.get(value) ?? [])
      .find((value) => merged.has(value) && samePublicationWindow(merged.get(value)!.publishedAt, story.publishedAt));
    const key = merged.has(urlKey) ? urlKey : titleMatch || urlKey;
    for (const value of tKeys) {
      const list = titleIndex.get(value) ?? [];
      if (!list.includes(key)) list.push(key);
      titleIndex.set(value, list);
    }
    const existing = merged.get(key);
    if (!existing) { merged.set(key, { ...story }); continue; }
    const stronger = strength(story) > strength(existing) ? story : existing;
    const other = stronger === story ? existing : story;
    // Link to the publisher rather than an opaque news.google.com redirect.
    const direct = [stronger, other].find((candidate) => !isSearchRedirect(candidate.url))?.url ?? stronger.url;
    merged.set(key, {
      ...other, ...stronger,
      url: direct,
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
export type ResearchKept = "saved" | "captured";

/** The key Save to Monitor stores a result under (publisher URL, canonical). */
export function researchStoryKey(url: string): string {
  return canonicalWebUrl(attributedArticle({ url }).url);
}

/** Keys of the stories currently in Monitor; a row without a status counts as active. */
export function monitoredStoryKeys(rows: ReadonlyArray<{ url: string; status?: string }>): Set<string> {
  return new Set(
    rows.filter((row) => (row.status || "active") === "active").map((row) => researchStoryKey(row.url)),
  );
}

/**
 * What the owner already did with a Research result. A result whose story is in
 * Monitor is "saved" on every visit and device (an archived story can be saved
 * again, which brings it back); a capture made in this browser session is
 * remembered with the search.
 */
export function researchKeptState(
  story: { url: string },
  captured: ReadonlySet<string>,
  monitored: ReadonlySet<string>,
): ResearchKept | undefined {
  if (captured.has(story.url)) return "captured";
  return monitored.has(researchStoryKey(story.url)) ? "saved" : undefined;
}
