// @vitest-environment jsdom
// MERGE-3 / LOOP-R3: one site problem is one finding. The email Worker's site-health SEO issue
// and the sweep's WordPress check report the same homepage noindex, robots.txt block or
// outage; they share one finding, and the email does not count it again.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision } from "../db";
import { writeSnapshot } from "../snapshotCache";
import type { WpProbe } from "../wpProbe";
import {
  actOnDecision,
  findingsToDecide,
  ignoreDecision,
  mergeDuplicateDecisions,
} from "../decisions";
import { stableBootstrapId } from "../bootstrapIdentity";
import { ensureSeoActionTask, seoActionTaskId } from "../seoActionTasks";

vi.mock("@/lib/growthData.functions", () => ({
  getSearchPerformance: vi.fn(async () => {
    throw new Error("offline");
  }),
}));
vi.mock("@/lib/wpProbe.functions", () => ({
  probeWordPressSites: vi.fn(async () => {
    throw new Error("offline");
  }),
}));
vi.mock("@/lib/cloudflareControl.functions", () => ({
  getCloudflareManifest: vi.fn(async () => {
    throw new Error("offline");
  }),
  getCloudflareInventoryPart: vi.fn(),
}));

import { runSignalSweep } from "../signalSweep";
import { applyCollectedResults } from "../backgroundJobs/applyCollected";
import { nextSiteHealth } from "../backgroundJobs/siteHealth";
import { collectedAlerts } from "../backgroundJobs/briefingMerge";
import { buildMorningBriefing, sourceFromBackupRecords } from "../morningBriefing/model";

const NOW = new Date("2026-11-27T12:00:00Z");
const site = { id: "gear", name: "GearUpToFit", url: "https://gearuptofit.com" };
type ProbePatch = Partial<Pick<WpProbe, "ok" | "status" | "noindex" | "robots" | "error">>;
const probe = (checkedAt: string, patch: ProbePatch = {}) =>
  ({
    url: site.url,
    ok: true,
    status: 200,
    finalUrl: `${site.url}/`,
    server: "nginx",
    noindex: false,
    httpsRedirect: true,
    robots: { found: true, blocksAll: false, sitemapLinks: 1 },
    sitemapUrl: `${site.url}/sitemap.xml`,
    error: null,
    checkedAt,
    ...patch,
  }) as unknown as WpProbe;

/** Two unattended Worker probes in a row agree, so its site-health issue is confirmed. */
async function workerConfirms(patch: ProbePatch) {
  const first = nextSiteHealth(
    site,
    probe("2026-11-27T03:17:00Z", patch),
    undefined,
    new Date("2026-11-27T03:17:00Z"),
  );
  const second = nextSiteHealth(
    site,
    probe("2026-11-27T03:32:00Z", patch),
    first,
    new Date("2026-11-27T03:32:00Z"),
  );
  const bundle = { siteHealth: { at: second.checkedAt, sites: { [site.id]: second } } };
  await applyCollectedResults(bundle as never);
  return bundle;
}
const open = async () =>
  (await db.decisions.toArray()).filter((d) => !d.mergedInto && d.status === "open");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  await Promise.all([
    db.decisions.clear(),
    db.websites.clear(),
    db.seoIssues.clear(),
    db.syncMeta.clear(),
    db.syncHealth.clear(),
    db.seoActions.clear(),
    db.tasks.clear(),
  ]);
  await db.websites.put({ ...site, status: "active", tags: ["wordpress"] } as never);
  await writeSnapshot("private:wp-probe-sweep-v1", {});
});
afterEach(() => vi.useRealTimers());

