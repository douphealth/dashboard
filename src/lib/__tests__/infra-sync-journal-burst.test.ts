// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { getPendingCloudCount } from "../cloudSync";
import { persistCollectedItems } from "../controlCenter";

vi.mock("@/lib/controlCenter.functions", () => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));

async function settled(read: () => Promise<number>, quietMs = 150, timeoutMs = 10_000) {
  const start = Date.now();
  let last = await read();
  let stableSince = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const next = await read();
    if (next !== last) {
      last = next;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= quietMs) return last;
  }
  return last;
}

describe("cloud-sync journal during a burst of single-record writes", () => {
  it("journals each committed record once instead of rewriting every pending entry", async () => {
    let journalWrites = 0;
    db.syncJournal.hook("creating", () => {
      journalWrites++;
    });
    db.syncJournal.hook("updating", () => {
      journalWrites++;
    });
    const n = 60;
    for (let i = 0; i < n; i++) {
      await db.links.add({
        id: `burst-${i}`,
        title: `Link ${i}`,
        url: `https://example.com/${i}`,
        category: "reference",
        status: "active",
        pinned: false,
        dateAdded: new Date().toISOString(),
      } as never);
    }
    await settled(() => db.syncJournal.count());
    await settled(async () => journalWrites);
    expect(await db.syncJournal.count()).toBe(n);
    // Before the fix each commit re-sent every still-unpersisted change:
    // roughly n²/2 writes (17,954 for 200 records).
    expect(journalWrites).toBe(n);
    // Pending records stay counted once they are durable, before the next full journal read.
    expect(getPendingCloudCount()).toBe(n);
  });

  it("journals collected stream items once, through the database hook", async () => {
    await settled(() => db.syncJournal.count());
    const before = await db.syncJournal.count();
    let writes = 0;
    db.syncJournal.hook("creating", () => {
      writes++;
    });
    db.syncJournal.hook("updating", () => {
      writes++;
    });
    const added = await persistCollectedItems(
      "industry",
      Array.from({ length: 5 }, (_, i) => ({
        title: `Story ${i}`,
        url: `https://publisher.test/story-${i}`,
        source: "Publisher",
        publishedAt: "2026-11-20T10:00:00Z",
        dateBasis: "published" as const,
        score: 50,
      })),
    );
    expect(added).toBe(5);
    await settled(() => db.syncJournal.count());
    await settled(async () => writes);
    expect((await db.syncJournal.count()) - before).toBe(5);
    expect(writes).toBe(5);
  });
});
