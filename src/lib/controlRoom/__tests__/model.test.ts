import { describe, expect, it } from "vitest";
import {
  buildActions,
  buildKpis,
  buildLaunchpadRows,
  ciBadge,
  deployBadge,
  filterLaunchpad,
  lifecycleOf,
} from "../model";
import { normalizeSite } from "../indexEngine";
import { REGISTRY } from "../registry.data";
import type {
  AdapterStatus,
  CoordinationState,
  IndexEngineEvidence,
  RankedAction,
  RegistryRepo,
  RepoLiveState,
} from "../types";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const adapter = (state: AdapterStatus["state"] = "live"): AdapterStatus => ({
  id: "index-engine",
  label: "x",
  state,
  fetchedAt: "2026-12-11T12:00:00Z",
  errors: state === "live" ? [] : ["not set"],
  remediation: state === "live" ? null : "Set the token",
  settings: [],
});
const entry = (over: Partial<RegistryRepo> = {}): RegistryRepo => ({
  repo: "index-engine",
  group: "Indexation",
  role: "engine",
  sites: ["gearuptofit.com"],
  visibility: "public",
  archived: false,
  fork: false,
  inspected: "code",
  workflows: ["ci.yml"],
  links: [],
  capabilities: [],
  ...over,
});
const live = (over: Partial<RepoLiveState> = {}): RepoLiveState => ({
  repo: "index-engine",
  visibility: "public",
  archived: false,
  fork: false,
  pushedAt: "2026-12-10T00:00:00Z",
  defaultBranch: "main",
  description: null,
  homepage: null,
  runState: "ok",
  latestRun: {
    name: "CI",
    status: "completed",
    conclusion: "success",
    url: "https://github.com/x",
    createdAt: "2026-12-10T10:00:00Z",
    branch: "main",
  },
  ...over,
});
const window = (now: number, prev: number, complete = true) => ({
  now: ["2026-11-11", "2026-12-08"],
  prev: ["2026-10-14", "2026-11-10"],
  clicks_now: now,
  clicks_prev: prev,
  impr_now: now * 40,
  impr_prev: prev * 40,
  days_reported_now: complete ? 28 : 20,
  days_reported_prev: 28,
  enough_history: true,
  clicks: { verdict: "up" },
});
const ranked = (over: Partial<RankedAction>): RankedAction => ({
  id: "r",
  site: "gearuptofit.com",
  kind: "low_ctr",
  src: "google",
  url: "https://gearuptofit.com/p/",
  title: null,
  query: "best shoes",
  position: 5,
  gain: null,
  clicksLo: 10,
  clicksHi: 30,
  effortMin: 20,
  risk: "low",
  calibrated: false,
  strict: false,
  list: "clicks",
  rank: 1,
  moneyLo: null,
  moneyHi: null,
  currency: null,
  ...over,
});
const evidence = (over: Partial<IndexEngineEvidence> = {}): IndexEngineEvidence => ({
  adapter: adapter(),
  prov: {
    source: "Index Engine",
    endpoint: "https://ie/api/data/summary",
    observedAt: "2026-12-11T06:00:00Z",
    fetchedAt: "2026-12-11T12:00:00Z",
  },
  generatedAt: "2026-12-11T06:00:00Z",
  fullRunAt: null,
  sites: [
    normalizeSite({
      site: "gearuptofit.com",
      urls: 100,
      counts: { INDEXED: 60, NOINDEX: 20 },
      traffic: { google: window(1000, 800) },
      wp_login: true,
    })!,
    normalizeSite({
      site: "affiliatemarketingforsuccess.com",
      urls: 50,
      counts: { INDEXED: 10 },
      traffic: { google: window(300, 400, false) },
    })!,
  ],
  ranked: { clicks: [], money: {}, noEstimate: null, method: null },
  ledger: null,
  experiment: null,
  verification: null,
  revenue: null,
  runner: null,
  activity: null,
  alerts: { high: 0, warn: 0, items: [] },
  ...over,
});

