// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision, type Website } from "../db";
import type { SearchPerformance, SiteSearch } from "../searchPerformance";
import type { WpProbe } from "../wpProbe";
import { writeSnapshot } from "../snapshotCache";
import { applyObservations, reconcileDecisions } from "../decisions";

// Provider findings clear only on honest evidence:
// - a Google or Bing outage never reads as "no problems" for that engine
// - a device-local reading never clears (or reopens) a finding another device
//   settled from newer evidence, so two open devices never undo each other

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
  runSignalSweep,
  SEARCH_SNAPSHOT_KEY,
  searchObservations,
  wordpressObservations,
} from "../signalSweep";

const NOW = new Date("2026-11-27T12:00:00Z");
const HOST = "gearuptofit.com";
const WP_FLEET = "private:wp-fleet-v1";

const websites = [
  {
    id: "gear",
    name: "GearUpToFit",
    url: "https://gearuptofit.com",
    status: "active",
    tags: ["wordpress"],
  },
] as unknown as Website[];

const engine = (
  current: number,
  previous: number,
  queries: { key: string; position: number; impressions: number }[] = [],
) => ({
  daily: [],
  current: { clicks: current, impressions: current * 20, ctr: 0.05, position: 9 },
  previous: { clicks: previous, impressions: previous * 20, ctr: 0.05, position: 8 },
  topQueries: queries.map((q) => ({ ...q, clicks: 3, ctr: 0.003 })),
  topPages: [],
});
const crawl = { inIndex: 50, crawled: 60, errors4xx: 0, errors5xx: 0, date: "2026-11-26" };
const site = (patch: Partial<SiteSearch>): SiteSearch => ({
  host: HOST,
  google: null,
  bing: null,
  crawl: null,
  errors: [],
  ...patch,
});
const perf = (sites: SiteSearch[], errors: string[] = []): SearchPerformance => ({
  generatedAt: "2026-11-27T06:00:00Z",
  days: 28,
  range: { start: "2026-10-28", end: "2026-11-24" },
  sites,
  errors,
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

/** An open finding raised from a reading well before the snapshots used below. */
const openFinding = (groupKey: string, patch: Partial<Decision> = {}): Decision => ({
  id: groupKey,
  title: groupKey,
  context: "seeded",
  source: "seo",
  severity: "high",
  status: "open",
  groupKey,
  occurrences: 1,
  regressions: 0,
  lastSeenOn: "2026-11-20",
  evidenceAt: "2026-11-20T06:00:00.000Z",
  createdAt: "2026-11-20T06:00:00.000Z",
  updatedAt: "2026-11-20T06:00:00.000Z",
  ...patch,
});

const reconcileWith = (out: ReturnType<typeof searchObservations>) =>
  reconcileDecisions({
    observations: out.observations,
    completeScopes: out.completeScopes,
    completePrefixes: out.completePrefixes,
    now: NOW,
  });

const statusOf = async (id: string) => (await db.decisions.get(id))?.status;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  provider.search.mockReset();
  provider.probe.mockReset();
  provider.manifest.mockReset();
  provider.manifest.mockRejectedValue(new Error("offline"));
  await Promise.all([
    db.decisions.clear(),
    db.websites.clear(),
    db.syncMeta.clear(),
    db.auditLog.clear(),
    db.tasks.clear(),
  ]);
  await db.websites.bulkPut(websites);
  await writeSnapshot(WP_FLEET, {});
  await writeSnapshot("private:wp-probe-sweep-v1", {});
  await writeSnapshot(SEARCH_SNAPSHOT_KEY, null as never, 0);
});
afterEach(() => vi.useRealTimers());

