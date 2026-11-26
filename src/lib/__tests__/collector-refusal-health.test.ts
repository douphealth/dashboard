// @vitest-environment jsdom
// Collector repairs from the final review, exercised against the real Dexie
// database (fake-indexeddb): a refused (locked) collection is never a check.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";

const providers = vi.hoisted(() => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));
vi.mock("@/lib/controlCenter.functions", () => providers);

import { runAudienceCollector, runIndustryCollector, runMentionCollector } from "../controlCenter";
import { staleCollectors } from "../backgroundCollection";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const START = Date.parse("2026-11-26T12:00:00Z");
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

beforeEach(async () => {
  await journalSettled();
  await Promise.all([
    db.streamItems.clear(), db.settings.clear(), db.watchTerms.clear(), db.websites.clear(), db.syncHealth.clear(),
    db.feedSources.clear(), db.audienceAccounts.clear(), db.audienceReadings.clear(),
  ]);
  await journalSettled();
  await db.syncJournal.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  for (const fn of Object.values(providers)) fn.mockReset();
  try { localStorage.clear(); } catch { /* storage polyfill */ }
});
afterEach(() => {
  vi.useRealTimers();
});

// ─── E2E-1 ───────────────────────────────────────────────────────────────────
describe("a refused (locked) collection never counts as a check (E2E-1)", () => {
  it("leaves feeds, rules and profiles stale and unsynced when Access refuses every call", async () => {
    const checkedAt = iso(START - 8 * HOUR);
    await db.feedSources.add({ id: "s1", name: "Feed", url: "https://feed.test/", topics: [], enabled: true,
      createdAt: iso(START - 30 * DAY), lastCheckedAt: checkedAt });
    await db.watchTerms.add({ id: "w1", term: "gearuptofit.com", type: "domain", anchors: [], negatives: [], enabled: true,
      createdAt: iso(START - 30 * DAY), lastCheckedAt: checkedAt });
    await db.audienceAccounts.add({ id: "a1", platform: "github", handle: "a1", url: "https://github.com/a1",
      createdAt: iso(START - 30 * DAY), lastCheckedAt: checkedAt, lastStatus: "ok", lastSuccessAt: checkedAt });
    await journalSettled();
    await db.syncJournal.clear();
    const refused = () => Promise.reject(new Error("Cloudflare Access authentication is required."));
    providers.collectIndustry.mockImplementation(refused);
    providers.collectMentions.mockImplementation(refused);
    providers.collectAudience.mockImplementation(refused);

    const industry = await runIndustryCollector(false);
    const mentions = await runMentionCollector(false);
    const audience = await runAudienceCollector();
    expect(industry.accessBlocked).toMatch(/Cloudflare Access/);
    expect(mentions.checked).toBe(0);
    expect(audience.succeeded).toBe(0);

    const [feedSources, watchTerms, audienceAccounts] = await Promise.all([
      db.feedSources.toArray(), db.watchTerms.toArray(), db.audienceAccounts.toArray()]);
    expect(feedSources[0].lastCheckedAt).toBe(checkedAt);
    expect(feedSources[0].lastError).toBeUndefined();
    expect(watchTerms[0].lastCheckedAt).toBe(checkedAt);
    expect(audienceAccounts[0]).toMatchObject({ lastCheckedAt: checkedAt, lastStatus: "ok" });
    expect(staleCollectors({ now: Date.now(), feedSources, watchTerms, audienceAccounts }))
      .toEqual({ industry: true, mentions: true, audience: true });
    await journalSettled();
    const journal = JSON.stringify(await db.syncJournal.toArray());
    expect(journal).not.toMatch(/feedSources::s1|watchTerms::w1|audienceAccounts::a1/);
    // The refusal is still recorded locally.
    expect((await db.syncHealth.get("feeds"))?.error).toMatch(/Cloudflare Access/);
    expect((await db.syncHealth.get("audience"))?.error).toMatch(/Cloudflare Access/);
  });
});
