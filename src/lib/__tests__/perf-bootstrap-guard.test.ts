// PERF-2: the starter-catalog bootstrap must not repeat itself on every app open,
// and when it does run it must not scan whole tables once per catalog item.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cloudSync", () => ({
  markCloudRecordDirty: vi.fn(),
  markCloudRecordsDirty: vi.fn(),
  queueCloudPush: vi.fn(),
}));

const counts = { readwrite: 0, openCursor: 0 };
const dbProto: any = (globalThis as any).IDBDatabase.prototype;
const originalTransaction = dbProto.transaction;
dbProto.transaction = function (stores: unknown, mode?: string, ...rest: unknown[]) {
  if (mode === "readwrite") counts.readwrite++;
  return originalTransaction.call(this, stores, mode, ...rest);
};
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
const resetCounts = () => Object.assign(counts, { readwrite: 0, openCursor: 0 });

import { db } from "@/lib/db";
import { ensureWorkspaceBootstrap } from "@/lib/workspaceBootstrap";

const now = new Date().toISOString();

async function clearAll() {
  await Promise.all(db.tables.map((table) => table.clear()));
}

describe("workspace bootstrap batching (PERF-2)", () => {
  beforeEach(clearAll);

  it("a repeated run with nothing to add makes no per-item cursor scans", async () => {
    await db.websites.bulkPut([
      {
        id: "w1",
        name: "Site One",
        url: "https://one.example",
        status: "active",
        appUrls: ["https://app.one.example"],
      },
      { id: "w2", name: "Site Two", url: "https://two.example", status: "active" },
    ] as any);
    await db.links.bulkPut(
      Array.from({ length: 200 }, (_, i) => ({
        id: `user-link-${i}`,
        title: `Link ${i}`,
        url: `https://user.example/${i}`,
        category: "Tools",
        status: "active",
        dateAdded: now,
      })) as any,
    );
    await ensureWorkspaceBootstrap();
    const linkCount = await db.links.count();
    resetCounts();
    await ensureWorkspaceBootstrap();
    expect(await db.links.count()).toBe(linkCount);
    expect(counts.openCursor).toBe(0);
  });
});

describe("bootstrap guard (PERF-2)", () => {
  beforeEach(async () => {
    await clearAll();
    (globalThis as any).__MC_CATALOG_FINGERPRINT__ = "catalog-a";
  });

  it("skips an unchanged catalog and data, without any write transaction", async () => {
    const { runCatalogBootstrapIfNeeded } = await import("@/lib/bootstrapGuard");
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    expect(await runCatalogBootstrapIfNeeded({ now: t0 })).toBe("ran");
    expect(await db.websites.count()).toBeGreaterThan(0);
    resetCounts();
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 60_000 })).toBe("skipped");
    expect(counts.readwrite).toBe(0);
    expect(counts.openCursor).toBe(0);
  });

  it("runs again when a website changes, the catalog changes or a week has passed", async () => {
    const { runCatalogBootstrapIfNeeded } = await import("@/lib/bootstrapGuard");
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    expect(await runCatalogBootstrapIfNeeded({ now: t0 })).toBe("ran");
    await db.websites.put({
      id: "synced-site",
      name: "Synced",
      url: "https://synced.example",
      status: "active",
    } as any);
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 1_000 })).toBe("ran");
    expect(await db.links.filter((row) => row.url === "https://synced.example").count()).toBe(1);
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 2_000 })).toBe("skipped");
    (globalThis as any).__MC_CATALOG_FINGERPRINT__ = "catalog-b";
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 3_000 })).toBe("ran");
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 4_000 })).toBe("skipped");
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 8 * 86_400_000 })).toBe("ran");
  });

  it("runs on every open when the build has no catalog fingerprint (development)", async () => {
    (globalThis as any).__MC_CATALOG_FINGERPRINT__ = "";
    const { runCatalogBootstrapIfNeeded } = await import("@/lib/bootstrapGuard");
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    expect(await runCatalogBootstrapIfNeeded({ now: t0 })).toBe("ran");
    expect(await runCatalogBootstrapIfNeeded({ now: t0 + 1_000 })).toBe("ran");
  });
});
