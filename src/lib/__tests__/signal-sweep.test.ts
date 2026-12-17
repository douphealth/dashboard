// @vitest-environment jsdom
import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision, type SEOIssue, type StreamItem } from "../db";
import { findingsToDecide } from "../decisions";
import {
  cloudAllowsAutoSweep,
  runSignalSweep,
  startSignalSweepScheduler,
  type SweepSchedulerDeps,
} from "../signalSweep";

// LOOP-1: signals become findings without a click, safely.

const issue = (id: string, severity: SEOIssue["severity"] = "critical"): SEOIssue =>
  ({
    id,
    websiteId: "site-a",
    category: "indexing",
    severity,
    title: `Homepage noindex ${id}`,
    status: "open",
    observedAt: "2026-11-01T09:00:00Z",
    source: "manual",
    createdAt: "2026-11-01T09:00:00Z",
    updatedAt: "2026-11-01T09:00:00Z",
  }) as SEOIssue;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await Promise.all([
    db.decisions.clear(),
    db.seoIssues.clear(),
    db.streamItems.clear(),
    db.tasks.clear(),
    db.syncHealth.clear(),
    db.payments.clear(),
    db.websites.clear(),
    db.watchTerms.clear(),
    db.syncMeta.clear(),
    db.validations.clear(),
    db.seoActions.clear(),
  ]);
});
afterEach(() => vi.useRealTimers());

describe("automatic signal sweep", () => {
  it("turns a saved SEO issue and a verified mention into findings with no click", async () => {
    await db.seoIssues.put(issue("a"));
    await db.watchTerms.put({
      id: "w",
      term: "example.com",
      type: "domain",
      enabled: true,
      websiteId: "site-g",
      createdAt: "2026-10-01T00:00:00Z",
    });
    await db.streamItems.put({
      id: "m1",
      kind: "mention",
      title: "Best running blogs of 2026",
      url: "https://blog.example.org/best",
      source: "Blog",
      sourceId: "w",
      articleProof: verifiedBody("gearuptofit.com"),
      verification: "exact-domain",
      publishedAt: "2026-11-02T09:00:00Z",
      dateBasis: "published",
      discoveredAt: "2026-11-02T10:00:00Z",
      score: 60,
      status: "active",
    } as StreamItem);
    const result = await runSignalSweep();
    expect(result.ran).toBe(true);
    expect(result.created).toBe(2);
    const rows = await db.decisions.toArray();
    const mention = rows.find((d) => d.source === "mention");
    expect(mention?.websiteId).toBe("site-g");
    expect(mention?.recommendation).toBe(
      "Reply, amplify or request a link: Best running blogs of 2026",
    );
  });

  it("creates at most 10 new findings per pass, most severe first, and the rest later", async () => {
    await db.seoIssues.bulkPut([
      ...Array.from({ length: 12 }, (_, i) => issue(`low-${i}`, "low")),
      ...Array.from({ length: 3 }, (_, i) => issue(`crit-${i}`, "critical")),
    ]);
    const first = await runSignalSweep();
    expect(first.created).toBe(10);
    expect(first.deferred).toBe(5);
    const rows = await db.decisions.toArray();
    expect(rows.filter((d) => d.severity === "critical")).toHaveLength(3);
    const second = await runSignalSweep({ force: true });
    expect(second.created).toBe(5);
  });

  it("runs at most every 30 minutes unless forced", async () => {
    expect((await runSignalSweep()).ran).toBe(true);
    vi.setSystemTime(new Date("2026-11-03T14:20:00Z"));
    expect(await runSignalSweep()).toMatchObject({ ran: false, skipped: "throttled" });
    expect((await runSignalSweep({ force: true })).ran).toBe(true);
    vi.setSystemTime(new Date("2026-11-03T14:51:00Z"));
    expect((await runSignalSweep()).ran).toBe(true);
  });

  it("never raises a finding from a Cloudflare Access refusal (a locked device)", async () => {
    await db.syncHealth.bulkPut([
      {
        id: "mentions",
        label: "Mentions",
        status: "error",
        error: "Sign in through Cloudflare Access to refresh. No provider was contacted.",
      },
      { id: "feeds", label: "Trends", status: "error", error: "Feed timed out" },
    ]);
    await runSignalSweep();
    const rows = await db.decisions.toArray();
    expect(rows.map((d) => d.title)).toEqual(["Trends is failing to sync"]);
  });

  it("clears a sync finding only on a positive reading from the same device", async () => {
    await db.syncHealth.put({ id: "feeds", label: "Trends", status: "error", error: "timeout" });
    await runSignalSweep();
    await db.syncHealth.delete("feeds");
    await runSignalSweep({ force: true });
    expect((await db.decisions.toArray())[0].status).toBe("open");
    await db.syncHealth.put({ id: "feeds", label: "Trends", status: "ok" });
    await runSignalSweep({ force: true });
    expect((await db.decisions.toArray())[0].status).toBe("cleared");
  });

  it("clears a fixed SEO issue's finding on the next pass", async () => {
    await db.seoIssues.put(issue("a"));
    await runSignalSweep();
    await db.seoIssues.update("a", { status: "resolved" });
    const result = await runSignalSweep({ force: true });
    expect(result.cleared).toBe(1);
  });
});

