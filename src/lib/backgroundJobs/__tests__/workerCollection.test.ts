import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeFromSnapshot, deliverViaAppPassword, openJson, saveAppPassword, sealJson, type BriefingSnapshot } from "@/lib/morningBriefing.server";
import { buildCollectConfig } from "../config";
import { EMAIL_RUN_BUDGET, TICK_BUDGET, runDueJobs, type JobDeps } from "../jobs.server";
import { collectedForApp } from "../pull.server";
import { COLLECT_CONFIG_KEY, JOBS_STATE_KEY, PAID_LEDGER_KEY, collectedKey, type CollectedBundle, type CollectedMentions } from "../results";
import { SITE_SECRET, briefingEnv, fakeGmail, memoryKv } from "../../morningBriefing/__tests__/kvTestKit";
import worker from "../../../../workers/morning-briefing-cron/src/index";

// BG-2: Trends, Mentions and Audience keep moving while the app is closed, and the email uses them.
const NOW = new Date("2026-11-20T04:47:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const rec = (table: string, data: Record<string, unknown>) => [`${table}::${data.id}`, { deleted: false, data }] as const;

function records(feeds = 1) {
  return Object.fromEntries([
    rec("websites", { id: "site-1", name: "GearUpToFit", url: "https://gearuptofit.com", status: "active", niche: "running shoes and fitness gear",
      wpPassword: "wp-secret-123", hostingPassword: "host-secret-456", wpUsername: "admin", notes: "private notes here" }),
    ...Array.from({ length: feeds }, (_, i) => rec("feedSources", { id: `f${String(i).padStart(2, "0")}`, name: `Feed ${i}`, url: `https://news${i}.example.com/`,
      feedUrl: `https://news${i}.example.com/feed`, topics: ["running shoes"], enabled: true, lastCheckedAt: ago(3 * DAY) })),
    rec("watchTerms", { id: "w1", term: "GearUpToFit", type: "brand", anchors: [], negatives: [], enabled: true, lastCheckedAt: ago(3 * DAY) }),
    rec("audienceAccounts", { id: "a1", platform: "github", handle: "gearuptofit", url: "https://github.com/gearuptofit", lastCheckedAt: ago(3 * DAY) }),
    rec("credentials", { id: "c1", label: "Bank", password: "bank-secret-789" }),
    rec("notes", { id: "n1", title: "Diary", content: "very private diary" }),
  ]);
}

const trusted = (capturedAt: string, followers: number) => ({
  accountId: "a1", capturedAt, followers, posts: null, status: "ok" as const, method: "official-api" as const, provider: "GitHub API",
  providerAccountId: "4242", identityVerified: true, metricSemantics: "exact" as const, confidence: "high" as const, approximate: false,
  evidence: "GitHub API", sourceUrl: "https://github.com/gearuptofit",
});

function deps(calls: Record<string, number> = {}): JobDeps {
  const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };
  return {
    readFeed: async (url, feedUrl) => {
      count("feed");
      return { feedUrl: feedUrl!, items: [{ title: `Best running shoes for 2026 marathons (${url})`, url: `${url}best-running-shoes`, publishedAt: ago(3 * HOUR) }] };
    },
    collectMentions: async (terms) => {
      count("mentions");
      return { results: terms.map((t) => ({
        termId: t.id, term: t.term, checked: true, error: null, paidUsed: false, fetchedAt: NOW.toISOString(), cached: false, cacheAgeMinutes: 0,
        candidates: 1, excludedOwned: 0, rejected: 0, unverified: 0, muted: 0, rejectedSamples: [], partial: false, providers: [],
        items: [{ title: "GearUpToFit review: the gear that lasts", url: "https://blog.example.org/gearuptofit-review", source: "Example Blog",
          articleProof: verifiedBody("GearUpToFit"),
          sourceUrl: "https://blog.example.org", publishedAt: ago(5 * HOUR), matchedAnchors: [], verification: "exact-brand" as const,
          verificationReason: "Brand matched.", confidence: "medium" as const, corroborationCount: 0, retrievalProviders: ["Bing web RSS"] }],
      })) };
    },
    collectAudience: async (accounts) => { count("audience"); return { readings: accounts.map(() => ({ ...trusted(NOW.toISOString(), 1100), action: "", errorCode: undefined })) }; },
    probeSite: async () => { count("probe"); throw new Error("not in this test"); },
    listBing: async () => { count("bing"); return { properties: new Map(), error: "Bing Webmaster is not connected." }; },
    readBing: async () => { throw new Error("not in this test"); },
  };
}

