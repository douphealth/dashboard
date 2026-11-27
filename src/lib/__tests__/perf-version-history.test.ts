// PERF-7: automatic version history must not deserialize every stored copy to
// prune old ones, and must not store another full copy when nothing changed.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";

const counts = { openCursor: 0 };
for (const proto of [
  (globalThis as any).IDBObjectStore.prototype,
  (globalThis as any).IDBIndex.prototype,
]) {
  const openCursor = proto.openCursor;
  proto.openCursor = function (...args: unknown[]) {
    counts.openCursor++;
    return openCursor.apply(this, args);
  };
}

import { db } from "@/lib/db";
import { saveVersion } from "@/lib/versions";
import { versionDb } from "@/lib/versionStorage";

const now = new Date().toISOString();
const autoIds = async () => versionDb.snapshots.where("type").equals("auto").primaryKeys();

beforeEach(async () => {
  await versionDb.snapshots.clear();
  await db.tasks.clear();
  localStorage.clear();
  await db.tasks.bulkPut(
    Array.from({ length: 50 }, (_, i) => ({
      id: `t${i}`,
      title: `Task ${i}`,
      status: "todo",
      priority: "low",
      category: "work",
      createdAt: now,
      subtasks: [],
    })) as any,
  );
});

describe("automatic version history (PERF-7)", () => {
  it("prunes old automatic versions from keys only, without reading stored copies", async () => {
    for (let i = 0; i < 32; i++) {
      await versionDb.snapshots.add({
        id: `snap_old_${String(i).padStart(2, "0")}`,
        name: `Auto ${i}`,
        type: "auto",
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
        device: "Test",
        counts: { tasks: 1 },
        sizeBytes: 10,
        payload: { tasks: [{ id: `old-${i}`, title: "Old" }] },
      } as any);
    }
    await versionDb.snapshots.add({
      id: "snap_manual",
      name: "Manual",
      type: "manual",
      createdAt: "2025-01-01T00:00:00.000Z",
      device: "Test",
      counts: {},
      sizeBytes: 1,
      payload: { tasks: [] },
    } as any);
    counts.openCursor = 0;
    const saved = await saveVersion({ type: "auto" });
    expect(counts.openCursor).toBe(0);
    const kept = await autoIds();
    expect(kept).toHaveLength(30);
    expect(kept).toContain(saved.id);
    // The oldest automatic copies went; the manual one is never pruned.
    expect(kept).not.toContain("snap_old_00");
    expect(kept).not.toContain("snap_old_02");
    expect(kept).toContain("snap_old_03");
    expect(await versionDb.snapshots.where("id").equals("snap_manual").count()).toBe(1);
  });

  it("does not store another automatic copy when nothing changed, but does after an edit", async () => {
    const first = await saveVersion({ type: "auto" });
    const second = await saveVersion({ type: "auto" });
    expect(await autoIds()).toEqual([first.id]);
    expect(second.id).toBe(first.id);
    await db.tasks.update("t1", { title: "Edited" });
    const third = await saveVersion({ type: "auto" });
    expect(third.id).not.toBe(first.id);
    expect((await autoIds()).sort()).toEqual([first.id, third.id].sort());
  });

  it("still stores an automatic copy when the newest one was deleted, and manual copies always", async () => {
    const first = await saveVersion({ type: "auto" });
    await versionDb.snapshots.delete(first.id);
    const again = await saveVersion({ type: "auto" });
    expect(again.id).not.toBe(first.id);
    const manualA = await saveVersion({ type: "manual" });
    const manualB = await saveVersion({ type: "manual" });
    expect(manualA.id).not.toBe(manualB.id);
  });
});

describe("version restore and cloud sync (PERF-1)", () => {
  it("restoring a version tells cloud sync to re-check everything", async () => {
    const { readCloudLocalEpoch } = await import("@/lib/cloudLocalEpoch");
    const saved = await saveVersion({ type: "manual" });
    const before = readCloudLocalEpoch();
    const { restoreVersion } = await import("@/lib/versions");
    await restoreVersion(saved.id, { safety: false });
    expect(readCloudLocalEpoch()).not.toBe(before);
  });
});
