// LOOP-4 review: the email's data copy must never be damaged by a device's records.
// 1. A browser that never finished a cloud pull (a new phone, a private window, after "Clear all")
//    holds only starter records stamped "now"; they must not overwrite the owner's real records,
//    and a later Google refresh must leave the copy correct.
// 2. Deletes win over concurrent edits (AGENTS.md, as cloud sync settles them): a stale device's
//    edit never brings back a task deleted elsewhere, before or after a Google refresh.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFromSnapshot, openJson, storeLocalSnapshot, storeSnapshot, type BriefingSnapshot } from "@/lib/morningBriefing.server";
import { COLLECT_CONFIG_KEY, type CollectConfig } from "@/lib/backgroundJobs/results";
import { buildDeviceUpload, mergeBriefingRecords } from "../snapshotRecords";
import { briefingEnv, driveBackup, fakeGoogle, memoryKv, SITE_SECRET } from "./kvTestKit";

const TZ = "Europe/Athens";
const NOW = Date.parse("2026-11-27T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const at = (hhmm: string) => `2026-11-27T${hhmm}:00.000Z`;
const HOUR = 3_600_000;

type DriveRecords = Parameters<typeof driveBackup>[1];

async function readCopy(kv: ReturnType<typeof memoryKv>) {
  return openJson<BriefingSnapshot>(kv.map.get("records-snapshot:v2")!, SITE_SECRET);
}

/** The server reads Drive (and an empty calendar) as a Google refresh does. */
async function googleRefresh(env: ReturnType<typeof briefingEnv>, records: DriveRecords) {
  const google = fakeGoogle({ files: { phone: driveBackup("phone", records) }, calendars: [{ id: "me@example.com", primary: true, events: [] }] });
  vi.stubGlobal("fetch", google.fetch);
  try { return await storeSnapshot(env, "token", TZ); }
  finally { vi.unstubAllGlobals(); }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a browser that never finished a cloud pull cannot change the copy", () => {
  // The owner's real records, as synced to Drive.
  const owner: DriveRecords = {
    "tasks::portfolio-task-gutf-indexation": {
      data: { id: "portfolio-task-gutf-indexation", title: "Recover GearUpToFit indexation", status: "done", priority: "high", dueDate: "2026-11-20", updatedAt: "2026-11-20T09:00:00.000Z" },
      updatedAt: "2026-11-20T09:00:00.000Z",
    },
    "websites::portfolio-site-stopthat": {
      data: { id: "portfolio-site-stopthat", name: "StopThat", url: "https://stopthat.example", status: "paused" },
      updatedAt: "2026-11-21T09:00:00.000Z",
    },
    "watchTerms::watch-v1-x": {
      data: { id: "watch-v1-x", term: "GearUpToFit", type: "brand", anchors: [], negatives: [], enabled: false },
      updatedAt: "2026-11-22T09:00:00.000Z",
    },
  };
  // The same ids, freshly seeded in a new browser: every one a pending change made "now".
  const seededAt = iso(NOW - 60_000);
  const starter = buildDeviceUpload({
    now: NOW,
    lastPullAt: null,
    journal: Object.fromEntries(Object.keys(owner).map((key) => [key, { operation: "put" as const, changedAt: seededAt }])),
    rows: {
      tasks: [{ id: "portfolio-task-gutf-indexation", title: "Recover GearUpToFit indexation", status: "todo", priority: "high", dueDate: "2026-11-20", updatedAt: seededAt }],
      websites: [{ id: "portfolio-site-stopthat", name: "StopThat", url: "https://stopthat.example", status: "active", updatedAt: seededAt }],
      watchTerms: [{ id: "watch-v1-x", term: "GearUpToFit", type: "brand", anchors: [], negatives: [], enabled: true, updatedAt: seededAt }],
    },
  });

  it("refuses the upload, leaves the copy and the Worker's settings alone, and the next Google refresh agrees", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, owner);
    const before = kv.map.get("records-snapshot:v2");
    const configBefore = kv.map.get(COLLECT_CONFIG_KEY);

    await expect(storeLocalSnapshot(env, starter, TZ, { lastPullAt: null })).rejects.toMatchObject({ code: "not_synced" });
    await expect(storeLocalSnapshot(env, starter, TZ)).rejects.toMatchObject({ code: "not_synced" });
    await expect(storeLocalSnapshot(env, starter, TZ, { lastPullAt: "not a time" })).rejects.toMatchObject({ code: "not_synced" });
    expect(kv.map.get("records-snapshot:v2")).toBe(before);
    expect(kv.map.get(COLLECT_CONFIG_KEY)).toBe(configBefore);

    await googleRefresh(env, owner);
    const copy = await readCopy(kv);
    expect(copy.records["tasks::portfolio-task-gutf-indexation"]?.data?.status).toBe("done");
    expect(copy.records["websites::portfolio-site-stopthat"]?.data?.status).toBe("paused");
    expect(copy.records["watchTerms::watch-v1-x"]?.data?.enabled).toBe(false);
    const config = await openJson<CollectConfig>(kv.map.get(COLLECT_CONFIG_KEY)!, SITE_SECRET);
    expect(config.sites.map((s) => s.id)).not.toContain("portfolio-site-stopthat");
    expect(config.watches.flatMap((w) => w.memberIds)).not.toContain("watch-v1-x");
    const { subject, briefing } = await composeFromSnapshot(copy, TZ, new Date("2026-11-28T05:05:00Z"));
    expect(briefing.overdue).toHaveLength(0);
    expect(subject).not.toContain("Recover GearUpToFit indexation");
  });
});

