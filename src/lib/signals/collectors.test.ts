import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryKv } from "../morningBriefing/__tests__/kvTestKit";
import { collectionBudget } from "../backgroundJobs/jobs.server";
import type { CollectConfig, CollectedMentionItem } from "../backgroundJobs/results";
import type { AudienceReading } from "../db";
import { audienceMeasurementSummary } from "../audienceMeasurements";
import {
  articleText,
  articleUrl,
  checkBody,
  fetchArticle,
  proveGroup,
  type Watch,
} from "./article.server";
import { attribution, readQueries, referrals } from "./google.server";
import { collectEngagement, blueskyEngagement, youtubeViews } from "./engagement.server";
import { allowance, demand, exactTerm, reserve } from "./paid.server";
import { collectSignals } from "./scheduler.server";
import { DAY } from "./model";
import { signalSummary } from "./summary";

const at = "2026-03-10T12:00:00Z",
  now = new Date(at);
const site = { id: "runner", name: "Runner", url: "https://runner.org", topic: "running shoes" };
const watch: Watch = {
  id: "w",
  type: "domain",
  term: "runner.org",
  anchors: [],
  negatives: [],
  aliases: [],
  mutedHosts: [],
  memberIds: ["w"],
};
const cfg: CollectConfig = {
  version: 1,
  at,
  feeds: [],
  watches: [],
  sites: [site],
  audience: [],
  ownedHosts: ["runner.org"],
};
const mapping = { propertyId: "1234", source: "social", campaign: "runner-video" };
const response = (body: unknown) => Response.json(body);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Search and attribution", () => {
  it("probes data completeness, then fetches final Pacific windows around DST with a bounded page join", async () => {
    const source = {
      base: "https://www.googleapis.com",
      headers: { Authorization: "Bearer example" },
    };
    const listing = {
      failed: false,
      map: new Map([["runner.org", { source, url: "sc-domain:runner.org" }]]),
    };
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        expect(url).toBe(
          "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Arunner.org/searchAnalytics/query",
        );
        expect(init.redirect).toBe("manual");
        const body = JSON.parse(String(init.body));
        calls.push(body);
        if (body.dataState === "all")
          return response({ metadata: { first_incomplete_date: "2026-03-08" } });
        if (body.dimensions.length === 2)
          return response({
            rows: [{ keys: ["running shoes", site.url + "/test"], impressions: 4 }],
          });
        if (body.endDate === "2026-02-28") return response({ rows: [] });
        return response({
          rows: [
            { keys: ["running shoes"], position: 10, impressions: 7 },
            ...Array(4999).fill({}),
          ],
        });
      }),
    );
    const data = await readQueries(site, listing, now);
    expect(data.partial).toBe(true);
    expect(data.results[0]).toMatchObject({
      page: site.url + "/test",
      weeklyBaseline: null,
      growth: null,
      end: "2026-03-07",
    });
    expect(
      calls
        .slice(1)
        .every((c) => c.type === "web" && c.dataState === "final" && c.rowLimit === 5000),
    ).toBe(true);
    expect(calls[1]).toMatchObject({ startDate: "2026-03-01", endDate: "2026-03-07" });
    expect(calls[2]).toMatchObject({ startDate: "2026-02-01", endDate: "2026-02-28" });
    await expect(
      readQueries({ ...site, url: "https://foreign.org" }, listing, now),
    ).rejects.toThrow("No verified");
    expect(calls).toHaveLength(4);
  });
  it("only attributes unique tagged campaigns; no thresholded or missing visitor count becomes zero", async () => {
    expect(() => attribution("one", JSON.stringify({ one: mapping, two: mapping }))).toThrow(
      "unique",
    );
    expect(attribution("one", JSON.stringify({ one: mapping }))).toEqual(mapping);
    for (const [metadata, raw, expected] of [
      [{}, undefined, null],
      [{ subjectToThresholding: true }, "0", null],
      [{}, "0", 0],
      [{}, "3", 3],
    ] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
          const request = JSON.parse(String(init.body));
          expect(
            request.dimensionFilter.andGroup.expressions.map(
              (e: { filter: { fieldName: string } }) => e.filter.fieldName,
            ),
          ).toEqual(["sessionSource", "sessionCampaignName"]);
          return response({ metadata, rows: [{ metricValues: [{ value: raw }] }] });
        }),
      );
      expect((await referrals("one", mapping, "test", now)).visitors).toBe(expected);
    }
  });
});

