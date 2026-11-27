// LOOP-4: a device refreshes the email's data copy with its own records (owner passcode or
// Access, no Google sign-in). They are merged record by record with honest times, so the copy
// gains this device's unsynced work while a stale device never undoes newer changes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFromSnapshot, openJson, sealJson, storeLocalSnapshot, type BriefingSnapshot } from "@/lib/morningBriefing.server";
import { buildDeviceUpload, fitDeviceUpload, parseDeviceUpload } from "../snapshotRecords";
import { briefingEnv, memoryKv, SITE_SECRET } from "./kvTestKit";

const NOW = Date.parse("2026-11-16T20:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;

describe("a device's records carry honest times (LOOP-4)", () => {
  const lastPullAt = iso(NOW - 5 * HOUR);
  const upload = buildDeviceUpload({
    now: NOW,
    lastPullAt,
    journal: {
      "tasks::edited": { operation: "put", changedAt: iso(NOW - HOUR) },
      "tasks::removed": { operation: "delete", changedAt: iso(NOW - 2 * HOUR) },
      "notes::n1": { operation: "put", changedAt: iso(NOW - HOUR) },
    },
    changedKeys: new Set(["streamItems::old-archived"]),
    rows: {
      tasks: [
        { id: "edited", title: "Edited here", status: "done", description: "private" },
        { id: "stamped", title: "Has its own time", status: "todo", updatedAt: iso(NOW - 30 * HOUR) },
        { id: "plain", title: "No time of its own", status: "todo" },
        { id: "future", title: "Clock ran fast", status: "todo", updatedAt: iso(NOW + 48 * HOUR) },
      ],
      websites: [{ id: "w", name: "Shop", url: "https://shop.example", wpPassword: "hunter2", notes: "pin" }],
      streamItems: [
        { id: "fresh", kind: "trend", title: "Fresh story", url: "https://news.example/a", publishedAt: iso(NOW - 10 * HOUR), discoveredAt: iso(NOW - 9 * HOUR) },
        { id: "old", kind: "trend", title: "Old story", url: "https://news.example/b", publishedAt: iso(NOW - 20 * 24 * HOUR), discoveredAt: iso(NOW - 20 * 24 * HOUR) },
        { id: "old-archived", kind: "trend", status: "archived", title: "Archived old story", url: "https://news.example/c", publishedAt: iso(NOW - 20 * 24 * HOUR), discoveredAt: iso(NOW - 20 * 24 * HOUR) },
        { id: "mention", kind: "mention", title: "Mention", url: "https://blog.example/m", discoveredAt: iso(NOW - 20 * 24 * HOUR) },
      ],
      audienceReadings: [
        { id: "r-new", accountId: "acc", capturedAt: iso(NOW - 2 * 24 * HOUR), followers: 10 },
        { id: "r-old", accountId: "acc", capturedAt: iso(NOW - 60 * 24 * HOUR), followers: 5 },
      ],
    },
  });

  it("uses the pending change's time, else the row's own, else the last cloud pull", () => {
    expect(upload["tasks::edited"]?.updatedAt).toBe(iso(NOW - HOUR));
    expect(upload["tasks::stamped"]?.updatedAt).toBe(iso(NOW - 30 * HOUR));
    expect(upload["tasks::plain"]?.updatedAt).toBe(lastPullAt);
    // A row time in the future is not trusted: it would win over every later change.
    expect(upload["tasks::future"]?.updatedAt).toBe(lastPullAt);
  });

  it("sends pending deletes as deletions and nothing outside the email's tables", () => {
    expect(upload["tasks::removed"]).toEqual({ data: null, deleted: true, updatedAt: iso(NOW - 2 * HOUR) });
    expect(upload["notes::n1"]).toBeUndefined();
    expect(JSON.stringify(upload)).not.toMatch(/hunter2|"pin"|private/);
  });

  it("sends recent stories and readings, changed ones whatever their age, and leaves older ones as they are", () => {
    expect(Object.keys(upload).filter((k) => k.startsWith("streamItems::")).sort()).toEqual(["streamItems::fresh", "streamItems::mention", "streamItems::old-archived"]);
    expect(Object.keys(upload).filter((k) => k.startsWith("audienceReadings::"))).toEqual(["audienceReadings::r-new"]);
  });

  it("a device that was never connected uses the epoch, so any synced copy wins", () => {
    const neverSynced = buildDeviceUpload({ now: NOW, lastPullAt: null, journal: {}, rows: { tasks: [{ id: "x", title: "Local only" }] } });
    expect(neverSynced["tasks::x"]?.updatedAt).toBe("1970-01-01T00:00:00.000Z");
  });

  it("stays under the size limit by leaving out the oldest unchanged stories first", () => {
    const big = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`streamItems::s${i}`, {
      data: { id: `s${i}`, kind: "trend", title: "x".repeat(400), discoveredAt: iso(NOW - i * 60_000) }, deleted: false, updatedAt: iso(NOW),
    }]));
    const fitted = fitDeviceUpload({ ...big, "tasks::keep": { data: { id: "keep", title: "Keep" }, deleted: false, updatedAt: iso(NOW) } }, {}, 60_000);
    expect(fitted.trimmed).toBe(true);
    expect(JSON.stringify(fitted.records).length).toBeLessThanOrEqual(60_000);
    expect(fitted.records["tasks::keep"]).toBeDefined();
    expect(fitted.records["streamItems::s0"]).toBeDefined();
    expect(fitted.records["streamItems::s399"]).toBeUndefined();
  });

  it("refuses anything that is not a record map", () => {
    expect(() => parseDeviceUpload([])).toThrow();
    expect(parseDeviceUpload({ "tasks::a": { data: { id: "a" }, deleted: "no", updatedAt: iso(NOW) }, "bad key": {} })).toEqual({});
  });
});

