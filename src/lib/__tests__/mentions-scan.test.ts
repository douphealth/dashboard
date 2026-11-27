import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  calls: [] as any[],
  active: 0,
  peak: 0,
  respond: null as null | ((term: any) => any),
}));
vi.mock("@/lib/cloudSync", () => ({ expectCloudRecordsCreated: () => () => {}, markCloudRecordDirty: vi.fn(), queueCloudPush: vi.fn() }));
vi.mock("@/lib/controlCenter.functions", () => ({
  collectAudience: vi.fn(),
  collectIndustry: vi.fn(),
  rankStories: vi.fn(),
  collectMentions: vi.fn(async ({ data }: any) => {
    state.calls.push(structuredClone(data));
    state.active++;
    state.peak = Math.max(state.peak, state.active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    state.active--;
    return {
      results: data.terms.map((term: any) => ({
        termId: term.id,
        term: term.term,
        items: [],
        checked: true,
        candidates: 0,
        excludedOwned: 0,
        rejected: 0,
        unverified: 0,
        muted: 0,
        rejectedSamples: [],
        partial: false,
        providers: [{ name: "Bing web RSS", ok: true, count: 0 }],
        fetchedAt: new Date().toISOString(),
        cached: false,
        cacheAgeMinutes: 0,
        paidUsed: false,
        error: null,
        ...(state.respond?.(term) || {}),
      })),
    };
  }),
}));

import { db, type WatchTerm } from "@/lib/db";
import { runMentionCollector } from "@/lib/controlCenter";

const HOUR = 3_600_000;
const rule = (index: number, patch: Partial<WatchTerm> = {}): WatchTerm => ({
  id: `w${String(index).padStart(2, "0")}`,
  term: `brand${index}.example`,
  type: "domain",
  anchors: [],
  negatives: [],
  enabled: true,
  createdAt: "2026-11-01T00:00:00Z",
  ...patch,
});
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

beforeEach(async () => {
  state.calls = [];
  state.active = 0;
  state.peak = 0;
  state.respond = null;
  await Promise.all([
    db.watchTerms.clear(),
    db.streamItems.clear(),
    db.syncHealth.clear(),
    db.websites.clear(),
  ]);
});

describe("scan pacing (MN-9)", () => {
  it("sends up to six rules per server call and runs two calls at a time", async () => {
    await db.watchTerms.bulkAdd(Array.from({ length: 13 }, (_, index) => rule(index)));
    await runMentionCollector();
    expect(state.calls.map((call) => call.terms.length)).toEqual([6, 6, 1]);
    expect(state.peak).toBe(2);
  });
});

describe("portfolio exclusion and muted publishers (MN-2, MN-12)", () => {
  it("sends the portfolio hosts and each rule's muted hosts with the scan", async () => {
    await db.websites.add({
      id: "s1",
      name: "GearUpToGrow",
      url: "https://www.gearuptogrow.com/",
    } as any);
    await db.watchTerms.add(rule(1, { mutedHosts: ["spam.test"] }));
    await runMentionCollector();
    expect(state.calls[0].ownedHosts).toEqual(["gearuptogrow.com"]);
    expect(state.calls[0].terms[0].mutedHosts).toEqual(["spam.test"]);
  });

  it("does not turn sister-site or muted tracked-feed stories into mentions", async () => {
    await db.websites.add({
      id: "s1",
      name: "GearUpToGrow",
      url: "https://gearuptogrow.com/",
    } as any);
    await db.watchTerms.add(rule(1, { term: "gearuptofit.com", mutedHosts: ["muted.test"] }));
    const story = (id: string, host: string) => ({
      id,
      kind: "industry" as const,
      title: `Partner gearuptofit.com story ${id}`,
      url: `https://${host}/${id}`,
      source: host,
      sourceUrl: `https://${host}/`,
      publishedAt: ago(HOUR),
      dateBasis: "published" as const,
      discoveredAt: ago(HOUR),
      score: 50,
      status: "active" as const,
      evidenceType: "direct-feed" as const,
    });
    await db.streamItems.bulkAdd([
      story("a", "gearuptogrow.com"),
      story("b", "muted.test"),
      story("c", "independent.test"),
    ]);
    await runMentionCollector();
    const mentions = (await db.streamItems.toArray()).filter((item) => item.kind === "mention");
    expect(mentions.map((item) => item.url)).toEqual(["https://independent.test/c"]);
  });
});

describe("source labels for new mention rows (MN-3)", () => {
  it("records Bing web and multi-provider evidence explicitly", async () => {
    await db.watchTerms.add(rule(1));
    const item = (url: string, providers: string[]) => ({
      title: `Brand1 story ${url}`,
      url,
      sourceUrl: new URL(url).origin,
      matchedAnchors: [],
      verification: "exact-brand",
      verificationReason: "test",
      confidence: "medium",
      corroborationCount: 0,
      retrievalProviders: providers,
    });
    state.respond = () => ({
      items: [
        item("https://a.test/1", ["Bing web RSS"]),
        item("https://b.test/2", ["Bing web RSS", "Google News RSS"]),
        item("https://c.test/3", ["Google News RSS"]),
        item("https://d.test/4", ["DataForSEO web search"]),
      ],
    });
    await runMentionCollector();
    const byUrl = new Map(
      (await db.streamItems.toArray()).map((row) => [row.url, row.evidenceType]),
    );
    expect(byUrl.get("https://a.test/1")).toBe("bing-web");
    expect(byUrl.get("https://b.test/2")).toBe("multi-provider");
    expect(byUrl.get("https://c.test/3")).toBe("google-news");
    expect(byUrl.get("https://d.test/4")).toBe("dataforseo");
  });
});

describe("paid budget and stale-only auto scans (MN-10)", () => {
  it("auto-scan sends only stale rules and allows one paid lookup per rule per day", async () => {
    const fresh = ago(HOUR);
    await db.watchTerms.bulkAdd([
      rule(1, { lastCheckedAt: fresh }),
      rule(2, { lastCheckedAt: ago(7 * HOUR), lastPaidAt: ago(2 * HOUR) }),
      rule(3, { lastCheckedAt: ago(7 * HOUR), lastPaidAt: ago(25 * HOUR) }),
    ]);
    state.respond = (term) => ({ paidUsed: term.id === "w03" });
    await runMentionCollector(false, { staleOnly: true });
    const sent = state.calls.flatMap((call) => call.terms);
    expect(sent.map((term: any) => [term.id, term.allowPaid])).toEqual([
      ["w02", false],
      ["w03", true],
    ]);
    expect(Date.parse((await db.watchTerms.get("w03"))!.lastPaidAt!)).toBeGreaterThan(
      Date.now() - 60_000,
    );
    expect(Date.parse((await db.watchTerms.get("w02"))!.lastPaidAt!)).toBeLessThan(
      Date.now() - HOUR,
    );
    expect((await db.watchTerms.get("w01"))?.lastCheckedAt).toBe(fresh);
  });
});

describe("scan details survive navigation (MN-11)", () => {
  it("keeps rejected counts and samples and stores the last report on the mentions health row", async () => {
    await db.watchTerms.add(rule(1));
    state.respond = () => ({
      candidates: 4,
      rejected: 3,
      rejectedSamples: ["Off-topic one", "Off-topic two"],
    });
    const result = await runMentionCollector();
    expect(result.details[0]).toMatchObject({
      rejected: 3,
      rejectedSamples: ["Off-topic one", "Off-topic two"],
    });
    const health = await db.syncHealth.get("mentions");
    const report = JSON.parse(health?.report || "null");
    expect(report.details[0]).toMatchObject({ termId: "w01", rejected: 3, candidates: 4 });
    expect(report.at).toBeTruthy();
  });
});