describe("Search Console and Bing completeness is per engine", () => {
  const BING_DOWN =
    "Bing: Bing sites 500 – Bing is temporarily refusing requests; try Refresh in a minute";

  it("a global Bing error leaves every Bing finding open", async () => {
    const out = searchObservations({
      perf: perf([site({ google: engine(100, 100) })], [BING_DOWN]),
      websites,
      now: NOW,
    });
    expect([...out.completePrefixes.keys()].some((key) => key.includes("bing"))).toBe(false);
    expect(out.completePrefixes.has(`search-drop|${HOST}|google`)).toBe(true);
    await db.decisions.bulkPut([
      openFinding(`search|${HOST}|bing-5xx`),
      openFinding(`search-drop|${HOST}|bing`),
      openFinding(`search-drop|${HOST}|google`),
    ]);
    expect(await reconcileWith(out)).toBe(1);
    expect(await statusOf(`search|${HOST}|bing-5xx`)).toBe("open");
    expect(await statusOf(`search-drop|${HOST}|bing`)).toBe("open");
    expect(await statusOf(`search-drop|${HOST}|google`)).toBe("cleared");
  });

  it("a global Google error leaves every Google finding open and still clears Bing ones", async () => {
    const out = searchObservations({
      perf: perf([site({ bing: engine(100, 100), crawl })], ["Google: Search Console sites 503"]),
      websites,
      now: NOW,
    });
    await db.decisions.bulkPut([
      openFinding(`search-drop|${HOST}|google`),
      openFinding(`search|${HOST}|quick-win`, { severity: "low" }),
      openFinding(`search|${HOST}|bing-5xx`),
    ]);
    await reconcileWith(out);
    expect(await statusOf(`search-drop|${HOST}|google`)).toBe("open");
    expect(await statusOf(`search|${HOST}|quick-win`)).toBe("open");
    expect(await statusOf(`search|${HOST}|bing-5xx`)).toBe("cleared");
  });

  it("Bing click data without a crawl report never clears crawl findings", async () => {
    const out = searchObservations({
      perf: perf([site({ bing: engine(100, 100) })]),
      websites,
      now: NOW,
    });
    expect(out.completePrefixes.has(`search-drop|${HOST}|bing`)).toBe(true);
    expect(out.completePrefixes.has(`search|${HOST}|bing-5xx`)).toBe(false);
  });

  it("a per-site error for one engine blocks only that engine", () => {
    const out = searchObservations({
      perf: perf([
        site({
          google: engine(100, 100),
          bing: engine(100, 100),
          crawl,
          errors: ["Bing: GetCrawlStats 500"],
        }),
      ]),
      websites,
      now: NOW,
    });
    expect(out.completePrefixes.has(`search-drop|${HOST}|google`)).toBe(true);
    expect(out.completePrefixes.has(`search-drop|${HOST}|bing`)).toBe(false);
  });

  it("an error that names neither engine clears nothing", () => {
    const out = searchObservations({
      perf: perf(
        [site({ google: engine(100, 100), bing: engine(100, 100), crawl })],
        ["Unexpected response"],
      ),
      websites,
      now: NOW,
    });
    expect(out.completePrefixes.size).toBe(0);
  });

  it("the sweep keeps a Bing finding open when the saved Search data carries a Bing outage", async () => {
    await writeSnapshot(
      SEARCH_SNAPSHOT_KEY,
      perf([site({ google: engine(100, 100) })], [BING_DOWN]),
    );
    await db.decisions.put(openFinding(`search|${HOST}|bing-5xx`));
    await runSignalSweep({ force: true });
    expect(await statusOf(`search|${HOST}|bing-5xx`)).toBe("open");
  });

  it("keeps one page-2 finding per site and refreshes it when the top query changes", async () => {
    const withQuery = (key: string) =>
      searchObservations({
        perf: perf([
          site({ google: engine(500, 500, [{ key, position: 8.2, impressions: 1240 }]) }),
        ]),
        websites,
        now: NOW,
      });
    await applyObservations(withQuery("running shoes").observations, { now: NOW });
    const next = withQuery("trail shoes");
    await applyObservations(next.observations, { now: NOW });
    await reconcileWith(next);
    const rows = await db.decisions.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      groupKey: `search|${HOST}|quick-win`,
      status: "open",
      regressions: 0,
    });
    expect(rows[0].recommendation).toContain("trail shoes");
  });

  it("an acted page-2 finding is never a failed fix when another query takes its place", async () => {
    const withQuery = (key: string) =>
      searchObservations({
        perf: perf([
          site({ google: engine(500, 500, [{ key, position: 8.2, impressions: 1240 }]) }),
        ]),
        websites,
        now: NOW,
      }).observations;
    await db.decisions.put(
      openFinding(`search|${HOST}|quick-win`, {
        severity: "low",
        status: "acted",
        linkedTaskId: "t1",
        cooldownUntil: "2026-12-20T00:00:00.000Z",
      }),
    );
    await db.tasks.put({
      id: "t1",
      title: "Refresh",
      priority: "low",
      status: "done",
      dueDate: "",
      category: "seo",
      description: "",
      linkedProject: "gear",
      subtasks: [],
      createdAt: "2026-11-01T00:00:00Z",
      completedAt: "2026-11-02T00:00:00Z",
    } as never);
    await applyObservations(withQuery("trail shoes"), { now: NOW });
    expect(await statusOf(`search|${HOST}|quick-win`)).toBe("acted");
  });
});