describe("the server merges a device's records into the copy (LOOP-4)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  async function withCopy() {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    const existing: BriefingSnapshot = {
      at: iso(NOW - 26 * HOUR), timeZone: "Europe/Athens",
      calendar: { "2026-11-17": [{ id: "e1", title: "Client call", allDay: false, start: "10:00", end: "10:30" }], "2026-11-10": [] },
      calendarAt: iso(NOW - 26 * HOUR),
      records: {
        // Done on the phone (synced to Drive) after this device last pulled.
        "tasks::phone-done": { data: { id: "phone-done", title: "Renew domain", status: "done", dueDate: "2026-11-15" }, deleted: false, updatedAt: iso(NOW - 3 * HOUR) },
        "tasks::deleted-elsewhere": { data: null, deleted: true, updatedAt: iso(NOW - 4 * HOUR) },
        "tasks::edit-here": { data: { id: "edit-here", title: "Write report", status: "todo", dueDate: "2026-11-15" }, deleted: false, updatedAt: iso(NOW - 30 * HOUR) },
        "credentials::c": { data: { id: "c", password: "legacy-copy" }, deleted: false, updatedAt: iso(NOW - 30 * HOUR) },
      },
    };
    await kv.put("records-snapshot:v2", await sealJson(existing, SITE_SECRET));
    return { kv, env };
  }

  it("keeps newer synced changes, adds this device's unsynced work, never resurrects a delete", async () => {
    const { kv, env } = await withCopy();
    const lastPullAt = iso(NOW - 5 * HOUR);
    const records = buildDeviceUpload({
      now: NOW, lastPullAt,
      journal: { "tasks::edit-here": { operation: "put", changedAt: iso(NOW - HOUR) }, "tasks::new-here": { operation: "put", changedAt: iso(NOW - HOUR) } },
      rows: { tasks: [
        { id: "phone-done", title: "Renew domain", status: "todo", dueDate: "2026-11-15" },
        { id: "deleted-elsewhere", title: "Old idea", status: "todo", dueDate: "2026-11-15" },
        { id: "edit-here", title: "Write report", status: "done", dueDate: "2026-11-15" },
        { id: "new-here", title: "Call the bank", status: "todo", dueDate: "2026-11-17" },
      ] },
    });
    const result = await storeLocalSnapshot(env, records, "Europe/Athens", { lastPullAt, health: [{ id: "mentions", label: "Mentions", status: "error", error: "x".repeat(500), secret: "nope" }] });
    expect(result.ok).toBe(true);
    const snap = await openJson<BriefingSnapshot>(kv.map.get("records-snapshot:v2")!, SITE_SECRET);
    expect(snap.records["tasks::phone-done"]?.data?.status).toBe("done");
    expect(snap.records["tasks::deleted-elsewhere"]?.deleted).toBe(true);
    expect(snap.records["tasks::edit-here"]?.data?.status).toBe("done");
    expect(snap.records["tasks::new-here"]?.data?.title).toBe("Call the bank");
    // Older copies lose what the email does not read.
    expect(snap.records["credentials::c"]).toBeUndefined();
    // The calendar is kept as last read with Google (past days dropped); the copy is now current.
    expect(Object.keys(snap.calendar)).toEqual(["2026-11-17"]);
    expect(snap.calendarAt).toBe(iso(NOW - 26 * HOUR));
    expect(snap.at).toBe(iso(NOW));
    expect(snap.source).toBe("device");
    expect(snap.health).toEqual([{ id: "mentions", label: "Mentions", status: "error", error: "x".repeat(200) }]);
    // The Worker's collection settings follow the merged records.
    expect(kv.map.has("collect-config:v1")).toBe(true);

    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", new Date("2026-11-17T05:05:00Z"));
    expect(briefing.overdue.map((t) => t.title)).toEqual([]);
    expect(briefing.tomorrow.map((t) => t.title)).toEqual([]);
    expect(briefing.dueToday.map((t) => t.title)).toEqual(["Call the bank"]);
    expect(briefing.agenda.map((a) => a.title)).toContain("Client call");
  });

  it("does not rewrite unchanged collection settings", async () => {
    const { kv, env } = await withCopy();
    const records = buildDeviceUpload({ now: NOW, lastPullAt: iso(NOW - HOUR), journal: {}, rows: { websites: [{ id: "w", name: "Shop", url: "https://shop.example", status: "active" }] } });
    await storeLocalSnapshot(env, records, "Europe/Athens", { lastPullAt: iso(NOW - HOUR) });
    const firstConfig = kv.map.get("collect-config:v1");
    await storeLocalSnapshot(env, records, "Europe/Athens", { lastPullAt: iso(NOW - HOUR) });
    expect(kv.map.get("collect-config:v1")).toBe(firstConfig);
  });

  it("a copy that only ever came from devices says the calendar was never included, not when it was 'refreshed'", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    const records = buildDeviceUpload({ now: NOW, lastPullAt: iso(NOW - HOUR), journal: {}, rows: { tasks: [{ id: "t", title: "Call the bank", status: "todo", dueDate: "2026-11-17" }] } });
    await storeLocalSnapshot(env, records, "Europe/Athens", { lastPullAt: iso(NOW - HOUR) });
    vi.setSystemTime(NOW + HOUR);
    await storeLocalSnapshot(env, records, "Europe/Athens", { lastPullAt: iso(NOW - HOUR) });
    const snap = await openJson<BriefingSnapshot>(kv.map.get("records-snapshot:v2")!, SITE_SECRET);
    expect(snap.calendarAt).toBeUndefined();
    const { text } = await composeFromSnapshot(snap, "Europe/Athens", new Date("2026-11-17T05:05:00Z"));
    expect(text).toContain("Calendar not included");
    expect(text).not.toContain("Calendar not refreshed since");
  });

  it("an older copy made before calendarAt existed still counts its own time as the calendar's", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    const old = { at: iso(NOW - 26 * HOUR), timeZone: "Europe/Athens", records: {}, calendar: { "2026-11-17": [] } };
    await kv.put("records-snapshot:v2", await sealJson(old, SITE_SECRET));
    await storeLocalSnapshot(env, {}, "Europe/Athens", { lastPullAt: iso(NOW - HOUR) });
    const snap = await openJson<BriefingSnapshot>(kv.map.get("records-snapshot:v2")!, SITE_SECRET);
    expect(snap.calendarAt).toBe(iso(NOW - 26 * HOUR));
  });

  it("refuses a malformed upload without touching the copy", async () => {
    const { kv, env } = await withCopy();
    const before = kv.map.get("records-snapshot:v2");
    await expect(storeLocalSnapshot(env, "not records", "Europe/Athens", { lastPullAt: iso(NOW - HOUR) })).rejects.toMatchObject({ code: "bad_records" });
    expect(kv.map.get("records-snapshot:v2")).toBe(before);
  });
});
