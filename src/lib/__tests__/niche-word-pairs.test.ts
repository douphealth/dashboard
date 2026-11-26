import { describe, expect, it } from "vitest";
import { selectIntelligence } from "../intelligence";
import { buildNicheProfiles, matchWebsites } from "../intelligenceScore";
import { buildMorningBriefing, sourceFromBackupRecords } from "../morningBriefing/model";
import { WEBSITE_PORTFOLIO } from "../portfolioBootstrap";
import type { StreamItem, Website } from "../db";

// TRMN-8: two everyday words that happen to appear in a website's niche text
// ("control" and "prevention", "engineers" and "prompts") are not a niche match.

const NOW = Date.parse("2026-11-26T07:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const websites = WEBSITE_PORTFOLIO.map((site) => ({ ...site, id: site.slug })) as unknown as Website[];
const profiles = buildNicheProfiles(websites);
const story = (id: string, title: string, patch: Partial<StreamItem> = {}): StreamItem => ({
  id,
  kind: "industry",
  title,
  url: `https://news.example/${id}`,
  source: "Example",
  publishedAt: hoursAgo(3),
  dateBasis: "published",
  discoveredAt: hoursAgo(2),
  score: 50,
  status: "active",
  ...patch,
});
const siteNames = (text: string) => matchWebsites(text, profiles).map((match) => match.name);

describe("niche word pairs need a real niche phrase", () => {
  it.each([
    "Centers for Disease Control and Prevention updates bird flu guidance for farm workers",
    "Introducing granular access control and data loss prevention for AI agents",
    "Boeing engineers' strike prompts new layoffs at Seattle plant",
  ])("does not label an unrelated headline as a niche match: %s", (title) => {
    expect(siteNames(title)).toEqual([]);
    const items = selectIntelligence({ stream: [story("s", title)], websites, now: NOW });
    expect(items.map((item) => item.relevance).join(" | ")).not.toMatch(/niche/);
  });

  it("keeps the CDC headline out of the morning email's Worth reading", () => {
    const cdc = story(
      "cdc",
      "Centers for Disease Control and Prevention updates bird flu guidance for farm workers",
    );
    const records: Record<string, { data: Record<string, unknown>; deleted: boolean }> = {};
    for (const site of websites) records[`websites::${site.id}`] = { data: { ...site }, deleted: false };
    records[`streamItems::${cdc.id}`] = { data: { ...cdc }, deleted: false };
    const briefing = buildMorningBriefing(sourceFromBackupRecords(records), {
      now: new Date(NOW),
      timeZone: "Europe/Athens",
    });
    expect(briefing.news).toEqual([]);
  });

  it("still matches niche words the owner listed on their own", () => {
    expect(siteNames("Nike unveils new running shoes for marathon training")).toEqual([
      "GearUpToFit",
    ]);
  });

  it("still matches two niche words written close together", () => {
    expect(siteNames("Mouse and pest problems rise as nights get colder")).toEqual([
      "Mice Gone Guide",
    ]);
    expect(siteNames("Free app adds AI image beautification")).toEqual(["ImageAlchemy"]);
    expect(siteNames("Why prompt engineers now test with smaller models")).toContain(
      "Efficient GPT Prompts",
    );
  });

  it("does not treat everyday phrases from a niche description as a niche match", () => {
    expect(siteNames("Next steps for the Fed after the rate cut")).toEqual([]);
    expect(siteNames("Using live data to fight wildfires")).toEqual([]);
  });

  it("labels a niche match with the matched words, not with function words", () => {
    const [match] = matchWebsites("Laundry care labels explained", profiles);
    expect(match?.name).toBe("Check The Tag");
    expect(match?.terms).not.toContain("with");
  });

  it("still matches whole niche phrases", () => {
    expect(siteNames("Pest control companies report a busy autumn")).toContain("Mice Gone Guide");
    expect(siteNames("Prompt engineering is changing again")).toContain("Efficient GPT Prompts");
  });

  it("does not pair niche words that are far apart in a long summary", () => {
    const text =
      "Running club organisers announced a new route through the old town this spring, and the council said that after months of debate the local shoes shop would move.";
    expect(siteNames(text)).toEqual([]);
  });
});
