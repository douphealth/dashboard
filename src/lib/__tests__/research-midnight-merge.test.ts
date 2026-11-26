import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeNewsCoverage } from "../newsProviders.server";
import { mergeResearchStories, type SearchStory } from "../researchStories";

// TRMN-10: Google News and Bing News can date one article on either side of
// UTC midnight; Research must still show it once.

const TITLE = "Google confirms November 2026 core update is rolling out";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-26T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("Research merges one article across UTC midnight", () => {
  it("merges the Google News and Bing News copies dated 40 minutes apart", () => {
    const merged = mergeNewsCoverage([
      {
        provider: "google-news",
        items: [
          {
            title: `${TITLE} - Search Engine Land`,
            url: "https://news.google.com/rss/articles/CBMi2",
            source: "Search Engine Land",
            sourceUrl: "https://searchengineland.com",
            publishedAt: "2026-11-25T23:40:00.000Z",
          },
        ],
      },
      {
        provider: "bing-news",
        items: [
          {
            title: TITLE,
            url: "https://searchengineland.com/google-november-2026-core-update-123456",
            source: "Search Engine Land",
            publishedAt: "2026-11-26T00:20:00.000Z",
          },
        ],
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].url).toBe("https://searchengineland.com/google-november-2026-core-update-123456");
    expect(merged[0].retrievalProviders.sort()).toEqual(["bing-news", "google-news"]);
    expect(mergeResearchStories(merged as SearchStory[])).toHaveLength(1);
  });

  it("merges research stories dated either side of midnight", () => {
    const merged = mergeResearchStories([
      {
        title: `${TITLE} - Search Engine Land`,
        url: "https://news.google.com/rss/articles/CBMi2",
        source: "Search Engine Land",
        sourceUrl: "https://searchengineland.com",
        publishedAt: "2026-11-25T23:40:00.000Z",
        evidenceLevel: "medium",
      },
      {
        title: TITLE,
        url: "https://searchengineland.com/google-november-2026-core-update-123456",
        source: "Search Engine Land",
        sourceUrl: "https://searchengineland.com/",
        publishedAt: "2026-11-26T00:20:00.000Z",
        evidenceLevel: "medium",
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].url).toBe("https://searchengineland.com/google-november-2026-core-update-123456");
  });

  it("keeps a recurring headline from one publisher days apart as separate stories", () => {
    const weekly = (day: string, path: string): SearchStory => ({
      title: "Weekly SEO roundup: what changed in Google Search",
      url: `https://seroundtable.com/${path}`,
      source: "Search Engine Roundtable",
      sourceUrl: "https://seroundtable.com",
      publishedAt: `${day}T09:00:00.000Z`,
    });
    const merged = mergeResearchStories([
      weekly("2026-11-13", "roundup-1"),
      weekly("2026-11-20", "roundup-2"),
      // A second copy of the later roundup still merges with it, not with the first.
      { ...weekly("2026-11-20", "roundup-2-amp"), publishedAt: "2026-11-20T10:00:00.000Z" },
    ]);
    expect(merged.map((story) => story.url).sort()).toEqual([
      "https://seroundtable.com/roundup-1",
      "https://seroundtable.com/roundup-2",
    ]);
    const coverage = mergeNewsCoverage([
      {
        provider: "google-news",
        items: [weekly("2026-11-13", "roundup-1"), weekly("2026-11-20", "roundup-2")],
      },
      {
        provider: "bing-news",
        items: [{ ...weekly("2026-11-20", "roundup-2-amp"), publishedAt: "2026-11-20T10:00:00.000Z" }],
      },
    ]);
    expect(coverage).toHaveLength(2);
    expect(coverage.find((item) => item.url.endsWith("roundup-2"))?.retrievalProviders.sort()).toEqual([
      "bing-news",
      "google-news",
    ]);
  });
});
