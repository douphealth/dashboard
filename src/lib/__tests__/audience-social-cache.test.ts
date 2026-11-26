import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectSocialPerformance } from "../socialPerformance.server";
import { publerQueueSummary, type PublerAccount } from "../socialPerformance";

type Handler = (url: string, workspace: string | null) => Response | Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (value = 10) =>
  json({ data: [{ values: [{ dateTime: "2026-11-01T00:00:00", value }] }] });

let followers: Handler;
let reach: Handler;
let workspaces: Handler;
let accounts: Handler;
let chart: Handler;
let insights: Handler;
let calls: string[];

beforeEach(() => {
  calls = [];
  followers = () => ok();
  reach = () => ok(7);
  workspaces = () => json([{ id: "w1", name: "Brand.com" }]);
  accounts = (_url, ws) =>
    json([{ id: `acc-${ws}`, provider: "instagram", name: `IG ${ws}`, locked: false }]);
  chart = () => json({ current: {}, previous: {} });
  insights = () => json({ posts: [], total: 0 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const ws =
        (init?.headers as Record<string, string> | undefined)?.["Publer-Workspace-Id"] ?? null;
      calls.push(url);
      if (url.includes("simpleProfiles"))
        return json([{ id: 1, userId: 2, label: "Brand", instagram: "brand" }]);
      if (url.includes("metric=reach")) return reach(url, ws);
      if (url.includes("analytics/timelines")) return followers(url, ws);
      if (url.endsWith("/workspaces")) return workspaces(url, ws);
      if (url.endsWith("/accounts")) return accounts(url, ws);
      if (url.includes("state=scheduled")) return json({ posts: [] });
      if (url.includes("chart_data")) return chart(url, ws);
      if (url.includes("post_insights")) return insights(url, ws);
      return json({}, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const env = { METRICOOL_API_TOKEN: "m", PUBLER_API_KEY: "p" };
// Each test uses its own period so the per-isolate cache never leaks between tests.
let days = 300;

describe("partial provider failures are never cached (AU-2)", () => {
  it("re-reads an Instagram reach failure instead of serving it from cache", async () => {
    const d = ++days;
    reach = () => json({}, 500);
    const failed = await collectSocialPerformance(env, d);
    expect(failed.brands[0].channels[0].reachError).toContain("500");
    reach = () => ok(7);
    const before = calls.length;
    const recovered = await collectSocialPerformance(env, d);
    expect(calls.length).toBeGreaterThan(before);
    expect(recovered).not.toBe(failed);
    expect(recovered.brands[0].channels[0].reachError ?? null).toBeNull();
  });

  it("re-reads a Metricool channel failure instead of serving it from cache", async () => {
    const d = ++days;
    followers = () => json({}, 503);
    const failed = await collectSocialPerformance(env, d);
    expect(failed.brands[0].channels[0].error).toContain("503");
    followers = () => ok();
    const recovered = await collectSocialPerformance(env, d);
    expect(recovered).not.toBe(failed);
    expect(recovered.brands[0].channels[0].error).toBeNull();
  });

  it("re-reads a Publer insights failure instead of serving it from cache", async () => {
    const d = ++days;
    insights = () => json({}, 500);
    const failed = await collectSocialPerformance(env, d);
    expect(failed.publerAccounts[0].stats).toBeNull();
    insights = () => json({ posts: [], total: 0 });
    const recovered = await collectSocialPerformance(env, d);
    expect(recovered).not.toBe(failed);
    expect(recovered.publerAccounts[0].stats).not.toBeNull();
  });

  it("still caches a clean result", async () => {
    const d = ++days;
    const first = await collectSocialPerformance(env, d);
    expect(await collectSocialPerformance(env, d)).toBe(first);
  });
});

describe("one slow Publer workspace does not blank the others (AU-2 timeouts)", () => {
  beforeEach(() => {
    workspaces = () =>
      json([
        { id: "w1", name: "Slow" },
        { id: "w2", name: "Fine" },
      ]);
  });

  it("keeps the other workspaces when one accounts call times out", async () => {
    accounts = (_url, ws) => {
      if (ws === "w1")
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return json([{ id: `acc-${ws}`, provider: "instagram", name: `IG ${ws}`, locked: false }]);
    };
    const result = await collectSocialPerformance({ PUBLER_API_KEY: "p" }, ++days);
    expect(result.publerAccounts.map((a) => a.workspace)).toEqual(["Fine"]);
    expect(result.errors.join(" ")).toContain("Slow: accounts");
  });

  it("keeps the workspace's accounts and the other insights when one analytics call times out", async () => {
    chart = (_url, ws) => {
      if (ws === "w1")
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return json({ current: {}, previous: {} });
    };
    const result = await collectSocialPerformance({ PUBLER_API_KEY: "p" }, ++days);
    expect(result.publerAccounts.map((a) => a.workspace).sort()).toEqual(["Fine", "Slow"]);
    expect((result.publerInsights ?? []).map((i) => i.workspace)).toEqual(["Fine"]);
    expect(result.errors.join(" ")).toContain("Slow: analytics");
  });
});

const account = (scheduled: number | null, extra: Partial<PublerAccount> = {}): PublerAccount => ({
  id: Math.random().toString(36),
  workspace: "w",
  provider: "instagram",
  type: "",
  name: "a",
  picture: null,
  locked: false,
  lastSync: null,
  scheduled,
  nextPost: null,
  ...extra,
});

describe("queue totals never show a Publer failure as 0 (IN-5)", () => {
  it("is unknown when every account's queue is unknown", () => {
    const summary = publerQueueSummary([account(null), account(null)]);
    expect(summary.queued).toBeNull();
    expect(summary.empty).toBeNull();
    expect(summary.unknown).toBe(2);
  });

  it("is a lower bound when only some queues are unknown", () => {
    const summary = publerQueueSummary([account(null), account(3), account(0)]);
    expect(summary.queued).toBe(3);
    expect(summary.lowerBound).toBe(true);
    expect(summary.empty).toBe(1);
    expect(summary.known).toBe(2);
  });

  it("is a lower bound when a workspace list was capped", () => {
    const summary = publerQueueSummary([
      account(100, { scheduledCapped: true }),
      account(0, { scheduledCapped: true }),
    ]);
    expect(summary.queued).toBe(100);
    expect(summary.lowerBound).toBe(true);
    expect(summary.empty).toBe(0);
  });

  it("is exact when every queue is known and uncapped", () => {
    const summary = publerQueueSummary([account(2), account(0), account(0, { locked: true })]);
    expect(summary).toMatchObject({ queued: 2, lowerBound: false, empty: 1, unknown: 0, known: 3 });
  });

  it("has no queue to sum when there is no Publer roster (AUD-1)", () => {
    // Publer failed, is not connected or has no accounts: there is no queue, so never "0 queued".
    expect(publerQueueSummary([])).toMatchObject({ queued: null, empty: null, lowerBound: false });
  });

  it("is a lower bound when a workspace's account list could not be read", () => {
    expect(publerQueueSummary([account(2)], { unreadWorkspaces: 1 })).toMatchObject({
      queued: 2,
      lowerBound: true,
      empty: 0,
    });
  });
});
