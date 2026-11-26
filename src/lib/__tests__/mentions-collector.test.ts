import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  coverage: null as any,
  queries: [] as Array<{ query: string; options?: unknown }>,
}));
vi.mock("../mentionSearch.server", () => ({
  searchExternalMentions: vi.fn(async (query: string, options?: unknown) => {
    state.queries.push({ query, options });
    return state.coverage;
  }),
}));
vi.mock("../audienceProviders.server", () => ({ readAudience: vi.fn() }));

import { collectMentionCoverage } from "../intelligenceCollectors.server";
import { isOwnedDomainCoverage } from "../intelligenceRunQuality";

const coverage = (items: any[]) => ({
  items,
  providers: [
    { name: "Bing web RSS", ok: true, count: items.length },
    { name: "Google News RSS", ok: true, count: items.length },
  ],
  fetchedAt: "2026-11-20T10:00:00.000Z",
  cached: false,
});
const PORTFOLIO = ["gearuptofit.com", "gearuptogrow.com", "plantastichaven.com"];

beforeEach(() => {
  state.coverage = coverage([]);
  state.queries = [];
});

describe("portfolio sites are never external coverage (MN-2)", () => {
  it("treats any portfolio host, or a subdomain of one, as owned for every rule type", () => {
    expect(
      isOwnedDomainCoverage(
        { type: "brand", term: "GearUpToFit" },
        { url: "https://gearuptofit.com/best-gear/" },
        PORTFOLIO,
      ),
    ).toBe(true);
    expect(
      isOwnedDomainCoverage(
        { type: "domain", term: "gearuptofit.com" },
        { url: "https://www.gearuptogrow.com/x" },
        PORTFOLIO,
      ),
    ).toBe(true);
    expect(
      isOwnedDomainCoverage(
        { type: "domain", term: "gearuptofit.com" },
        { url: "https://blog.plantastichaven.com/x" },
        ["www.plantastichaven.com"],
      ),
    ).toBe(true);
    expect(
      isOwnedDomainCoverage(
        { type: "domain", term: "gearuptofit.com" },
        { url: "https://independent.example/x" },
        PORTFOLIO,
      ),
    ).toBe(false);
  });

  it("counts sister-site pages as owned exclusions, not matches or rejections", async () => {
    state.coverage = coverage([
      {
        title: "Our partner gearuptofit.com reviews treadmills",
        url: "https://gearuptogrow.com/partners",
        sourceUrl: "https://gearuptogrow.com",
        retrievalProviders: ["Bing web RSS"],
      },
      {
        title: "Best treadmills, tested by gearuptofit.com",
        url: "https://independent.example/treadmills",
        sourceUrl: "https://independent.example",
        retrievalProviders: ["Bing web RSS"],
      },
    ]);
    const { results } = await collectMentionCoverage(
      [{ id: "w1", term: "gearuptofit.com", type: "domain" }],
      { ownedHosts: PORTFOLIO },
    );
    expect(results[0]).toMatchObject({ excludedOwned: 1, rejected: 0 });
    expect(results[0].items.map((item) => item.url)).toEqual([
      "https://independent.example/treadmills",
    ]);
  });
});

describe("unverified Google News hits and rejected samples (MN-6, MN-11)", () => {
  it("keeps a Google-News-only hit whose headline lacks the brand as a low-confidence search-only result", async () => {
    state.coverage = coverage([
      {
        title: "Ten houseplants that survive winter - Example Daily",
        url: "https://news.google.com/rss/articles/abc",
        sourceUrl: "https://example-daily.test",
        publishedAt: "2026-11-19T08:00:00Z",
        retrievalProviders: ["Google News RSS"],
      },
      {
        title: "Unrelated plant shop opens",
        url: "https://other.test/a",
        sourceUrl: "https://other.test",
        retrievalProviders: ["Bing web RSS"],
      },
      {
        title: "Casino bonus roundup - Spam",
        url: "https://news.google.com/rss/articles/def",
        sourceUrl: "https://spam.test",
        retrievalProviders: ["Google News RSS"],
      },
    ]);
    const { results } = await collectMentionCoverage([
      { id: "w1", term: "plantastichaven.com", type: "domain", negatives: ["casino"] },
    ]);
    const [result] = results;
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ confidence: "low", verification: "search-only" });
    expect(result.unverified).toBe(1);
    expect(result.rejected).toBe(2);
    expect(result.rejectedSamples).toEqual([
      "Unrelated plant shop opens",
      "Casino bonus roundup - Spam",
    ]);
  });

  it("returns at most three rejected sample titles", async () => {
    state.coverage = coverage(
      Array.from({ length: 5 }, (_, index) => ({
        title: `Nothing relevant ${index}`,
        url: `https://other.test/${index}`,
        sourceUrl: "https://other.test",
        retrievalProviders: ["Bing web RSS"],
      })),
    );
    const { results } = await collectMentionCoverage([
      { id: "w1", term: "plantastichaven.com", type: "domain" },
    ]);
    expect(results[0].rejected).toBe(5);
    expect(results[0].rejectedSamples).toHaveLength(3);
  });
});

describe("muted publishers (MN-12)", () => {
  it("drops results from hosts the owner muted for that rule", async () => {
    state.coverage = coverage([
      {
        title: "Plantastic Haven directory listing",
        url: "https://www.spam-directory.test/listing",
        sourceUrl: "https://spam-directory.test",
        retrievalProviders: ["Bing web RSS"],
      },
      {
        title: "Plantastic Haven featured in garden roundup",
        url: "https://garden.test/roundup",
        sourceUrl: "https://garden.test",
        retrievalProviders: ["Bing web RSS"],
      },
    ]);
    const { results } = await collectMentionCoverage([
      {
        id: "w1",
        term: "plantastichaven.com",
        type: "domain",
        aliases: ["Plantastic Haven"],
        mutedHosts: ["spam-directory.test"],
      },
    ]);
    expect(results[0].items.map((item) => item.url)).toEqual(["https://garden.test/roundup"]);
    expect(results[0].muted).toBe(1);
  });
});