describe("launchpad", () => {
  it("labels lifecycle from registry + live state", () => {
    expect(lifecycleOf(null, null)).toBe("unclassified");
    expect(lifecycleOf(entry(), live({ archived: true }))).toBe("archived");
    expect(lifecycleOf(entry({ variantOf: "x" }), live())).toBe("variant");
    expect(lifecycleOf(entry(), live({ pushedAt: "2026-01-01T00:00:00Z" }), NOW)).toBe("dormant");
    expect(lifecycleOf(entry(), live(), NOW)).toBe("active");
  });

  it("never shows green without a successful completed run", () => {
    expect(ciBadge(null, true)).toMatchObject({ label: "Unknown", tone: "unknown" });
    expect(ciBadge(live({ runState: "unavailable", latestRun: null }), true).tone).toBe("unknown");
    expect(ciBadge(live({ runState: "not_checked", latestRun: null }), false).label).toBe("No CI");
    expect(ciBadge(live(), true).tone).toBe("good");
    expect(
      ciBadge(live({ latestRun: { ...live().latestRun!, conclusion: "failure" } }), true).tone,
    ).toBe("bad");
    expect(
      ciBadge(
        live({ latestRun: { ...live().latestRun!, status: "in_progress", conclusion: null } }),
        true,
      ).label,
    ).toBe("Running");
  });

  it("deploy badge: unknown until checked, sign-in walls are up", () => {
    expect(deployBadge(null).tone).toBe("unknown");
    expect(
      deployBadge({
        url: "u",
        status: null,
        finalUrl: null,
        gated: false,
        checkedAt: "2026-12-11T00:00:00Z",
        ms: null,
        error: "timeout",
      }).tone,
    ).toBe("bad");
    expect(
      deployBadge({
        url: "u",
        status: 200,
        finalUrl: "u",
        gated: true,
        checkedAt: "2026-12-11T00:00:00Z",
        ms: 50,
      }).label,
    ).toBe("Up · sign-in");
  });

  it("adds discovered repositories as Unclassified and hides retired ones by default", () => {
    const rows = buildLaunchpadRows(
      [entry(), entry({ repo: "old", archived: true })],
      {
        adapter: adapter(),
        repos: { "index-engine": live() },
        unclassified: ["brand-new-repo"],
        missingFromGitHub: [],
      },
      null,
      "douphealth",
      NOW,
    );
    expect(rows.map((r) => [r.repo, r.group, r.lifecycle])).toEqual([
      ["index-engine", "Indexation", "active"],
      ["old", "Indexation", "archived"],
      ["brand-new-repo", "Unclassified", "unclassified"],
    ]);
    const base = {
      query: "",
      site: "all",
      groups: null,
      favoritesOnly: false,
      favorites: new Set<string>(),
      showRetired: false,
    };
    expect(filterLaunchpad(rows, base).map((r) => r.repo)).toEqual([
      "index-engine",
      "brand-new-repo",
    ]);
    expect(filterLaunchpad(rows, { ...base, query: "old" }).map((r) => r.repo)).toEqual(["old"]);
    expect(filterLaunchpad(rows, { ...base, site: "gearuptofit.com" }).map((r) => r.repo)).toEqual([
      "index-engine",
    ]);
  });

  it("the shipped registry has unique repos and only https links", () => {
    const names = REGISTRY.map((r) => r.repo);
    expect(new Set(names).size).toBe(names.length);
    for (const r of REGISTRY)
      for (const l of r.links) expect(l.url.startsWith("https://")).toBe(true);
  });
});

describe("buildKpis", () => {
  it("sums only complete windows and says how many sites are covered", () => {
    const [clicks, , indexed, age] = buildKpis(evidence(), "all", NOW);
    expect(clicks.value).toBe(1000);
    expect(clicks.prev).toBe(800);
    expect(clicks.coverage).toBe("partial");
    expect(clicks.detail).toMatch(/^1 of 2 sites/);
    // (60 + 10) / (80 + 50)
    expect(indexed.value).toBeCloseTo(70 / 130);
    expect(age.value).toBeCloseTo(6);
  });

  it("shows no value, not zero, when nothing is connected", () => {
    const k = buildKpis(null, "all", NOW);
    expect(k.every((x) => x.value === null && x.coverage === "none")).toBe(true);
  });
});

