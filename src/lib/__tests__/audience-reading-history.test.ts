import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AudienceAccount, AudienceReading } from "../db";

const state = vi.hoisted(() => ({
  accounts: new Map<string, any>(),
  readings: new Map<string, any>(),
  health: new Map<string, any>(),
  dirty: vi.fn(),
  push: vi.fn(),
  collect: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  genId: () => crypto.randomUUID(),
  db: {
    audienceAccounts: {
      toArray: async () => structuredClone([...state.accounts.values()]),
      update: async (id: string, patch: any) => {
        const row = state.accounts.get(id);
        if (!row) return 0;
        state.accounts.set(id, { ...row, ...patch });
        return 1;
      },
    },
    audienceReadings: {
      toArray: async () => structuredClone([...state.readings.values()]),
      where: () => ({
        equals: (accountId: string) => ({
          toArray: async () =>
            structuredClone(
              [...state.readings.values()].filter((row) => row.accountId === accountId),
            ),
        }),
      }),
      put: async (row: any) => {
        state.readings.set(row.id, structuredClone(row));
      },
      bulkDelete: async (ids: string[]) => {
        ids.forEach((id) => state.readings.delete(id));
      },
    },
    syncHealth: {
      get: async (id: string) => state.health.get(id),
      put: async (row: any) => {
        state.health.set(row.id, row);
      },
    },
  },
}));
vi.mock("@/lib/cloudSync", () => ({
  markCloudRecordDirty: state.dirty,
  queueCloudPush: state.push,
}));
vi.mock("@/lib/controlCenter.functions", () => ({
  collectAudience: state.collect,
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  rankStories: vi.fn(),
}));

import { runAudienceCollector } from "../controlCenter";
import { audienceMeasurementSummary, duplicateAudienceReadingIds } from "../audienceMeasurements";

const account = (id: string): AudienceAccount => ({
  id,
  platform: "github",
  handle: id,
  url: `https://github.com/${id}`,
  createdAt: "2026-10-01T00:00:00Z",
});
let followers = 100;
let clock = Date.parse("2026-11-01T01:00:00Z");

function observation(accountId: string) {
  return {
    accountId,
    followers,
    posts: null,
    status: "ok" as const,
    method: "official-api" as const,
    provider: "GitHub REST API",
    confidence: "high" as const,
    evidence: "test",
    approximate: false,
    identityVerified: true,
    capturedAt: new Date(clock).toISOString(),
    sourceUrl: `https://github.com/${accountId}`,
    verifiedHandle: accountId,
    providerAccountId: `id-${accountId}`,
    metricSemantics: "exact" as const,
  };
}

beforeEach(() => {
  state.accounts.clear();
  state.readings.clear();
  state.health.clear();
  state.dirty.mockReset();
  state.push.mockReset();
  state.collect.mockReset();
  state.collect.mockImplementation(async ({ data }: any) => ({
    readings: data.accounts.map((a: any) => observation(a.id)),
  }));
  followers = 100;
  clock = Date.parse("2026-11-01T01:00:00Z");
  try {
    localStorage.clear();
  } catch {
    /* storage polyfill */
  }
});

describe("audience reading history (AU-1)", () => {
  it("keeps one reading per UTC day when refreshed every 8 hours", async () => {
    state.accounts.set("a", account("a"));
    for (let i = 0; i < 10; i++) {
      await runAudienceCollector();
      clock += 8 * 3_600_000;
      followers += 25;
    }
    const rows = [...state.readings.values()].sort((x, y) =>
      x.capturedAt.localeCompare(y.capturedAt),
    );
    const days = rows.map((row) => row.capturedAt.slice(0, 10));
    // 10 refreshes from Nov 1 01:00 every 8h end on Nov 4 01:00: four UTC days.
    expect(days).toEqual(["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"]);
    // The last refresh of each day wins that day's row.
    expect(rows.map((row) => row.followers)).toEqual([150, 225, 300, 325]);
    const summary = audienceMeasurementSummary(rows, { lastStatus: "ok" }, clock);
    // Growth compares with the latest reading at least 20h older (Nov 2, 17:00).
    expect(summary.delta).toBe(325 - 225);
  });
});

