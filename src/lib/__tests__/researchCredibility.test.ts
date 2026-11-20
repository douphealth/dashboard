import { describe, expect, it } from "vitest";
import { mergeResearchStories } from "@/lib/researchStories";
import { growth } from "@/lib/socialPerformance";

describe("research credibility", () => {
  it("drops stories dated in the future", () => {
    const out = mergeResearchStories([
      { title: "Real story about search ranking changes", url: "https://a.com/1", publishedAt: "2026-01-02T00:00:00Z" },
      { title: "Impossible story from the future of search", url: "https://a.com/2", publishedAt: "2999-01-01T00:00:00Z" },
    ]);
    expect(out.map((s) => s.url)).toEqual(["https://a.com/1"]);
  });
  it("merges the same headline from the same publisher on the same day and keeps both providers", () => {
    const out = mergeResearchStories([
      { title: "Google rolls out new core update this week - Search Engine Land", url: "https://sel.com/a?utm=1", source: "Search Engine Land", publishedAt: "2026-11-01T09:00:00Z", retrievalProvider: "google-news" },
      { title: "Google rolls out new core update this week", url: "https://news.example/redirect/abc", source: "Search Engine Land", publishedAt: "2026-11-01T10:00:00Z", retrievalProvider: "bing-news" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].retrievalProviders?.sort()).toEqual(["bing-news", "google-news"]);
  });
  it("keeps same headlines from different publishers separate", () => {
    const out = mergeResearchStories([
      { title: "Google rolls out new core update this week", url: "https://a.com/x", source: "A", publishedAt: "2026-11-01T00:00:00Z" },
      { title: "Google rolls out new core update this week", url: "https://b.com/x", source: "B", publishedAt: "2026-11-01T00:00:00Z" },
    ]);
    expect(out).toHaveLength(2);
  });
});

describe("audience growth", () => {
  it("does not report a change from a single reading", () => {
    expect(growth([{ date: "2026-11-01", value: 500 }])).toEqual({ latest: 500, change: null, pct: null });
  });
  it("measures change between the first and last day regardless of input order", () => {
    expect(growth([{ date: "2026-11-10", value: 550 }, { date: "2026-11-01", value: 500 }])).toEqual({ latest: 550, change: 50, pct: 10 });
  });
});