describe("buildActions", () => {
  it("puts connecting the evidence first when Index Engine is not connected", () => {
    const a = buildActions(
      evidence({ adapter: adapter("not_connected") }),
      null,
      null,
      null,
      [],
      "all",
    );
    expect(a[0].id).toBe("connect:index-engine");
    expect(a[0].next).toBe("Set the token");
    expect(a).toHaveLength(1);
  });

  it("orders by tier, puts blocked work after unblocked, and caps at 3 by default", () => {
    const coordination: CoordinationState = {
      adapter: adapter(),
      windowDays: 3,
      domains: [
        {
          domain: "affiliatemarketingforsuccess.com",
          publishers: [],
          conflicts: [
            {
              domain: "affiliatemarketingforsuccess.com",
              url: "affiliatemarketingforsuccess.com/x",
              repos: ["douphealth/a", "douphealth/b"],
              days: ["2026-12-10"],
            },
          ],
          verdict: "uncoordinated",
          reasons: [],
          overlapReport: null,
        },
      ],
    };
    const e = evidence({
      alerts: {
        high: 1,
        warn: 0,
        items: [
          {
            kind: "equity_drop",
            site: "gearuptofit.com",
            title: "Earning page dropped",
            severity: "high",
            at: "2026-12-10",
          },
        ],
      },
      ranked: {
        clicks: [
          ranked({
            id: "a",
            kind: "low_ctr",
            site: "affiliatemarketingforsuccess.com",
            clicksLo: 50,
          }),
          ranked({ id: "b", kind: "low_ctr", clicksLo: 5 }),
          ranked({ id: "c", kind: "index_noindex" }),
        ],
        money: {},
        noEstimate: null,
        method: null,
      },
    });
    const all = buildActions(e, coordination, null, null, [], "all", 50);
    expect(all.map((x) => x.id)).toEqual([
      "ie:c",
      "alert:equity_drop:gearuptofit.com:2026-12-10",
      "ie:b",
      "ie:a",
      "coord:affiliatemarketingforsuccess.com",
    ]);
    // ie:a is blocked: its domain has overlapping edits.
    expect(all.find((x) => x.id === "ie:a")!.blockedBy.join(" ")).toMatch(/uncoordinated/);
    expect(buildActions(e, coordination, null, null, [], "all")).toHaveLength(3);
    expect(
      buildActions(e, coordination, null, null, [], "gearuptofit.com", 50).every(
        (x) => x.site === "gearuptofit.com",
      ),
    ).toBe(true);
  });

  it("flags a site homepage that answers 4xx/5xx but not a sign-in wall", () => {
    const reg = [
      entry({
        repo: "site-repo",
        links: [{ url: "https://gearuptofit.com/", kind: "site", evidence: "", auditStatus: 200 }],
      }),
    ];
    const check = (status: number | null, gated = false) => ({
      adapter: adapter(),
      checks: {
        "https://gearuptofit.com/": {
          url: "https://gearuptofit.com/",
          status,
          finalUrl: null,
          gated,
          checkedAt: "2026-12-11T00:00:00Z",
          ms: 1,
        },
      },
    });
    expect(
      buildActions(evidence(), null, null, check(503), reg).some((a) => a.id.startsWith("down:")),
    ).toBe(true);
    expect(
      buildActions(evidence(), null, null, check(404), reg).some((a) => a.id.startsWith("down:")),
    ).toBe(true);
    expect(
      buildActions(evidence(), null, null, check(200), reg).some((a) => a.id.startsWith("down:")),
    ).toBe(false);
    expect(
      buildActions(evidence(), null, null, check(403, true), reg).some((a) =>
        a.id.startsWith("down:"),
      ),
    ).toBe(false);
  });
});
