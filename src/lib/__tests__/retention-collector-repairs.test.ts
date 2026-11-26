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

import {
  archiveStreamItems,
  captureStreamItem,
  persistCollectedItems,
  pruneIntelligenceHistory,
  runIndustryCollector,
  runMentionCollector,
} from "../controlCenter";
import { saveResearchStory } from "../researchCapture";
import { deduplicateStreamItems } from "../intelligencePresentation";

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

// ─── TRMN-2 / TRMN-4 ─────────────────────────────────────────────────────────
describe("pruned archived mentions survive rule edits (TRMN-2 / TRMN-4)", () => {
  const RULE = "w-gutf";
  async function seedArchivedMention() {
    await db.watchTerms.add({ id: RULE, term: "gearuptofit.com", type: "domain", anchors: [], negatives: [],
      aliases: ["GearUpToFit"], enabled: true, createdAt: iso(START - 300 * DAY) });
    const incoming = {
      title: "GearUpToFit review: the running shoe quiz that actually works",
      url: "https://www.runnersworld.com/gear/a6123/gearuptofit-review/",
      source: "www.runnersworld.com",
      sourceUrl: "https://www.runnersworld.com",
      sourceId: RULE,
      matchedTerm: "gearuptofit.com",
      publishedAt: iso(START),
      dateBasis: "discovered" as const,
      score: 60,
      confidence: "medium" as const,
      verification: "exact-brand" as const,
    };
    expect(await persistCollectedItems("mention", [incoming])).toBe(1);
    const [row] = await db.streamItems.toArray();
    return { row, incoming };
  }

  it("does not bring back a pruned archived mention after its rule gains an anchor or an exclusion", async () => {
    const { row, incoming } = await seedArchivedMention();
    await archiveStreamItems([row.id]);
    vi.setSystemTime(START + 120 * DAY);
    await pruneIntelligenceHistory({ now: START + 120 * DAY });
    expect(await db.streamItems.count()).toBe(0);
    expect(await persistCollectedItems("mention", [incoming])).toBe(0);
    // The owner follows the app's advice and adds an identity anchor (rule id kept).
    await db.watchTerms.update(RULE, { anchors: ["Shoe Match"] });
    expect(await persistCollectedItems("mention", [incoming])).toBe(0);
    await db.watchTerms.update(RULE, { anchors: [], negatives: ["coupon"] });
    expect(await persistCollectedItems("mention", [incoming])).toBe(0);
    expect(await db.streamItems.count()).toBe(0);
  });

  it("keeps a captured, archived mention after its rule's exclusions are edited", async () => {
    const { row } = await seedArchivedMention();
    expect(await captureStreamItem(row.id)).toBe("created");
    await archiveStreamItems([row.id]);
    await db.watchTerms.update(RULE, { negatives: ["coupon"] });
    vi.setSystemTime(START + 120 * DAY);
    await pruneIntelligenceHistory({ now: START + 120 * DAY });
    expect(await db.streamItems.get(row.id)).toBeDefined();
    expect(await db.tasks.count()).toBe(1);
  });

  it("still prunes an archived mention that was never captured", async () => {
    const { row } = await seedArchivedMention();
    // A capture of a different article must not protect this one.
    await db.tasks.add({ id: "intel-capture-other", title: "Review: other", priority: "medium", status: "todo", dueDate: "",
      category: "Brand mentions", description: "Source: https://www.runnersworld.com/gear/other-story\n\nPublisher: x",
      linkedProject: "", subtasks: [], createdAt: iso(START), tags: ["intelligence", "mention"] } as never);
    await archiveStreamItems([row.id]);
    vi.setSystemTime(START + 120 * DAY);
    await pruneIntelligenceHistory({ now: START + 120 * DAY });
    expect(await db.streamItems.count()).toBe(0);
  });
});

// ─── TRMN-3 ──────────────────────────────────────────────────────────────────
describe("a trend tombstone is not released while its feed was not checked (TRMN-3)", () => {
  it("keeps a dated archived story pruned after its still-listing feed was paused for a month", async () => {
    const story = {
      title: "Google Search Central: new guidance on site reputation abuse",
      url: "https://developers.google.com/search/blog/2026/08/site-reputation-abuse",
      summary: "Updated policy.", publishedAt: iso(START - 100 * DAY), source: "Google Search Central",
    };
    providers.collectIndustry.mockImplementation(async ({ data }: any) => ({
      results: data.sources.map((s: any) => ({ sourceId: s.id, feedUrl: "https://developers.google.com/search/blog/feed",
        items: [story], error: null })),
    }));
    await db.feedSources.add({ id: "f-gsc", name: "Google Search Central", url: "https://developers.google.com/search/blog",
      topics: ["core update"], enabled: true, createdAt: iso(START - 400 * DAY) });
    vi.setSystemTime(START - 100 * DAY);
    await runIndustryCollector(false);
    const [row] = await db.streamItems.toArray();
    await db.streamItems.update(row.id, { status: "archived" });
    vi.setSystemTime(START);
    await runIndustryCollector(false);
    expect(await db.streamItems.count()).toBe(0);
    // Paused for a month while other collectors keep pruning.
    await db.feedSources.update("f-gsc", { enabled: false });
    vi.setSystemTime(START + 31 * DAY);
    await pruneIntelligenceHistory({ now: START + 31 * DAY });
    expect(await tombstones("intelligence-trend-tombstones")).toContain(row.id);
    await db.feedSources.update("f-gsc", { enabled: true });
    vi.setSystemTime(START + 32 * DAY);
    expect((await runIndustryCollector(false)).added).toBe(0);
    expect(await db.streamItems.count()).toBe(0);
    // Once the story is older than the 180-day window the collector skips it,
    // so the tombstone is released and the row stays bounded.
    vi.setSystemTime(START + 81 * DAY);
    await pruneIntelligenceHistory({ now: START + 81 * DAY });
    expect(await tombstones("intelligence-trend-tombstones")).not.toContain(row.id);
    expect((await runIndustryCollector(false)).added).toBe(0);
  });

  it("still releases an undated story's tombstone 30 days after no feed lists it", async () => {
    await db.streamItems.add({ id: "undated", kind: "industry", title: "Undated story", url: "https://p.test/undated",
      source: "P", publishedAt: iso(START - 120 * DAY), dateBasis: "discovered", discoveredAt: iso(START - 120 * DAY),
      score: 40, status: "archived" });
    await pruneIntelligenceHistory({ now: START });
    expect(await tombstones("intelligence-trend-tombstones")).toHaveLength(1);
    await pruneIntelligenceHistory({ now: START + 29 * DAY });
    expect(await tombstones("intelligence-trend-tombstones")).toHaveLength(1);
    await pruneIntelligenceHistory({ now: START + 31 * DAY });
    expect(await tombstones("intelligence-trend-tombstones")).toEqual([]);
  });
});

