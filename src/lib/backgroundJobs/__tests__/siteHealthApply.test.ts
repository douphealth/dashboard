// @vitest-environment jsdom
// BG-5: a confirmed unattended site failure becomes one technical SEO issue, resolved when it passes.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { stableBootstrapId } from "@/lib/bootstrapIdentity";
import type { WpProbe } from "@/lib/wpProbe";

vi.mock("@/lib/controlCenter.functions", () => ({ collectIndustry: vi.fn(), collectMentions: vi.fn(), collectAudience: vi.fn(), rankStories: vi.fn() }));

import { applyCollectedResults } from "../applyCollected";
import { nextSiteHealth } from "../siteHealth";
import type { SiteHealth } from "../results";

const T0 = Date.parse("2026-11-20T03:17:00Z");
const HOUR = 3_600_000;
const at = (hours: number) => new Date(T0 + hours * HOUR);
const site = { id: "site-1", name: "GearUpToFit", url: "https://gearuptofit.com" };
const probe = (noindex: boolean) => ({
  url: site.url, ok: true, status: 200, server: "nginx", noindex, robots: { found: true, blocksAll: false, sitemapLinks: 1 }, error: null,
}) as unknown as WpProbe;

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
  await Promise.all([db.websites.clear(), db.seoIssues.clear(), db.streamItems.clear(), db.settings.clear()]);
  await journalSettled();
  await db.websites.add({ id: "site-1", name: "GearUpToFit", url: site.url, status: "active" } as never);
});

const apply = (health: SiteHealth) => applyCollectedResults({ siteHealth: { at: health.checkedAt, sites: { [health.websiteId]: health } } });

describe("site health in the app (BG-5)", () => {
  it("opens one critical crawl issue per site and check, with a stable id, only once the failure is confirmed", async () => {
    const once = nextSiteHealth(site, probe(true), undefined, at(0));
    expect((await apply(once)).issues).toBe(0);
    const twice = nextSiteHealth(site, probe(true), once, at(1));
    expect((await apply(twice)).issues).toBe(1);
    const id = await stableBootstrapId("site-health-v1", "site-1|noindex");
    expect(await db.seoIssues.get(id)).toMatchObject({
      websiteId: "site-1", title: "Homepage is set to noindex", severity: "critical", status: "open", source: "crawl", category: "indexing",
      observedAt: at(0).toISOString(), lastValidatedAt: at(1).toISOString(),
    });
    // The same result merged again (another device, a later pull) changes nothing.
    expect((await apply(twice)).issues).toBe(0);
    expect(await db.seoIssues.count()).toBe(1);

    const fixed = nextSiteHealth(site, probe(false), twice, at(25));
    await apply(fixed);
    expect(await db.seoIssues.get(id)).toMatchObject({ status: "resolved", lastValidatedAt: at(25).toISOString() });
  });

  it("leaves an issue the owner chose to ignore alone", async () => {
    const twice = nextSiteHealth(site, probe(true), nextSiteHealth(site, probe(true), undefined, at(0)), at(1));
    await apply(twice);
    const id = await stableBootstrapId("site-health-v1", "site-1|noindex");
    await db.seoIssues.update(id, { status: "ignored" });
    await apply(nextSiteHealth(site, probe(true), twice, at(25)));
    expect((await db.seoIssues.get(id))!.status).toBe("ignored");
  });
});