describe("WordPress plugin checks", () => {
  it("a plugin check of one site never clears another site whose id starts the same", async () => {
    const both = [
      ...websites,
      {
        id: "gear2",
        name: "Gear Two",
        url: "https://gear-two.example",
        status: "active",
        tags: ["wordpress"],
      },
    ] as unknown as Website[];
    const out = wordpressObservations({
      websites: both,
      fleet: {
        gear: { plugins: [{ update: "none" }] as never, lastChecked: "2026-11-27T08:00:00Z" },
      },
      sweepProbes: {},
      now: NOW,
    });
    await db.decisions.put(openFinding("wp-plugins|gear2", { source: "site" }));
    await reconcileDecisions({
      observations: out.observations,
      completeScopes: out.completeScopes,
      completePrefixes: out.completePrefixes,
      now: NOW,
    });
    expect(await statusOf("wp-plugins|gear2")).toBe("open");
  });
});

describe("WordPress readings settle each check on its own", () => {
  const outageProbe = (checkedAt: string) =>
    probe({ ok: false, status: null, finalUrl: null, error: "No response within 9 s", checkedAt });

  it("a site that is down clears none of its other findings", () => {
    const out = wordpressObservations({
      websites,
      fleet: {},
      // The sweep's own outage, already confirmed by an earlier failed check.
      sweepProbes: {
        gear: { ...outageProbe("2026-11-27T08:00:00Z"), outageSince: "2026-11-27T07:30:00Z" },
      },
      now: NOW,
    });
    expect(out.observations.map((o) => o.groupKey)).toEqual(["wp|gear|unreachable"]);
    expect(out.completePrefixes.size).toBe(0);
  });

  it("an unreadable robots.txt or redirect check never clears those findings", () => {
    const out = wordpressObservations({
      websites,
      fleet: {
        gear: {
          probe: probe({
            robots: { found: false, blocksAll: null, sitemapLinks: 0 },
            httpsRedirect: null,
          }),
        },
      },
      sweepProbes: {},
      now: NOW,
    });
    expect(out.completePrefixes.has("wp|gear|noindex")).toBe(true);
    expect(out.completePrefixes.has("wp|gear|unreachable")).toBe(true);
    expect(out.completePrefixes.has("wp|gear|robots")).toBe(false);
    expect(out.completePrefixes.has("wp|gear|https")).toBe(false);
  });

  it("one failed check on the WordPress page is not an outage until a second check agrees", () => {
    const pageOnly = wordpressObservations({
      websites,
      fleet: { gear: { probe: outageProbe("2026-11-27T09:00:00Z") } },
      sweepProbes: {},
      now: NOW,
    });
    expect(pageOnly.observations).toEqual([]);
    const agreed = wordpressObservations({
      websites,
      fleet: { gear: { probe: outageProbe("2026-11-27T09:00:00Z") } },
      sweepProbes: { gear: outageProbe("2026-11-27T07:00:00Z") },
      now: NOW,
    });
    expect(agreed.observations.map((o) => o.groupKey)).toEqual(["wp|gear|unreachable"]);
  });

  it("the sweep re-checks a site the WordPress page just saw failing", async () => {
    localStorage.setItem("mc-owner-passcode", "secret");
    provider.search.mockRejectedValue(new Error("offline"));
    await writeSnapshot(WP_FLEET, { gear: { probe: outageProbe("2026-11-27T11:00:00Z") } });
    provider.probe.mockImplementation(async ({ data }: { data: { urls: string[] } }) =>
      data.urls.map((url) => probe({ url, checkedAt: NOW.toISOString() })),
    );
    await runSignalSweep({ force: true });
    expect(provider.probe).toHaveBeenCalledTimes(1);
    expect((await db.decisions.toArray()).map((d) => d.groupKey)).not.toContain(
      "wp|gear|unreachable",
    );
  });
});

