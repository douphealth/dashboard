// @vitest-environment jsdom
// BG-3 / OPS-5 / LOOP-4: the email's data copy refreshes from whichever page is open, soon
// after changes and pushes (not only when Today is open), when the page is hidden, and without
// a Google sign-in through the owner passcode. OPS-3: the outcome is recorded in collector health.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { persistJournalChanges } from "@/lib/syncJournal";
// Loaded on demand by the keeper; imported here so the fake clock never waits on module loading.
import "@/lib/morningBriefing/deviceSnapshot";
import "@/lib/reliability";
import {
  SNAPSHOT_AFTER_CHANGE_MS, SNAPSHOT_FALLBACK_MS, SNAPSHOT_MIN_GAP_MS, SNAPSHOT_READINESS_DELAY_MS, createSnapshotKeeper, installBriefingSnapshotKeeper,
  morningEmailProblem, snapshotRoute, type SnapshotRoute,
} from "@/lib/morningBriefingClient";

describe("refresh schedule (BG-3)", () => {
  function harness(route: SnapshotRoute | null = "google") {
    let now = 1_000_000_000_000;
    let lastRun = 0;
    const timers: { at: number; fn: () => void; id: number }[] = [];
    let nextId = 1;
    const sends: { route: SnapshotRoute; keepalive: boolean; at: number }[] = [];
    const state = { route, ok: true };
    const keeper = createSnapshotKeeper({
      now: () => now,
      setTimer: (fn, ms) => { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id; },
      clearTimer: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
      route: () => state.route,
      send: async (r, { keepalive }) => { sends.push({ route: r, keepalive, at: now }); return state.ok; },
      readLastRun: () => lastRun,
      writeLastRun: (ms) => { lastRun = ms; },
    });
    const advance = async (ms: number) => {
      const until = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > until) break;
        timers.shift();
        now = due.at;
        due.fn();
        await new Promise((r) => setTimeout(r, 0));
      }
      now = until;
    };
    return { keeper, sends, state, advance, setLastRun: (ms: number) => { lastRun = ms; }, now: () => now };
  }

  it("refreshes two minutes after a change, then at most every ten minutes", async () => {
    const h = harness();
    h.keeper.noteChange();
    await h.advance(SNAPSHOT_AFTER_CHANGE_MS - 1_000);
    expect(h.sends).toHaveLength(0);
    await h.advance(1_000);
    expect(h.sends).toHaveLength(1);
    expect(h.keeper.pending()).toBe(false);
    // A burst of changes right after: one refresh, ten minutes after the last one.
    h.keeper.noteChange();
    await h.advance(60_000);
    h.keeper.noteChange();
    await h.advance(SNAPSHOT_MIN_GAP_MS - 60_000 - 1_000);
    expect(h.sends).toHaveLength(1);
    await h.advance(1_000);
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1]!.at - h.sends[0]!.at).toBe(SNAPSHOT_MIN_GAP_MS);
  });

  it("sends at once, with keepalive, when the page is hidden after a change", async () => {
    const h = harness("device");
    h.setLastRun(h.now() - 5 * 60_000);
    await h.keeper.flush();
    expect(h.sends).toHaveLength(0);
    h.keeper.noteChange();
    await h.keeper.flush();
    expect(h.sends).toEqual([{ route: "device", keepalive: true, at: h.now() }]);
  });

  it("keeps a change pending when the refresh fails or cannot be sent yet", async () => {
    const h = harness(null);
    h.keeper.noteChange();
    await h.advance(SNAPSHOT_AFTER_CHANGE_MS);
    expect(h.sends).toHaveLength(0);
    expect(h.keeper.pending()).toBe(true);
    h.state.route = "device";
    h.state.ok = false;
    h.keeper.noteChange();
    await h.advance(SNAPSHOT_AFTER_CHANGE_MS);
    expect(h.sends).toHaveLength(1);
    expect(h.keeper.pending()).toBe(true);
  });

  it("falls back every 30 minutes: always with Google (calendar, other devices), only after changes otherwise", async () => {
    const h = harness("google");
    h.setLastRun(h.now() - SNAPSHOT_FALLBACK_MS);
    h.keeper.tick();
    await h.advance(0);
    expect(h.sends).toHaveLength(1);
    h.keeper.tick();
    expect(h.sends).toHaveLength(1);
    const d = harness("device");
    d.setLastRun(d.now() - SNAPSHOT_FALLBACK_MS);
    d.keeper.tick();
    await d.advance(0);
    expect(d.sends).toHaveLength(0);
  });
});

