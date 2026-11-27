import { describe, expect, it } from "vitest";
import { composeFromSnapshot, openJson, sealJson, type BriefingSnapshot } from "@/lib/morningBriefing.server";
import type { WpProbe } from "@/lib/wpProbe";
import { buildCollectConfig } from "../config";
import { runDueJobs, type JobDeps } from "../jobs.server";
import { nextSiteHealth, probeVerdicts } from "../siteHealth";
import { COLLECT_CONFIG_KEY, collectedKey, type CollectedSiteHealth } from "../results";
import { SITE_SECRET, briefingEnv, memoryKv } from "../../morningBriefing/__tests__/kvTestKit";

// BG-5: down, noindex and robots.txt-blocked sites are found with the app closed, without false alarms.
const NOW = new Date("2026-11-20T03:17:00Z");
const HOUR = 3_600_000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

const probe = (over: Partial<WpProbe> = {}): WpProbe => ({
  url: "https://gearuptofit.com", ok: true, status: 200, finalUrl: "https://gearuptofit.com/", responseMs: 120, httpsRedirect: true,
  wpVersion: "6.8", versionSource: "meta-generator", restApi: true, server: "nginx", phpVersion: null, hsts: true, cache: null,
  title: "GearUpToFit", description: null, canonical: null, ogTitle: null, ogImage: null, noindex: false,
  robots: { found: true, blocksAll: false, sitemapLinks: 1 }, sitemapUrl: "https://gearuptofit.com/sitemap_index.xml", error: null,
  checkedAt: NOW.toISOString(), ...over,
});
const site = { id: "site-1", name: "GearUpToFit", url: "https://gearuptofit.com" };

describe("reading one probe (BG-5)", () => {
  it("fails noindex and a robots.txt that blocks everything", () => {
    const v = probeVerdicts(probe({ noindex: true, robots: { found: true, blocksAll: true, sitemapLinks: 0 } }));
    expect(v.homepage.state).toBe("pass");
    expect(v.noindex.state).toBe("fail");
    expect(v.robots.state).toBe("fail");
  });

  it("fails a 5xx or 404 homepage", () => {
    expect(probeVerdicts(probe({ ok: false, status: 503, error: "Homepage returned HTTP 503" })).homepage.state).toBe("fail");
    expect(probeVerdicts(probe({ ok: false, status: 404 })).homepage.state).toBe("fail");
  });

  it("never calls a timeout, a refused connection or a Cloudflare challenge 'down'", () => {
    expect(probeVerdicts(probe({ ok: false, status: null, error: "No response within 9 s" })).homepage.state).toBe("unknown");
    // A challenge page even carries noindex itself; that proves nothing about the site.
    const challenged = probeVerdicts(probe({ ok: false, status: 403, server: "cloudflare", noindex: true, error: "Homepage returned HTTP 403" }));
    expect(challenged).toMatchObject({ homepage: { state: "unknown" }, noindex: { state: "unknown" }, robots: { state: "unknown" } });
    expect(probeVerdicts(probe({ ok: false, status: 503, server: "cloudflare" })).homepage.state).toBe("unknown");
    expect(probeVerdicts(probe({ ok: false, status: 429 })).homepage.state).toBe("unknown");
  });

  it("tells a missing robots.txt (404) from one that could not be read (error, 5xx, refused)", () => {
    expect(probeVerdicts(probe({ robots: { found: false, blocksAll: null, sitemapLinks: 0, status: 404 } })).robots.state).toBe("pass");
    expect(probeVerdicts(probe({ robots: { found: false, blocksAll: null, sitemapLinks: 0, status: 410 } })).robots.state).toBe("pass");
    for (const status of [null, 500, 503, 403, 429]) {
      expect(probeVerdicts(probe({ robots: { found: false, blocksAll: null, sitemapLinks: 0, status } })).robots).toMatchObject({ state: "unknown", detail: expect.stringMatching(/could not be read/) });
    }
    // One unreadable robots.txt between two "Disallow: /" probes still confirms the failure.
    const blocked = probe({ robots: { found: true, blocksAll: true, sitemapLinks: 0, status: 200 } });
    const first = nextSiteHealth(site, blocked, undefined, NOW);
    const blip = nextSiteHealth(site, probe({ robots: { found: false, blocksAll: null, sitemapLinks: 0, status: null } }), first, later(1));
    expect(blip.checks.robots).toMatchObject({ state: "unknown", failures: 1 });
    expect(nextSiteHealth(site, blocked, blip, later(2)).checks.robots).toMatchObject({ state: "fail", failures: 2 });
  });

  it("needs two failing probes in a row; an unknown neither confirms nor clears; a pass clears", () => {
    const first = nextSiteHealth(site, probe({ noindex: true }), undefined, NOW);
    expect(first.checks.noindex).toMatchObject({ state: "fail", failures: 1 });
    const unknown = nextSiteHealth(site, probe({ ok: false, status: null }), first, later(1));
    expect(unknown.checks.noindex).toMatchObject({ state: "unknown", failures: 1 });
    const second = nextSiteHealth(site, probe({ noindex: true }), unknown, later(2));
    expect(second.checks.noindex).toMatchObject({ state: "fail", failures: 2, firstFailedAt: NOW.toISOString() });
    expect(nextSiteHealth(site, probe(), second, later(3)).checks.noindex).toMatchObject({ state: "pass", failures: 0 });
  });
});

