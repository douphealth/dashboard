import { describe, expect, it } from "vitest";
import { feedSourceEvidence, nicheStarterSources, trackTopicSource } from "../trendSources";
import { googleNewsUrl } from "../controlCenter.server";

const site = (patch: Record<string, unknown>) => ({
  id: "w",
  name: "Site",
  url: "https://site.example",
  status: "active",
  category: "",
  tags: [],
  ...patch,
});

describe("niche starter pack built from the owner's websites (TR-13)", () => {
  const websites = [
    site({
      id: "fit",
      name: "GearUpToFit",
      niche: "Fitness, running, shoes, smartwatches and supplements",
      category: "Fitness & Running",
    }),
    site({
      id: "mice",
      name: "Mice Gone Guide",
      niche: "Mouse control and home pest prevention",
      category: "Pest Control",
    }),
    site({ id: "old", name: "Retired", niche: "Retired topic", status: "archived" }),
    site({ id: "blank", name: "No niche" }),
  ];
  const pack = nicheStarterSources(websites);

  it("creates one Google News search source per active website with a niche", () => {
    expect(pack.map((source) => source.name)).toEqual([
      "GearUpToFit · Google News",
      "Mice Gone Guide · Google News",
    ]);
  });

  it("builds every URL with the existing googleNewsUrl helper from the owner's own niche text", () => {
    for (const source of pack) {
      const q = new URL(source.url).searchParams.get("q")!;
      expect(source.url).toBe(googleNewsUrl(q));
      expect(q).toMatch(/ when:7d$/);
    }
    const mice = new URL(pack[1].url).searchParams.get("q")!;
    expect(mice).toContain('"mouse control"');
    expect(mice).toContain('"pest control"');
  });

  it("stores the niche phrases as topics so stories score against the site", () => {
    expect(pack[1].topics).toEqual(expect.arrayContaining(["mouse control", "pest control"]));
    expect(pack[1].topics!.length).toBeLessThanOrEqual(20);
  });
});

describe("aggregator sources are not labelled as direct publisher evidence (TR-13 / TR-14)", () => {
  it("downgrades Google News and Bing searches", () => {
    expect(feedSourceEvidence({ url: googleNewsUrl("numerology when:7d") })).toEqual({
      evidenceType: "tracked-feed",
      verification: "topic-search",
      confidence: "medium",
    });
    expect(
      feedSourceEvidence({
        url: "https://example.com/",
        feedUrl: "https://www.bing.com/news/search?q=x&format=rss",
      }).evidenceType,
    ).toBe("tracked-feed");
  });

  it("keeps a real publisher feed as direct evidence", () => {
    expect(feedSourceEvidence({ url: "https://developers.google.com/search/blog" })).toEqual({
      evidenceType: "direct-feed",
      verification: "feed",
      confidence: "high",
    });
  });

  it("tracks a researched topic as a 7-day Google News search", () => {
    const source = trackTopicSource("houseplant fungus gnats", "2026-11-16T00:00:00Z");
    expect(source.url).toBe(googleNewsUrl("houseplant fungus gnats when:7d"));
    expect(source.topics).toEqual(["houseplant fungus gnats"]);
    expect(source.name).toBe("Topic · houseplant fungus gnats");
  });
});