async function workerWithConfig(feeds = 1) {
  const kv = memoryKv();
  const env = briefingEnv(kv);
  await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(records(feeds), new Date(NOW.getTime() - 3 * DAY)), SITE_SECRET));
  return { kv, env };
}

afterEach(() => vi.unstubAllGlobals());

describe("collection config for the Worker (BG-2)", () => {
  it("copies only names, URLs and rule settings: no passwords, logins, notes or credentials", () => {
    const json = JSON.stringify(buildCollectConfig(records(), NOW));
    for (const secret of ["wp-secret-123", "host-secret-456", "admin", "private notes here", "bank-secret-789", "very private diary"])
      expect(json).not.toContain(secret);
    const cfg = buildCollectConfig(records(), NOW);
    expect(cfg.feeds.map((f) => f.id)).toEqual(["f00"]);
    expect(cfg.watches.map((w) => w.term)).toEqual(["GearUpToFit"]);
    expect(cfg.audience.map((a) => a.url)).toEqual(["https://github.com/gearuptofit"]);
    expect(cfg.ownedHosts).toEqual(["gearuptofit.com"]);
  });
});

describe("the Worker collects while the app is closed (BG-2)", () => {
  it("collects feeds, mentions and audience into sealed results the app and the email can read", async () => {
    const { kv, env } = await workerWithConfig();
    const result = await runDueJobs(env, { now: NOW, deps: deps() });
    expect(result.skipped).toBeNull();
    expect(result.ran.map((r) => r.job)).toEqual(expect.arrayContaining(["feeds", "mentions", "audience"]));
    for (const job of ["feeds", "mentions", "audience"] as const) {
      const raw = kv.map.get(collectedKey(job)) ?? "";
      expect(raw).toMatch(/^v1\./);
      expect(raw).not.toContain("GearUpToFit");
    }
    const mentions = await openJson<CollectedMentions>(kv.map.get(collectedKey("mentions"))!, SITE_SECRET);
    expect(mentions.items[0]).toMatchObject({ termId: "w1", verification: "exact-brand", firstSeenAt: NOW.toISOString() });
    expect(mentions.terms.w1).toMatchObject({ checkedAt: NOW.toISOString(), checked: true });
    const state = JSON.parse(kv.map.get(JOBS_STATE_KEY)!);
    expect(state.jobs.feeds.lastCompletedAt).toBe(NOW.toISOString());
  });

  it("stays within its subrequest budget and resumes a long pass on the next run", async () => {
    const { env } = await workerWithConfig(15);
    const calls: Record<string, number> = {};
    const first = await runDueJobs(env, { now: NOW, budget: 40, deps: deps(calls) });
    expect(first.ran.find((r) => r.job === "feeds")).toMatchObject({ units: 10, completed: false });
    expect(calls.feed).toBe(10);
    const second = await runDueJobs(env, { now: new Date(NOW.getTime() + 15 * 60_000), budget: 40, deps: deps(calls) });
    expect(second.ran[0]).toMatchObject({ job: "feeds", units: 5, completed: true });
    expect(calls.feed).toBe(15);
  });

  it("does nothing, and writes nothing, when nothing is due", async () => {
    const { kv, env } = await workerWithConfig();
    await runDueJobs(env, { now: NOW, budget: 200, deps: deps() });
    const writes = vi.spyOn(kv, "put");
    const calls: Record<string, number> = {};
    const quiet = await runDueJobs(env, { now: new Date(NOW.getTime() + HOUR), budget: 200, deps: deps(calls) });
    expect(quiet.ran.filter((r) => ["feeds", "mentions", "audience"].includes(r.job))).toEqual([]);
    expect(calls.feed ?? 0).toBe(0);
    expect(writes).not.toHaveBeenCalled();
  });

  it("skips rules and profiles the app checked recently (stale-only)", async () => {
    const kv = memoryKv();
    const env = briefingEnv(kv);
    const fresh = Object.fromEntries(Object.entries(records()).map(([k, v]) => [k, { ...v, data: { ...v.data, lastCheckedAt: ago(HOUR) } }]));
    await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(fresh, NOW), SITE_SECRET));
    const calls: Record<string, number> = {};
    await runDueJobs(env, { now: NOW, deps: deps(calls) });
    expect(calls.feed ?? 0).toBe(0);
    expect(calls.mentions ?? 0).toBe(0);
    expect(calls.audience ?? 0).toBe(0);
  });

  it("allows at most one paid lookup per rule per day", async () => {
    const { kv, env } = await workerWithConfig();
    const allowed: boolean[] = [];
    const d = deps();
    const paying: JobDeps = { ...d, collectMentions: async (terms, o) => {
      allowed.push(terms[0]!.allowPaid !== false);
      const r = await d.collectMentions(terms, o);
      // A paid provider runs only when the rule allows it.
      return { results: r.results.map((x) => ({ ...x, paidUsed: terms[0]!.allowPaid !== false })) };
    } };
    await runDueJobs(env, { now: NOW, deps: paying });
    await runDueJobs(env, { now: new Date(NOW.getTime() + 7 * HOUR), deps: paying });
    expect(allowed).toEqual([true, false]);
    expect(JSON.parse(kv.map.get(PAID_LEDGER_KEY)!).w1).toBe(NOW.toISOString());
  });

  it("says why it did nothing: no config yet, no secret, or a different secret", async () => {
    expect((await runDueJobs(briefingEnv(memoryKv()), { now: NOW, deps: deps() })).skipped).toBe("not-configured");
    const { kv } = await workerWithConfig();
    expect((await runDueJobs(briefingEnv(kv, ""), { now: NOW, deps: deps() })).skipped).toBe("worker-missing-secret");
    expect((await runDueJobs(briefingEnv(kv, "d".repeat(32)), { now: NOW, deps: deps() })).skipped).toBe("secret_mismatch");
  });
});

