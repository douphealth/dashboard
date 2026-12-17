import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { describe, expect, it } from "vitest";
import { selectIntelligence } from "../intelligence";
import { buildMorningBriefing, sourceFromBackupRecords } from "../morningBriefing/model";
import { externalMentionFilter, isExternalMention } from "../mentionVisibility";
import type { StreamItem, WatchTerm, Website } from "../db";

// E2E-2 / TRMN-7: a mention hidden on Mentions (a publisher the owner muted for
// the rule, or a page on one of the owner's own sites) must not be promoted on
// Home, in Findings or in the morning email either.

const NOW = Date.parse("2026-11-26T07:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

const websites = [
  {
    id: "plants",
    name: "Plantastic Haven",
    url: "https://plantastichaven.com",
    status: "active",
    niche: "Houseplants and plant care",
    category: "Plant Care",
    tags: [],
  },
  {
    id: "grow",
    name: "GearUpToGrow",
    url: "https://www.gearuptogrow.com/",
    status: "active",
    niche: "Growth, productivity and business systems",
    category: "Growth",
    tags: [],
  },
] as unknown as Website[];

const watch: WatchTerm = {
  id: "w-plants",
  term: "plantastichaven.com",
  type: "domain",
  enabled: true,
  createdAt: hoursAgo(24 * 90),
  mutedHosts: ["gardenreview.example.org"],
};

const mention = (id: string, patch: Partial<StreamItem>): StreamItem => ({
  id,
  kind: "mention",
  title: id,
  url: `https://news.example/${id}`,
  source: "Example",
  sourceId: watch.id,
  matchedTerm: "plantastichaven.com",
  articleProof: verifiedBody("plantastichaven.com"),
  verification: "exact-domain",
  confidence: "high",
  publishedAt: hoursAgo(5),
  dateBasis: "published",
  discoveredAt: hoursAgo(4),
  score: 70,
  status: "active",
  ...patch,
});

const muted = mention("muted", {
  title: "Our favourite plant care sites include plantastichaven.com",
  url: "https://gardenreview.example.org/favourites",
  sourceUrl: "https://gardenreview.example.org/",
  source: "Garden Review",
});
const mutedGoogleNewsCopy = mention("muted-gn", {
  title: "Our favourite plant care sites include plantastichaven.com - Garden Review",
  url: "https://news.google.com/rss/articles/CBMiMUTED",
  sourceUrl: "https://gardenreview.example.org",
  source: "Garden Review",
});
const sisterSite = mention("sister", {
  title: "Sister site page about plantastichaven.com houseplants",
  url: "https://gearuptogrow.com/plants",
  sourceUrl: "https://gearuptogrow.com/",
  source: "GearUpToGrow",
});
const external = mention("external", {
  title: "Ten houseplant blogs worth following, including plantastichaven.com",
  url: "https://houseplantjournal.example/best-blogs",
  sourceUrl: "https://houseplantjournal.example/",
  source: "Houseplant Journal",
});
const stream = [muted, mutedGoogleNewsCopy, sisterSite, external];

describe("one external-mention rule for every surface", () => {
  it("treats muted publishers and portfolio pages as not external, like the Mentions page", () => {
    const visible = externalMentionFilter({ websites, watchTerms: [watch] });
    expect(stream.filter(visible).map((row) => row.id)).toEqual(["external"]);
    expect(isExternalMention(sisterSite, undefined, ["gearuptogrow.com"])).toBe(false);
    expect(isExternalMention(external, watch, ["gearuptogrow.com"])).toBe(true);
    // Trend stories are not mentions and are never filtered by this rule.
    expect(visible({ ...sisterSite, kind: "industry" })).toBe(true);
  });

  it("Home 'For you today' leaves out muted and own-site mentions", () => {
    const items = selectIntelligence({
      stream,
      websites,
      watchTerms: [watch],
      now: NOW,
      limit: 10,
    });
    expect(items.map((item) => item.id)).toEqual(["external"]);
    expect(items[0].relevance).toBe("Verified mention of plantastichaven.com");
  });

  it("Home still leaves out own-site rows when no watch rule is loaded", () => {
    const items = selectIntelligence({ stream: [sisterSite, external], websites, now: NOW });
    expect(items.map((item) => item.id)).toEqual(["external"]);
  });

  it("the morning email neither counts nor lists muted and own-site mentions", () => {
    const records: Record<string, { data: Record<string, unknown>; deleted: boolean }> = {};
    for (const site of websites) records[`websites::${site.id}`] = { data: { ...site }, deleted: false };
    records[`watchTerms::${watch.id}`] = { data: { ...watch }, deleted: false };
    for (const row of stream) records[`streamItems::${row.id}`] = { data: { ...row }, deleted: false };
    const briefing = buildMorningBriefing(sourceFromBackupRecords(records), {
      now: new Date(NOW),
      timeZone: "Europe/Athens",
    });
    const mentionLine = briefing.watch.find((line) => /verified mention/.test(line.label));
    expect(mentionLine?.label).toBe("1 new verified mention");
    expect(briefing.news.map((story) => story.url)).toEqual([external.url]);
  });
});
