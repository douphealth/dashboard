import { describe, it, expect } from "vitest";
import { PRIORITY_TASKS, WEBSITE_PORTFOLIO } from "@/lib/portfolioBootstrap";
import { domainOf, siteKind } from "@/lib/portfolioInsights";

// Every property in the portfolio: the ten original SEO sites plus the Cloudflare
// properties added on 2026-11-21. If a site is added or removed in the portfolio,
// this list and the seed must change together.
const PORTFOLIO_DOMAINS = [
  "gearuptofit.com",
  "affiliatemarketingforsuccess.com",
  "mysticaldigits.com",
  "frenchyfab.com",
  "micegoneguide.com",
  "gearuptogrow.com",
  "plantastichaven.com",
  "efficientgptprompts.com",
  "openclaw-skillshub.com",
  "imagealchemy.app",
  "outdoormisting.com",
  "webmarketingbooks.com",
  "bordercover.shop",
  "borderwise.online",
  "buyonce.site",
  "cabinvolt.shop",
  "checkthetag.shop",
  "fixorrefund.shop",
  "signalroom.store",
  "solarpayback.shop",
  "stainsolver.shop",
  "stopthat.shop",
  "tenderatlas.shop",
];

// Sites whose goal and revenue model the owner has not recorded yet. These must
// never be invented: when the owner fills one in, remove it from this list (the
// test below fails until you do, so the list cannot go stale), and any NEW site
// without a strategy fails until it is either completed or listed here on purpose.
const SITES_AWAITING_STRATEGY = [
  "outdoormisting.com",
  "webmarketingbooks.com",
  "bordercover.shop",
  "borderwise.online",
  "buyonce.site",
  "cabinvolt.shop",
  "checkthetag.shop",
  "fixorrefund.shop",
  "signalroom.store",
  "solarpayback.shop",
  "stainsolver.shop",
  "stopthat.shop",
  "tenderatlas.shop",
];

describe("portfolio seed", () => {
  it("contains every website in the portfolio, once each", () => {
    const seeded = WEBSITE_PORTFOLIO.map((site) => domainOf(site.url));
    expect(new Set(seeded).size).toBe(seeded.length);
    expect([...seeded].sort()).toEqual([...PORTFOLIO_DOMAINS].sort());
  });

  it("classifies each site as WordPress or a non-WordPress property", () => {
    const kinds = WEBSITE_PORTFOLIO.map((site) => siteKind(site));
    // 8 original WordPress sites + Outdoor Misting and Web Marketing Books.
    expect(kinds.filter((kind) => kind === "wordpress")).toHaveLength(10);
    expect(kinds.filter((kind) => kind === "property")).toHaveLength(13);
  });

  it("never ships credentials in the public repository", () => {
    for (const site of WEBSITE_PORTFOLIO) {
      expect(site.wpUsername, site.name).toBe("");
      expect(site.wpPassword, site.name).toBe("");
      expect(site.hostingUsername, site.name).toBe("");
      expect(site.hostingPassword, site.name).toBe("");
    }
  });

  it("gives every site a niche, goal and revenue model from the portfolio record", () => {
    const awaiting = new Set(SITES_AWAITING_STRATEGY);
    for (const site of WEBSITE_PORTFOLIO) {
      expect(site.niche, site.name).toBeTruthy();
      if (awaiting.has(domainOf(site.url))) continue;
      expect(site.primaryGoal, site.name).toBeTruthy();
      expect(site.revenueModel, site.name).toBeTruthy();
    }
  });

  it("keeps the awaiting-strategy list honest: listed sites really are incomplete", () => {
    const byDomain = new Map(WEBSITE_PORTFOLIO.map((site) => [domainOf(site.url), site]));
    for (const domain of SITES_AWAITING_STRATEGY) {
      const site = byDomain.get(domain);
      expect(site, domain + " is listed but not in the portfolio").toBeTruthy();
      expect(
        Boolean(site?.primaryGoal && site?.revenueModel),
        domain + " now has a goal and revenue model: remove it from SITES_AWAITING_STRATEGY",
      ).toBe(false);
    }
  });

  it("keeps portfolio task keys unique so restore never duplicates work", () => {
    const keys = PRIORITY_TASKS.map((task) => task.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