describe("the morning email uses what the Worker collected (BG-2)", () => {
  async function collected(): Promise<CollectedBundle> {
    const { kv, env } = await workerWithConfig();
    await runDueJobs(env, { now: NOW, deps: deps() });
    // An audience reading a week older, as an earlier Worker run would have left it.
    const audience = await openJson<NonNullable<CollectedBundle["audience"]>>(kv.map.get(collectedKey("audience"))!, SITE_SECRET);
    audience.readings.unshift(trusted(ago(8 * DAY), 1000));
    await kv.put(collectedKey("audience"), await sealJson(audience, SITE_SECRET));
    return (await collectedForApp(env, undefined, NOW)).bundle ?? {};
  }
  const staleSnapshot = (): BriefingSnapshot => ({ at: ago(3 * DAY), timeZone: "Europe/Athens", records: records() as never, calendar: {} });

  it("reports new mentions, audience growth and fresh stories from a three-day-old snapshot, without reading feeds again", async () => {
    const fetches = vi.fn(async () => { throw new Error("no network in this test"); });
    vi.stubGlobal("fetch", fetches);
    const { briefing } = await composeFromSnapshot(staleSnapshot(), "Europe/Athens", NOW, await collected());
    expect(briefing.watch.map((w) => w.label)).toEqual(expect.arrayContaining(["1 new verified mention", "Audience: +100 followers vs a week ago"]));
    expect(briefing.news.map((n) => n.url)).toContain("https://news0.example.com/best-running-shoes");
    expect(fetches).not.toHaveBeenCalled();
  });

  it("never adds a mention the app already has, so an archived one stays archived", async () => {
    const snap = staleSnapshot();
    (snap.records as Record<string, unknown>)["streamItems::m1"] = { deleted: false, data: {
      id: "m1", kind: "mention", status: "archived", title: "GearUpToFit review", url: "https://blog.example.org/gearuptofit-review",
      articleProof: verifiedBody("GearUpToFit"),
      discoveredAt: ago(2 * DAY), publishedAt: ago(2 * DAY), sourceId: "w1", matchedTerm: "GearUpToFit", verification: "exact-brand", confidence: "medium",
    } };
    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", NOW, await collected());
    expect(briefing.watch.map((w) => w.label)).not.toContain("1 new verified mention");
  });

  it("sends the collected results in the scheduled email", async () => {
    const { kv, env } = await workerWithConfig();
    await saveAppPassword(env, "papalexios@gmail.com", "abcdefghijklmnop", fakeGmail([]));
    await kv.put("records-snapshot:v2", await sealJson(staleSnapshot(), SITE_SECRET));
    await runDueJobs(env, { now: NOW, deps: deps() });
    vi.stubGlobal("fetch", async () => { throw new Error("no network in this test"); });
    const sent: string[] = [];
    const result = await deliverViaAppPassword(env, { now: new Date("2026-11-20T05:02:00Z"), connect: fakeGmail(sent) });
    expect(result.sent).toBe(true);
    const mime = sent.join("");
    const text = /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/.exec(mime)?.[1] ?? "";
    const plain = new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s+/g, "")), (c) => c.charCodeAt(0)));
    expect(plain).toContain("1 new verified mention");
  });
});

