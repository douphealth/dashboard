import { describe, expect, it } from "vitest";
import { mergeResearchStories } from "../researchStories";
import { isSameArticle } from "../intelligenceQuality";
import { deduplicateStreamItems } from "../intelligencePresentation";
import { bareHost, isOwnedDomainCoverage } from "../intelligenceRunQuality";
import type { StreamItem } from "../db";

const TITLE = "Plant shop chains expand into winter houseplant subscriptions";

describe("Trends story merging only widens (fix/mentions review, IN-3)", () => {
  it("merges two copies labelled differently when their publisher hosts match", () => {
    const merged = mergeResearchStories([
      {
        title: `${TITLE} - Example Daily`,
        url: "https://news.google.com/rss/articles/CBMiA",
        source: "Example Daily",
        sourceUrl: "https://example-daily.test",
        publishedAt: "2026-11-20T08:00:00.000Z",
      },
      {
        title: TITLE,
        url: "https://example-daily.test/plants/subscriptions",
        source: "example-daily.test",
        sourceUrl: "https://www.example-daily.test/",
        publishedAt: "2026-11-20T10:00:00.000Z",
      },
    ]);
    expect(merged).toHaveLength(1);
  });

  it("still merges a tracked-feed copy without sourceUrl into a labelled copy that has one", () => {
    const merged = mergeResearchStories([
      {
        title: `${TITLE} - Example Daily`,
        url: "https://news.google.com/rss/articles/CBMiB",
        source: "Example Daily",
        sourceUrl: "https://example-daily.test",
        publishedAt: "2026-11-20T08:00:00.000Z",
      },
      {
        title: TITLE,
        url: "https://feeds.example-daily.test/item/42",
        source: "Example Daily",
        publishedAt: "2026-11-20T10:00:00.000Z",
      },
    ]);
    expect(merged).toHaveLength(1);
  });

  it("keeps different publishers apart", () => {
    const merged = mergeResearchStories([
      {
        title: TITLE,
        url: "https://a.test/x",
        source: "A Daily",
        sourceUrl: "https://a.test",
        publishedAt: "2026-11-20T08:00:00.000Z",
      },
      {
        title: TITLE,
        url: "https://b.test/x",
        source: "B Daily",
        sourceUrl: "https://b.test",
        publishedAt: "2026-11-20T08:00:00.000Z",
      },
    ]);
    expect(merged).toHaveLength(2);
  });
});

describe("web-vs-web pages are not merged on a stripped suffix (fix/mentions review, MN-4)", () => {
  it("keeps two undated monthly pages on one host apart", () => {
    expect(
      isSameArticle(
        {
          title: "Weekly roundup of houseplant care tips - January",
          url: "https://garden.test/jan",
        },
        {
          title: "Weekly roundup of houseplant care tips - February",
          url: "https://garden.test/feb",
        },
      ),
    ).toBe(false);
  });

  it("still merges a Google News copy whose suffix is the publisher label", () => {
    expect(
      isSameArticle(
        {
          title: "Plantastic Haven lists the hardiest winter houseplants - Example Daily",
          url: "https://news.google.com/rss/articles/CBMi",
          sourceUrl: "https://example-daily.test",
          source: "Example Daily",
          publishedAt: "2026-11-20T08:00:00.000Z",
        },
        {
          title: "Plantastic Haven lists the hardiest winter houseplants",
          url: "https://example-daily.test/garden/winter",
        },
      ),
    ).toBe(true);
  });
});

describe("the inbox collapse follows the same article rule (fix/mentions review, MN-4)", () => {
  const row = (id: string, title: string, url: string): StreamItem => ({
    id,
    kind: "mention",
    title,
    url,
    source: "garden.test",
    sourceId: "w1",
    publishedAt: "2026-11-20T08:00:00.000Z",
    dateBasis: "discovered",
    discoveredAt: "2026-11-20T08:00:00.000Z",
    score: 40,
    status: "active",
    matchedTerm: "plantastichaven.com",
  });

  it("keeps two stored undated monthly pages on one host as two rows", () => {
    const rows = deduplicateStreamItems([
      row("jan", "Weekly roundup of houseplant care tips - January", "https://garden.test/jan"),
      row("feb", "Weekly roundup of houseplant care tips - February", "https://garden.test/feb"),
    ]);
    expect(rows).toHaveLength(2);
  });

  it("still collapses a stored Google News copy into the publisher row across a large inbox", () => {
    const filler = Array.from({ length: 1500 }, (_, index) =>
      row(
        `f${index}`,
        `Unrelated garden story number ${index} about soil and compost`,
        `https://host${index % 50}.test/${index}`,
      ),
    );
    const gn = {
      ...row(
        "gn",
        "Plantastic Haven lists the hardiest winter houseplants - Example Daily",
        "https://news.google.com/rss/articles/CBMi",
      ),
      sourceUrl: "https://example-daily.test",
    };
    const direct = row(
      "direct",
      "Plantastic Haven lists the hardiest winter houseplants",
      "https://example-daily.test/garden/winter",
    );
    const started = performance.now();
    const rows = deduplicateStreamItems([gn, ...filler, direct]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(rows).toHaveLength(1501);
    expect(rows.find((item) => item.memberIds.includes("gn"))?.memberIds).toEqual(["direct", "gn"]);
  });
});

describe("owned hosts use one scheme-tolerant normalisation (fix/mentions review, MN-2)", () => {
  it("normalises site URLs with and without a scheme the same way", () => {
    expect(bareHost("gearuptogrow.com")).toBe("gearuptogrow.com");
    expect(bareHost("https://www.GearUpToGrow.com/blog")).toBe("gearuptogrow.com");
    expect(
      isOwnedDomainCoverage(
        { type: "brand", term: "GearUpToFit" },
        { url: "https://www.gearuptogrow.com/x" },
        [bareHost("www.gearuptogrow.com")],
      ),
    ).toBe(true);
  });
});
