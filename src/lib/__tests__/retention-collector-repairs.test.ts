// @vitest-environment jsdom
// Retention repairs from the final review, exercised against the real Dexie
// database (fake-indexeddb), not a mock.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type StreamItem } from "../db";

const providers = vi.hoisted(() => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));
vi.mock("@/lib/controlCenter.functions", () => providers);

import { persistCollectedItems, pruneIntelligenceHistory } from "../controlCenter";
import { saveResearchStory } from "../researchCapture";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const BASE = Date.parse("2026-11-26T12:00:00Z");
let testNo = 0;
let START = BASE;
const iso = (ms: number) => new Date(ms).toISOString();

async function journalSettled() {
  let last = -1;
  for (let i = 0; i < 200; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const count = await db.syncJournal.count();
    if (count === last) return;
    last = count;
  }
}
const asIncoming = (row: StreamItem) => {
  const { id: _id, kind: _kind, status: _status, discoveredAt: _discoveredAt, ...rest } = row;
  return rest;
};
const tombstones = async (row: string) =>
  Object.keys((await db.settings.get(row))?.streamTombstones ?? {});

beforeEach(async () => {
  await journalSettled();
  await Promise.all([
    db.streamItems.clear(), db.decisions.clear(), db.tasks.clear(), db.settings.clear(),
    db.watchTerms.clear(), db.websites.clear(), db.syncHealth.clear(), db.feedSources.clear(),
  ]);
  await journalSettled();
  await db.syncJournal.clear();
  // Each test runs on its own day range so module-level provider caches never overlap.
  START = BASE + testNo++ * 1000 * DAY;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  for (const fn of Object.values(providers)) fn.mockReset();
  try { localStorage.clear(); } catch { /* storage polyfill */ }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ─── MI-1 / TRMN-5 ───────────────────────────────────────────────────────────
describe("an explicit Research save overrides a retention tombstone (MI-1 / TRMN-5)", () => {
  const story = {
    title: "Google confirms November 2026 core update is rolling out",
    url: "https://www.seroundtable.com/google-november-2026-core-update-40123.html",
    source: "Search Engine Roundtable",
    sourceUrl: "https://www.seroundtable.com/",
    retrievalProvider: "google-news" as const,
  };

  async function pruneByCap() {
    const publishedAt = iso(START - 3 * DAY);
    expect(await persistCollectedItems("industry", [{ ...story, publishedAt, dateBasis: "published", score: 50 }])).toBe(1);
    const [row] = await db.streamItems.toArray();
    await db.streamItems.update(row.id, { discoveredAt: iso(START - 3 * DAY) });
    await db.streamItems.bulkAdd(Array.from({ length: 5 }, (_, i) => ({
      ...row, id: `newer-${i}`, url: `https://x.test/${i}`, discoveredAt: iso(START - i * HOUR),
    })));
    await pruneIntelligenceHistory({ now: START, maxIndustryItems: 4 });
    expect(await db.streamItems.get(row.id)).toBeUndefined();
    expect(await tombstones("intelligence-trend-tombstones")).toContain(row.id);
    // A feed that still lists it stays blocked.
    expect(await persistCollectedItems("industry", [{ ...asIncoming(row) }])).toBe(0);
    return { row, publishedAt };
  }

  it("saves to Monitor and captures a story the 2,000-story cap pruned", async () => {
    const { row, publishedAt } = await pruneByCap();
    const saved = await saveResearchStory({ ...story, publishedAt }, { capture: false });
    expect(saved).toEqual({ id: row.id, added: true });
    const back = await db.streamItems.get(row.id);
    expect(back?.status).toBe("active");
    // Fresh discovery time, so the cap does not prune it again straight away.
    expect(back?.discoveredAt).toBe(iso(START));
    expect(await tombstones("intelligence-trend-tombstones")).not.toContain(row.id);

    const captured = await saveResearchStory({ ...story, publishedAt }, { capture: true });
    expect(captured).toEqual({ id: row.id, added: false, task: "created" });
    // Feeds that list it again do not add a second copy.
    expect(await persistCollectedItems("industry", [{ ...asIncoming(row) }])).toBe(0);
    expect(await db.streamItems.where("kind").equals("industry").count()).toBe(5);
  });

  it("captures straight away when the first action is Capture", async () => {
    const { row, publishedAt } = await pruneByCap();
    const captured = await saveResearchStory({ ...story, publishedAt }, { capture: true });
    expect(captured).toEqual({ id: row.id, added: true, task: "created" });
    expect((await db.streamItems.get(row.id))?.status).toBe("active");
  });
});