describe("the app pulls only what it has not merged yet (BG-2)", () => {
  it("returns result payloads after `since`, and says honestly when the site cannot open them", async () => {
    const { kv, env } = await workerWithConfig();
    await runDueJobs(env, { now: NOW, deps: deps() });
    const all = await collectedForApp(env, undefined, NOW);
    expect(all.available && all.bundle.mentions?.items).toHaveLength(1);
    const later = await collectedForApp(env, new Date(NOW.getTime() + 2 * HOUR).toISOString(), NOW);
    expect(later.available && later.bundle.mentions?.items).toHaveLength(0);
    expect(later.available && later.bundle.mentions?.terms.w1).toBeTruthy();
    expect(JSON.stringify(all)).not.toContain(SITE_SECRET);
    const locked = await collectedForApp(briefingEnv(kv, ""), undefined, NOW);
    expect(locked).toMatchObject({ available: false, reason: expect.stringMatching(/not configured/i) });
  });
});

describe("the Worker's quarter-hour runs (BG-2)", () => {
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
    <item><title>Best running shoes for 2026 marathons</title><link>https://news0.example.com/best-running-shoes</link>
    <pubDate>${new Date(NOW.getTime() - 3 * HOUR).toUTCString()}</pubDate></item></channel></rss>`;
  function run(env: Record<string, unknown>, when: Date) {
    const pending: Promise<unknown>[] = [];
    const handled = worker.scheduled({ scheduledTime: when.getTime(), cron: "2,17,32,47 * * * *" }, env as never, { waitUntil: (p) => { pending.push(p); } });
    return Promise.all([handled, ...pending]);
  }

  it("collects on the quarter hours without running the email, which keeps its hourly rhythm", async () => {
    const kv = memoryKv();
    const feedOnly = Object.fromEntries(Object.entries(records()).filter(([k]) => k.startsWith("feedSources::")));
    await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(feedOnly, NOW), SITE_SECRET));
    vi.stubGlobal("fetch", async () => new Response(rss, { status: 200, headers: { "Content-Type": "application/rss+xml" } }));
    await run({ MC_BRIEFING_KV: kv, DIGEST_CRON_SECRET: SITE_SECRET }, new Date("2026-11-20T04:17:00Z"));
    expect(kv.map.has("sender-heartbeat:v1")).toBe(false);
    const feeds = await openJson<NonNullable<CollectedBundle["feeds"]>>(kv.map.get(collectedKey("feeds"))!, SITE_SECRET);
    expect(feeds.items.map((i) => i.url)).toEqual(["https://news0.example.com/best-running-shoes"]);
    // Minute 2 is the email run: it leaves the sender heartbeat (and then collects whatever is due).
    await run({ MC_BRIEFING_KV: kv, DIGEST_CRON_SECRET: SITE_SECRET }, new Date("2026-11-20T04:02:00Z"));
    expect(JSON.parse(kv.map.get("sender-heartbeat:v1")!)).toMatchObject({ reason: "not-set-up" });
  });

  it("collects less on the email's run, leaving room for the email's own storage calls", async () => {
    const kv = memoryKv();
    const feedOnly = Object.fromEntries(Object.entries(records(20)).filter(([k]) => k.startsWith("feedSources::")));
    await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(feedOnly, NOW), SITE_SECRET));
    const hosts = new Set<string>();
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      hosts.add(new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).host);
      return new Response(rss, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
    });
    expect(EMAIL_RUN_BUDGET).toBeLessThanOrEqual(TICK_BUDGET - 10);
    // Minute 2: the email is checked (not set up here), then a smaller collection budget.
    await run({ MC_BRIEFING_KV: kv, DIGEST_CRON_SECRET: SITE_SECRET }, new Date("2026-11-20T04:02:00Z"));
    expect(hosts.size).toBe(Math.floor(EMAIL_RUN_BUDGET / 4));
    // A collection-only quarter hour spends the full budget.
    hosts.clear();
    await run({ MC_BRIEFING_KV: kv, DIGEST_CRON_SECRET: SITE_SECRET }, new Date("2026-11-20T04:17:00Z"));
    expect(hosts.size).toBe(Math.floor(TICK_BUDGET / 4));
  });
});

describe("the Worker reads saved feed URLs only, within its subrequest budget (LOOP-R1)", () => {
  // Sources under a path (/blog/) are the worst case for a discovery crawl: the homepage plus six guessed paths.
  function failingFeeds(count: number) {
    return Object.fromEntries(Array.from({ length: count }, (_, i) => rec("feedSources", {
      id: `f${String(i).padStart(2, "0")}`, name: `Feed ${i}`, url: `https://news${i}.example.com/blog/`, feedUrl: `https://news${i}.example.com/blog/feed/`,
      topics: ["running shoes"], enabled: true, lastCheckedAt: ago(3 * DAY),
    })));
  }
  function countingFetch(statuses = [403, 404, 500]) {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return new Response("blocked", { status: statuses[urls.length % statuses.length] });
    });
    return urls;
  }

  it.each([["a collection-only run", TICK_BUDGET], ["the email's run", EMAIL_RUN_BUDGET]])(
    "spends no more fetches than %s allows when saved feeds fail, and records each failure",
    async (_run, budget) => {
      const kv = memoryKv();
      const env = briefingEnv(kv);
      await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(failingFeeds(20), NOW), SITE_SECRET));
      const urls = countingFetch();
      // The real feed reader (no readFeed override), as on the deployed Worker.
      const result = await runDueJobs(env, { now: NOW, budget });
      const feeds = result.ran.find((r) => r.job === "feeds")!;
      expect(feeds.units).toBe(Math.floor(budget / 4));
      expect(urls.length).toBeLessThanOrEqual(budget);
      // One request per source, to its saved feed URL: no homepage read, no guessed paths.
      expect(urls).toHaveLength(feeds.units);
      expect(urls.every((url) => /^https:\/\/news\d+\.example\.com\/blog\/feed\/$/.test(url))).toBe(true);
      const collected = await openJson<NonNullable<CollectedBundle["feeds"]>>(kv.map.get(collectedKey("feeds"))!, SITE_SECRET);
      expect(Object.values(collected.sources)).toHaveLength(feeds.units);
      expect(Object.values(collected.sources).every((s) => /^HTTP (403|404|500)\b/.test(s.error ?? ""))).toBe(true);
    },
  );

  it("does not crawl publishers for feeds when the email reads them at send time", async () => {
    const urls = countingFetch([404]);
    const snap: BriefingSnapshot = { at: ago(3 * DAY), timeZone: "Europe/Athens", records: failingFeeds(8) as never, calendar: {} };
    await composeFromSnapshot(snap, "Europe/Athens", NOW, null);
    // The send-time top-up reads at most six saved feeds, one request each.
    expect(urls).toHaveLength(6);
    expect(urls.every((url) => /^https:\/\/news\d+\.example\.com\/blog\/feed\/$/.test(url))).toBe(true);
  });
});