describe("two devices with their own WordPress readings", () => {
  const deviceReading = (patch: Partial<WpProbe>) =>
    writeSnapshot(WP_FLEET, { gear: { probe: probe(patch) } });
  const noindexFinding = async () =>
    (await db.decisions.toArray()).find((d) => d.groupKey === "wp|gear|noindex");

  it("an older reading on another device never clears a finding raised from newer evidence", async () => {
    vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
    await deviceReading({ noindex: true, checkedAt: "2026-11-27T09:30:00Z" }); // device A
    await runSignalSweep({ force: true });
    expect((await noindexFinding())?.status).toBe("open");

    vi.setSystemTime(new Date("2026-11-27T10:40:00Z"));
    await deviceReading({ noindex: false, checkedAt: "2026-11-26T14:00:00Z" }); // device B, yesterday
    await runSignalSweep({ force: true });
    expect((await noindexFinding())?.status).toBe("open");

    vi.setSystemTime(new Date("2026-11-27T11:20:00Z"));
    await deviceReading({ noindex: true, checkedAt: "2026-11-27T09:30:00Z" }); // device A again
    await runSignalSweep({ force: true });
    const finding = await noindexFinding();
    expect(finding).toMatchObject({ status: "open", regressions: 0 });
    const audit = (await db.auditLog.toArray()).map((entry) => entry.label);
    expect(audit.filter((label) => /^(Cleared|Regression)/.test(label))).toEqual([]);
  });

  it("a newer reading clears with its own date, and an older reading never reopens it", async () => {
    vi.setSystemTime(new Date("2026-11-26T09:00:00Z"));
    await deviceReading({ noindex: true, checkedAt: "2026-11-26T08:00:00Z" }); // device A
    await runSignalSweep({ force: true });

    vi.setSystemTime(new Date("2026-11-27T12:00:00Z"));
    await deviceReading({ noindex: false, checkedAt: "2026-11-26T14:00:00Z" }); // device B, newer
    await runSignalSweep({ force: true });
    expect(await noindexFinding()).toMatchObject({
      status: "cleared",
      resolutionNote:
        "Cleared automatically: WordPress no longer reports this (checked 2026-11-26).",
    });

    vi.setSystemTime(new Date("2026-11-27T12:40:00Z"));
    await deviceReading({ noindex: true, checkedAt: "2026-11-26T08:00:00Z" }); // device A, still its old reading
    await runSignalSweep({ force: true });
    expect(await noindexFinding()).toMatchObject({ status: "cleared", regressions: 0 });

    // A genuinely newer sighting does reopen it.
    vi.setSystemTime(new Date("2026-11-27T13:20:00Z"));
    await deviceReading({ noindex: true, checkedAt: "2026-11-27T13:00:00Z" });
    await runSignalSweep({ force: true });
    expect(await noindexFinding()).toMatchObject({ status: "open", regressions: 1 });
  });

  it("a rescan of the same reading writes nothing", async () => {
    await deviceReading({ noindex: true, checkedAt: "2026-11-27T09:30:00Z" });
    await runSignalSweep({ force: true });
    const before = JSON.stringify(await noindexFinding());
    vi.setSystemTime(new Date("2026-11-27T12:40:00Z"));
    await runSignalSweep({ force: true });
    expect(JSON.stringify(await noindexFinding())).toBe(before);
  });
});

describe("background WordPress checks", () => {
  const two = [
    ...websites,
    {
      id: "fit",
      name: "FitSite",
      url: "https://fit.example",
      status: "active",
      tags: ["wordpress"],
    },
  ] as unknown as Website[];
  // The probe server caches each site's result for 15 minutes, failures included,
  // so a confirming check has to come from a later pass.
  const outage = (url: string) =>
    probe({
      url,
      ok: false,
      status: null,
      finalUrl: null,
      error: "No response within 9 s",
      checkedAt: new Date().toISOString(),
    });
  const healthy = (url: string) =>
    probe({ url, finalUrl: url, checkedAt: new Date().toISOString() });
  const unreachable = async () =>
    (await db.decisions.toArray()).map((d) => d.groupKey).includes("wp|fit|unreachable");

  beforeEach(async () => {
    localStorage.setItem("mc-owner-passcode", "secret");
    provider.search.mockRejectedValue(new Error("offline"));
    await db.websites.bulkPut(two);
  });

  it("checks one site per call, and one failed check raises nothing", async () => {
    let fitCalls = 0;
    provider.probe.mockImplementation(async ({ data }: { data: { urls: string[] } }) =>
      data.urls.map((url) => {
        if (!url.includes("fit.example")) return healthy(url);
        fitCalls++;
        return fitCalls === 1 ? outage(url) : healthy(url);
      }),
    );
    await runSignalSweep({ force: true });
    expect(provider.probe.mock.calls).toHaveLength(2);
    expect(provider.probe.mock.calls.every(([arg]) => arg.data.urls.length === 1)).toBe(true);
    expect(await unreachable()).toBe(false);
    // Too soon for an independent second check: the site is not probed again yet.
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 60_000));
    await runSignalSweep({ force: true });
    expect(fitCalls).toBe(1);
    // Next pass: the second check finds the site up, so it never becomes a finding.
    vi.setSystemTime(new Date(NOW.getTime() + 30 * 60_000));
    await runSignalSweep({ force: true });
    expect(fitCalls).toBe(2);
    expect(await unreachable()).toBe(false);
  });

  it("raises 'not responding' after two failed checks taken at different times", async () => {
    provider.probe.mockImplementation(async ({ data }: { data: { urls: string[] } }) =>
      data.urls.map((url) => (url.includes("fit.example") ? outage(url) : healthy(url))),
    );
    await runSignalSweep({ force: true });
    expect(await unreachable()).toBe(false);
    vi.setSystemTime(new Date(NOW.getTime() + 30 * 60_000));
    await runSignalSweep({ force: true });
    expect(await unreachable()).toBe(true);
  });
});
