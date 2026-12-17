// @vitest-environment jsdom
// BG-2: the app merges the email Worker's results with the same stable ids and rules as its own
// collectors, against the real Dexie database (fake-indexeddb).
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { stableBootstrapId } from "@/lib/bootstrapIdentity";
import { canonicalWebUrl } from "@/lib/intelligenceQuality";
import { watchIdentityKey } from "@/lib/watchTermIdentity";

vi.mock("@/lib/controlCenter.functions", () => ({ collectIndustry: vi.fn(), collectMentions: vi.fn(), collectAudience: vi.fn(), rankStories: vi.fn() }));

import { audienceReadingId } from "@/lib/controlCenter";
import { applyCollectedResults } from "../applyCollected";
import type { CollectedBundle } from "../results";

const NOW = Date.parse("2026-11-20T12:00:00Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const WORKER_RUN = iso(NOW - 6 * HOUR);
const FIRST_SEEN = iso(NOW - 8 * HOUR);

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
    db.streamItems.clear(), db.settings.clear(), db.watchTerms.clear(), db.websites.clear(), db.feedSources.clear(),
    db.audienceAccounts.clear(), db.audienceReadings.clear(), db.seoIssues.clear(), db.tasks.clear(), db.decisions.clear(),
  ]);
  await journalSettled();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await db.websites.add({ id: "site-1", name: "GearUpToFit", url: "https://gearuptofit.com", status: "active" } as never);
  await db.feedSources.add({ id: "f1", name: "Running News", url: "https://news.example.com/", feedUrl: "https://news.example.com/feed",
    topics: ["running shoes"], enabled: true, createdAt: iso(NOW - 30 * 24 * HOUR), lastCheckedAt: iso(NOW - 20 * HOUR) });
  await db.watchTerms.add({ id: "w1", term: "GearUpToFit", type: "brand", anchors: [], negatives: [], enabled: true,
    createdAt: iso(NOW - 30 * 24 * HOUR), lastCheckedAt: iso(NOW - 20 * HOUR) });
  await db.audienceAccounts.add({ id: "a1", platform: "github", handle: "gearuptofit", url: "https://github.com/gearuptofit",
    createdAt: iso(NOW - 30 * 24 * HOUR), lastCheckedAt: iso(NOW - 30 * HOUR) });
});
afterEach(() => vi.useRealTimers());

const reading = (capturedAt: string, followers: number, sourceUrl = "https://github.com/gearuptofit") => ({
  accountId: "a1", capturedAt, followers, posts: null, status: "ok" as const, method: "official-api" as const, provider: "GitHub API",
  providerAccountId: "4242", identityVerified: true, metricSemantics: "exact" as const, confidence: "high" as const, sourceUrl,
});

function bundle(): CollectedBundle {
  return {
    feeds: {
      at: WORKER_RUN,
      sources: { f1: { checkedAt: WORKER_RUN, feedUrl: "https://news.example.com/feed", error: null, memberIds: ["f1"] } },
      items: [{ sourceId: "f1", title: "Best running shoes for 2026", url: "https://news.example.com/best-running-shoes", publishedAt: iso(NOW - 9 * HOUR), firstSeenAt: FIRST_SEEN }],
    },
    mentions: {
      at: WORKER_RUN,
      terms: { w1: { checkedAt: WORKER_RUN, checked: true, error: null, paidUsed: false, memberIds: ["w1"], term: "GearUpToFit" } },
      items: [{
        termId: "w1", term: "GearUpToFit", title: "GearUpToFit review", url: "https://blog.example.org/gearuptofit-review", source: "Example Blog",
        sourceUrl: "https://blog.example.org", publishedAt: iso(NOW - 10 * HOUR), firstSeenAt: FIRST_SEEN, fetchedAt: WORKER_RUN,
        verification: "exact-brand", verificationReason: "Brand matched.", confidence: "medium", matchedAnchors: [], retrievalProviders: ["Bing web RSS"], corroborationCount: 0,
      }],
    },
    audience: {
      at: WORKER_RUN,
      accounts: { a1: { checkedAt: WORKER_RUN, trusted: true, status: "ok", evidence: "GitHub API" } },
      readings: [reading(WORKER_RUN, 1100), reading(iso(NOW - 7 * HOUR), 900, "https://github.com/someone-else")],
    },
  };
}

