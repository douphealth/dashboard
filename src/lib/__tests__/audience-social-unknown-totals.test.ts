import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectSocialPerformance } from "../socialPerformance.server";
import {
  brandSummary,
  socialEmptyText,
  socialKpis,
  unifiedBrands,
  type SocialBrand,
  type SocialPerformance,
} from "../socialPerformance";

/**
 * AUD-1 / E2E-4: a Publer or Metricool failure is never shown as a real 0 in the headline tiles.
 * AUD-5: a Metricool channel that failed is never summed as 0 followers, and it reaches the banner.
 */
type Handler = (url: string) => Response | Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const timeline = (...values: [string, number][]) =>
  json({ data: [{ values: values.map(([d, value]) => ({ dateTime: `${d}T00:00:00`, value })) }] });

let workspaces: Handler;
let youtube: Handler;
beforeEach(() => {
  workspaces = () => json([{ id: "w1", name: "GearUpToFit" }]);
  youtube = () => timeline(["2026-11-01", 900], ["2026-11-25", 950]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.includes("simpleProfiles"))
        return json([{ id: 1, userId: 2, label: "GearUpToFit", instagram: "g", youtube: "g" }]);
      if (url.includes("metric=reach")) return timeline(["2026-11-01", 40]);
      if (url.includes("network=youtube")) return youtube(url);
      if (url.includes("analytics/timelines")) return timeline(["2026-11-01", 5000], ["2026-11-25", 5100]);
      if (url.endsWith("/workspaces")) return workspaces(url);
      if (url.endsWith("/accounts"))
        return json([{ id: "a1", provider: "instagram", name: "IG", locked: false }]);
      if (url.includes("state=scheduled")) return json({ posts: [] });
      if (url.includes("chart_data")) return json({ current: {}, previous: {} });
      if (url.includes("post_insights")) return json({ posts: [], total: 0 });
      return json({}, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

let days = 700;
const collect = (env: Record<string, string>) => collectSocialPerformance(env, ++days, { force: true });
const both = { METRICOOL_API_TOKEN: "m", PUBLER_API_KEY: "p" };

describe("Publer that could not be read shows unknown queues, never 0 (AUD-1, E2E-4)", () => {
  it("marks Publer failed when its workspaces cannot be read, and the queue tiles are unknown", async () => {
    workspaces = () => json({}, 503);
    const data = await collect(both);
    expect(data.providers?.publer).toBe("failed");
    expect(data.publerAccounts).toEqual([]);
    const k = socialKpis(data, data.brands, 28);
    expect(k.queued).toMatchObject({ value: null, hint: "Publer unavailable" });
    expect(k.empty).toMatchObject({ value: null, hint: "Publer unavailable" });
  });

  it("marks Publer failed when its workspace list is not readable JSON", async () => {
    workspaces = () => new Response("<html>Just a moment...</html>", { status: 200 });
    const data = await collect(both);
    expect(data.providers?.publer).toBe("failed");
    expect(socialKpis(data, data.brands, 28).queued.value).toBeNull();
  });

  it("says Publer is not connected instead of 0 queued", async () => {
    const data = await collect({ METRICOOL_API_TOKEN: "m" });
    expect(data.providers?.publer).toBe("not-connected");
    expect(socialKpis(data, data.brands, 28).queued).toMatchObject({ value: null, hint: "Publer not connected" });
  });

  it("shows every tile as unknown when the request itself failed", () => {
    const k = socialKpis(null, [], 28);
    expect([k.followers.value, k.igReach.value, k.queued.value, k.empty.value]).toEqual([null, null, null, null]);
  });

  it("marks the queue as a lower bound when one workspace's accounts could not be read", async () => {
    workspaces = () =>
      json([
        { id: "w1", name: "GearUpToFit" },
        { id: "w2", name: "Plantastic Haven" },
      ]);
    const real = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const ws = (init?.headers as Record<string, string> | undefined)?.["Publer-Workspace-Id"];
        if (ws === "w2" && String(input).endsWith("/accounts")) return json({}, 502);
        return real(input, init);
      }),
    );
    const data = await collect(both);
    expect(data.publerUnreadWorkspaces).toEqual(["Plantastic Haven"]);
    const k = socialKpis(data, data.brands, 28);
    expect(k.queued).toMatchObject({ value: 0, lowerBound: true });
    expect(k.queued.hint).toContain("accounts of 1 workspace unreadable");
    const rows = unifiedBrands(data);
    const haven = rows.find((u) => u.label === "Plantastic Haven");
    expect(haven?.publerUnread).toBe(true);
    expect(brandSummary(haven!, data.providers?.publer)).toMatchObject({
      publerLabel: "Publer unavailable",
      queue: { queued: null, empty: null },
    });
  });

  it("gives brand cards no queue (not 0) when Publer failed entirely", async () => {
    workspaces = () => json({}, 503);
    const data = await collect(both);
    const [card] = unifiedBrands(data);
    expect(brandSummary(card, data.providers?.publer)).toMatchObject({
      publerLabel: "Publer unavailable",
      queue: { queued: null, empty: null },
    });
  });
});

