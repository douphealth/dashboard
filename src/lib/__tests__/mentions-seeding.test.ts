import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cloudSync", () => ({ markCloudRecordDirty: vi.fn(), queueCloudPush: vi.fn() }));

import { db, type Website } from "@/lib/db";
import { WEBSITE_PORTFOLIO } from "@/lib/portfolioBootstrap";
import {
  deterministicWatchId,
  ensurePortfolioWatchTerms,
  ensureSeededWatchTerm,
} from "@/lib/watchTerms";

const ORIGINAL_TEN = [
  "gearuptofit.com",
  "affiliatemarketingforsuccess.com",
  "plantastichaven.com",
  "mysticaldigits.com",
  "frenchyfab.com",
  "micegoneguide.com",
  "gearuptogrow.com",
  "efficientgptprompts.com",
  "openclaw-skillshub.com",
  "imagealchemy.app",
];
const websites = WEBSITE_PORTFOLIO.map(({ slug, ...site }) => ({
  ...site,
  id: `site-${slug}`,
})) as Website[];
const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

beforeEach(async () => {
  await db.watchTerms.clear();
  await db.settings.clear();
});

describe("starter mention rules follow the portfolio (MN-7, MN-1)", () => {
  it("monitors all 23 sites and backfills aliases onto existing rules without new identities", async () => {
    // A device seeded by the previous hard-coded list.
    for (const term of ORIGINAL_TEN)
      await ensureSeededWatchTerm({
        term,
        type: "domain",
        anchors: [],
        negatives: [],
        enabled: true,
        createdAt: "2026-10-01T00:00:00Z",
      });
    const before = new Map((await db.watchTerms.toArray()).map((row) => [row.term, row.id]));

    await ensurePortfolioWatchTerms(websites, ORIGINAL_TEN);
    const rows = await db.watchTerms.toArray();

    expect(rows).toHaveLength(WEBSITE_PORTFOLIO.length);
    expect(new Set(rows.map((row) => row.term))).toEqual(
      new Set(websites.map((site) => hostOf(site.url))),
    );
    for (const [term, id] of before) expect(rows.find((row) => row.term === term)?.id).toBe(id);
    for (const site of websites) {
      const row = rows.find((candidate) => candidate.term === hostOf(site.url))!;
      expect(row.websiteId).toBe(site.id);
      expect(row.aliases).toEqual([site.name]);
      expect(row.id).toBe(
        await deterministicWatchId({ term: row.term, type: "domain", anchors: [], negatives: [] }),
      );
    }

    // Idempotent, and an owner's cleared aliases are respected.
    const plant = rows.find((row) => row.term === "plantastichaven.com")!;
    await db.watchTerms.update(plant.id, { aliases: [] });
    await ensurePortfolioWatchTerms(websites, ORIGINAL_TEN);
    expect(await db.watchTerms.count()).toBe(WEBSITE_PORTFOLIO.length);
    expect((await db.watchTerms.get(plant.id))?.aliases).toEqual([]);
  });

  it("skips archived websites and keeps the starter list as a fallback when websites are not loaded yet", async () => {
    await ensurePortfolioWatchTerms([], ORIGINAL_TEN);
    expect(await db.watchTerms.count()).toBe(10);
    await db.watchTerms.clear();
    await ensurePortfolioWatchTerms(
      websites.map((site) =>
        site.url.includes("buyonce") ? { ...site, status: "archived" as const } : site,
      ),
      [],
    );
    expect((await db.watchTerms.toArray()).some((row) => row.term === "buyonce.site")).toBe(false);
  });
});
