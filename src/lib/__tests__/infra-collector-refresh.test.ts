import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedSource } from "../db";

const calls = vi.hoisted(() => ({ active: 0, peak: 0, industryIds: [] as string[][] }));
vi.mock("@/lib/controlCenter.functions", () => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));

import { db } from "../db";
import { collectIndustry } from "@/lib/controlCenter.functions";
import { runIndustryCollector } from "../controlCenter";

const source = (i: number, patch: Partial<FeedSource> = {}): FeedSource => ({
  id: `src-${String(i).padStart(2, "0")}`,
  name: `Publisher ${i}`,
  url: `https://publisher${i}.test/news/`,
  enabled: true,
  createdAt: "2026-11-01T00:00:00Z",
  ...patch,
});
type IndustryInput = { data: { sources: Array<{ id: string; url: string }> } };

beforeEach(async () => {
  vi.clearAllMocks();
  calls.active = 0;
  calls.peak = 0;
  calls.industryIds = [];
  await Promise.all([
    db.feedSources.clear(),
    db.streamItems.clear(),
    db.syncHealth.clear(),
    db.watchTerms.clear(),
    db.audienceAccounts.clear(),
    db.audienceReadings.clear(),
  ]);
});

describe("Refresh feeds", () => {
  it("runs source batches concurrently instead of one after another", async () => {
    await db.feedSources.bulkAdd(Array.from({ length: 12 }, (_, i) => source(i)));
    vi.mocked(collectIndustry).mockImplementation((async ({ data }: IndustryInput) => {
      calls.active++;
      calls.peak = Math.max(calls.peak, calls.active);
      calls.industryIds.push(data.sources.map((s) => s.id));
      await new Promise((resolve) => setTimeout(resolve, 25));
      calls.active--;
      return {
        results: data.sources.map((s) => ({
          sourceId: s.id,
          feedUrl: `${s.url}feed`,
          items: [],
          error: null,
        })),
      };
    }) as never);
    const result = await runIndustryCollector(false);
    expect(calls.industryIds.flat().sort()).toHaveLength(12);
    expect(calls.industryIds.every((batch) => batch.length <= 4)).toBe(true);
    expect(calls.peak).toBeGreaterThan(1);
    expect(result).toMatchObject({ checked: 12, total: 12 });
  });

  it("does not repeat full feed discovery for a source whose discovery failed in the last 24 hours", async () => {
    await db.feedSources.bulkAdd([source(1), source(2)]);
    vi.mocked(collectIndustry).mockImplementation((async ({ data }: IndustryInput) => {
      calls.industryIds.push(data.sources.map((s) => s.id));
      return {
        results: data.sources.map((s) =>
          s.id === "src-01"
            ? {
                sourceId: s.id,
                feedUrl: null,
                items: [],
                error: "No readable RSS/Atom feed found. Add the publisher's exact feed URL.",
              }
            : { sourceId: s.id, feedUrl: `${s.url}feed`, items: [], error: null },
        ),
      };
    }) as never);
    await runIndustryCollector(false);
    const broken = await db.feedSources.get("src-01");
    expect(broken?.discoveryFailedAt).toBeTruthy();
    expect((await db.feedSources.get("src-02"))?.discoveryFailedAt).toBeUndefined();

    const second = await runIndustryCollector(false);
    expect(calls.industryIds[1]).toEqual(["src-02"]);
    expect(second.checked).toBe(1);
    expect(second.total).toBe(2);
    const after = await db.feedSources.get("src-01");
    expect(after?.lastError).toMatch(/feed URL/i);
    // The original failure time is kept, so discovery is retried once 24 hours have passed.
    expect(after?.discoveryFailedAt).toBe(broken?.discoveryFailedAt);

    await db.feedSources.update("src-01", {
      discoveryFailedAt: new Date(Date.now() - 25 * 3_600_000).toISOString(),
    });
    await runIndustryCollector(false);
    expect(calls.industryIds[2]).toEqual(["src-01", "src-02"]);
  });

  it("lets a manual refresh retry discovery that is paused after a failure", async () => {
    await db.feedSources.add(source(1));
    vi.mocked(collectIndustry).mockImplementation((async ({ data }: IndustryInput) => {
      calls.industryIds.push(data.sources.map((s) => s.id));
      return {
        results: data.sources.map((s) => ({
          sourceId: s.id,
          feedUrl: null,
          items: [],
          error: "No readable RSS/Atom feed found. Add the publisher's exact feed URL.",
        })),
      };
    }) as never);
    await runIndustryCollector(false);
    // The automatic refresh respects the pause...
    await runIndustryCollector(false);
    expect(calls.industryIds).toEqual([["src-01"]]);
    // ...but the owner pressing "Refresh feeds" tries the page again now.
    await runIndustryCollector(false, { retryDiscovery: true });
    expect(calls.industryIds).toEqual([["src-01"], ["src-01"]]);
  });
});
