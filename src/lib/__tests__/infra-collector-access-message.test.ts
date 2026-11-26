import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedSource } from "../db";

vi.mock("@/lib/controlCenter.functions", () => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));

import { db } from "../db";
import { collectAudience, collectIndustry, collectMentions } from "@/lib/controlCenter.functions";
import { runAudienceCollector, runIndustryCollector, runMentionCollector } from "../controlCenter";

const ACCESS = /Sign in through Cloudflare Access/;
const source = (i: number, patch: Partial<FeedSource> = {}): FeedSource => ({
  id: `src-${String(i).padStart(2, "0")}`,
  name: `Publisher ${i}`,
  url: `https://publisher${i}.test/news/`,
  enabled: true,
  createdAt: "2026-11-01T00:00:00Z",
  ...patch,
});

beforeEach(async () => {
  vi.clearAllMocks();
  await Promise.all([
    db.feedSources.clear(),
    db.streamItems.clear(),
    db.syncHealth.clear(),
    db.watchTerms.clear(),
    db.audienceAccounts.clear(),
    db.audienceReadings.clear(),
  ]);
});

describe("collectors blocked by origin Cloudflare Access", () => {
  const accessError = () =>
    Promise.reject(new Error("Cloudflare Access authentication is required."));

  it("Trends says to sign in through Access instead of 'Feed service unavailable'", async () => {
    await db.feedSources.add(source(1));
    vi.mocked(collectIndustry).mockImplementation(accessError as never);
    const result = await runIndustryCollector(false);
    expect(result.checked).toBe(0);
    expect(result.errors.join(" ")).toMatch(ACCESS);
    // The refresh toast can name the Access reason instead of a generic outage.
    expect(result.accessBlocked).toMatch(ACCESS);
    const health = await db.syncHealth.get("feeds");
    expect(health?.status).toBe("error");
    expect(health?.detail).toMatch(ACCESS);
    // A refused call contacted no provider, so it is not stamped on the synced
    // source as a check (final review E2E-1); collector health carries the reason.
    const stored = await db.feedSources.get("src-01");
    expect(stored?.lastError).toBeUndefined();
    expect(stored?.lastCheckedAt).toBeUndefined();
  });

  it("Mentions says to sign in through Access", async () => {
    await db.watchTerms.add({
      id: "w1",
      term: "GearUpToFit",
      type: "brand",
      enabled: true,
      createdAt: "2026-11-01T00:00:00Z",
    });
    vi.mocked(collectMentions).mockImplementation(accessError as never);
    const result = await runMentionCollector(false);
    expect(result.outcome).toBe("unavailable");
    const health = await db.syncHealth.get("mentions");
    expect(health?.status).toBe("error");
    expect(health?.detail).toMatch(ACCESS);
    // Not stamped on the synced rule either (E2E-1).
    const rule = await db.watchTerms.get("w1");
    expect(rule?.lastError).toBeUndefined();
    expect(rule?.lastCheckedAt).toBeUndefined();
  });

  it("Audience says to sign in through Access and stores no reading", async () => {
    await db.audienceAccounts.add({
      id: "a1",
      platform: "github",
      handle: "example",
      url: "https://github.com/example",
      createdAt: "2026-11-01T00:00:00Z",
    });
    vi.mocked(collectAudience).mockImplementation(accessError as never);
    const result = await runAudienceCollector();
    expect(result.succeeded).toBe(0);
    expect(result.details[0].evidence).toMatch(ACCESS);
    const health = await db.syncHealth.get("audience");
    expect(health?.status).toBe("error");
    expect(health?.detail).toMatch(ACCESS);
    expect(await db.audienceReadings.count()).toBe(0);
    // The profile keeps its last real state instead of a refused "unavailable" (E2E-1).
    const profile = await db.audienceAccounts.get("a1");
    expect(profile?.lastStatus).toBeUndefined();
    expect(profile?.lastCheckedAt).toBeUndefined();
  });
});
