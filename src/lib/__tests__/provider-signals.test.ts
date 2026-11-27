// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type AudienceReading, type Website } from "../db";
import type { CloudflareControlSnapshot } from "../cloudflareControlState";
import type { CloudflareDeploymentRow } from "../cloudflareInventory.server";
import type { SearchPerformance, SiteSearch } from "../searchPerformance";
import type { WpProbe } from "../wpProbe";
import { writeSnapshot } from "../snapshotCache";

// LOOP-3 / OPS-6: Search Console and Bing, WordPress, Cloudflare builds and
// Audience become findings. Missing or failed readings never do.

const provider = vi.hoisted(() => ({
  search: vi.fn(),
  probe: vi.fn(),
  manifest: vi.fn(),
  part: vi.fn(),
}));
vi.mock("@/lib/growthData.functions", () => ({ getSearchPerformance: provider.search }));
vi.mock("@/lib/wpProbe.functions", () => ({ probeWordPressSites: provider.probe }));
vi.mock("@/lib/cloudflareControl.functions", () => ({
  getCloudflareManifest: provider.manifest,
  getCloudflareInventoryPart: provider.part,
}));

import {
  audienceObservations,
  cloudflareObservations,
  isoWeek,
  runSignalSweep,
  searchObservations,
  SEARCH_SNAPSHOT_KEY,
  wordpressObservations,
} from "../signalSweep";

const NOW = new Date("2026-11-27T12:00:00Z");
const websites = [
  {
    id: "gear",
    name: "GearUpToFit",
    url: "https://gearuptofit.com",
    status: "active",
    tags: ["wordpress"],
  },
  {
    id: "app",
    name: "Mission Control",
    url: "https://mission-control-21072026.pages.dev",
    status: "active",
  },
] as unknown as Website[];

const row = (patch: Partial<CloudflareDeploymentRow>): CloudflareDeploymentRow => ({
  key: "pages:acc:mission-control-21072026",
  kind: "pages",
  accountId: "acc",
  name: "mission-control-21072026",
  projectUrl: "https://dash.cloudflare.com/x",
  publicUrl: null,
  pagesDevUrl: "https://mission-control-21072026.pages.dev",
  domains: [],
  routes: [],
  repoUrl: null,
  branch: "main",
  commit: "abc",
  deploymentId: "d1",
  deployedAt: "2026-11-27T09:00:00Z",
  status: "success",
  statusSource: "cloudflare-deployment",
  ...patch,
});
const cfSnapshot = (
  rows: CloudflareDeploymentRow[],
  patch: Partial<CloudflareControlSnapshot> = {},
) =>
  ({
    status: "live",
    fetchedAt: "2026-11-27T11:00:00Z",
    message: null,
    inventory: {
      zones: [],
      accountDetails: [],
      truthState: "live",
      source: "Cloudflare API",
      fetchedAt: "2026-11-27T11:00:00Z",
      rows,
      accounts: ["acc"],
      errors: [],
    },
    ...patch,
  }) as CloudflareControlSnapshot;

const engine = (
  current: number,
  previous: number,
  queries: SiteSearch["google"] extends infer E
    ? E extends { topQueries: infer Q }
      ? Q
      : never
    : never = [],
) => ({
  daily: [],
  current: { clicks: current, impressions: current * 20, ctr: 0.05, position: 9 },
  previous: { clicks: previous, impressions: previous * 20, ctr: 0.05, position: 8 },
  topQueries: queries,
  topPages: [],
});
const perf = (sites: SiteSearch[]): SearchPerformance => ({
  generatedAt: "2026-11-27T06:00:00Z",
  days: 28,
  range: { start: "2026-10-28", end: "2026-11-24" },
  sites,
  errors: [],
});
const probe = (patch: Partial<WpProbe> = {}): WpProbe => ({
  url: "https://gearuptofit.com",
  ok: true,
  status: 200,
  finalUrl: "https://gearuptofit.com/",
  responseMs: 300,
  httpsRedirect: true,
  wpVersion: "6.8",
  versionSource: "meta-generator",
  restApi: true,
  server: null,
  phpVersion: null,
  hsts: true,
  cache: null,
  title: "GearUpToFit",
  description: null,
  canonical: null,
  ogTitle: null,
  ogImage: null,
  noindex: false,
  robots: { found: true, blocksAll: false, sitemapLinks: 1 },
  sitemapUrl: "https://gearuptofit.com/sitemap_index.xml",
  error: null,
  checkedAt: "2026-11-27T08:00:00Z",
  ...patch,
});