// ─── TRMN-1 ──────────────────────────────────────────────────────────────────
describe("an archived mention keeps its identity when providers change (TRMN-1)", () => {
  const HEADLINE = "GearUpToFit review: the running shoe quiz that actually works";
  let bingItems = "";
  let gnItems = "";
  const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;
  const bingWeb = (pub: string) => `<item><title>${HEADLINE}</title><link>https://www.runnersworld.com/gear/a6123/gearuptofit-review/</link><description>We tried GearUpToFit's shoe match quiz.</description><pubDate>${pub}</pubDate></item>`;
  const googleNews = (pub: string) => `<item><title>${HEADLINE} - Runner's World</title><link>https://news.google.com/rss/articles/CBMiXGh0dHBzOi8vd3d3LnJ1bm5lcnN3b3JsZC5jb20</link><pubDate>${pub}</pubDate><description>${HEADLINE}</description><source url="https://www.runnersworld.com">Runner's World</source></item>`;

  beforeEach(async () => {
    const server = await import("../intelligenceCollectors.server");
    providers.collectMentions.mockImplementation(async ({ data }: any) =>
      server.collectMentionCoverage(data.terms, { ownedHosts: data.ownedHosts }));
    vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("bing.com")) return new Response(rss(bingItems), { status: 200 });
      if (url.includes("news.google.com")) return new Response(rss(gnItems), { status: 200 });
      return new Response("nope", { status: 404 });
    }));
    await db.websites.add({ id: "site-gutf", name: "GearUpToFit", url: "https://gearuptofit.com/", status: "active" } as never);
    await db.watchTerms.add({ id: "w-gutf", term: "gearuptofit.com", type: "domain", anchors: [], negatives: [],
      aliases: ["GearUpToFit"], websiteId: "site-gutf", enabled: true, createdAt: iso(START - 300 * DAY) });
  });
  const activeVerified = async () =>
    deduplicateStreamItems(await db.streamItems.where("kind").equals("mention").toArray())
      .filter((group) => group.status === "active" && group.confidence !== "low");

  it("does not re-add an archived mention when the next scan finds it only through Google News", async () => {
    const pub = new Date(START - 2 * HOUR).toUTCString();
    bingItems = bingWeb(pub); gnItems = googleNews(pub);
    expect((await runMentionCollector(false)).added).toBe(1);
    await archiveStreamItems((await db.streamItems.toArray()).map((row) => row.id));
    vi.setSystemTime(START + 7 * HOUR);
    bingItems = ""; gnItems = googleNews(pub);
    expect((await runMentionCollector(false)).added).toBe(0);
    expect(await activeVerified()).toHaveLength(0);
  });

  it("does not re-add it when it was first seen through Google News and then from both providers", async () => {
    const pub = new Date(START - 2 * HOUR).toUTCString();
    bingItems = ""; gnItems = googleNews(pub);
    expect((await runMentionCollector(false)).added).toBe(1);
    await archiveStreamItems((await db.streamItems.toArray()).map((row) => row.id));
    vi.setSystemTime(START + 7 * HOUR);
    bingItems = bingWeb(pub); gnItems = googleNews(pub);
    expect((await runMentionCollector(false)).added).toBe(0);
    expect(await activeVerified()).toHaveLength(0);
  });

  it("keeps every URL of a pruned archived mention blocked", async () => {
    const pub = new Date(START - 2 * HOUR).toUTCString();
    bingItems = bingWeb(pub); gnItems = googleNews(pub);
    await runMentionCollector(false);
    await archiveStreamItems((await db.streamItems.toArray()).map((row) => row.id));
    vi.setSystemTime(START + 120 * DAY);
    await pruneIntelligenceHistory({ now: START + 120 * DAY });
    expect(await db.streamItems.count()).toBe(0);
    bingItems = ""; gnItems = googleNews(new Date(START + 120 * DAY - 2 * HOUR).toUTCString());
    expect((await runMentionCollector(false)).added).toBe(0);
  });
});