describe("deletes win over a stale device's concurrent edit", () => {
  const original = { id: "x", title: "Old idea", status: "todo", priority: "medium", dueDate: "2026-11-20", createdAt: "2026-11-01T09:00:00.000Z" };
  const tombstone = { data: null, deleted: true, updatedAt: at("10:00") };
  // A laptop that last pulled at 09:00 (Google expired, passcode stored) edits X at 10:30.
  const staleEdit = buildDeviceUpload({
    now: NOW,
    lastPullAt: at("09:00"),
    journal: { "tasks::x": { operation: "put", changedAt: at("10:30") } },
    rows: { tasks: [{ ...original, title: "Old idea, reworded" }] },
  });

  it("keeps the delete when the copy already holds it, and after the next Google refresh", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::x": tombstone });
    await storeLocalSnapshot(env, staleEdit, TZ, { lastPullAt: at("09:00") });
    expect((await readCopy(kv)).records["tasks::x"]).toMatchObject({ deleted: true });
    await googleRefresh(env, { "tasks::x": tombstone });
    expect((await readCopy(kv)).records["tasks::x"]).toMatchObject({ deleted: true });
    const { briefing } = await composeFromSnapshot(await readCopy(kv), TZ, new Date("2026-11-28T05:05:00Z"));
    expect(briefing.overdue.map((t) => t.title)).not.toContain("Old idea, reworded");
  });

  it("lets Drive's delete win when the stale edit reached the copy first", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::x": { data: original, updatedAt: at("08:00") } });
    await storeLocalSnapshot(env, staleEdit, TZ, { lastPullAt: at("09:00") });
    expect((await readCopy(kv)).records["tasks::x"]?.data?.title).toBe("Old idea, reworded");
    await googleRefresh(env, { "tasks::x": tombstone });
    expect((await readCopy(kv)).records["tasks::x"]).toMatchObject({ deleted: true });
  });

  it("keeps a record created again after the delete, as cloud sync does", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::x": tombstone });
    const recreated = buildDeviceUpload({
      now: NOW, lastPullAt: at("09:00"),
      journal: { "tasks::x": { operation: "put", changedAt: at("10:30") } },
      rows: { tasks: [{ ...original, title: "New idea", createdAt: at("10:20") }] },
    });
    await storeLocalSnapshot(env, recreated, TZ, { lastPullAt: at("09:00") });
    expect((await readCopy(kv)).records["tasks::x"]?.data?.title).toBe("New idea");
    await googleRefresh(env, { "tasks::x": tombstone });
    expect((await readCopy(kv)).records["tasks::x"]?.data?.title).toBe("New idea");
  });

  it("shows a record restored on another device once Drive has it", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::x": tombstone });
    await googleRefresh(env, { "tasks::x": { data: { ...original, title: "Restored idea" }, updatedAt: at("11:00") } });
    expect((await readCopy(kv)).records["tasks::x"]).toMatchObject({ deleted: false, data: { title: "Restored idea" } });
  });

  it("applies a device's pending delete over a newer edit, and Drive does not undo it before the device syncs", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    const phoneEdit = { data: { ...original, title: "Edited on the phone" }, updatedAt: at("11:00") };
    await googleRefresh(env, { "tasks::x": phoneEdit });
    const pendingDelete = buildDeviceUpload({ now: NOW, lastPullAt: at("09:00"), journal: { "tasks::x": { operation: "delete", changedAt: at("10:30") } }, rows: {} });
    await storeLocalSnapshot(env, pendingDelete, TZ, { lastPullAt: at("09:00") });
    expect((await readCopy(kv)).records["tasks::x"]).toMatchObject({ deleted: true });
    await googleRefresh(env, { "tasks::x": phoneEdit });
    expect((await readCopy(kv)).records["tasks::x"]).toMatchObject({ deleted: true });
  });

  it("the merge rule itself: a put from a device never replaces a delete unless created after it", () => {
    const existing = { "tasks::x": tombstone };
    const edit = { "tasks::x": { data: original, deleted: false, updatedAt: at("10:30") } };
    expect(mergeBriefingRecords(existing, edit, NOW, "device")["tasks::x"]).toMatchObject({ deleted: true });
    // Drive is what cloud sync settled: a newer put there is a restore and wins.
    expect(mergeBriefingRecords(existing, edit, NOW, "drive")["tasks::x"]).toMatchObject({ deleted: false });
    // A future device clock is still pulled back to now.
    const future = { "tasks::y": { data: { id: "y" }, deleted: false, updatedAt: iso(NOW + 48 * HOUR) } };
    expect(mergeBriefingRecords({}, future, NOW, "device")["tasks::y"]?.updatedAt).toBe(iso(NOW));
  });
});