describe("a failed Metricool channel is never summed as 0 followers (AUD-5)", () => {
  it("names the failed channel in the banner and shows the total as a lower bound", async () => {
    youtube = () => json({}, 503);
    const data = await collect(both);
    expect(data.providers?.metricool).toBe("ok");
    expect(data.errors.join(" ")).toMatch(/Metricool partly unavailable \(1\) — GearUpToFit\/youtube: Metricool 503/);
    const k = socialKpis(data, data.brands, 28);
    expect(k.followers).toMatchObject({
      value: 5100,
      lowerBound: true,
      hint: "1 of 2 channels measured · 1 unavailable",
    });
  });

  it("is unknown when no channel could be measured, on the tile and the brand card", () => {
    const brand: SocialBrand = {
      id: "1",
      label: "GearUpToFit",
      url: null,
      picture: null,
      channels: [{ network: "youtube", handle: null, followers: [], reach: [], error: "Metricool 503" }],
    };
    const data: SocialPerformance = {
      generatedAt: "2026-11-26T00:00:00Z",
      days: 28,
      brands: [brand],
      publerAccounts: [],
      errors: [],
      providers: { metricool: "ok", publer: "ok" },
    };
    expect(socialKpis(data, data.brands, 28).followers).toMatchObject({ value: null, hint: "1 channel unavailable" });
    expect(brandSummary(unifiedBrands(data)[0]).followers).toBeNull();
  });

  it("does not count a channel whose follower read failed as 0 Instagram reach", () => {
    const ok = { network: "instagram", handle: "g", followers: [{ date: "2026-11-25", value: 10 }], reach: [{ date: "2026-11-25", value: 40 }], error: null };
    const failed = { network: "instagram", handle: null, followers: [], reach: [], error: "Metricool 503" };
    const brands: SocialBrand[] = [{ id: "1", label: "A", url: null, picture: null, channels: [ok, failed] }];
    const data: SocialPerformance = { generatedAt: "", days: 28, brands, publerAccounts: [], errors: [] };
    expect(socialKpis(data, brands, 28).igReach).toMatchObject({
      value: 40,
      lowerBound: true,
      hint: "1 of 2 Instagram channels unavailable",
    });
  });

  it("says Metricool is unavailable instead of 0 followers when its brand list failed", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) =>
        String(input).includes("simpleProfiles") ? json({}, 500) : real(input, init),
      ),
    );
    const data = await collect(both);
    expect(data.providers?.metricool).toBe("failed");
    const k = socialKpis(data, data.brands, 28);
    expect(k.followers).toMatchObject({ value: null, hint: "Metricool unavailable" });
    expect(k.igReach).toMatchObject({ value: null, hint: "Metricool unavailable" });
  });
});

describe("empty lists say why they are empty", () => {
  it("never reads a failed load or provider as 'none found'", async () => {
    expect(socialEmptyText(null, "publer")).toBe("Social data could not be loaded.");
    workspaces = () => json({}, 503);
    const failed = await collect(both);
    expect(socialEmptyText(failed, "publer")).toBe("Publer could not be read.");
    expect(socialEmptyText(failed, "posts")).toBe("Publer could not be read.");
    const notConnected = await collect({});
    expect(socialEmptyText(notConnected, "metricool")).toBe("Metricool is not connected.");
    expect(socialEmptyText(notConnected, "brands")).toBe("No brands found.");
  });
});
