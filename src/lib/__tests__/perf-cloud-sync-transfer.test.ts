// @vitest-environment jsdom
// PERF-1: cloud sync must not download the whole dataset again after its own
// upload, on idle polls, or when a device reopens with nothing changed.
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

type DriveFile = { id: string; name: string; modifiedTime: string; content: string };
const drive = new Map<string, DriveFile>();
const stats = { list: 0, downloads: 0, uploads: 0 };
const options = { returnChecksum: true };
let tick = 0;
const resetStats = () => Object.assign(stats, { list: 0, downloads: 0, uploads: 0 });
const nextTime = () => new Date(Date.UTC(2026, 10, 1) + ++tick * 1000).toISOString();

(globalThis as any).fetch = async (input: unknown, init: RequestInit = {}) => {
  const url = String(input);
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  if (url.startsWith("https://openidconnect.googleapis.com"))
    return json({ email: "owner@example.com" });
  if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
    stats.uploads++;
    const body = String(init.body);
    const parts = body.split(/--mc_[^\r\n]+/).filter((part) => part.includes("\r\n\r\n"));
    const meta = JSON.parse(parts[0].split("\r\n\r\n")[1].trim());
    const content = parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "");
    const match = url.match(/files\/([^?]+)\?/);
    const id = match ? decodeURIComponent(match[1]) : `file-${drive.size + 1}`;
    const file = { id, name: meta.name ?? drive.get(id)?.name, modifiedTime: nextTime(), content };
    drive.set(id, file);
    const fields = new URL(url).searchParams.get("fields") || "id";
    const response: Record<string, string> = { id };
    if (fields.includes("modifiedTime")) response.modifiedTime = file.modifiedTime;
    if (fields.includes("sha256Checksum") && options.returnChecksum) {
      response.sha256Checksum = createHash("sha256").update(content, "utf8").digest("hex");
    }
    return json(response);
  }
  if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) {
    stats.list++;
    return json({
      files: [...drive.values()].map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime })),
    });
  }
  const media = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
  if (media) {
    stats.downloads++;
    return new Response(drive.get(decodeURIComponent(media[1]))!.content, { status: 200 });
  }
  throw new Error(`unexpected request ${url}`);
};
Object.defineProperty(navigator, "locks", {
  value: { request: async (_name: string, callback: () => unknown) => callback() },
  configurable: true,
});
localStorage.setItem(
  "mc_google_access_token_v1",
  JSON.stringify({
    access_token: "tok",
    expires_at: Date.now() + 50 * 60_000,
    scope: "https://www.googleapis.com/auth/drive.appdata",
  }),
);