describe("deterministic reading identity across devices (IN-4)", () => {
  it("gives the same id to the same profile, identity and UTC day on any device", async () => {
    state.accounts.set("a", account("a"));
    await runAudienceCollector();
    const first = [...state.readings.keys()];
    // A second device with an empty local history refreshes 20 minutes later.
    state.readings.clear();
    clock += 20 * 60_000;
    followers = 101;
    await runAudienceCollector();
    expect([...state.readings.keys()]).toEqual(first);
  });

  it("does not let a different identity overwrite the same day's row", async () => {
    state.accounts.set("a", account("a"));
    await runAudienceCollector();
    state.collect.mockImplementationOnce(async ({ data }: any) => ({
      readings: data.accounts.map((a: any) => ({
        ...observation(a.id),
        providerAccountId: "renamed",
      })),
    }));
    clock += 60_000;
    await runAudienceCollector();
    expect(state.readings.size).toBe(2);
  });

  it("compares growth with a reading at least 20 hours older and reports the window", () => {
    const row = (id: string, capturedAt: string, count: number): AudienceReading => ({
      id,
      accountId: "a",
      capturedAt,
      followers: count,
      status: "ok",
      method: "official-api",
      provider: "GitHub REST API",
      providerAccountId: "1",
      identityVerified: true,
      metricSemantics: "exact",
    });
    const rows = [
      row("week", "2026-10-27T09:00:00Z", 900),
      row("devA", "2026-11-03T09:00:00Z", 1000),
      row("devB", "2026-11-03T09:20:00Z", 1000),
    ];
    const summary = audienceMeasurementSummary(
      rows,
      { lastStatus: "ok" },
      Date.parse("2026-11-03T10:00:00Z"),
    );
    expect(summary.previous?.id).toBe("week");
    expect(summary.delta).toBe(100);
    expect(summary.windowDays).toBeCloseTo(7.01, 1);
  });

  it("finds legacy same-day duplicates and keeps only the newest per identity and day", () => {
    const row = (
      id: string,
      capturedAt: string,
      extra: Partial<AudienceReading> = {},
    ): AudienceReading => ({
      id,
      accountId: "a",
      capturedAt,
      followers: 1,
      status: "ok",
      method: "official-api",
      provider: "GitHub REST API",
      providerAccountId: "1",
      identityVerified: true,
      metricSemantics: "exact",
      ...extra,
    });
    const ids = duplicateAudienceReadingIds([
      row("old-morning", "2026-11-03T08:00:00Z"),
      row("old-evening", "2026-11-03T20:00:00Z"),
      row("other-identity", "2026-11-03T09:00:00Z", { providerAccountId: "2" }),
      row("next-day", "2026-11-04T01:00:00Z"),
      row("failure", "2026-11-03T21:00:00Z", { status: "unavailable", followers: null }),
    ]);
    expect(ids).toEqual(["old-morning"]);
  });

  it("removes legacy duplicate rows once and marks the deletes for cloud sync", async () => {
    state.accounts.set("a", account("a"));
    const legacy = (id: string, capturedAt: string) => ({ ...observation("a"), id, capturedAt });
    state.readings.set("legacy-1", legacy("legacy-1", "2026-10-20T08:00:00Z"));
    state.readings.set("legacy-2", legacy("legacy-2", "2026-10-20T19:00:00Z"));
    await runAudienceCollector();
    expect(state.readings.has("legacy-1")).toBe(false);
    expect(state.readings.has("legacy-2")).toBe(true);
    expect(state.dirty).toHaveBeenCalledWith("audienceReadings", "legacy-1", "delete");
  });
});

describe("audience refresh batching (AU-12)", () => {
  it("checks only the requested profiles, at most 10 per call and 2 calls at a time", async () => {
    for (let i = 0; i < 25; i++) state.accounts.set(`p${i}`, account(`p${i}`));
    let inFlight = 0;
    let peak = 0;
    const sizes: number[] = [];
    state.collect.mockImplementation(async ({ data }: any) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      sizes.push(data.accounts.length);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return { readings: data.accounts.map((a: any) => observation(a.id)) };
    });
    const all = await runAudienceCollector();
    expect(all.updated).toBe(25);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(10);
    expect(peak).toBe(2);

    sizes.length = 0;
    const one = await runAudienceCollector(["p3"]);
    expect(one.updated).toBe(1);
    expect(sizes).toEqual([1]);
  });
});