describe("sweep scheduling", () => {
  function harness(overrides: Partial<SweepSchedulerDeps> = {}) {
    const runs: Array<{ force?: boolean } | undefined> = [];
    let timer: (() => void) | null = null;
    let visible: (() => void) | null = null;
    let cloud: ((status: "synced" | "syncing" | "signed-out") => void) | null = null;
    const deps: SweepSchedulerDeps = {
      run: async (opts) => {
        runs.push(opts);
      },
      cloudStatus: () => "synced",
      lastCloudSync: () => "2026-11-03T13:00:00Z",
      onCloudStatus: (callback) => {
        cloud = callback;
        callback("syncing");
        return () => undefined;
      },
      visible: () => true,
      onVisible: (callback) => {
        visible = callback;
        return () => undefined;
      },
      setTimer: (callback) => {
        timer = callback;
        return 1;
      },
      clearTimer: () => undefined,
      ...overrides,
    };
    const scheduler = startSignalSweepScheduler(deps);
    return {
      runs,
      scheduler,
      fireTimer: () => timer?.(),
      visible: () => visible?.(),
      cloud: (s: "synced" | "syncing") => cloud?.(s),
    };
  }

  it("waits for the first paint, then sweeps on visibility, cloud pulls and after collection", () => {
    const h = harness();
    h.cloud("synced");
    h.visible();
    expect(h.runs).toHaveLength(0);
    h.fireTimer();
    expect(h.runs).toEqual([undefined]);
    h.visible();
    h.cloud("syncing");
    h.cloud("synced");
    h.scheduler.afterCollection();
    expect(h.runs).toEqual([undefined, undefined, undefined, { force: true }]);
    h.scheduler.stop();
    h.visible();
    expect(h.runs).toHaveLength(4);
  });

  it("does not sweep automatically before this device first pulled the cloud copy", () => {
    expect(cloudAllowsAutoSweep("synced", null)).toBe(false);
    expect(cloudAllowsAutoSweep("syncing", "2026-11-03T13:00:00Z")).toBe(false);
    expect(cloudAllowsAutoSweep("signed-out", null)).toBe(true);
    expect(cloudAllowsAutoSweep("offline", "2026-11-03T13:00:00Z")).toBe(true);
    const h = harness({ lastCloudSync: () => null });
    h.fireTimer();
    expect(h.runs).toHaveLength(0);
  });

  it("waits for this page session's pull when this browser was connected to an account before", () => {
    // MERGE-1: after the Google hour runs out a connected browser reads as signed out, but the
    // copy here can be days old: its new findings would replace the owner's decisions on reconnect.
    const before = { remembered: true, pulledThisSession: false };
    expect(cloudAllowsAutoSweep("signed-out", "2026-11-03T13:00:00Z", before)).toBe(false);
    expect(cloudAllowsAutoSweep("offline", "2026-11-03T13:00:00Z", before)).toBe(false);
    expect(cloudAllowsAutoSweep("error", "2026-11-03T13:00:00Z", before)).toBe(false);
    const pulled = { remembered: true, pulledThisSession: true };
    expect(cloudAllowsAutoSweep("synced", "2026-11-03T13:00:00Z", pulled)).toBe(true);
    expect(cloudAllowsAutoSweep("offline", "2026-11-03T13:00:00Z", pulled)).toBe(true);
    expect(cloudAllowsAutoSweep("syncing", "2026-11-03T13:00:00Z", pulled)).toBe(false);
    // A browser never connected to cloud sync keeps sweeping on its own.
    expect(cloudAllowsAutoSweep("signed-out", null, { remembered: false, pulledThisSession: false })).toBe(true);

    let readiness = before;
    let status: "signed-out" | "synced" = "signed-out";
    const h = harness({ cloudStatus: () => status, cloudReadiness: () => readiness });
    h.fireTimer();
    h.visible();
    h.scheduler.afterCollection();
    expect(h.runs).toHaveLength(0);
    // The owner taps, the reconnect pulls, and the pass that was held back runs.
    readiness = pulled;
    status = "synced";
    h.cloud("synced");
    expect(h.runs).toEqual([undefined]);
  });
});

describe("Home findings count", () => {
  const d = (patch: Partial<Decision>): Decision => ({
    id: Math.random().toString(36),
    title: "x",
    context: "",
    source: "seo",
    severity: "high",
    status: "open",
    groupKey: "seo|x",
    occurrences: 1,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    ...patch,
  });
  it("counts open findings and deferred ones that are due, never merged copies", () => {
    expect(
      findingsToDecide(
        [
          d({}),
          d({ status: "later", deferUntil: "2026-11-03" }),
          d({ status: "later", deferUntil: "2026-11-09" }),
          d({ status: "cleared", mergedInto: "a" }),
          d({ status: "acted" }),
          d({ status: "open", mergedInto: "a" }),
        ],
        "2026-11-03",
      ),
    ).toBe(2);
  });
});

describe("forced review", () => {
  it("runs after an automatic pass already in progress instead of joining it", async () => {
    await runSignalSweep();
    vi.setSystemTime(new Date("2026-11-03T14:05:00Z"));
    const automatic = runSignalSweep();
    const forced = runSignalSweep({ force: true });
    expect((await automatic).ran).toBe(false);
    expect((await forced).ran).toBe(true);
  });
});
