import { beforeEach, describe, expect, it, vi } from "vitest";

// MI-2: a tracked Research query longer than the feed service accepts must not
// make the whole batch of four sources fail on every refresh.

const state = vi.hoisted(() => ({
  rows: new Map<string, any>(),
  sources: new Map<string, any>(),
  settings: new Map<string, any>(),
  queue: Promise.resolve() as Promise<unknown>,
}));

// Run the real collectIndustry validator and handler, as a browser request would.
vi.mock("@tanstack/react-start", () => {
  const createServerFn = () => {
    let validate: (input: unknown) => unknown = (input) => input;
    const builder = {
      inputValidator(fn: (input: unknown) => unknown) {
        validate = fn;
        return builder;
      },
      handler(fn: (ctx: { data: unknown }) => unknown) {
        return async (opts: { data?: unknown } = {}) => fn({ data: validate(opts.data) });
      },
    };
    return builder;
  };
  return { createServerFn };
});
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: vi.fn(() => new Request("https://example.pages.dev/_serverFn")),
  setResponseHeader: vi.fn(),
}));
vi.mock("../intelligenceConfiguration.server", () => ({
  readIntelligenceConfiguration: vi.fn(async () => ({})),
  requireIntelligenceViewer: vi.fn(async () => undefined),
}));
vi.mock("../intelligenceCollectors.server", () => ({
  collectMentionCoverage: vi.fn(async () => ({ results: [] })),
  collectAudienceMetrics: vi.fn(async () => ({ readings: [] })),
}));
vi.mock("../controlCenter.server", () => ({
  hostOf: (url: string) => new URL(url).hostname,
  readSourceFeed: vi.fn(async (url: string) => ({
    feedUrl: null,
    items: [
      {
        title: `Fresh story from ${new URL(url).hostname}${new URL(url).pathname}`,
        url: `${url.replace(/\/$/, "")}/fresh-story-${encodeURIComponent(url).length}`,
        publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
      },
    ],
  })),
}));
vi.mock("@/lib/newsProviders.server", () => ({
  searchNewsCoverage: vi.fn(),
  summarizeProviderFailures: vi.fn(() => []),
}));
vi.mock("@/lib/anthropicServer", () => ({
  anthropicComplete: vi.fn(),
  isAnthropicAvailable: vi.fn(() => false),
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
          for (const row of rows) state.rows.set(row.id, structuredClone(row));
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
      watchTerms: { toArray: async () => [] },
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

import { runIndustryCollector } from "../controlCenter";
import { feedTopics, trackTopicSource } from "../trendSources";

const LONG_QUERY =
  "how cordless pole saws compare with gas pole saws for pruning tall backyard trees safely in small suburban gardens this year";
const ordinary = (id: string, host: string) => ({
  id,
  name: host,
  url: `https://${host}/`,
  feedUrl: `https://${host}/feed.xml`,
  topics: ["pruning"],
  enabled: true,
  createdAt: "2026-11-01T00:00:00Z",
});

beforeEach(() => {
  state.rows.clear();
  state.sources.clear();
  state.settings.clear();
  state.queue = Promise.resolve();
  for (const [id, host] of [
    ["a", "gardening-one.example"],
    ["b", "gardening-two.example"],
    ["c", "gardening-three.example"],
  ])
    state.sources.set(id, ordinary(id, host));
});

describe("tracked topics stay within the feed service limits", () => {
  it("stores a long research query as a topic the feed service accepts", () => {
    expect(LONG_QUERY.length).toBeGreaterThan(120);
    const source = trackTopicSource(LONG_QUERY);
    expect(source.topics).toHaveLength(1);
    expect(source.topics![0].length).toBeLessThanOrEqual(120);
    expect(LONG_QUERY.startsWith(source.topics![0])).toBe(true);
    // Cut at a word boundary so the topic still matches headlines word by word.
    expect(LONG_QUERY.charAt(source.topics![0].length)).toBe(" ");
    // The search itself still uses the whole query; the URL is the source identity.
    expect(decodeURIComponent(source.url).replace(/\+/g, " ")).toContain(LONG_QUERY);
  });

  it("caps topic count and length and drops blanks and repeats", () => {
    const many = Array.from({ length: 30 }, (_, index) => `topic ${index}`);
    expect(feedTopics(many)).toHaveLength(20);
    expect(feedTopics(["  core update ", "", "core update", "x".repeat(200)])).toEqual([
      "core update",
      "x".repeat(120),
    ]);
  });

  it("refreshes the other feeds of a batch that holds a newly tracked long topic", async () => {
    state.sources.set("t", { id: "t", ...trackTopicSource(LONG_QUERY) });
    const result = await runIndustryCollector(false);
    expect(result.errors).toEqual([]);
    expect(result.checked).toBe(4);
    for (const row of state.sources.values()) expect(row.lastError).toBeUndefined();
  });

  it("refreshes a batch that holds a topic saved before the limit existed", async () => {
    state.sources.set("legacy", {
      id: "legacy",
      name: "Topic · legacy",
      url: "https://news.google.com/rss/search?q=legacy",
      topics: [LONG_QUERY, ...Array.from({ length: 25 }, (_, index) => `topic ${index}`)],
      enabled: true,
      createdAt: "2026-11-01T00:00:00Z",
    });
    const result = await runIndustryCollector(false);
    expect(result.errors).toEqual([]);
    expect(result.checked).toBe(4);
    // Saved topics are left exactly as the owner stored them.
    expect(state.sources.get("legacy").topics[0]).toBe(LONG_QUERY);
  });
});