describe("Trash wins over a stale device's concurrent edit, and only an explicit restore takes a task out", () => {
  const task = { id: "t", title: "Draft newsletter", status: "todo", priority: "medium", dueDate: "2026-11-20", createdAt: "2026-11-01T09:00:00.000Z" };
  const trashed = { data: { ...task, deletedAt: at("10:00") }, updatedAt: at("10:00") };
  // A laptop that last pulled at 09:00 renames the task at 10:30 (cloud sync records the field).
  const staleRename = buildDeviceUpload({
    now: NOW, lastPullAt: at("09:00"),
    journal: { "tasks::t": { operation: "put", changedAt: at("10:30"), fields: ["title"] } },
    rows: { tasks: [{ ...task, title: "Draft the newsletter" }] },
  });
  const overdueTitles = async (kv: ReturnType<typeof memoryKv>) =>
    (await composeFromSnapshot(await readCopy(kv), TZ, new Date("2026-11-28T05:05:00Z"))).briefing.overdue.map((t) => t.title);

  it("keeps a task trashed elsewhere in Trash, with the laptop's rename, before and after a Google refresh", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::t": trashed });
    await storeLocalSnapshot(env, staleRename, TZ, { lastPullAt: at("09:00") });
    expect((await readCopy(kv)).records["tasks::t"]?.data).toMatchObject({ title: "Draft the newsletter", deletedAt: at("10:00") });
    await googleRefresh(env, { "tasks::t": trashed });
    expect((await readCopy(kv)).records["tasks::t"]?.data?.deletedAt).toBe(at("10:00"));
    expect(await overdueTitles(kv)).toEqual([]);
  });

  it("moves the task to Trash when Drive's Trash arrives after the laptop's edit", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::t": { data: task, updatedAt: at("08:00") } });
    await storeLocalSnapshot(env, staleRename, TZ, { lastPullAt: at("09:00") });
    expect(await overdueTitles(kv)).toEqual(["Draft the newsletter"]);
    await googleRefresh(env, { "tasks::t": { data: { ...task, deletedAt: at("10:20") }, updatedAt: at("10:20") } });
    expect((await readCopy(kv)).records["tasks::t"]?.data?.deletedAt).toBe(at("10:20"));
    expect(await overdueTitles(kv)).toEqual([]);
  });

  it("a restore from Trash on this device shows the task, and a Google refresh before it syncs keeps it", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::t": trashed });
    const restore = buildDeviceUpload({
      now: NOW, lastPullAt: at("10:10"),
      journal: { "tasks::t": { operation: "put", changedAt: at("10:30"), fields: ["deletedAt", "touchedAt"] } },
      rows: { tasks: [{ ...task, touchedAt: "2026-11-27" }] },
    });
    await storeLocalSnapshot(env, restore, TZ, { lastPullAt: at("10:10") });
    expect(await overdueTitles(kv)).toEqual(["Draft newsletter"]);
    await googleRefresh(env, { "tasks::t": trashed });
    expect(await overdueTitles(kv)).toEqual(["Draft newsletter"]);
    // Once Drive has the restore (newer), the marker is no longer needed and Drive simply wins.
    await googleRefresh(env, { "tasks::t": { data: { ...task, title: "Draft newsletter v2" }, updatedAt: at("11:00") } });
    expect(await overdueTitles(kv)).toEqual(["Draft newsletter v2"]);
    expect((await readCopy(kv)).restores ?? {}).toEqual({});
  });

  it("applies only the fields the device changed, so a newer change made elsewhere stays", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await googleRefresh(env, { "tasks::t": { data: { ...task, status: "done" }, updatedAt: at("11:00") } });
    await storeLocalSnapshot(env, staleRename, TZ, { lastPullAt: at("09:00") });
    expect((await readCopy(kv)).records["tasks::t"]?.data).toMatchObject({ title: "Draft the newsletter", status: "done" });
  });

  it("a whole-record change (no field list) never drops a Trash marker set elsewhere", () => {
    const merged = mergeBriefingRecords(
      { "tasks::t": { ...trashed, deleted: false } },
      { "tasks::t": { data: task, deleted: false, updatedAt: at("10:30"), changed: true } as never },
      NOW, "device",
    );
    expect(merged["tasks::t"]?.data?.deletedAt).toBe(at("10:00"));
  });
});