describe("merging the Worker's results (BG-2)", () => {
  it("stores stories and mentions under the app's own ids, dated by the Worker's first sighting", async () => {
    const result = await applyCollectedResults(bundle());
    expect(result).toMatchObject({ stories: 1, mentions: 1 });
    const mention = (await db.streamItems.where("kind").equals("mention").toArray())[0]!;
    const watch = (await db.watchTerms.get("w1"))!;
    expect(mention.id).toBe(await stableBootstrapId("stream-v2", JSON.stringify(["mention", canonicalWebUrl(mention.url), watchIdentityKey(watch)])));
    expect(mention.discoveredAt).toBe(FIRST_SEEN);
    expect(mention.sourceId).toBe("w1");
    // Merging again adds nothing: the same ids converge.
    expect(await applyCollectedResults(bundle())).toMatchObject({ stories: 0, mentions: 0, readings: 0 });
    expect(await db.streamItems.count()).toBe(2);
  });

  it("upgrades existing evidence without changing the owner’s read or archive decisions", async () => {
    const saved=bundle();
    await applyCollectedResults(saved);
    const [mention]=await db.streamItems.where("kind").equals("mention").toArray();
    await db.streamItems.update(mention.id, {read:true,status:"archived"});
    const proof={checkedAt:WORKER_RUN,outcome:"body" as const,linked:false,tone:"positive" as const,sentence:"We recommend GearUpToFit.",target:"gearuptofit.com"};
    saved.mentions!.items[0].articleProof=proof;
    await applyCollectedResults(saved);
    expect(await db.streamItems.get(mention.id)).toMatchObject({read:true,status:"archived",articleProof:proof});
  });

  it("rejects a Worker success and old reading for a changed profile URL", async () => {
    const saved=bundle();
    saved.audience!.accounts.a1.sourceUrl = "https://github.com/gearuptofit";
    await db.audienceAccounts.update("a1",{url:"https://github.com/new",identityChangedAt:iso(NOW-HOUR)});
    await applyCollectedResults(saved);
    expect((await db.audienceAccounts.get("a1"))?.lastSuccessAt).toBeUndefined();
    expect(await db.audienceReadings.count()).toBe(0);
  });

  it("never brings back a mention retention removed (tombstoned) or one under a rule paused since", async () => {
    const watch = (await db.watchTerms.get("w1"))!;
    const id = await stableBootstrapId("stream-v2", JSON.stringify(["mention", canonicalWebUrl("https://blog.example.org/gearuptofit-review"), watchIdentityKey(watch)]));
    await db.settings.put({ id: "intelligence-stream-tombstones", streamTombstones: { [id]: iso(NOW - 24 * HOUR) } } as never);
    expect((await applyCollectedResults(bundle())).mentions).toBe(0);
    await db.settings.clear();
    await db.watchTerms.update("w1", { enabled: false });
    expect((await applyCollectedResults(bundle())).mentions).toBe(0);
  });

  it("stamps checks with the Worker's run time, and never overwrites a newer check by the app", async () => {
    await applyCollectedResults(bundle());
    expect((await db.feedSources.get("f1"))!.lastCheckedAt).toBe(WORKER_RUN);
    expect((await db.watchTerms.get("w1"))!).toMatchObject({ lastCheckedAt: WORKER_RUN, lastSuccessAt: WORKER_RUN });
    expect((await db.audienceAccounts.get("a1"))!).toMatchObject({ lastCheckedAt: WORKER_RUN, lastStatus: "ok", lastSuccessAt: WORKER_RUN });
    const newer = iso(NOW - HOUR);
    await db.watchTerms.update("w1", { lastCheckedAt: newer });
    const older = bundle();
    older.mentions!.terms.w1!.error = "Bing web RSS: Provider HTTP 503";
    await applyCollectedResults(older);
    const after = (await db.watchTerms.get("w1"))!;
    expect(after.lastCheckedAt).toBe(newer);
    expect(after.lastError).toBeUndefined();
  });

  it("does not mark a check done when the Worker's attempt failed, so the app still tries itself", async () => {
    // E.g. no provider key on the Worker, or its network refused: the app (with the site's keys) may succeed.
    const failed = bundle();
    failed.feeds!.sources.f1 = { checkedAt: WORKER_RUN, feedUrl: "https://news.example.com/feed", error: "Network connection failed", memberIds: ["f1"] };
    failed.mentions!.terms.w1 = { checkedAt: WORKER_RUN, checked: false, error: "Bing web RSS: Provider HTTP 503", paidUsed: false, memberIds: ["w1"], term: "GearUpToFit" };
    failed.audience!.accounts.a1 = { checkedAt: WORKER_RUN, trusted: false, status: "unavailable", evidence: "No YOUTUBE_API_KEY", errorCode: "not-configured" };
    await applyCollectedResults(failed);
    expect((await db.feedSources.get("f1"))!.lastCheckedAt).toBe(iso(NOW - 20 * HOUR));
    expect((await db.watchTerms.get("w1"))!.lastCheckedAt).toBe(iso(NOW - 20 * HOUR));
    expect((await db.audienceAccounts.get("a1"))!.lastCheckedAt).toBe(iso(NOW - 30 * HOUR));
  });

  it("keeps one reading per profile and day under the shared id, and drops readings of another URL", async () => {
    await applyCollectedResults(bundle());
    const readings = await db.audienceReadings.toArray();
    expect(readings).toHaveLength(1);
    expect(readings[0]!.id).toBe(await audienceReadingId(reading(WORKER_RUN, 1100)));
    expect(readings[0]!.followers).toBe(1100);
  });
});
