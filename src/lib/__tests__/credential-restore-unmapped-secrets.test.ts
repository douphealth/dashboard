import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";

beforeEach(async () => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  localStorage.clear();
  const { db } = await import("../db");
  await db.credentials.clear();
  await db.tasks.clear();
});

describe("restoring a backup with a secret outside the encrypted vault fields", () => {
  it("rejects the whole backup without echoing the value and changes nothing", async () => {
    const { db } = await import("../db");
    const { useDataStore } = await import("@/stores/dataStore");
    await db.tasks.put({ id: "keep", title: "Existing task" } as never);
    const backup = JSON.stringify({
      tasks: [{ id: "t1", title: "From backup" }],
      credentials: [
        { id: "c1", label: "ok", password: "mcenc:v3:AAAA" },
        { id: "c2", label: "leaky", password: "", token: "RESTORE-TOKEN-PROBE" },
      ],
    });
    const error = await useDataStore.getState().importAllData(backup).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/nothing was changed/i);
    expect((error as Error).message).toMatch(/row #2 has a secret in an unmapped field \("token"\)/);
    expect((error as Error).message).not.toContain("RESTORE-TOKEN-PROBE");
    expect(await db.credentials.count()).toBe(0);
    expect((await db.tasks.toArray()).map((t) => t.id)).toEqual(["keep"]);
  });

  it("still restores credentials whose extra keys are harmless metadata", async () => {
    const { db } = await import("../db");
    const { useDataStore } = await import("@/stores/dataStore");
    await useDataStore.getState().importAllData(JSON.stringify({
      credentials: [{ id: "c1", label: "ok", password: "mcenc:v3:AAAA", passwordRef: "vault://1", updatedAt: "2026-11-01" }],
    }));
    expect(await db.credentials.get("c1")).toMatchObject({ label: "ok", updatedAt: "2026-11-01" });
  });
});
