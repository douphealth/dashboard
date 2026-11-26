// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, type AudienceReading, type StreamItem } from "../db";
import * as controlCenter from "../controlCenter";

vi.mock("@/lib/controlCenter.functions", () => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));

type Retention = {
  pruneIntelligenceHistory: (options?: {
    now?: number;
    maxIndustryItems?: number;
  }) => Promise<{ removed: number }>;
  downsampleAudienceReadings: (now?: number) => Promise<number>;
};
const retention = controlCenter as unknown as typeof controlCenter & Retention;
const { persistCollectedItems } = controlCenter;

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-26T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const item = (id: string, patch: Partial<StreamItem> = {}): StreamItem => ({
  id,
  kind: "industry",
  title: `Story ${id}`,
  url: `https://publisher.test/${id}`,
  source: "Publisher",
  publishedAt: ago(200),
  dateBasis: "published",
  discoveredAt: ago(1),
  score: 40,
  status: "active",
  ...patch,
});
const asIncoming = (row: StreamItem) => {
  const { id: _id, kind: _kind, status: _status, discoveredAt: _discoveredAt, ...rest } = row;
  return rest;
};

async function journalSettled() {
  let last = -1;
  for (let i = 0; i < 100; i++) {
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
});

describe("intelligence stream retention", () => {
  it("prunes old archived, read and stale trend rows but keeps reviewed evidence", async () => {
    await db.watchTerms.add({
      id: "w1",
      term: "GearUpToFit",
      type: "brand",
      enabled: true,
      createdAt: ago(300),
    });
    await db.streamItems.bulkAdd([
      item("archived-old", { status: "archived", discoveredAt: ago(100) }),
      item("archived-recent", { status: "archived", discoveredAt: ago(30) }),
      item("stale-active", { discoveredAt: ago(200) }),
      item("active-100d", { discoveredAt: ago(100) }),
      item("read-old", { read: true, discoveredAt: ago(100) }),
      item("mention-archived-old", {
        kind: "mention",
        sourceId: "w1",
        matchedTerm: "GearUpToFit",
        status: "archived",
        discoveredAt: ago(100),
      }),
      item("mention-active-ancient", {
        kind: "mention",
        sourceId: "w1",
        matchedTerm: "GearUpToFit",
        discoveredAt: ago(300),
      }),
      item("decision-linked", { status: "archived", discoveredAt: ago(100) }),
      item("captured", { status: "archived", discoveredAt: ago(100) }),
    ]);
    await db.decisions.add({
      id: "d1",
      title: "Act",
      context: "",
      source: "mention",
      sourceRef: "decision-linked",
    } as never);
    await db.tasks.add({ id: "intel-capture-captured", title: "Follow up" } as never);

    const result = await retention.pruneIntelligenceHistory({ now: NOW });
    expect(result.removed).toBe(4);
    const left = (await db.streamItems.toArray()).map((row) => row.id).sort();
    expect(left).toEqual([
      "active-100d",
      "archived-recent",
      "captured",
      "decision-linked",
      "mention-active-ancient",
    ]);

    // Deletes go through the cloud-sync journal so a restore or another device does not bring them back.
    await journalSettled();
    expect((await db.syncJournal.get("streamItems::archived-old"))?.operation).toBe("delete");
    expect((await db.syncJournal.get("streamItems::mention-archived-old"))?.operation).toBe(
      "delete",
    );
  });

  it("does not re-add a pruned row when a feed or search provider returns it again", async () => {
    await db.watchTerms.add({
      id: "w1",
      term: "GearUpToFit",
      type: "brand",
      enabled: true,
      createdAt: ago(300),
    });
    const mention = item("m-old", {
      kind: "mention",
      sourceId: "w1",
      matchedTerm: "GearUpToFit",
      status: "archived",
      discoveredAt: ago(120),
      dateBasis: "discovered",
    });
    const story = item("s-old", { status: "archived", discoveredAt: ago(120) });
    await db.streamItems.bulkAdd([mention, story]);
    await retention.pruneIntelligenceHistory({ now: NOW });
    expect(await db.streamItems.count()).toBe(0);
    expect(await persistCollectedItems("mention", [asIncoming(mention)])).toBe(0);
    expect(await persistCollectedItems("industry", [asIncoming(story)])).toBe(0);
    // Unrelated new items are still stored.
    expect(await persistCollectedItems("industry", [asIncoming(item("brand-new"))])).toBe(1);
  });

  it("keeps only the newest trend stories beyond the cap, never mentions", async () => {
    await db.streamItems.bulkAdd([
      ...Array.from({ length: 6 }, (_, i) => item(`trend-${i}`, { discoveredAt: ago(10 - i) })),
      item("mention-1", { kind: "mention", discoveredAt: ago(20) }),
    ]);
    await retention.pruneIntelligenceHistory({ now: NOW, maxIndustryItems: 4 });
    const left = (await db.streamItems.toArray()).map((row) => row.id).sort();
    expect(left).toEqual(["mention-1", "trend-2", "trend-3", "trend-4", "trend-5"]);
  });
});

describe("audience reading retention", () => {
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
    ...patch,
  });

  it("keeps one reading per account, provider and day after 30 days", async () => {
    await db.audienceReadings.bulkAdd([
      reading("old-morning", "2026-10-01T06:00:00Z"),
      reading("old-evening", "2026-10-01T18:00:00Z"),
      reading("old-other-provider", "2026-10-01T07:00:00Z", { provider: "Public page" }),
      reading("recent-morning", "2026-11-20T06:00:00Z"),
      reading("recent-evening", "2026-11-20T18:00:00Z"),
    ]);
    expect(await retention.downsampleAudienceReadings(NOW)).toBe(1);
    const left = (await db.audienceReadings.toArray()).map((row) => row.id).sort();
    expect(left).toEqual(["old-evening", "old-other-provider", "recent-evening", "recent-morning"]);
  });
});