describe("the Worker checks every active site daily (BG-5)", () => {
  const rec = (table: string, data: Record<string, unknown>) => [`${table}::${data.id}`, { deleted: false, data }] as const;
  const records = Object.fromEntries([
    ...Array.from({ length: 7 }, (_, i) => rec("websites", { id: `site-${i}`, name: i ? `Site ${i}` : "GearUpToFit", url: i ? `https://site${i}.example.com` : "https://gearuptofit.com", status: "active" })),
    rec("websites", { id: "paused", name: "Paused", url: "https://paused.example.com", status: "maintenance" }),
  ]);
  const probes: string[] = [];
  const deps = (noindexHost = "gearuptofit.com"): Partial<JobDeps> => ({
    probeSite: async (url) => { probes.push(url); return probe({ url, noindex: url.includes(noindexHost) }); },
    listBing: async () => ({ properties: new Map(), error: "Bing Webmaster is not connected." }),
  });

  it("probes at most five sites per run, skips paused sites, and confirms a failure within the hour", async () => {
    probes.length = 0;
    const kv = memoryKv();
    const env = briefingEnv(kv);
    await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(records, NOW), SITE_SECRET));
    const first = await runDueJobs(env, { now: NOW, budget: 40, deps: deps() });
    expect(first.ran.find((r) => r.job === "siteHealth")).toMatchObject({ units: 5, completed: false });
    await runDueJobs(env, { now: later(0.25), budget: 40, deps: deps() });
    expect(probes).toHaveLength(7);
    expect(probes).not.toContain("https://paused.example.com");
    let health = await openJson<CollectedSiteHealth>(kv.map.get(collectedKey("siteHealth"))!, SITE_SECRET);
    expect(health.sites["site-0"]!.checks.noindex).toMatchObject({ state: "fail", failures: 1 });
    // Not due for a day, but the one failing site is probed again an hour later to confirm.
    await runDueJobs(env, { now: later(1.5), budget: 40, deps: deps() });
    expect(probes).toHaveLength(8);
    health = await openJson<CollectedSiteHealth>(kv.map.get(collectedKey("siteHealth"))!, SITE_SECRET);
    expect(health.sites["site-0"]!.checks.noindex).toMatchObject({ state: "fail", failures: 2 });

    const snap: BriefingSnapshot = { at: NOW.toISOString(), timeZone: "Europe/Athens", records: records as never, calendar: {} };
    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", later(2), { siteHealth: health });
    expect(briefing.watch[0]).toMatchObject({ label: "GearUpToFit: homepage is set to noindex", tone: "red" });
  });

  it("does not alert on a single failing probe", async () => {
    const health: CollectedSiteHealth = { at: NOW.toISOString(), sites: { "site-0": nextSiteHealth({ ...site, id: "site-0" }, probe({ noindex: true }), undefined, NOW) } };
    const snap: BriefingSnapshot = { at: NOW.toISOString(), timeZone: "Europe/Athens", records: records as never, calendar: {} };
    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", later(1), { siteHealth: health });
    expect(briefing.watch.map((w) => w.label).join(" ")).not.toMatch(/noindex/);
  });
});
