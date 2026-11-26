// @vitest-environment jsdom
// Shell background collection refreshes only what is stale (MI-5): Mentions
// uses the same stale-only scan as the Mentions page, Audience refreshes only
// the profiles that are stale.
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  feedSources: [] as any[],
  watchTerms: [] as any[],
  audienceAccounts: [] as any[],
  industry: vi.fn(async () => ({})),
  mentions: vi.fn(async () => ({})),
  audience: vi.fn(async () => ({})),
}));
vi.mock("@/lib/db", () => ({
  db: {
    feedSources: { toArray: async () => state.feedSources },
    watchTerms: { toArray: async () => state.watchTerms },
    audienceAccounts: { toArray: async () => state.audienceAccounts },
  },
}));
vi.mock("@/lib/controlCenter", () => ({
  runIndustryCollector: state.industry,
  runMentionCollector: state.mentions,
  runAudienceCollector: state.audience,
}));

import { staleAudienceIds } from "../backgroundCollection";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  state.industry.mockClear();
  state.mentions.mockClear();
  state.audience.mockClear();
  state.feedSources = [{ id: "s1", enabled: true, lastCheckedAt: ago(1) }];
  state.watchTerms = [
    ...Array.from({ length: 11 }, (_, i) => ({ id: `w${i}`, enabled: true, lastCheckedAt: ago(1) })),
    { id: "w-new", enabled: true },
  ];
  state.audienceAccounts = [
    { id: "a1", lastCheckedAt: ago(1) },
    { id: "a2", lastCheckedAt: ago(2) },
    { id: "a-new" },
    { id: "a-old", lastCheckedAt: ago(9) },
  ];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("background collection scope (MI-5)", () => {
  it("lists only stale or never-checked audience profiles", () => {
    expect(staleAudienceIds({ now: NOW, audienceAccounts: state.audienceAccounts })).toEqual(["a-new", "a-old"]);
  });

  it("scans only stale Mentions rules and refreshes only stale Audience profiles", async () => {
    const { BackgroundIntelligence } = await import("@/hooks/useBackgroundIntelligence");
    render(createElement(BackgroundIntelligence));
    await vi.advanceTimersByTimeAsync(16_000);
    expect(state.industry).not.toHaveBeenCalled();
    expect(state.mentions.mock.calls).toEqual([[false, { staleOnly: true }]]);
    expect(state.audience.mock.calls).toEqual([[["a-new", "a-old"]]]);
  });
});
