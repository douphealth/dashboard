import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: new Map<string, any>(),
  sources: new Map<string, any>(),
  watches: new Map<string, any>(),
  settings: new Map<string, any>(),
  queue: Promise.resolve() as Promise<unknown>,
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
}));

vi.mock("@/lib/db", () => {
  const matching = (field: string, test: (value: any) => boolean) => ({
    toArray: async () =>
      structuredClone([...state.rows.values()].filter((row) => test(row[field]))),
    count: async () => [...state.rows.values()].filter((row) => test(row[field])).length,
  });
  return {
    genId: () => crypto.randomUUID(),
    db: {
      streamItems: {
        toArray: async () => structuredClone([...state.rows.values()]),
        where: (field: string) => ({
          equals: (value: unknown) => matching(field, (v) => v === value),
          below: (value: string) => matching(field, (v) => typeof v === "string" && v < value),
        }),
        bulkAdd: async (rows: any[]) => {
          for (const row of rows) {
            if (state.rows.has(row.id)) throw new Error("Duplicate key");
            state.rows.set(row.id, structuredClone(row));
          }
        },
        bulkDelete: async (ids: string[]) => {
          for (const id of ids) state.rows.delete(id);
        },
      },
      feedSources: {
        toArray: async () => structuredClone([...state.sources.values()]),
        update: async (id: string, patch: any) => {
          state.sources.set(id, { ...state.sources.get(id), ...patch });
          return 1;
        },
      },
      watchTerms: {
        toArray: async () => structuredClone([...state.watches.values()]),
        update: async (id: string, patch: any) => {
          state.watches.set(id, { ...state.watches.get(id), ...patch });
          return 1;
        },
      },
      websites: { toArray: async () => [] },
      tasks: {
        toCollection: () => ({ primaryKeys: async () => [] }),
        bulkGet: async (ids: string[]) => ids.map(() => undefined),
      },
      decisions: { toArray: async () => [] },
      settings: {
        get: async (id: string) => structuredClone(state.settings.get(id)),
        put: async (row: any) => {
          state.settings.set(row.id, structuredClone(row));
        },
      },
      syncHealth: {
        get: async () => undefined,
        put: async () => undefined,
        update: async () => 1,
      },
      transaction: (...args: unknown[]) => {
        const operation = state.queue.then(args.at(-1) as () => Promise<unknown>);
        state.queue = operation.catch(() => undefined);
        return operation;
      },
    },
  };
});
vi.mock("@/lib/cloudSync", () => ({ expectCloudRecordsCreated: () => () => {}, markCloudRecordDirty: vi.fn(), queueCloudPush: vi.fn() }));
vi.mock("@/lib/controlCenter.functions", () => ({
  collectAudience: vi.fn(),
  collectIndustry: state.collectIndustry,
  collectMentions: state.collectMentions,
  rankStories: vi.fn(),
}));

import { runIndustryCollector, runMentionCollector } from "../controlCenter";

const DAY = 86_400_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const OLD_URL = "https://developers.google.com/search/blog/2025/04/old-post";

beforeEach(() => {
  state.rows.clear();
  state.sources.clear();
  state.watches.clear();
  state.settings.clear();
  state.queue = Promise.resolve();
  state.collectIndustry.mockReset();
  state.collectMentions.mockReset();
  state.sources.set("src", {
    id: "src",
    name: "Google Search Central",
    url: "https://developers.google.com/search/blog",
    enabled: true,
    topics: ["Google Search"],
    createdAt: iso(400 * DAY),
  });
});

describe("retention never undoes the owner's archive decisions (TR-10)", () => {
  it("does not re-create a pruned story that a slow feed still lists", async () => {
    const oldItem = {
      title: "Old Search Central post",
      url: OLD_URL,
      source: "Google Search Central",
      publishedAt: iso(200 * DAY),
    };
    const fresh = {
      title: "New Search Central post",
      url: "https://developers.google.com/search/blog/2026/11/new-post",
      source: "Google Search Central",
      publishedAt: iso(2 * 3_600_000),
    };
    const undated = {
      title: "Undated Search Central page",
      url: "https://developers.google.com/search/blog/undated",
      source: "Google Search Central",
    };
    state.collectIndustry.mockResolvedValue({
      results: [{ sourceId: "src", feedUrl: null, items: [oldItem, fresh, undated], error: null }],
    });
    state.rows.set("archived-old", {
      id: "archived-old",
      kind: "industry",
      title: oldItem.title,
      url: OLD_URL,
      source: oldItem.source,
      publishedAt: oldItem.publishedAt,
      dateBasis: "published",
      discoveredAt: iso(200 * DAY),
      status: "archived",
      score: 40,
    });

    await runIndustryCollector(false); // prunes the archived row
    expect(state.rows.has("archived-old")).toBe(false);
    const second = await runIndustryCollector(false);

    const old = [...state.rows.values()].filter((row) => row.url === OLD_URL);
    expect(old).toEqual([]);
    expect(second.added).toBe(0);
    // Fresh and undated stories are still collected.
    const urls = [...state.rows.values()].map((row) => row.url).sort();
    expect(urls).toEqual([fresh.url, undated.url].sort());
  });
});

describe("collected mentions keep their verified-identity priority (TR-3)", () => {
  it("stores a fresh exact-domain mention in the high band", async () => {
    state.watches.set("w1", {
      id: "w1",
      term: "plantastichaven.com",
      type: "domain",
      enabled: true,
      createdAt: iso(30 * DAY),
    });
    state.collectMentions.mockResolvedValue({
      results: [
        {
          termId: "w1",
          term: "plantastichaven.com",
          checked: true,
          candidates: 1,
          excludedOwned: 0,
          rejected: 0,
          partial: false,
          providers: [{ name: "Google News RSS", ok: true, count: 1 }],
          fetchedAt: new Date().toISOString(),
          cached: false,
          error: null,
          items: [
            {
              title: "Ten houseplant blogs worth following, including plantastichaven.com",
              url: "https://gardening.example/blogs",
              source: "Gardening Weekly",
              publishedAt: iso(2 * 3_600_000),
              verification: "exact-domain",
              confidence: "high",
              matchedAnchors: [],
              verificationReason: "Exact domain",
              corroborationCount: 0,
              retrievalProviders: ["Google News RSS"],
            },
          ],
        },
      ],
    });
    await runMentionCollector(false);
    const stored = [...state.rows.values()].filter((row) => row.kind === "mention");
    expect(stored).toHaveLength(1);
    expect(stored[0].score).toBeGreaterThanOrEqual(60);
  });
});