describe("Cloudflare builds", () => {
  it("raises a high finding for a failed production build, this app included", () => {
    const out = cloudflareObservations(
      cfSnapshot([
        row({
          health: "failing",
          latestProduction: {
            id: "d2",
            status: "failure",
            createdAt: "2026-11-27T10:00:00Z",
            branch: "main",
            commit: "def",
          },
        }),
      ]),
      websites,
      NOW,
    );
    expect(out.observations).toHaveLength(1);
    expect(out.observations[0]).toMatchObject({
      groupKey: "cf-deploy|pages:acc:mission-control-21072026",
      title: "Latest production build failed: mission-control-21072026",
      severity: "high",
      websiteId: "app",
    });
    // A complete, recent inventory may clear Cloudflare findings seen before it was read.
    expect(out.completePrefixes.get("cf-deploy|")).toBe("2026-11-27T11:00:00.000Z");
  });

  it("flags a build stuck for 30 minutes or more", () => {
    const out = cloudflareObservations(
      cfSnapshot([
        row({
          health: "building",
          latestProduction: {
            id: "d3",
            status: "building",
            createdAt: "2026-11-27T10:15:00Z",
            branch: "main",
            commit: "x",
          },
        }),
      ]),
      websites,
      NOW,
    );
    expect(out.observations[0]?.title).toBe(
      "Deploy still building after 45 min: mission-control-21072026",
    );
  });

  it("never clears on a partial inventory and ignores stale snapshots", () => {
    const partial = cloudflareObservations(cfSnapshot([], { status: "partial" }), websites, NOW);
    expect(partial.completeScopes.size).toBe(0);
    expect(partial.completePrefixes.size).toBe(0);
    const stale = cloudflareObservations(
      cfSnapshot([row({ health: "failing" })], { fetchedAt: "2026-11-25T11:00:00Z" }),
      websites,
      NOW,
    );
    expect(stale.observations).toHaveLength(0);
    expect(cloudflareObservations(null, websites, NOW).observations).toHaveLength(0);
  });
});

describe("WordPress", () => {
  it("raises critical findings for noindex and robots blocking all crawlers", () => {
    const out = wordpressObservations({
      websites,
      fleet: {
        gear: {
          probe: probe({
            noindex: true,
            robots: { found: true, blocksAll: true, sitemapLinks: 0 },
          }),
        },
      },
      sweepProbes: {},
      now: NOW,
    });
    expect(out.observations.map((o) => [o.groupKey, o.severity])).toEqual([
      ["wp|gear|noindex", "critical"],
      ["wp|gear|robots", "critical"],
    ]);
    // A fresh, readable check of the site may clear the checks it read.
    expect(out.completePrefixes.has("wp|gear|noindex")).toBe(true);
    expect(out.completePrefixes.has("wp|gear|robots")).toBe(true);
  });

  it("treats unknown or unreadable fields as unknown, and old checks as nothing", () => {
    const unknown = wordpressObservations({
      websites,
      fleet: {
        gear: { probe: probe({ ok: false, status: 403, httpsRedirect: null, robots: null }) },
      },
      sweepProbes: {},
      now: NOW,
    });
    expect(unknown.observations).toHaveLength(0);
    expect(unknown.completePrefixes.size).toBe(0);
    const old = wordpressObservations({
      websites,
      fleet: { gear: { probe: probe({ noindex: true, checkedAt: "2026-11-20T08:00:00Z" }) } },
      sweepProbes: {},
      now: NOW,
    });
    expect(old.observations).toHaveLength(0);
  });

  it("counts plugin updates only from a signed-in check", () => {
    const out = wordpressObservations({
      websites,
      fleet: {
        gear: {
          probe: probe(),
          plugins: [{ update: "available" }, { update: "none" }, { update: "unknown" } as never],
          lastChecked: "2026-11-27T08:00:00Z",
        },
      },
      sweepProbes: {},
      now: NOW,
    });
    expect(out.observations.map((o) => o.title)).toEqual(["1 plugin update waiting: GearUpToFit"]);
  });
});

