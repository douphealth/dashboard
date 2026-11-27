import { afterEach, describe, expect, it, vi } from "vitest";
import { composeFromSnapshot, openJson, sealJson, type BriefingSnapshot } from "@/lib/morningBriefing.server";
import { listBingProperties, readBingDigest } from "../bing.server";
import { bingDropAlerts } from "../briefingMerge";
import { buildCollectConfig } from "../config";
import { runDueJobs } from "../jobs.server";
import { COLLECT_CONFIG_KEY, collectedKey, type BingHostDigest, type CollectedBing } from "../results";
import { SITE_SECRET, briefingEnv, memoryKv } from "../../morningBriefing/__tests__/kvTestKit";

// BG-8: Bing search figures are read unattended and a week-on-week drop reaches the email.
const NOW = new Date("2026-11-20T03:32:00Z");
const DAY = 86_400_000;
const bingDay = (daysAgo: number) => `/Date(${Date.UTC(2026, 10, 20) - daysAgo * DAY})/`;

/** Bing's JSON API for one key: two verified sites, 21 days of traffic, one crawl row. */
function bingApi(calls: string[], clicksNow = 6, clicksBefore = 10) {
  return async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url.replace(/apikey=[^&]+/, "apikey=***"));
    const method = /json\/(\w+)/.exec(url)?.[1];
    const body = method === "GetUserSites"
      ? { d: [{ Url: "https://gearuptofit.com/", IsVerified: true }, { Url: "https://not-mine.example.com/", IsVerified: true }] }
      : method === "GetRankAndTrafficStats"
        // Days 2-8 ago are the current window, 9-15 the previous one.
        ? { d: Array.from({ length: 21 }, (_, i) => ({ Date: bingDay(i), Clicks: i >= 2 && i <= 8 ? clicksNow : i >= 9 && i <= 15 ? clicksBefore : 99, Impressions: 100 })) }
        : method === "GetCrawlStats" ? { d: [{ Date: bingDay(2), InIndex: 340, CrawledPages: 50, Code4xx: 1, Code5xx: 0 }] } : { d: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("Bing digest (BG-8)", () => {
  it("compares the last 7 days with the 7 before, after Bing's two-day lag", async () => {
    const calls: string[] = [];
    const { properties, error } = await listBingProperties({ BING_WEBMASTER_API_KEY: "k1" }, bingApi(calls) as typeof fetch);
    expect(error).toBeNull();
    const digest = await readBingDigest(properties.get("gearuptofit.com")!.source, "https://gearuptofit.com/", NOW, bingApi(calls) as typeof fetch);
    expect(digest).toMatchObject({ host: "gearuptofit.com", clicks: 42, previousClicks: 70, impressions: 700, previousImpressions: 700, inIndex: 340, errors5xx: 0, error: null });
    expect(digest.range).toEqual({ start: "2026-11-12", end: "2026-11-18" });
  });

  it("is honestly 'not connected' without a direct key, and never uses the Lovable gateway", async () => {
    const fetches = vi.fn();
    const result = await listBingProperties({ LOVABLE_API_KEY: "gw", BING_WEBMASTER_TOOLS_API_KEY: "conn" }, fetches as unknown as typeof fetch);
    expect(result.properties.size).toBe(0);
    expect(result.error).toMatch(/not connected/i);
    expect(fetches).not.toHaveBeenCalled();
  });

  it("flags drops of 25% or more on sites with enough traffic to mean something", () => {
    const d = (over: Partial<BingHostDigest>): BingHostDigest => ({
      host: "gearuptofit.com", property: "https://gearuptofit.com/", checkedAt: NOW.toISOString(), range: { start: "2026-11-12", end: "2026-11-18" },
      clicks: 42, impressions: 700, previousClicks: 70, previousImpressions: 700, inIndex: null, errors5xx: null, error: null, ...over,
    });
    expect(bingDropAlerts([d({})], new Map([["gearuptofit.com", "GearUpToFit"]]))).toEqual([
      { label: "Search: GearUpToFit Bing clicks -40% week on week", detail: "42 vs 70 clicks (2026-11-12 to 2026-11-18)", tone: "amber" },
    ]);
    expect(bingDropAlerts([d({ clicks: 60 })])).toEqual([]);
    expect(bingDropAlerts([d({ clicks: 2, previousClicks: 10 })])).toEqual([]);
    expect(bingDropAlerts([d({ error: "Bing GetRankAndTrafficStats 500" })])).toEqual([]);
  });
});

describe("the Worker reads Bing for the portfolio daily and the email shows drops (BG-8)", () => {
  it("stores one digest per portfolio site found in Bing, and the email names the drop", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", bingApi(calls));
    const kv = memoryKv();
    const env = briefingEnv(kv);
    const records = { "websites::site-1": { deleted: false, data: { id: "site-1", name: "GearUpToFit", url: "https://gearuptofit.com", status: "active" } } };
    await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(records, NOW), SITE_SECRET));
    await runDueJobs(env, { now: NOW, deps: {
      probeSite: async (url) => ({ url, ok: true, status: 200, noindex: false, robots: null, error: null }) as never,
      listBing: () => listBingProperties({ BING_WEBMASTER_API_KEY: "k1" }),
    } });
    const bing = await openJson<CollectedBing>(kv.map.get(collectedKey("bing"))!, SITE_SECRET);
    expect(Object.keys(bing.hosts)).toEqual(["gearuptofit.com"]);
    expect(calls.some((c) => c.includes("not-mine"))).toBe(false);
    expect(calls.every((c) => c.startsWith("https://ssl.bing.com/"))).toBe(true);

    const snap: BriefingSnapshot = { at: NOW.toISOString(), timeZone: "Europe/Athens", records: records as never, calendar: {} };
    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", new Date(NOW.getTime() + 2 * 3_600_000), { bing });
    expect(briefing.watch.map((w) => w.label)).toContain("Search: GearUpToFit Bing clicks -40% week on week");
  });
});
