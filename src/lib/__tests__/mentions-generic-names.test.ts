import { describe, expect, it } from "vitest";
import { matchIdentity } from "../intelligenceQuality";
import { collectMentionCoverage } from "../intelligenceCollectors.server";
import { vi } from "vitest";

const NEWS = "https://news.example/";

// Descriptive portfolio names written as ordinary Title Case headlines are not
// proof that the owner's site is being discussed (review of fix/mentions).
const GENERIC: Array<{ term: string; aliases?: string[]; text: string }> = [
  {
    term: "outdoormisting.com",
    aliases: ["Outdoor Misting"],
    text: "Best Outdoor Misting Systems for Your Patio in 2026",
  },
  { term: "outdoormisting.com", text: "Best Outdoor Misting Systems for Your Patio in 2026" },
  { term: "stopthat.shop", text: "How To Stop That Annoying Autoplay" },
  {
    term: "stopthat.shop",
    aliases: ["STOP THAT!"],
    text: "Senator Tells Colleagues to Stop That Nonsense",
  },
  {
    term: "webmarketingbooks.com",
    aliases: ["Web Marketing Books"],
    text: "10 Web Marketing Books Every Founder Should Read",
  },
  {
    term: "stainsolver.shop",
    aliases: ["Stain Solver"],
    text: "Stain Solver Oxygen Bleach Review",
  },
  {
    term: "checkthetag.shop",
    aliases: ["Check The Tag"],
    text: "Always Check The Tag Before You Wash Wool",
  },
  {
    term: "fixorrefund.shop",
    aliases: ["Fix or Refund?"],
    text: "Fix Or Refund? Your Rights Under Consumer Law",
  },
  { term: "solarpayback.shop", aliases: ["Solar Payback"], text: "Solar Payback Period Explained" },
  { term: "buyonce.site", aliases: ["BuyOnce"], text: "Why You Should Buy Once, Cry Once" },
];

describe("spaced brand windows need an identity anchor (fix/mentions review, MN-1/IN-2/MN-7)", () => {
  it("never returns a medium or high match for an anchor-less Title Case headline", () => {
    for (const probe of GENERIC) {
      const match = matchIdentity({ type: "domain", ...probe, sourceUrl: NEWS });
      expect(["medium", "high"], probe.text).not.toContain(match?.confidence);
    }
  });

  it("keeps an anchor-less spaced hit only as an unverified search hit", () => {
    expect(
      matchIdentity({
        type: "domain",
        term: "plantastichaven.com",
        aliases: ["Plantastic Haven"],
        text: "Plantastic Haven lists winter houseplants",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "search-only", confidence: "low" });
    expect(
      matchIdentity({
        type: "domain",
        term: "outdoormisting.com",
        text: "Best Outdoor Misting Systems for Your Patio in 2026",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "search-only", confidence: "low" });
  });

  it("verifies a spaced name when an owner-configured identity anchor co-occurs", () => {
    expect(
      matchIdentity({
        type: "domain",
        term: "plantastichaven.com",
        aliases: ["Plantastic Haven"],
        anchors: ["Jane Gardener"],
        text: "Plantastic Haven founder Jane Gardener lists winter houseplants",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "high" });
    expect(
      matchIdentity({
        type: "domain",
        term: "gearuptofit.com",
        anchors: ["Jane Runner"],
        text: "Gear Up To Fit editor Jane Runner tests shoes",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "medium" });
  });

  it("keeps concatenated, hyphen-joined and exact-domain matches at their confidence", () => {
    expect(
      matchIdentity({
        type: "domain",
        term: "plantastichaven.com",
        text: "PlantasticHaven lists winter houseplants",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "medium" });
    expect(
      matchIdentity({
        type: "domain",
        term: "openclaw-skillshub.com",
        text: "openclaw-skillshub is a directory of skills",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "medium" });
    expect(
      matchIdentity({
        type: "domain",
        term: "outdoormisting.com",
        aliases: ["Outdoor Misting"],
        text: "Read outdoormisting.com for misting tips",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "exact-domain", confidence: "high" });
    expect(
      matchIdentity({
        type: "domain",
        term: "gearuptofit.com",
        aliases: ["GearUpToFit"],
        text: "GearUpToFit reviewed treadmills",
        sourceUrl: NEWS,
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "medium" });
  });

  it("treats a brand rule's spaced alias the same way, but not its own phrase", () => {
    expect(
      matchIdentity({
        type: "brand",
        term: "Stain Solver Shop",
        aliases: ["Stain Solver"],
        text: "Stain Solver Oxygen Bleach Review",
      }),
    ).toMatchObject({ verification: "search-only", confidence: "low" });
    expect(
      matchIdentity({
        type: "brand",
        term: "Stain Solver Shop",
        text: "Stain Solver Shop opens a new store",
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "medium" });
  });

  it("the collector stores such hits as unverified, not as matches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            String(url).includes("news.google.com")
              ? `<?xml version="1.0"?><rss><channel></channel></rss>`
              : `<?xml version="1.0"?><rss><channel><item><title>Best Outdoor Misting Systems for Your Patio in 2026</title><link>https://news.example/misting-guide</link><description>We tested five patio misting kits.</description></item></channel></rss>`,
            { status: 200 },
          ),
      ),
    );
    try {
      const { results } = await collectMentionCoverage([
        { id: "w", term: "outdoormisting.com", type: "domain", aliases: ["Outdoor Misting"] },
      ]);
      expect(results[0].items).toHaveLength(1);
      expect(results[0].items[0]).toMatchObject({ confidence: "low", verification: "search-only" });
      expect(results[0].unverified).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
