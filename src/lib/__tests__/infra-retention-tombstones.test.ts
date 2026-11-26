// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type AudienceReading, type StreamItem } from "../db";
import {
  downsampleAudienceReadings,
  persistCollectedItems,
  pruneIntelligenceHistory,
} from "../controlCenter";

vi.mock("@/lib/controlCenter.functions", () => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));

const DAY = 86_400_000;
const START = Date.parse("2026-11-26T12:00:00Z");
const at = (days: number) => START + days * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
const item = (id: string, patch: Partial<StreamItem> = {}): StreamItem => ({
  id,
  kind: "industry",
  title: `Story ${id}`,
  url: `https://publisher.test/${id}`,
  source: "Publisher",
  publishedAt: iso(at(-200)),
  dateBasis: "published",
  discoveredAt: iso(at(-1)),
  score: 40,
  status: "active",
  ...patch,
});
const asIncoming = (row: StreamItem) => {
  const { id: _id, kind: _kind, status: _status, discoveredAt: _discoveredAt, ...rest } = row;
  return rest;
};
/** Every tombstone entry held in any settings row. */
async function tombstoneCount() {
  return (await db.settings.toArray()).reduce(
    (sum, row) => sum + Object.keys(row.streamTombstones ?? {}).length,
    0,
  );
}
async function journalSettled() {
  let last = -1;
  for (let i = 0; i < 200; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const count = await db.syncJournal.count();
    if (count === last) return;
    last = count;
  }
}

beforeEach(async () => {
  await journalSettled();
  await Promise.all([
    db.streamItems.clear(),
    db.decisions.clear(),
    db.tasks.clear(),
    db.audienceReadings.clear(),
    db.settings.clear(),
    db.watchTerms.clear(),
  ]);
  await journalSettled();
  await db.syncJournal.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("retention tombstones", () => {
  it("keeps an archived mention's tombstone through heavy Trends churn, so it is not re-added", async () => {
    await db.watchTerms.add({
      id: "w1",
      term: "GearUpToFit",
      type: "brand",
      enabled: true,
      createdAt: iso(at(-300)),
    });
    const mention = item("m-archived", {
      kind: "mention",
      sourceId: "w1",
      matchedTerm: "GearUpToFit",
      status: "archived",
      discoveredAt: iso(at(-120)),
      dateBasis: "discovered",
    });
    await db.streamItems.add(mention);
    await pruneIntelligenceHistory({ now: START });
    expect(await db.streamItems.count()).toBe(0);

    // 12 days of 500 new trend stories a day, each pruned by the cap: 6,000
    // trend tombstones, more than any shared budget would hold.
    for (let day = 1; day <= 12; day++) {
      vi.setSystemTime(at(day));
      await db.streamItems.bulkAdd(
        Array.from({ length: 500 }, (_, i) =>
          item(`d${day}-${i}`, { discoveredAt: iso(at(day)), publishedAt: iso(at(day)) }),
        ),
      );
      await pruneIntelligenceHistory({ now: at(day), maxIndustryItems: 0 });
    }
    expect(await db.streamItems.where("kind").equals("industry").count()).toBe(0);

    // The evergreen search result comes back on the next Mentions scan.
    expect(await persistCollectedItems("mention", [asIncoming(mention)])).toBe(0);
    expect(await db.streamItems.where("kind").equals("mention").count()).toBe(0);
  }, 120_000);

  it("keeps a trend tombstone while its feed still lists the story, and drops it once no feed has for 30 days", async () => {
    const listed = item("still-listed", { status: "archived", discoveredAt: iso(at(-120)) });
    const gone = item("gone-from-feed", { status: "archived", discoveredAt: iso(at(-120)) });
    await db.streamItems.bulkAdd([listed, gone]);
    await pruneIntelligenceHistory({ now: START });
    expect(await tombstoneCount()).toBe(2);

    // A slow feed keeps listing one story on every refresh; the other is no longer listed.
    for (const day of [10, 20, 30, 40]) {
      vi.setSystemTime(at(day));
      expect(await persistCollectedItems("industry", [asIncoming(listed)])).toBe(0);
    }
    vi.setSystemTime(at(45));
    await pruneIntelligenceHistory({ now: at(45) });
    // The story the feed still lists stays blocked; the unlisted one is no
    // longer held, so the row stays bounded by what feeds still list.
    expect(await tombstoneCount()).toBe(1);
    expect(await persistCollectedItems("industry", [asIncoming(listed)])).toBe(0);
  });
});

describe("audience downsampling", () => {
  const reading = (
    id: string,
    capturedAt: string,
    patch: Partial<AudienceReading> = {},
  ): AudienceReading => ({
    id,
    accountId: "acct",
    capturedAt,
    followers: 100,
    status: "ok",
    provider: "GitHub API",
    metricSemantics: "exact",
    method: "official-api",
    identityVerified: true,
    ...patch,
  });

  it("keeps the day's trusted reading when a later same-day reading failed identity verification", async () => {
    await db.audienceReadings.bulkAdd([
      reading("verified-morning", "2026-10-01T06:00:00Z"),
      reading("unverified-evening", "2026-10-01T18:00:00Z", { identityVerified: false }),
    ]);
    await downsampleAudienceReadings(START);
    const left = (await db.audienceReadings.toArray()).map((row) => row.id);
    expect(left).toContain("verified-morning");
  });
});