describe("which way a device can refresh the copy (LOOP-4)", () => {
  const cloud = (status: string, pending = 0, lastSync: string | null = "2026-11-16T10:00:00Z", needsReconnect = false) => ({
    getCloudStatus: () => status, getPendingCloudCount: () => pending, getLastCloudSync: () => lastSync, cloudNeedsReconnect: () => needsReconnect,
  });
  it("uses Google only when signed in with nothing waiting to sync", () => {
    expect(snapshotRoute(cloud("synced"), true)).toBe("google");
    // Changes still being pushed: wait for Google, or send them directly with the owner passcode.
    expect(snapshotRoute(cloud("synced", 2), true)).toBeNull();
    expect(snapshotRoute(cloud("synced", 2), true, true)).toBe("device");
  });
  it("sends this device's records once it has pulled from the cloud, even after the Google hour ran out", () => {
    expect(snapshotRoute(cloud("signed-out", 3, "2026-11-16T10:00:00Z", true), false)).toBe("device");
    expect(snapshotRoute(cloud("error", 0), false)).toBe("device");
  });
  it("waits while sync is settling or offline, and when a connected device never finished a pull", () => {
    expect(snapshotRoute(cloud("syncing"), true)).toBeNull();
    expect(snapshotRoute(cloud("connecting"), false)).toBeNull();
    expect(snapshotRoute(cloud("offline"), false)).toBeNull();
    expect(snapshotRoute(cloud("signed-out", 0, null, true), false)).toBeNull();
  });
  it("a browser that never finished a cloud pull never sends: its starter records would overwrite the owner's", () => {
    expect(snapshotRoute(cloud("signed-out", 0, null, false), false)).toBeNull();
    expect(snapshotRoute(cloud("signed-out", 229, null, false), false, true)).toBeNull();
    expect(snapshotRoute(cloud("error", 0, null, false), false, true)).toBeNull();
  });
});

