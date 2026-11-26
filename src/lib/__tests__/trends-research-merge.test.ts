import { describe, expect, it } from "vitest";
import { parseFeed } from "../controlCenter.server";
import { mergeNewsCoverage, type NewsCoverageItem } from "../newsProviders.server";
import { mergeResearchStories } from "../researchStories";
import { rankResearchCoverage } from "../researchRanking";

const googleItem = `<rss><channel><item>
  <title>Google March core update finishes rolling out - Search Engine Land</title>
  <link>https://news.google.com/rss/articles/CBMiABC?oc=5</link>
  <pubDate>Mon, 16 Nov 2026 08:00:00 GMT</pubDate>
  <source url="https://searchengineland.com">Search Engine Land</source>
</item></channel></rss>`;
const bingItem = `<rss xmlns:News="https://www.bing.com/news/search?q=x&amp;format=rss"><channel><item>
  <title>Google March core update finishes rolling out</title>
  <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fsearchengineland.com%2fgoogle-march-core-update-finishes-123&amp;c=1</link>
  <pubDate>Mon, 16 Nov 2026 08:05:00 GMT</pubDate>
  <News:Source>Search Engine Land</News:Source>
</item></channel></rss>`;

describe("research de-duplicates one article seen by two providers (TR-5)", () => {
  it("reads the publisher from Bing's <News:Source>", () => {
    expect(parseFeed(bingItem)[0]?.source).toBe("Search Engine Land");
  });

  it("merges the Google News and Bing copies into one result that links to the publisher", () => {
    const coverage = mergeNewsCoverage([
      { provider: "google-news", items: parseFeed(googleItem) },
      { provider: "bing-news", items: parseFeed(bingItem) },
    ]);
    expect(coverage).toHaveLength(1);
    expect(coverage[0].retrievalProviders.sort()).toEqual(["bing-news", "google-news"]);
    expect(new URL(coverage[0].url).hostname).toBe("searchengineland.com");
  });

  it("merges research stories by publisher host, preferring the direct publisher URL", () => {
    const merged = mergeResearchStories([
      {
        title: "Google March core update finishes rolling out - Search Engine Land",
        url: "https://news.google.com/rss/articles/CBMiABC",
        source: "Search Engine Land",
        sourceUrl: "https://searchengineland.com",
        publishedAt: "2026-11-16T08:00:00.000Z",
        evidenceLevel: "medium",
      },
      {
        title: "Google March core update finishes rolling out",
        url: "https://searchengineland.com/google-march-core-update-finishes-123",
        source: "searchengineland.com",
        sourceUrl: "https://searchengineland.com/",
        publishedAt: "2026-11-16T08:05:00.000Z",
        evidenceLevel: "medium",
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].url).toBe(
      "https://searchengineland.com/google-march-core-update-finishes-123",
    );
  });
});

describe("research ranks before truncating (TR-6)", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const item = (
    provider: "google-news" | "bing-news",
    i: number,
    title: string,
  ): NewsCoverageItem => ({
    title,
    url: `https://${provider}-${i}.example/story-${i}`,
    sourceUrl: `https://${provider}-${i}.example/`,
    source: `${provider} ${i}`,
    publishedAt: new Date(now - 3_600_000).toISOString(),
    retrievalProvider: provider,
    retrievalProviders: [provider],
  });

  it("keeps highly relevant Bing results when Google already returned 100 items", () => {
    const google = Array.from({ length: 100 }, (_, i) =>
      item("google-news", i, `Weekly roundup number ${i} mentions plant care briefly`),
    );
    const bing = Array.from({ length: 15 }, (_, i) =>
      item("bing-news", i, `Houseplant fungus gnats: how to get rid of them, method ${i}`),
    );
    const ranked = rankResearchCoverage("houseplant fungus gnats", [...google, ...bing], 7, now);
    expect(ranked.filter((r) => r.retrievalProvider === "bing-news")).toHaveLength(15);
    expect(ranked[0].retrievalProvider).toBe("bing-news");
    expect(ranked.length).toBeLessThanOrEqual(90);
  });
});
