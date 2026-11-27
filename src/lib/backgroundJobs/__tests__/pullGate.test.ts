// @vitest-environment jsdom
// BG-2: the app merges the Worker's results only onto current data (after its first cloud pull).
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({ status: "syncing", needsReconnect: false }));
vi.mock("@/lib/cloudSync", async (original) => ({
  ...(await original<typeof import("@/lib/cloudSync")>()),
  getCloudStatus: () => cloud.status,
  cloudNeedsReconnect: () => cloud.needsReconnect,
}));
const pull = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collectedResults.functions", () => ({ pullCollected: pull }));
const apply = vi.hoisted(() => vi.fn(async () => ({ stories: 0, mentions: 0, readings: 0, issues: 0 })));
vi.mock("@/lib/backgroundJobs/applyCollected", () => ({ applyCollectedResults: apply }));

import { prepareWorkerMerge, pullWorkerResults, readyForWorkerMerge } from "@/hooks/useBackgroundIntelligence";

beforeEach(async () => {
  await prepareWorkerMerge();
  pull.mockReset();
  apply.mockClear();
  localStorage.clear();
});

describe("Worker results merge after the device's first cloud pull (BG-2)", () => {
  it("waits while cloud sync is connecting or syncing, or when a connected device lost its session", () => {
    expect(readyForWorkerMerge("syncing", false)).toBe(false);
    expect(readyForWorkerMerge("connecting", false)).toBe(false);
    expect(readyForWorkerMerge("signed-out", true)).toBe(false);
    expect(readyForWorkerMerge("synced", false)).toBe(true);
    expect(readyForWorkerMerge("signed-out", false)).toBe(true);
  });

  it("waits for this page session's pull on a browser that was connected to an account before (MERGE-1)", async () => {
    // Before the cloud start (or right after the Google hour ran out) such a browser reads as
    // signed out with an old copy: merged Worker rows would replace newer decisions on reconnect.
    expect(readyForWorkerMerge("signed-out", false, { remembered: true, pulledThisSession: false })).toBe(false);
    expect(readyForWorkerMerge("signed-out", false, { remembered: true, pulledThisSession: true })).toBe(true);
    expect(readyForWorkerMerge("signed-out", false, { remembered: false, pulledThisSession: false })).toBe(true);
    cloud.status = "signed-out";
    localStorage.setItem("mc-cloud-user-email", "owner@example.com");
    pull.mockResolvedValue({ available: true, reason: null, at: "2026-11-20T12:00:00.000Z", bundle: { mentions: null }, jobs: {} });
    await pullWorkerResults(3_000_000_000);
    expect(pull).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("pulls and merges once ready, remembers when, and asks only for what is new next time", async () => {
    cloud.status = "syncing";
    await pullWorkerResults(1_000_000_000);
    expect(pull).not.toHaveBeenCalled();
    // Not being ready does not hold the next attempt back.
    cloud.status = "synced";
    pull.mockResolvedValue({ available: true, reason: null, at: "2026-11-20T12:00:00.000Z", bundle: { mentions: null }, jobs: {} });
    await pullWorkerResults(1_000_000_000);
    expect(pull).toHaveBeenCalledWith({ data: { since: undefined } });
    expect(apply).toHaveBeenCalledWith({ mentions: null });
    expect(localStorage.getItem("mc-worker-collected-at")).toBe("2026-11-20T12:00:00.000Z");
    await pullWorkerResults(1_000_000_000 + 60 * 60_000);
    expect(pull).toHaveBeenLastCalledWith({ data: { since: "2026-11-20T12:00:00.000Z" } });
  });

  it("changes nothing when the owner gate refuses or the site cannot open the results", async () => {
    cloud.status = "synced";
    pull.mockRejectedValueOnce(new Error("Cloudflare Access authentication is required."));
    await expect(pullWorkerResults(2_000_000_000)).resolves.toBeUndefined();
    pull.mockResolvedValueOnce({ available: false, reason: "Not configured", at: "x", bundle: null, jobs: {} });
    await pullWorkerResults(2_000_000_000 + 60 * 60_000);
    expect(apply).not.toHaveBeenCalled();
    expect(localStorage.getItem("mc-worker-collected-at")).toBeNull();
  });
});