const counts = { toArray: 0, readwrite: 0 };
const dbProto: any = (globalThis as any).IDBDatabase.prototype;
const originalTransaction = dbProto.transaction;
dbProto.transaction = function (stores: unknown, mode?: string, ...rest: unknown[]) {
  if (mode === "readwrite") counts.readwrite++;
  return originalTransaction.call(this, stores, mode, ...rest);
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const now = new Date().toISOString();

async function openApp() {
  vi.resetModules();
  const sync = await import("@/lib/cloudSync");
  const { db } = await import("@/lib/db");
  await settle();
  return { sync, db };
}

/** A second device's own file, with one record changed there. */
function writeOtherDevice(records: Record<string, unknown>) {
  const file = {
    id: "other-device-file",
    name: "mission-control-sync-v2-other.json",
    modifiedTime: nextTime(),
  };
  drive.set(file.id, {
    ...file,
    content: JSON.stringify({ version: 2, writerId: "other", updatedAt: now, records }),
  });
}

describe("cloud sync transfer cost (PERF-1)", () => {
  let first: Awaited<ReturnType<typeof openApp>>;

  beforeAll(async () => {
    first = await openApp();
    await first.db.tasks.bulkPut(
      Array.from({ length: 200 }, (_, i) => ({
        id: `t${i}`,
        title: `Task ${i}`,
        status: "todo",
        priority: "low",
        category: "work",
        createdAt: now,
        subtasks: [],
      })) as any,
    );
    await settle();
    const result = await first.sync.flushCloudChanges();
    expect(result.ok).toBe(true);
  });

  it("one edit costs one upload and no download when Drive confirms the checksum", async () => {
    await first.db.tasks.update("t5", { title: "Edited once" });
    await settle();
    resetStats();
    expect((await first.sync.flushCloudChanges()).ok).toBe(true);
    expect(stats.uploads).toBe(1);
    expect(stats.downloads).toBe(0);
    resetStats();
    expect((await first.sync.pullFromCloud()).ok).toBe(true);
    expect(stats.downloads).toBe(0);
  });

  it("reopening with nothing changed lists files once and downloads, seeds and applies nothing", async () => {
    const reopened = await openApp();
    const tableProto = Object.getPrototypeOf(reopened.db.tasks);
    const originalToArray = tableProto.toArray;
    tableProto.toArray = function (this: { name: string }, ...args: unknown[]) {
      // The sync queue itself is always read; only record tables count as a backfill scan.
      if (!["syncJournal", "syncMeta"].includes(this.name)) counts.toArray++;
      return originalToArray.apply(this, args);
    };
    try {
      resetStats();
      counts.toArray = 0;
      counts.readwrite = 0;
      const result = await reopened.sync.pullFromCloud();
      expect(result.ok).toBe(true);
      expect(stats.list).toBe(1);
      expect(stats.downloads).toBe(0);
      expect(stats.uploads).toBe(0);
      expect(counts.toArray).toBe(0);
      expect(counts.readwrite).toBe(0);
      expect(reopened.sync.getCloudStatus()).toBe("synced");
      // Nothing is shown as waiting to sync after a verified-clean reopen.
      expect(reopened.sync.getRecordSyncState("tasks", "t1")).toBe("saved");
    } finally {
      tableProto.toArray = originalToArray;
    }
    first = reopened;
  });

  it("an edit after a verified-clean reopen is still uploaded", async () => {
    const reopened = await openApp();
    expect((await reopened.sync.pullFromCloud()).ok).toBe(true);
    await reopened.db.tasks.update("t3", { title: "Edited after reopen" });
    await settle();
    expect(reopened.sync.getRecordSyncState("tasks", "t3")).toBe("pending");
    resetStats();
    expect((await reopened.sync.flushCloudChanges()).ok).toBe(true);
    expect(stats.uploads).toBe(1);
    const mine = [...drive.values()].find((file) => file.id !== "other-device-file")!;
    expect(JSON.parse(mine.content).records["tasks::t3"].data.title).toBe("Edited after reopen");
    expect(reopened.sync.getRecordSyncState("tasks", "t3")).toBe("saved");
    first = reopened;
  });

  it("a change from another device is still downloaded and applied after a reopen", async () => {
    const reopened = await openApp();
    writeOtherDevice({
      "tasks::t7": {
        data: {
          id: "t7",
          title: "Renamed on the phone",
          status: "todo",
          priority: "low",
          category: "work",
          createdAt: now,
          subtasks: [],
        },
        deleted: false,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        revision: "phone-rev-1",
      },
    });
    resetStats();
    expect((await reopened.sync.pullFromCloud()).ok).toBe(true);
    expect(stats.downloads).toBeGreaterThan(0);
    expect((await reopened.db.tasks.get("t7"))?.title).toBe("Renamed on the phone");
    resetStats();
    expect((await reopened.sync.pullFromCloud()).ok).toBe(true);
    expect(stats.downloads).toBe(0);
    first = reopened;
  });

  it("falls back to the read-back check when Drive does not return a checksum", async () => {
    options.returnChecksum = false;
    try {
      await first.db.tasks.update("t9", { title: "Edited without checksum" });
      await settle();
      resetStats();
      expect((await first.sync.flushCloudChanges()).ok).toBe(true);
      expect(stats.uploads).toBe(1);
      expect(stats.downloads).toBe(1);
      resetStats();
      expect((await first.sync.pullFromCloud()).ok).toBe(true);
      expect(stats.downloads).toBe(0);
    } finally {
      options.returnChecksum = true;
    }
  });

  it("a restored local version forces a full check on the next sync", async () => {
    const reopened = await openApp();
    const { bumpCloudLocalEpoch } = await import("@/lib/cloudLocalEpoch");
    bumpCloudLocalEpoch();
    resetStats();
    expect((await reopened.sync.pullFromCloud()).ok).toBe(true);
    expect(stats.downloads).toBeGreaterThan(0);
  });
});

describe("cloud sync backfill after a cloud file disappears (PERF-1)", () => {
  it("backfills local records again when a file it had verified is gone", async () => {
    const app = await openApp();
    expect((await app.sync.pullFromCloud()).ok).toBe(true);
    // Every cloud copy is lost (for example the app's Drive data was removed).
    drive.clear();
    resetStats();
    expect((await app.sync.pullFromCloud()).ok).toBe(true);
    expect(stats.uploads).toBe(1);
    const restoredFile = [...drive.values()][0];
    expect(Object.keys(JSON.parse(restoredFile.content).records)).toContain("tasks::t1");
  });
});

describe("signing out during an unchanged-cloud sync (PERF-1)", () => {
  it("never reports 'synced' after the owner signed out mid-check", async () => {
    const token = localStorage.getItem("mc_google_access_token_v1")!;
    const app = await openApp();
    expect((await app.sync.pullFromCloud()).ok).toBe(true);
    const lastSync = app.sync.getLastCloudSync();
    const originalGet = app.db.syncMeta.get.bind(app.db.syncMeta);
    const get = vi.spyOn(app.db.syncMeta, "get").mockImplementation((async (id: string) => {
      // The owner presses Sign out while the persisted sync state is being read.
      if (String(id).startsWith("cloud-applied:")) await app.sync.signOutOfCloud();
      return originalGet(id);
    }) as typeof app.db.syncMeta.get);
    try {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const result = await app.sync.pullFromCloud();
      expect(result.ok).toBe(false);
      expect(app.sync.getCloudStatus()).toBe("signed-out");
      expect(app.sync.getLastCloudSync()).toBe(lastSync);
    } finally {
      get.mockRestore();
      localStorage.setItem("mc_google_access_token_v1", token);
    }
  });
});
