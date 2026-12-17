import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { describe, expect, it } from "vitest";
import { selectIntelligence } from "../intelligence";
import type { FeedSource, StreamItem, Website } from "../db";

const now = Date.parse("2026-11-16T09:00:00Z");
const item = (id: string, patch: Partial<StreamItem> = {}): StreamItem => ({
  id,
  kind: "industry",
  title: id,
  url: `https://news.example/${encodeURIComponent(id)}`,
  source: "News",
  publishedAt: "2026-11-16T06:00:00Z",
  dateBasis: "published",
  discoveredAt: "2026-11-16T06:30:00Z",
  score: 0,
  status: "active",
  ...patch,
});
const site = (patch: Partial<Website>): Website =>
  ({
    id: "w",
    name: "Site",
    url: "https://site.example",
    status: "active",
    category: "",
    tags: [],
    ...patch,
  }) as Website;

const websites = [
  site({
    id: "plants",
    name: "Plantastic Haven",
    url: "https://plantastichaven.com",
    niche: "Houseplants and plant care",
    category: "Plant Care",
    tags: ["wordpress", "content", "seo", "app-funnel"],
  }),
  site({
    id: "fit",
    name: "GearUpToFit",
    url: "https://gearuptofit.com",
    niche: "Fitness, running, shoes, smartwatches and supplements",
    category: "Fitness & Running",
    tags: ["wordpress", "affiliate"],
  }),
];
const feeds: FeedSource[] = [
  {
    id: "f",
    name: "Search Central",
    url: "https://developers.google.com/search/blog",
    topics: ["Google Search", "core update"],
    enabled: true,
    createdAt: "2026-01-01",
  },
];

const select = (stream: StreamItem[]) =>
  selectIntelligence({ stream, websites, feedSources: feeds, now, limit: 10 } as never);

describe("Home 'For you today' relevance (TR-2 / AW-8)", () => {
  it("does not treat 'ai' inside 'said' as relevance", () => {
    expect(select([item("Celebrity chef said the new menu is a hit")])).toEqual([]);
  });

  it("does not treat 'seo' inside 'Seoul' as relevance", () => {
    expect(select([item("Seoul weather warning issued for the weekend")])).toEqual([]);
  });

  it("explains a niche match in the site's own terms, not as 'search' inside 'research'", () => {
    const [match] = select([item("New research on houseplant fungus gnats")]);
    expect(match).toBeDefined();
    expect(match.relevance).toContain("Plantastic Haven");
    expect(match.relevance).not.toMatch(/search/i);
    expect((match as unknown as { website?: { id: string } }).website?.id).toBe("plants");
  });

  it("matches the owner's tracked feed topics on word boundaries", () => {
    const [match] = select([item("Google confirms the November core update")]);
    expect(match?.relevance).toMatch(/core update/i);
  });

  it("requires a verified identity before showing a mention", () => {
    const out = select([
      item("Unverified chatter", { kind: "mention", matchedTerm: "GearUpToFit" }),
      item("GearUpToFit reviewed the best running shoes", {
        kind: "mention",
        matchedTerm: "GearUpToFit",
        articleProof: verifiedBody("GearUpToFit"),
        verification: "exact-brand",
        confidence: "high",
      }),
    ]);
    expect(out.map((entry) => entry.title)).toEqual([
      "GearUpToFit reviewed the best running shoes",
    ]);
  });

  it("shows one card per article when the same URL was saved twice", () => {
    const out = select([
      item("New research on houseplant fungus gnats", {
        id: "a",
        url: "https://news.example/gnats",
      }),
      item("New research on houseplant fungus gnats", {
        id: "b",
        url: "https://news.example/gnats?utm_source=x",
      }),
    ]);
    expect(out).toHaveLength(1);
  });

  it("ignores archived and dismissed items", () => {
    expect(
      select([
        item("New research on houseplant fungus gnats", { status: "archived" }),
        item("Smartwatches for running compared", { read: true }),
      ]),
    ).toEqual([]);
  });
});
