import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectSocialPerformance } from "../socialPerformance.server";
import { postMetrics, sortTopPosts, type TopPost } from "../socialPerformance";

type Handler = (url: string) => Response | Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let scheduled: Handler;
let insights: Handler;
let workspaces: Handler;
let metricoolReach: Handler;
let calls: string[];

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("simpleProfiles"))
        return json([{ id: 1, userId: 2, label: "Brand", instagram: "brand" }]);
      if (url.includes("metric=reach")) return metricoolReach(url);
      if (url.includes("analytics/timelines"))
        return json({ data: [{ values: [{ dateTime: "2026-11-01T00:00:00", value: 10 }] }] });
      if (url.endsWith("/workspaces")) return workspaces(url);
      if (url.endsWith("/accounts"))
        return json([{ id: "a1", provider: "instagram", name: "Brand IG", locked: false }]);
      if (url.includes("state=scheduled")) return scheduled(url);
      if (url.includes("chart_data")) return json({ current: {}, previous: {} });
      if (url.includes("post_insights")) return insights(url);
      return json({}, 404);
    }),
  );
}

const post = (id: number, engagement: number, reach: number, at = "2026-11-01T10:00:00Z") => ({
  id,
  text: `post ${id}`,
  scheduled_at: at,
  analytics: { reactions: { value: engagement }, reach: { value: reach } },
});

let days = 7;
beforeEach(() => {
  calls = [];
  // Each test uses its own period so the per-isolate cache never leaks between tests.
  days += 1;
  workspaces = () => json([{ id: "w1", name: "Brand.com" }]);
  scheduled = () => json({ posts: [{ account_id: "a1", scheduled_at: "2026-11-05T10:00:00Z" }] });
  insights = () => json({ posts: [post(1, 5, 50)], total: 1 });
  metricoolReach = () =>
    json({ data: [{ values: [{ dateTime: "2026-11-01T00:00:00", value: 7 }] }] });
  stubFetch();
});
afterEach(() => vi.unstubAllGlobals());

const env = { METRICOOL_API_TOKEN: "m", PUBLER_API_KEY: "p" };

describe("social performance cache (AU-2)", () => {
  it("does not cache a result that contains a provider failure", async () => {
    workspaces = () => json({}, 503);
    const failed = await collectSocialPerformance(env, days);
    expect(failed.errors.join(" ")).toContain("503");
    workspaces = () => json([{ id: "w1", name: "Brand.com" }]);
    const recovered = await collectSocialPerformance(env, days);
    expect(recovered.errors).toEqual([]);
    expect(recovered.publerAccounts).toHaveLength(1);
  });

  it("serves a clean result from cache but lets Refresh force a new read", async () => {
    const first = await collectSocialPerformance(env, days);
    const before = calls.length;
    expect(await collectSocialPerformance(env, days)).toBe(first);
    expect(calls.length).toBe(before);
    const forced = await collectSocialPerformance(env, days, { force: true });
    expect(calls.length).toBeGreaterThan(before);
    expect(forced).not.toBe(first);
  });

  it("still caches the constant 'not connected' configuration message", async () => {
    const first = await collectSocialPerformance({ PUBLER_API_KEY: "p" }, days);
    expect(first.errors).toEqual(["Metricool is not connected"]);
    expect(await collectSocialPerformance({ PUBLER_API_KEY: "p" }, days)).toBe(first);
  });
});

describe("Publer failures are not shown as zero (IN-5)", () => {
  it("reports an unknown queue when the scheduled-posts call fails", async () => {
    scheduled = () => json({}, 500);
    const result = await collectSocialPerformance(env, days);
    expect(result.publerAccounts[0].scheduled).toBeNull();
    expect(result.publerAccounts[0].nextPost).toBeNull();
  });

  it("marks a queue that hit the 100-post page limit as capped", async () => {
    scheduled = () =>
      json({
        posts: Array.from({ length: 100 }, () => ({
          account_id: "a1",
          scheduled_at: "2026-11-05T10:00:00Z",
        })),
      });
    const result = await collectSocialPerformance(env, days);
    expect(result.publerAccounts[0].scheduled).toBe(100);
    expect(result.publerAccounts[0].scheduledCapped).toBe(true);
  });

  it("keeps a Metricool reach failure visible instead of an empty series", async () => {
    metricoolReach = () => json({}, 500);
    const result = await collectSocialPerformance(env, days);
    const channel = result.brands[0].channels[0];
    expect(channel.reach).toEqual([]);
    expect(channel.reachError).toContain("500");
  });
});

describe("Publer account totals say what they cover (AU-3)", () => {
  it("flags reach summed from fewer posts than the account published", async () => {
    insights = (url) => {
      const page = Number(new URL(url).searchParams.get("page"));
      return json({
        posts: Array.from({ length: 10 }, (_, i) => post(page * 10 + i, 1, 10)),
        total: 100,
      });
    };
    const result = await collectSocialPerformance(env, days);
    expect(result.publerAccounts[0].stats).toMatchObject({
      posts: 100,
      measuredPosts: 30,
      partial: true,
      reach: 300,
    });
  });

  it("never reports impressions as reach", () => {
    const metrics = postMetrics({ impressions: { value: 500 } });
    expect(metrics.reach).toBeNull();
    expect(metrics.impressions).toBe(500);
  });
});

describe("top posts are chosen per account before sorting (AU-11)", () => {
  it("keeps small accounts and each account's newest posts", async () => {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.endsWith("/workspaces"))
          return json([
            { id: "big", name: "Big" },
            { id: "small", name: "Small" },
          ]);
        if (url.endsWith("/accounts"))
          return json([{ id: `acc${++n}`, provider: "instagram", name: "x", locked: false }]);
        if (url.includes("state=scheduled")) return json({ posts: [] });
        if (url.includes("chart_data")) return json({ current: {}, previous: {} });
        if (url.includes("post_insights")) {
          if (url.includes("acc1"))
            return json({
              posts: Array.from({ length: 80 }, (_, i) => post(1000 + i, 1000 + i, 5000)),
              total: 80,
            });
          return json({
            posts: [post(1, 2, 40, "2026-11-06T00:00:00Z"), post(2, 1, 20, "2026-10-01T00:00:00Z")],
            total: 2,
          });
        }
        return json({}, 404);
      }),
    );
    const result = await collectSocialPerformance({ PUBLER_API_KEY: "p" }, days);
    const top = result.topPosts ?? [];
    expect(top.filter((p) => p.workspace === "Small")).toHaveLength(2);
    expect(top.length).toBeLessThan(82);
    expect(top.find((p) => p.id === "1")?.engagementRate).toBeCloseTo(0.05);
  });

  it("ranks by engagement rate only with enough reach to be meaningful", () => {
    const row = (id: string, engagement: number, reach: number): TopPost => ({
      id,
      workspace: "w",
      accountId: "a",
      accountName: "a",
      provider: "instagram",
      link: null,
      text: id,
      publishedAt: "2026-11-01",
      type: "",
      reach,
      engagement,
      likes: null,
      comments: null,
      shares: null,
      views: null,
      clicks: null,
      engagementRate: reach > 0 ? engagement / reach : null,
    });
    const sorted = sortTopPosts(
      [row("tiny", 5, 10), row("solid", 30, 200), row("big", 50, 5000)],
      "rate",
    );
    expect(sorted.map((p) => p.id)).toEqual(["solid", "big"]);
  });
});