describe("the keeper runs from the shell on any page (BG-3, LOOP-4, OPS-3)", () => {
  type Listener = (status: never, error: string | null) => void;
  let statusListeners: Listener[];
  let dirtyListeners: (() => void)[];
  let fakeCloud: { status: string; pending: number; lastSync: string | null; needsReconnect?: boolean };
  let posts: { body: Record<string, unknown>; headers: Record<string, string>; keepalive?: boolean }[];
  let answer: Record<string, unknown>;
  let stop = () => {};

  const cloud = {
    getCloudStatus: () => fakeCloud.status,
    getPendingCloudCount: () => fakeCloud.pending,
    getLastCloudSync: () => fakeCloud.lastSync,
    cloudNeedsReconnect: () => fakeCloud.needsReconnect ?? true,
    onCloudStatus: (cb: Listener) => { statusListeners.push(cb); return () => {}; },
    onDirtyRecordsChange: (cb: () => void) => { dirtyListeners.push(cb); return () => {}; },
  };
  const settle = async () => { for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0); };

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date("2026-11-16T20:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    statusListeners = [];
    dirtyListeners = [];
    posts = [];
    answer = { ok: true };
    fakeCloud = { status: "signed-out", pending: 0, lastSync: "2026-11-16T15:00:00.000Z" };
    localStorage.clear();
    await Promise.all([db.tasks.clear(), db.syncJournal.clear(), db.syncHealth.clear()]);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!init || !init.method || init.method === "GET") return new Response(JSON.stringify({ ok: true, automaticAvailable: true, serverReady: true }));
      posts.push({ body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string>, keepalive: init.keepalive });
      return new Response(JSON.stringify(answer));
    });
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function editTaskHere() {
    await db.tasks.put({ id: "t1", title: "Call the bank", status: "todo", priority: "high", dueDate: "2026-11-17", description: "account 1234" } as never);
    await persistJournalChanges({ "tasks::t1": { operation: "put", changedAt: "2026-11-16T19:59:00.000Z" } });
    fakeCloud.pending = 1;
    dirtyListeners.forEach((cb) => cb());
    await settle();
  }

  it("sends this device's records two minutes after an edit when Google has expired, with the owner passcode", async () => {
    localStorage.setItem("mc-owner-passcode", "owner-passcode-1");
    stop = installBriefingSnapshotKeeper(cloud);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_READINESS_DELAY_MS);
    await settle();
    await editTaskHere();
    expect(posts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_AFTER_CHANGE_MS);
    await settle();
    expect(posts).toHaveLength(1);
    const { body, headers } = posts[0]!;
    expect(body.action).toBe("snapshot-local");
    // The server merges a device's records only after a completed cloud pull.
    expect(body.lastPullAt).toBe("2026-11-16T15:00:00.000Z");
    expect(headers["x-mc-owner-passcode"]).toBe("owner-passcode-1");
    expect(headers.Authorization).toBeUndefined();
    const records = body.records as Record<string, { data: Record<string, unknown>; updatedAt: string }>;
    expect(records["tasks::t1"]).toMatchObject({ updatedAt: "2026-11-16T19:59:00.000Z", data: { title: "Call the bank" } });
    expect(JSON.stringify(records)).not.toContain("account 1234");
    expect(await db.syncHealth.get("briefing-snapshot")).toMatchObject({ status: "ok" });
  });

  it("uses Google after a completed push; without a passcode a refusal is 'not connected' and is not retried", async () => {
    stop = installBriefingSnapshotKeeper(cloud);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_READINESS_DELAY_MS);
    await settle();
    await editTaskHere();
    // Refused: no passcode, not behind Access.
    answer = { ok: false, code: "access-required", error: "Cloudflare Access authentication is required." };
    await vi.advanceTimersByTimeAsync(SNAPSHOT_AFTER_CHANGE_MS);
    await settle();
    expect(posts.at(-1)!.body.action).toBe("snapshot-local");
    expect(await db.syncHealth.get("briefing-snapshot")).toMatchObject({ status: "not-configured", error: expect.stringMatching(/Google sign-in or the owner passcode/) });
    // Further edits wait for Google (or a passcode) instead of being refused again every ten minutes.
    const refused = posts.length;
    await editTaskHere();
    await vi.advanceTimersByTimeAsync(SNAPSHOT_FALLBACK_MS);
    await settle();
    expect(posts).toHaveLength(refused);
    // Signed in again: the push completes and the server reads Drive (with the calendar).
    localStorage.setItem("mc_google_access_token_v1", JSON.stringify({ access_token: "tok", expires_at: Date.now() + 3_600_000, scope: "https://www.googleapis.com/auth/drive.appdata" }));
    answer = { ok: true };
    fakeCloud = { ...fakeCloud, status: "synced", pending: 0 };
    statusListeners.forEach((cb) => cb("synced" as never, null));
    await vi.advanceTimersByTimeAsync(SNAPSHOT_MIN_GAP_MS);
    await settle();
    const last = posts.at(-1)!;
    expect(last.body.action).toBe("snapshot");
    expect(last.headers.Authorization).toBe("Bearer tok");
    expect(await db.syncHealth.get("briefing-snapshot")).toMatchObject({ status: "ok" });
  });

  it("a fresh browser that never finished a cloud pull sends nothing, even with the passcode", async () => {
    localStorage.setItem("mc-owner-passcode", "owner-passcode-1");
    // Never connected to cloud sync on this browser: no remembered account, so no reconnect either.
    fakeCloud = { status: "signed-out", pending: 229, lastSync: null, needsReconnect: false };
    stop = installBriefingSnapshotKeeper(cloud);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_READINESS_DELAY_MS);
    await settle();
    await editTaskHere();
    await vi.advanceTimersByTimeAsync(SNAPSHOT_FALLBACK_MS);
    await settle();
    expect(posts).toHaveLength(0);
  });

  it("tries again once a passcode is entered after a refusal, and calls a refused passcode an error", async () => {
    stop = installBriefingSnapshotKeeper(cloud);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_READINESS_DELAY_MS);
    await settle();
    answer = { ok: false, code: "access-required", error: "Cloudflare Access authentication is required." };
    await editTaskHere();
    await vi.advanceTimersByTimeAsync(SNAPSHOT_AFTER_CHANGE_MS);
    await settle();
    expect(posts).toHaveLength(1);
    localStorage.setItem("mc-owner-passcode", "wrong-passcode");
    await editTaskHere();
    await vi.advanceTimersByTimeAsync(SNAPSHOT_MIN_GAP_MS);
    await settle();
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers["x-mc-owner-passcode"]).toBe("wrong-passcode");
    expect(await db.syncHealth.get("briefing-snapshot")).toMatchObject({ status: "error", error: expect.stringMatching(/passcode on this device was refused/) });
  });

  it("flushes a pending change when the page is hidden", async () => {
    localStorage.setItem("mc-owner-passcode", "owner-passcode-1");
    stop = installBriefingSnapshotKeeper(cloud);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_READINESS_DELAY_MS);
    await settle();
    await editTaskHere();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.keepalive).toBe(true);
    expect(Object.keys(posts[0]!.body.records as object)).toEqual(["tasks::t1"]);
  });

  it("sends nothing where the server keeps no copy (local preview)", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!init || !init.method || init.method === "GET") return new Response(JSON.stringify({ ok: true, automaticAvailable: false, serverReady: false }));
      posts.push({ body: JSON.parse(String(init.body)), headers: {} });
      return new Response("{}");
    });
    stop = installBriefingSnapshotKeeper(cloud);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_READINESS_DELAY_MS);
    await settle();
    await editTaskHere();
    await vi.advanceTimersByTimeAsync(SNAPSHOT_FALLBACK_MS);
    await settle();
    expect(posts).toHaveLength(0);
  });

  it("is started by the shell, not by Today", () => {
    const home = readFileSync(resolve(import.meta.dirname, "../../pages/DashboardHome.tsx"), "utf8");
    const shell = readFileSync(resolve(import.meta.dirname, "../../hooks/useBackgroundIntelligence.ts"), "utf8");
    expect(home).not.toMatch(/refreshBriefingSnapshot|action: "snapshot"/);
    expect(shell).toContain("installBriefingSnapshotKeeper(cloudSync)");
  });
});

