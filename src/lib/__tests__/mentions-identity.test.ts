import { describe, expect, it } from "vitest";
import { matchIdentity } from "../intelligenceQuality";
import { mentionQuery } from "../intelligenceRunQuality";
import { WEBSITE_PORTFOLIO } from "../portfolioBootstrap";

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const domainRule = (term: string, aliases?: string[]) => ({ term, type: "domain", aliases });

describe("domain rules match brands the way people write them (MN-1, IN-2)", () => {
  it("matches every seeded portfolio site by its spoken name through its alias", () => {
    for (const site of WEBSITE_PORTFOLIO) {
      const match = matchIdentity({
        ...domainRule(hostOf(site.url), [site.name]),
        text: `A great review of ${site.name} this week`,
        sourceUrl: "https://independent.example/",
      });
      expect(match, site.name).not.toBeNull();
      // A one-word or hyphen-joined name is a written brand; separate words need an
      // identity anchor and are otherwise kept only as unverified search hits.
      // ("BorderCover Atlas" still contains the joined stem "bordercover").
      const stem = hostOf(site.url).split(".")[0].replace(/-/g, "");
      const joinedStem = site.name.toLowerCase().split(/[^a-z0-9]+/).includes(stem);
      const spaced = /\s/.test(site.name.trim()) && !joinedStem;
      expect(match, site.name).toMatchObject(
        spaced
          ? { verification: "search-only", confidence: "low" }
          : { verification: "exact-brand", confidence: "medium" },
      );
    }
  });

  it("finds spaced and hyphenated forms of the domain stem without an alias", () => {
    const spaced: Array<[string, string]> = [
      ["plantastichaven.com", "Plantastic Haven shares tips for houseplants"],
      ["gearuptofit.com", "Gear Up To Fit reviewed the best treadmills"],
      ["gearuptofit.com", "Gear Up to Fit reviewed the best treadmills"],
      ["openclaw-skillshub.com", "The OpenClaw Skills Hub lists 300 skills"],
      ["micegoneguide.com", "Mice Gone Guide explains peppermint myths"],
      ["mysticaldigits.com", "According to Mystical Digits, 7 is lucky"],
    ];
    for (const [term, text] of spaced) {
      // Found, but unverified until an identity anchor corroborates it.
      expect(
        matchIdentity({ term, type: "domain", text, sourceUrl: "https://independent.example/" }),
        text,
      ).toMatchObject({ verification: "search-only", confidence: "low" });
    }
    expect(
      matchIdentity({
        term: "openclaw-skillshub.com",
        type: "domain",
        text: "openclaw-skillshub is a directory of skills",
        sourceUrl: "https://independent.example/",
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "medium" });
  });

  it("keeps ordinary lowercase phrases and partial windows from matching", () => {
    const misses: Array<[string, string]> = [
      ["stopthat.shop", "How to stop that annoying autoplay"],
      ["buyonce.site", "buy once, cry once is a good rule"],
      ["checkthetag.shop", "always check the tag before washing"],
      ["gearuptofit.com", "Gear up to get fit this spring"],
      ["plantastichaven.com", "A plantastic weekend at Haven gardens"],
    ];
    for (const [term, text] of misses) {
      expect(
        matchIdentity({ term, type: "domain", text, sourceUrl: "https://independent.example/" }),
        text,
      ).toBeNull();
    }
  });

  it("raises an alias match to high confidence when an anchor co-occurs, and honours negatives", () => {
    expect(
      matchIdentity({
        ...domainRule("plantastichaven.com", ["Plantastic Haven"]),
        anchors: ["houseplants"],
        text: "Plantastic Haven on houseplants",
      }),
    ).toMatchObject({ verification: "exact-brand", confidence: "high" });
    expect(
      matchIdentity({
        ...domainRule("plantastichaven.com", ["Plantastic Haven"]),
        negatives: ["casino"],
        text: "Plantastic Haven casino bonus",
      }),
    ).toBeNull();
  });

  it("searches the stem and the spoken aliases together, capped at three alternatives", () => {
    expect(
      mentionQuery({ type: "domain", term: "plantastichaven.com", aliases: ["Plantastic Haven"] }),
    ).toBe('("plantastichaven" OR "Plantastic Haven") -site:plantastichaven.com');
    expect(
      mentionQuery({
        type: "domain",
        term: "openclaw-skillshub.com",
        aliases: ["OpenClaw Skills Hub", "OpenClaw Hub", "Extra"],
      }),
    ).toBe(
      '("openclaw-skillshub" OR "openclaw skillshub" OR "OpenClaw Skills Hub") -site:openclaw-skillshub.com',
    );
    // An alias identical to the stem adds nothing.
    expect(
      mentionQuery({ type: "domain", term: "gearuptofit.com", aliases: ["GearUpToFit"] }),
    ).toBe('"gearuptofit" -site:gearuptofit.com');
  });
});