describe("one site problem, one finding", () => {
  it.each([
    ["noindex", { noindex: true }, { noindex: true }],
    [
      "robots.txt blocking every crawler",
      { robots: { found: true, blocksAll: true, sitemapLinks: 0 } },
      { robots: { found: true, blocksAll: true, sitemapLinks: 0 } },
    ],
  ] as const)("%s seen by the Worker and the WordPress check", async (_name, worker, wordpress) => {
    await workerConfirms(worker as ProbePatch);
    await writeSnapshot("private:wp-fleet-v1", {
      gear: { probe: probe("2026-11-27T09:00:00Z", wordpress as ProbePatch) },
    });
    await runSignalSweep({ force: true, now: NOW });
    await runSignalSweep({ force: true, now: NOW });
    expect(await open()).toHaveLength(1);
    expect(findingsToDecide(await db.decisions.toArray(), "2026-11-27")).toBe(1);
  });

  it("an outage seen by the Worker and by two WordPress checks", async () => {
    const down = { ok: false, status: 503, error: "Service unavailable" } as ProbePatch;
    await workerConfirms(down);
    await writeSnapshot("private:wp-fleet-v1", {
      gear: { probe: probe("2026-11-27T09:00:00Z", down) },
    });
    await writeSnapshot("private:wp-probe-sweep-v1", { gear: probe("2026-11-27T10:00:00Z", down) });
    await runSignalSweep({ force: true, now: NOW });
    expect((await open()).map((d) => d.severity)).toEqual(["critical"]);
  });

  it("a finding the owner already ignored is the one the second source updates", async () => {
    await writeSnapshot("private:wp-fleet-v1", {
      gear: { probe: probe("2026-11-27T09:00:00Z", { noindex: true }) },
    });
    await runSignalSweep({ force: true, now: NOW });
    const [finding] = await open();
    await ignoreDecision(finding, "Staging copy, noindex on purpose");
    await workerConfirms({ noindex: true });
    await runSignalSweep({ force: true, now: NOW });
    expect(await open()).toHaveLength(0);
    expect((await db.decisions.toArray()).map((d) => d.status)).toEqual(["ignored"]);
  });

  it("acting on the one finding links the SEO action planned for the Worker's issue", async () => {
    await workerConfirms({ noindex: true });
    const issueId = await stableBootstrapId("site-health-v1", `${site.id}|noindex`);
    await db.seoActions.put({
      id: "fix-noindex",
      websiteId: site.id,
      issueId,
      title: "Remove noindex",
      priority: "critical",
      status: "ready",
      rationale: "r",
      expectedMechanism: "m",
      rollback: "b",
      validation: "v",
      source: "issue",
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    } as never);
    await ensureSeoActionTask("fix-noindex");
    await writeSnapshot("private:wp-fleet-v1", {
      gear: { probe: probe("2026-11-27T09:00:00Z", { noindex: true }) },
    });
    await runSignalSweep({ force: true, now: NOW });
    const [finding] = await open();
    expect(await actOnDecision(finding)).toBe(seoActionTaskId("fix-noindex"));
  });

  it("copies two devices created before they synced fold into one, keeping the owner's decision", async () => {
    const row = (patch: Partial<Decision>): Decision => ({
      id: "x",
      title: "x",
      context: "x",
      source: "seo",
      severity: "critical",
      status: "open",
      occurrences: 1,
      groupKey: "wp|gear|noindex",
      createdAt: "2026-11-20T09:00:00.000Z",
      updatedAt: "2026-11-20T09:00:00.000Z",
      ...patch,
    });
    await db.decisions.bulkPut([
      row({
        id: "laptop",
        status: "ignored",
        resolutionNote: "On purpose",
        updatedAt: "2026-11-21T09:00:00.000Z",
      }),
      row({
        id: "phone",
        groupKey: "seo|gear|indexing|homepage is set to noindex",
        createdAt: "2026-11-22T09:00:00.000Z",
        updatedAt: "2026-11-22T09:00:00.000Z",
      }),
    ]);
    expect(await mergeDuplicateDecisions(NOW)).toBe(1);
    expect(await db.decisions.get("laptop")).toMatchObject({
      status: "ignored",
      resolutionNote: "On purpose",
    });
    expect(await db.decisions.get("phone")).toMatchObject({
      status: "cleared",
      mergedInto: "laptop",
    });
  });

  it("clears once neither source reports it", async () => {
    await workerConfirms({ noindex: true });
    await writeSnapshot("private:wp-fleet-v1", {
      gear: { probe: probe("2026-11-27T09:00:00Z", { noindex: true }) },
    });
    await runSignalSweep({ force: true, now: NOW });
    const later = new Date("2026-11-28T12:00:00Z");
    vi.setSystemTime(later);
    const pass = nextSiteHealth(
      site,
      probe("2026-11-28T03:17:00Z"),
      undefined,
      new Date("2026-11-28T03:17:00Z"),
    );
    await applyCollectedResults({
      siteHealth: { at: pass.checkedAt, sites: { [site.id]: pass } },
    } as never);
    await writeSnapshot("private:wp-fleet-v1", { gear: { probe: probe("2026-11-28T09:00:00Z") } });
    await runSignalSweep({ force: true, now: later });
    expect(await open()).toHaveLength(0);
  });
});

describe("the email (LOOP-R3)", () => {
  it("lists the problem once as a finding and does not count the Worker's alert again as an SEO issue", async () => {
    const bundle = await workerConfirms({ noindex: true });
    await writeSnapshot("private:wp-fleet-v1", {
      gear: { probe: probe("2026-11-27T09:00:00Z", { noindex: true }) },
    });
    await runSignalSweep({ force: true, now: NOW });
    const rec = (table: string, rows: { id: string }[]) =>
      Object.fromEntries(
        rows.map((r) => [`${table}::${r.id}`, { data: r as never, deleted: false }]),
      );
    const source = sourceFromBackupRecords({
      ...rec("decisions", await db.decisions.toArray()),
      ...rec("seoIssues", await db.seoIssues.toArray()),
      ...rec("websites", await db.websites.toArray()),
    });
    const briefing = buildMorningBriefing(source, {
      now: new Date("2026-11-28T05:02:00Z"),
      timeZone: "Europe/Athens",
      calendar: [],
      alerts: collectedAlerts(bundle as never, source, new Date("2026-11-27T04:00:00Z")),
    });
    expect(briefing.decisions).toHaveLength(1);
    expect(briefing.watch.map((w) => w.label)).toEqual(["GearUpToFit: homepage is set to noindex"]);
  });
});