describe("Today records the morning email's health (OPS-3)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("writes an email-sender row from the owner-gated health check", async () => {
    localStorage.clear();
    await db.syncHealth.clear();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
      ok: true, active: true, senderHealthy: false, heartbeat: null, todayOutcome: "pending", lastSentAt: null, lastAttemptAt: null,
      problem: "The email sender has never checked in.",
    })));
    expect(await morningEmailProblem(Date.parse("2026-11-27T08:00:00Z"))).toMatch(/never checked in/);
    expect(await db.syncHealth.get("email-sender")).toMatchObject({ status: "error", label: "Morning email", error: "The email sender has never checked in." });
  });

  it("records old data behind the last email as stale (a warning), not as a failing sender", async () => {
    localStorage.clear();
    await db.syncHealth.clear();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
      ok: true, active: true, senderHealthy: true, heartbeat: null, todayOutcome: "sent", lastSentAt: "2026-11-27T05:02:00.000Z", lastAttemptAt: null,
      problem: "The last morning email was built from data 2 days old.", problemKind: "data",
    })));
    expect(await morningEmailProblem(Date.parse("2026-11-27T08:00:00Z"))).toMatch(/2 days old/);
    expect(await db.syncHealth.get("email-sender")).toMatchObject({ status: "stale", error: "The last morning email was built from data 2 days old." });
  });
});