describe("Search Console and Bing", () => {
  const site = (patch: Partial<SiteSearch>): SiteSearch => ({
    host: "gearuptofit.com",
    google: null,
    bing: null,
    crawl: null,
    errors: [],
    ...patch,
  });
  it("flags a 30% click drop only with at least 50 previous clicks", () => {
    const out = searchObservations({
      perf: perf([site({ google: engine(60, 100), bing: engine(10, 40) })]),
      websites,
      now: NOW,
    });
    expect(out.observations.map((o) => o.groupKey)).toEqual(["search-drop|gearuptofit.com|google"]);
    expect(out.observations[0]).toMatchObject({ severity: "high", websiteId: "gear" });
  });

  it("raises Bing crawl errors, and de-indexing only after two crawl dates", () => {
    const crawl = { inIndex: 0, crawled: 120, errors4xx: 25, errors5xx: 2, date: "2026-11-26" };
    const once = searchObservations({
      perf: perf([site({ crawl })]),
      websites,
      crawlHistory: { "gearuptofit.com": [{ date: "2026-11-26", inIndex: 0, crawled: 120 }] },
      now: NOW,
    });
    expect(once.observations.map((o) => [o.groupKey, o.severity])).toEqual([
      ["search|gearuptofit.com|bing-5xx", "high"],
      ["search|gearuptofit.com|bing-4xx", "medium"],
    ]);
    const twice = searchObservations({
      perf: perf([site({ crawl })]),
      websites,
      crawlHistory: {
        "gearuptofit.com": [
          { date: "2026-11-25", inIndex: 0, crawled: 100 },
          { date: "2026-11-26", inIndex: 0, crawled: 120 },
        ],
      },
      now: NOW,
    });
    expect(twice.observations.find((o) => o.groupKey.endsWith("bing-not-indexed"))?.severity).toBe(
      "high",
    );
  });

  it("offers the top page-2 query per site as a low, 30-day finding", () => {
    const out = searchObservations({
      perf: perf([
        site({
          google: engine(500, 500, [
            { key: "running shoes", clicks: 5, impressions: 1240, ctr: 0.004, position: 8.2 },
            { key: "trail shoes", clicks: 2, impressions: 300, ctr: 0.006, position: 11 },
          ]),
        }),
      ]),
      websites,
      now: NOW,
    });
    expect(out.observations).toHaveLength(1);
    expect(out.observations[0]).toMatchObject({
      severity: "low",
      cooldownDays: 30,
      recommendation: "Refresh the page ranking for “running shoes” (pos 8.2, 1,240 impr.)",
    });
  });

  it("ignores old or missing data", () => {
    expect(searchObservations({ perf: null, websites, now: NOW }).observations).toHaveLength(0);
    const old = {
      ...perf([site({ google: engine(10, 100) })]),
      generatedAt: "2026-11-20T00:00:00Z",
    };
    expect(searchObservations({ perf: old, websites, now: NOW }).observations).toHaveLength(0);
  });
});

describe("Audience", () => {
  const reading = (id: string, capturedAt: string, followers: number): AudienceReading =>
    ({
      id,
      accountId: "ig",
      capturedAt,
      followers,
      status: "ok",
      method: "official-api",
      provider: "Instagram Graph API",
      providerAccountId: "1784",
      identityVerified: true,
      metricSemantics: "exact",
    }) as unknown as AudienceReading;
  const account = {
    id: "ig",
    platform: "instagram",
    handle: "gearuptofit",
    label: "GearUpToFit",
  } as never;
  it("raises a medium finding for a verified week-over-week drop of 50 followers", () => {
    const out = audienceObservations({
      accounts: [account],
      readings: [
        reading("a", "2026-11-19T10:00:00Z", 5000),
        reading("b", "2026-11-27T10:00:00Z", 4940),
      ],
      now: NOW,
    });
    expect(out.observations).toHaveLength(1);
    expect(out.observations[0]).toMatchObject({
      groupKey: `audience-drop|ig|${isoWeek(NOW)}`,
      title: "Lost 60 followers this week: GearUpToFit (instagram)",
      severity: "medium",
    });
  });
  it("ignores small moves and growth", () => {
    const small = audienceObservations({
      accounts: [account],
      readings: [
        reading("a", "2026-11-19T10:00:00Z", 5000),
        reading("b", "2026-11-27T10:00:00Z", 4990),
      ],
      now: NOW,
    });
    expect(small.observations).toHaveLength(0);
  });
});

describe("the sweep reads provider snapshots and refreshes only when unlocked", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    localStorage.clear();
    provider.search.mockReset();
    provider.probe.mockReset();
    provider.manifest.mockReset();
    await Promise.all([db.decisions.clear(), db.websites.clear(), db.syncMeta.clear()]);
    await db.websites.bulkPut(websites);
  });
  afterEach(() => vi.useRealTimers());

  it("turns a saved WordPress noindex reading into a finding without any provider call when locked", async () => {
    await writeSnapshot("private:wp-fleet-v1", { gear: { probe: probe({ noindex: true }) } });
    await runSignalSweep({ force: true });
    expect(provider.probe).not.toHaveBeenCalled();
    expect(provider.search).not.toHaveBeenCalled();
    const titles = (await db.decisions.toArray()).map((d) => d.title);
    expect(titles).toContain("Homepage tells search engines not to index it: GearUpToFit");
  });

  it("records nothing when a background provider call is refused", async () => {
    localStorage.setItem("mc-owner-passcode", "secret");
    await writeSnapshot("private:wp-fleet-v1", {});
    await writeSnapshot(SEARCH_SNAPSHOT_KEY, null as never, 0);
    provider.search.mockRejectedValue(new Error("Cloudflare Access required"));
    provider.probe.mockRejectedValue(new Error("Cloudflare Access required"));
    provider.manifest.mockRejectedValue(new Error("Cloudflare Access required"));
    const result = await runSignalSweep({ force: true });
    expect(result.ran).toBe(true);
    expect(provider.search).toHaveBeenCalledWith({ data: { days: 28 } });
    expect(provider.probe).toHaveBeenCalled();
    expect(await db.decisions.count()).toBe(0);
  });

  it("the Search page saves its 28-day data under the key the sweep reads", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "../../components/growth/SearchPerformanceDashboard.tsx"),
      "utf8",
    );
    expect(source).toContain(`"${SEARCH_SNAPSHOT_KEY}"`);
  });
});