describe("the email keeps only what today's sources and rules still ask for (LOOP-R2)", () => {
  const story = (sourceId: string, title: string, url: string) => ({
    sourceId, title, url, source: "Noisy Deals", sourceUrl: "https://deals.example.net/", publishedAt: ago(5 * HOUR), firstSeenAt: ago(2 * HOUR),
  });
  const mention = {
    termId: "w1", term: "GearUpToFit", title: "GearUpToFit discount codes and coupons", url: "https://spam.example.org/gearuptofit-coupons",
    source: "Spam Example", sourceUrl: "https://spam.example.org", publishedAt: ago(14 * HOUR), firstSeenAt: ago(14 * HOUR), fetchedAt: ago(14 * HOUR),
    articleProof: verifiedBody("GearUpToFit"),
    verification: "exact-brand" as const, verificationReason: "Brand matched.", confidence: "medium" as const, matchedAnchors: [],
    retrievalProviders: ["Bing web RSS"], corroborationCount: 0,
  };
  const bundle = (): CollectedBundle => ({
    feeds: { at: ago(2 * HOUR), sources: {}, items: [
      story("f00", "Best running shoes for 2026 marathons, tested", "https://news0.example.com/best-running-shoes-tested"),
      story("f02", "Best running shoes for marathon training in 2026", "https://deals.example.net/best-running-shoes"),
    ] },
    mentions: { at: ago(14 * HOUR), terms: {}, items: [mention] },
  });
  function snapshot(edit: (records: Record<string, { deleted: boolean; data: Record<string, unknown> }>) => void = () => {}): BriefingSnapshot {
    const all: Record<string, { deleted: boolean; data: Record<string, unknown> }> = { ...records() };
    all["feedSources::f02"] = { deleted: false, data: { id: "f02", name: "Noisy Deals", url: "https://deals.example.net/", feedUrl: "https://deals.example.net/feed",
      topics: ["running shoes"], enabled: true, lastCheckedAt: ago(3 * DAY) } };
    edit(all);
    return { at: ago(HOUR), timeZone: "Europe/Athens", records: all as never, calendar: {} };
  }
  const compose = async (snap: BriefingSnapshot) => {
    vi.stubGlobal("fetch", async () => { throw new Error("no network in this test"); });
    return (await composeFromSnapshot(snap, "Europe/Athens", NOW, bundle())).briefing;
  };
  const newsUrls = (b: Awaited<ReturnType<typeof compose>>) => b.news.map((n) => n.url);
  const watchLabels = (b: Awaited<ReturnType<typeof compose>>) => b.watch.map((w) => w.label);

  it("uses stories and mentions from sources and rules that are still on", async () => {
    const briefing = await compose(snapshot());
    expect(newsUrls(briefing)).toEqual(expect.arrayContaining(["https://news0.example.com/best-running-shoes-tested", "https://deals.example.net/best-running-shoes"]));
    expect(watchLabels(briefing)).toContain("1 new verified mention");
  });

  it("leaves out stories from a source switched off or deleted since the Worker read it", async () => {
    const off = await compose(snapshot((all) => { all["feedSources::f02"]!.data.enabled = false; }));
    expect(newsUrls(off)).not.toContain("https://deals.example.net/best-running-shoes");
    expect(newsUrls(off)).toContain("https://news0.example.com/best-running-shoes-tested");
    const deleted = await compose(snapshot((all) => { all["feedSources::f02"] = { deleted: true, data: { id: "f02" } }; }));
    expect(newsUrls(deleted)).not.toContain("https://deals.example.net/best-running-shoes");
  });

  it("leaves out mentions from a watch rule paused or deleted since the Worker found them", async () => {
    const paused = await compose(snapshot((all) => { all["watchTerms::w1"]!.data.enabled = false; }));
    expect(watchLabels(paused)).not.toContain("1 new verified mention");
    expect(newsUrls(paused)).not.toContain(mention.url);
    const deleted = await compose(snapshot((all) => { all["watchTerms::w1"] = { deleted: true, data: { id: "w1" } }; }));
    expect(watchLabels(deleted)).not.toContain("1 new verified mention");
    expect(newsUrls(deleted)).not.toContain(mention.url);
  });
});