describe("Evidence and untrusted publishers", () => {
  const url = "https://publisher.org/post";
  function proof(html: string) {
    const { text, links } = articleText(html, url);
    return checkBody(watch, text, links, at);
  }
  it("excludes headings, scripts, inaccessible elements, boilerplate and unrelated links", () => {
    expect(
      proof(
        "<html><title>runner.org</title><article><h1>runner.org</h1><nav>runner.org</nav><script>runner.org</script><div hidden>runner.org</div><p>An unrelated report.</p></article></html>",
      ).outcome,
    ).toBe("not-found");
    expect(
      proof(
        '<body><article><p>I recommend runner.org. More here.</p></article><div><a href="https://runner.org">credit</a></div></body>',
      ),
    ).toMatchObject({
      outcome: "body",
      sentence: "I recommend runner.org.",
      tone: "positive",
      linked: false,
    });
    expect(proof("<article>Is runner.org helpful?</article>")).toMatchObject({
      linked: null,
      tone: "question",
    });
    expect(
      proof('<body><article>We tested <a href="https://runner.org">this</a>.</article></body>'),
    ).toMatchObject({ outcome: "link-only", linked: true });
    expect(
      proof(
        '<body><article>Avoid runner.org! <a href="https://runner.org.evil.net">credit</a></article></body>',
      ),
    ).toMatchObject({ tone: "negative", linked: false });
  });
  it("rejects local hosts, mixed DNS, arbitrary ports, and redirects before a body can be verified", async () => {
    for (const raw of [
      "http://publisher.org",
      "https://127.0.0.1",
      "https://[::1]",
      "https://foo.local",
      "https://u@publisher.org",
      "https://publisher.org:8443",
      "https://127.0.0.1.nip.io",
    ]) {
      expect(() => articleUrl(raw)).toThrow();
    }
    const blocked = vi.fn(async (url: string) =>
      response({
        Status: 0,
        Answer: [
          url.endsWith("AAAA") ? { type: 28, data: "fc00::1" } : { type: 1, data: "1.1.1.1" },
        ],
      }),
    );
    vi.stubGlobal("fetch", blocked);
    await expect(fetchArticle(url)).rejects.toThrow("public publisher");
    expect(blocked).toHaveBeenCalledTimes(2);
    const redirected = vi.fn(async (href: string, init: RequestInit) => {
      expect(init.redirect).toBe("manual");
      return href === url
        ? new Response(null, { status: 302, headers: { Location: "http://localhost/" } })
        : response({ Status: 0, Answer: [{ type: 1, data: "1.1.1.1" }] });
    });
    vi.stubGlobal("fetch", redirected);
    await expect(fetchArticle(url)).rejects.toThrow("302");
    expect(redirected).toHaveBeenCalledTimes(3);
  });
  it("fetches one article for multiple watch rules and stores only matching evidence", async () => {
    const stub = vi.fn(async (href: string) =>
      href === url
        ? new Response("<article>Try runner.org.</article></html>", {
            headers: { "Content-Type": "text/html" },
          })
        : response({ Status: 0, Answer: [{ type: 1, data: "1.1.1.1" }] }),
    );
    vi.stubGlobal("fetch", stub);
    const one = { url } as CollectedMentionItem,
      two = { url } as CollectedMentionItem;
    await proveGroup(
      [
        { item: one, watch },
        { item: two, watch: { ...watch, term: "other.org" } },
      ],
      at,
    );
    expect(stub.mock.calls.filter(([href]) => href === url)).toHaveLength(1);
    expect(one.articleProof?.sentence).toBe("Try runner.org.");
    expect(two.confidence).toBe("low");
  });
});

