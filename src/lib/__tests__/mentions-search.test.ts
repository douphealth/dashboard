import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deduplicateStreamItems } from "../intelligencePresentation";
import { stripPublisherSuffix } from "../intelligenceQuality";
import type { StreamItem } from "../db";

const rss = (items: string) => `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
const GOOGLE_NEWS = rss(`<item>
  <title>Plantastic Haven lists the hardiest winter houseplants - Example Daily</title>
  <link>https://news.google.com/rss/articles/CBMiOpaqueId?oc=5</link>
  <pubDate>${new Date(Date.now() - 2 * 86_400_000).toUTCString()}</pubDate>
  <description>&lt;a href="https://news.google.com/rss/articles/CBMiOpaqueId"&gt;Plantastic Haven lists the hardiest winter houseplants&lt;/a&gt;</description>
  <source url="https://www.example-daily.test">Example Daily</source>
</item>`);
const BING = rss(`<item>
  <title>Plantastic Haven lists the hardiest winter houseplants</title>
  <link>https://www.example-daily.test/garden/winter-houseplants</link>
  <description>Plantastic Haven picked ten houseplants that survive cold rooms.</description>
</item>`);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  fetchMock = vi.fn(async (url: string) => {
    const body = String(url).includes("news.google.com") ? GOOGLE_NEWS : BING;
    return new Response(body, { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("one article found by Google News and Bing is one mention (MN-4, IN-3)", () => {
  it("strips a trailing publisher suffix", () => {
    expect(stripPublisherSuffix("Plantastic Haven lists houseplants - Example Daily")).toBe(
      "Plantastic Haven lists houseplants",
    );
    expect(stripPublisherSuffix("Plantastic Haven lists houseplants | Example Daily")).toBe(
      "Plantastic Haven lists houseplants",
    );
  });

  it("merges the opaque Google News copy into the publisher URL and keeps its date", async () => {
    const { searchExternalMentions } = await import("../mentionSearch.server");
    const result = await searchExternalMentions('"plantastichaven" -site:plantastichaven.com');
    expect(result.items).toHaveLength(1);
    expect(result.items[0].url).toBe("https://www.example-daily.test/garden/winter-houseplants");
    expect([...result.items[0].retrievalProviders].sort()).toEqual([
      "Bing web RSS",
      "Google News RSS",
    ]);
    expect(result.items[0].publishedAt).toBeTruthy();
  });

  it("collapses already-stored duplicates in the inbox and keeps every member id", () => {
    const base: StreamItem = {
      id: "gn",
      kind: "mention",
      title: "Plantastic Haven lists the hardiest winter houseplants - Example Daily",
      url: "https://news.google.com/rss/articles/CBMiOpaqueId",
      source: "Example Daily",
      sourceUrl: "https://www.example-daily.test",
      sourceId: "w1",
      publishedAt: "2026-11-18T08:00:00.000Z",
      dateBasis: "published",
      discoveredAt: "2026-11-19T08:00:00.000Z",
      score: 50,
      status: "active",
      matchedTerm: "plantastichaven.com",
    };
    const direct: StreamItem = {
      ...base,
      id: "bing",
      title: "Plantastic Haven lists the hardiest winter houseplants",
      url: "https://www.example-daily.test/garden/winter-houseplants",
      source: "example-daily.test",
      sourceUrl: "https://www.example-daily.test/",
      publishedAt: "2026-11-19T09:00:00.000Z",
      dateBasis: "discovered",
    };
    const groups = deduplicateStreamItems([base, direct]);
    expect(groups).toHaveLength(1);
    expect(groups[0].memberIds).toEqual(["bing", "gn"]);
    expect(groups[0].url).toBe("https://www.example-daily.test/garden/winter-houseplants");
    // A different rule or status stays separate.
    expect(deduplicateStreamItems([base, { ...direct, sourceId: "w2" }])).toHaveLength(2);
    expect(deduplicateStreamItems([base, { ...direct, status: "archived" }])).toHaveLength(2);
    // Same publisher, different year: different articles.
    const y25 = {
      ...base,
      id: "y25",
      title: "Best home gym gear 2025 for small flats",
      url: "https://www.example-daily.test/a",
    };
    const y26 = {
      ...base,
      id: "y26",
      title: "Best home gym gear 2026 for small flats",
      url: "https://news.google.com/rss/articles/other",
    };
    expect(deduplicateStreamItems([y25, y26])).toHaveLength(2);
  });
});

describe("provider pacing and paid-search cost control (MN-9, MN-10)", () => {
  it("never runs more than two requests at once against one provider host", async () => {
    const { searchExternalMentions } = await import("../mentionSearch.server");
    let bingPeak = 0,
      bingActive = 0;
    fetchMock.mockImplementation(async (url: string) => {
      const bing = String(url).includes("bing.com");
      if (bing) {
        bingActive++;
        bingPeak = Math.max(bingPeak, bingActive);
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
      if (bing) bingActive--;
      return new Response(String(url).includes("news.google.com") ? GOOGLE_NEWS : BING, {
        status: 200,
      });
    });
    await Promise.all(
      Array.from({ length: 6 }, (_, index) => searchExternalMentions(`"brand${index}"`)),
    );
    expect(bingPeak).toBe(2);
  });

  it("skips the paid provider when the client budget says no, and clamps repeats within 24 hours", async () => {
    vi.stubEnv("MC_ALLOW_PAID_INTELLIGENCE", "true");
    vi.stubEnv("DATAFORSEO_LOGIN", "login");
    vi.stubEnv("DATAFORSEO_PASSWORD", "password");
    const paidCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes("dataforseo")).length;
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("dataforseo"))
        return new Response(
          JSON.stringify({
            status_code: 20000,
            tasks: [{ status_code: 20000, result: [{ items: [] }] }],
          }),
          { status: 200 },
        );
      return new Response(String(url).includes("news.google.com") ? GOOGLE_NEWS : BING, {
        status: 200,
      });
    });
    const { searchExternalMentions } = await import("../mentionSearch.server");
    const skipped = await searchExternalMentions('"one"', { allowPaid: false });
    expect(paidCalls()).toBe(0);
    expect(skipped.providers.map((p) => p.name)).not.toContain("DataForSEO web search");

    const start = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(start);
    const first = await searchExternalMentions('"two"', { allowPaid: true });
    expect(paidCalls()).toBe(1);
    expect(first.paidUsed).toBe(true);
    // Seven hours later the result cache has expired, but the paid clamp has not.
    nowSpy.mockReturnValue(start + 7 * 3_600_000);
    const second = await searchExternalMentions('"two"', { allowPaid: true });
    expect(paidCalls()).toBe(1);
    expect(second.paidUsed).toBe(false);
  });

  it("reports how old a cached lookup is", async () => {
    const { searchExternalMentions } = await import("../mentionSearch.server");
    const start = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(start);
    await searchExternalMentions('"three"');
    nowSpy.mockReturnValue(start + 3 * 60_000);
    const cached = await searchExternalMentions('"three"');
    expect(cached.cached).toBe(true);
    expect(cached.cacheAgeMinutes).toBe(3);
  });
});
