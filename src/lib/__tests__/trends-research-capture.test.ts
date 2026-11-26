import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: new Map<string, any>(),
  tasks: new Map<string, any>(),
  queue: Promise.resolve() as Promise<unknown>,
}));
vi.mock("@/lib/db", () => ({
  genId: () => crypto.randomUUID(),
  db: {
    streamItems: {
      toArray: async () => structuredClone([...state.rows.values()]),
      get: async (id: string) => structuredClone(state.rows.get(id)),
      update: async (id: string, patch: any) => {
        const row = state.rows.get(id);
        if (!row) return 0;
        state.rows.set(id, { ...row, ...patch });
        return 1;
      },
      bulkAdd: async (rows: any[]) => {
        for (const row of rows) state.rows.set(row.id, structuredClone(row));
      },
      where: () => ({
        equals: () => ({
          toArray: async () =>
            structuredClone([...state.rows.values()].filter((row) => row.kind === "industry")),
        }),
      }),
    },
    watchTerms: { toArray: async () => [] },
    // persistCollectedItems reads the retention tombstone row (none in these tests).
    settings: { get: async () => undefined },
    tasks: {
      get: async (id: string) => structuredClone(state.tasks.get(id)),
      add: async (task: any) => {
        state.tasks.set(task.id, structuredClone(task));
      },
    },
    transaction: (...args: unknown[]) => {
      const operation = state.queue.then(args.at(-1) as () => Promise<unknown>);
      state.queue = operation.catch(() => undefined);
      return operation;
    },
  },
}));
vi.mock("@/lib/cloudSync", () => ({ markCloudRecordDirty: vi.fn(), queueCloudPush: vi.fn() }));
vi.mock("@/lib/controlCenter.functions", () => ({
  collectAudience: vi.fn(),
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  rankStories: vi.fn(),
  searchIndustryTopic: vi.fn(),
}));

import { saveResearchStory } from "../researchCapture";

const story = {
  title: "Houseplant fungus gnats: how to get rid of them",
  url: "https://plants.example/gnats?utm_source=newsletter",
  source: "Plants Weekly",
  sourceUrl: "https://plants.example/",
  publishedAt: "2026-11-16T08:00:00.000Z",
  relevanceScore: 80,
  retrievalProvider: "google-news" as const,
  retrievalProviders: ["google-news" as const, "bing-news" as const],
};

beforeEach(() => {
  state.rows.clear();
  state.tasks.clear();
});

describe("research results can be kept (TR-14)", () => {
  it("saves a result to Monitor as a search-attributed story", async () => {
    const saved = await saveResearchStory(story, { capture: false });
    const row = state.rows.get(saved.id);
    expect(row).toMatchObject({
      kind: "industry",
      status: "active",
      dateBasis: "published",
      verification: "topic-search",
      confidence: "medium",
      evidenceType: "multi-news",
    });
    expect(saved.task).toBeUndefined();
  });

  it("captures a result as a follow-up task, and capturing again finds the same story", async () => {
    const first = await saveResearchStory(story, { capture: true });
    expect(first.task).toBe("created");
    const again = await saveResearchStory(
      { ...story, url: "https://plants.example/gnats" },
      { capture: true },
    );
    expect(again.id).toBe(first.id);
    expect(again.task).toBe("exists");
    expect(state.rows.size).toBe(1);
    expect(state.tasks.size).toBe(1);
  });

  it("marks undated results as discoveries rather than inventing a publication date", async () => {
    const saved = await saveResearchStory(
      { ...story, url: "https://plants.example/undated", publishedAt: undefined },
      { capture: false },
    );
    expect(state.rows.get(saved.id)).toMatchObject({ dateBasis: "discovered" });
  });
});