describe("Scheduled source limits and attribution", () => {
  it("has a single Free ceiling, a bounded opt-in paid budget, Pacific YouTube days and UTC paid days", async () => {
    expect(collectionBudget(false, {})).toBe(40);
    expect(collectionBudget(true, { MC_WORKER_BUDGET: "1600" })).toBe(30);
    expect(collectionBudget(false, { MC_WORKER_PLAN: "paid", MC_WORKER_BUDGET: "1600" })).toBe(
      1600,
    );
    expect(collectionBudget(false, { MC_WORKER_PLAN: "paid", MC_WORKER_BUDGET: "9001" })).toBe(40);
    expect(allowance("20x")).toBe(0);
    const kv = memoryKv();
    for (const key of ["youtube", "paid"] as const) {
      expect(await reserve(kv, key, 2, 3, new Date("2026-03-09T23:59:00Z"))).toBe(2);
      expect(await reserve(kv, key, 2, 1, new Date("2026-03-10T01:00:00Z"))).toBe(
        key === "youtube" ? 0 : 1,
      );
    }
    expect(await reserve(kv, "youtube", 2, 3, now)).toBe(2);
    kv.map.set("signal-quota-v1:paid", "bad");
    await expect(reserve(kv, "paid", 1, 1, now)).rejects.toThrow();
  });
  it("never activates billing from credentials alone or sends an ambiguous name or operator", async () => {
    const stub = vi.fn();
    vi.stubGlobal("fetch", stub);
    await expect(
      demand("runner", "shoes", { DATAFORSEO_LOGIN: "test", DATAFORSEO_PASSWORD: "test" }, at),
    ).rejects.toThrow("off");
    expect(exactTerm(watch)).toBe('"runner.org"');
    expect(exactTerm({ ...watch, type: "name", term: "John" })).toBeUndefined();
    expect(exactTerm({ ...watch, type: "brand", term: 'Runner" OR *' })).toBeUndefined();
    expect(stub).not.toHaveBeenCalled();
  });
  it("shows measured empty versus throttled, retains the last success only for the same topic, never buys on failure", async () => {
    const kv = memoryKv();
    const settings = {
      cfg,
      env: { DATAFORSEO_LOGIN: "stub", DATAFORSEO_PASSWORD: "stub" },
      kv,
      now,
      budget: 2,
      previous: null,
      mentions: null,
    };
    const stub = vi.fn(async (url: string) =>
      url.includes("gdeltproject")
        ? response({
            articles: [{ url: "https://publisher.org/post", title: "New running shoes" }],
          })
        : response({ hits: [] }),
    );
    vi.stubGlobal("fetch", stub);
    const first = await collectSignals(settings);
    expect(first.spent).toBe(2);
    expect(stub).toHaveBeenCalledTimes(2);
    expect(first.desk.stories[0].publishedAt).toBe("");
    expect(first.desk.checks["trends|Hacker News|runner"].count).toBe(0);
    const later = new Date(+now + DAY);
    vi.useFakeTimers();
    vi.setSystemTime(later);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 429, headers: { "Retry-After": "120" } })),
    );
    const second = await collectSignals({ ...settings, previous: first.desk, now: later });
    const result = signalSummary({ signals: second.desk });
    expect(result.checks.find((c) => c.provider === "GDELT")).toMatchObject({
      count: 1,
      success: now.toISOString(),
      retryAt: new Date(+later + 120000).toISOString(),
    });
    const third = await collectSignals({
      ...settings,
      previous: second.desk,
      now: later,
      cfg: { ...cfg, sites: [{ ...site, topic: "new" }] },
    });
    expect(third.desk.checks["trends|GDELT|runner"].success).toBeUndefined();
  });
});

describe("Daily audience decisions", () => {
  const reading = (days: number, followers: number): AudienceReading => ({
    id: String(days),
    accountId: "a",
    followers,
    posts: null,
    status: "ok",
    capturedAt: new Date(+now - days * DAY).toISOString(),
    identityVerified: true,
    provider: "GitHub REST API",
    verifiedHandle: "account",
    providerAccountId: "123",
    metricSemantics: "exact",
    method: "official-api",
    confidence: "high",
    evidence: "api",
    approximate: false,
  });
  it("reports actual comparable days, missing history and a material drop without trusting a public-page legacy row", () => {
    const records = [reading(30, 50), reading(7, 80), reading(1, 100), reading(0, 90)];
    const summary = audienceMeasurementSummary(records, { lastStatus: "ok" }, +now);
    expect(summary.week).toMatchObject({ value: 10, percent: 12.5 });
    expect(summary.month).toMatchObject({ value: 40, percent: 80 });
    expect(summary.suddenDrop).toBe(true);
    expect(
      audienceMeasurementSummary(
        [records[3], { ...records[1], method: "public-page" }],
        { lastStatus: "ok" },
        +now,
      ).week,
    ).toBeNull();
  });
  it("filters engagement to the actual account and rejects partial metric sums", async () => {
    const requests = [
      { items: [{ contentDetails: { videoId: "one" } }, { contentDetails: { videoId: "two" } }] },
      {
        items: [
          { id: "one", snippet: { channelId: "us" }, statistics: { viewCount: "0" } },
          { id: "two", snippet: { channelId: "other" }, statistics: { viewCount: "1000" } },
        ],
      },
      {
        feed: [
          { post: { author: { did: "us" }, likeCount: 2, repostCount: 1 } },
          { post: { author: { did: "us" }, repostCount: 2 } },
        ],
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(requests.shift())),
    );
    expect(await youtubeViews("us", "uploads", "key")).toEqual({ sample: 1, views: 0 });
    expect(await collectEngagement(() => blueskyEngagement("us"))).toMatchObject({
      engagementError: "No complete public metrics",
    });
  });
});
