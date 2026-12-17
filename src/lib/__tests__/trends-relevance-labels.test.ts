import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { describe, expect, it } from "vitest";
import { selectIntelligence } from "../intelligence";
import { scoreStory } from "../intelligenceScore";
import { nicheStarterSources } from "../trendSources";
import { buildMorningBriefing, sourceFromBackupRecords } from "../morningBriefing/model";
import { trendTopUpCandidates } from "../briefingTrendsTopUp.server";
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
const feed = (patch: Partial<FeedSource>): FeedSource => ({
  id: "f",
  name: "Feed",
  url: "https://feed.example/",
  enabled: true,
  topics: [],
  createdAt: "2026-01-01T00:00:00Z",
  ...patch,
});
const plants = {
  id: "plants",
  name: "Plantastic Haven",
  url: "https://plantastichaven.com",
  status: "active",
  niche: "Houseplants and plant care",
  category: "Plant Care",
  tags: [],
} as unknown as Website;

describe("Home 'For you' says exactly where relevance came from (TR-2 / AW-8)", () => {
  it("does not call a built-in fallback phrase 'your tracked topic'", () => {
    const [top] = selectIntelligence({
      stream: [item("WordPress 7.0 released with new editor")],
      websites: [],
      feedSources: [],
      now,
    });
    expect(top.relevance).toBe("Matches search/AI-visibility topic: wordpress");
    expect(top.relevance).not.toMatch(/your tracked topic/);
  });

  it("keeps 'your tracked topic' for a topic the owner tracks", () => {
    const [top] = selectIntelligence({
      stream: [item("Google confirms the November core update")],
      websites: [],
      feedSources: [feed({ topics: ["core update"] })],
      now,
    });
    expect(top.relevance).toBe("Matches your tracked topic: core update");
  });

  it("labels a website name match as a mention, not a niche match", () => {
    const [top] = selectIntelligence({
      stream: [item("Plantastic Haven named in a list of gardening blogs")],
      websites: [plants],
      now,
    });
    expect(top.relevance).toBe("Mentions Plantastic Haven");
    expect(top.website).toEqual({ id: "plants", name: "Plantastic Haven" });
  });

  it("treats a synced row without a status as active, as Trends and the email do", () => {
    const legacy = item("Google confirms the November core update");
    delete (legacy as Partial<StreamItem>).status;
    expect(selectIntelligence({ stream: [legacy], websites: [], now })).toHaveLength(1);
  });

  it("still labels a real niche match as a niche match", () => {
    const [top] = selectIntelligence({
      stream: [item("Houseplants: how to stop fungus gnats this winter")],
      websites: [plants],
      now,
    });
    expect(top.relevance).toMatch(/^Matches Plantastic Haven niche: /);
  });
});

describe("short single-word topics are weak on their own (TR-3)", () => {
  const topics = ["Google Search", "ranking", "indexing", "spam", "structured data"];
  it("'spam' alone does not make an unrelated headline relevant", () => {
    expect(
      scoreStory(
        { title: "Spam calls surge", publishedAt: new Date(now).toISOString() },
        { topics },
        now,
      ).relevance,
    ).toBe(0);
  });
  it("'spam' still adds to a story that matches a strong topic", () => {
    const withSpam = scoreStory(
      { title: "Google Search spam policies updated", publishedAt: new Date(now).toISOString() },
      { topics },
      now,
    );
    expect(withSpam.relevance).toBeGreaterThan(0);
    expect(withSpam.topicHits).toEqual(expect.arrayContaining(["google search", "spam"]));
  });
  it("short acronyms written in capitals stay strong", () => {
    expect(
      scoreStory(
        { title: "New SEO checklist", publishedAt: new Date(now).toISOString() },
        { topics: ["SEO"] },
        now,
      ).relevance,
    ).toBeGreaterThan(0);
  });
});

describe("niche starter pack keeps single niche words out of topics (TR-13)", () => {
  const [pack] = nicheStarterSources([
    {
      id: "fit",
      name: "GearUpToFit",
      status: "active",
      niche: "Fitness, running, shoes, smartwatches and supplements",
      category: "Fitness & Running",
    },
  ]);
  it("stores only multi-word or distinctive phrases as topics", () => {
    expect(pack.topics).not.toEqual(expect.arrayContaining(["running"]));
    expect(pack.topics).not.toEqual(expect.arrayContaining(["shoes"]));
    expect(pack.topics).not.toEqual(expect.arrayContaining(["fitness"]));
    expect(pack.topics).toEqual(expect.arrayContaining(["smartwatches", "supplements"]));
  });
  it("still searches Google News for the single words", () => {
    const q = new URL(pack.url).searchParams.get("q")!;
    expect(q).toContain("running");
    expect(q).toContain("fitness");
  });
});

describe("morning email uses the same rules as the app (TR-1 / IN-7 / AW-8)", () => {
  const send = new Date("2026-11-16T05:05:00Z");
  const hoursAgo = (h: number) => new Date(send.getTime() - h * 3_600_000).toISOString();
  type Row = Record<string, unknown>;
  const row = (id: string, patch: Row = {}): Row => ({
    id,
    kind: "industry",
    title: `Google confirms the November core update rollout ${id}`,
    url: `https://publisher.example/${id}`,
    source: "Publisher",
    publishedAt: hoursAgo(3),
    discoveredAt: hoursAgo(2),
    dateBasis: "published",
    status: "active",
    ...patch,
  });
  const build = (
    rows: Row[],
    sources: Row[] = [
      {
        id: "f1",
        name: "SC",
        url: "https://developers.google.com/search/blog",
        topics: ["core update"],
        enabled: true,
      },
    ],
  ) => {
    const records: Record<string, { deleted: boolean; data: Row }> = {
      "websites::w1": { deleted: false, data: plants as unknown as Row },
    };
    for (const source of sources)
      records[`feedSources::${source.id}`] = { deleted: false, data: source };
    for (const r of rows) records[`streamItems::${r.id}`] = { deleted: false, data: r };
    return buildMorningBriefing(sourceFromBackupRecords(records as never), {
      now: send,
      timeZone: "Europe/Athens",
    } as never);
  };

  it("does not email an undated story as fresh just because it was discovered today", () => {
    const b = build([
      row("undated", {
        title: "Plantastic Haven houseplants: core update launches",
        dateBasis: "discovered",
        publishedAt: hoursAgo(1),
        discoveredAt: hoursAgo(1),
      }),
    ]);
    expect(b.news).toEqual([]);
  });

  it("keeps verified mentions placed by discovery time", () => {
    const b = build([
      row("mention", {
        kind: "mention",
        title: "Plantastic Haven named a top plant blog",
        articleProof: verifiedBody("Plantastic Haven"),
        verification: "exact-brand",
        confidence: "high",
        dateBasis: "discovered",
        publishedAt: hoursAgo(1),
        discoveredAt: hoursAgo(1),
      }),
    ]);
    expect(b.news.map((n) => n.url)).toEqual(["https://publisher.example/mention"]);
  });

  it("ignores topics of a source that is not explicitly enabled, as the collector does", () => {
    const b = build(
      [row("gnats", { title: "Fungus gnats outbreak update released" })],
      [{ id: "f2", name: "Gnats", url: "https://gnats.example/", topics: ["fungus gnats"] }],
    );
    expect(b.news).toEqual([]);
  });

  it("tops up only from sources that are explicitly enabled", async () => {
    const calls: string[] = [];
    await trendTopUpCandidates(
      [{ id: "s", name: "S", url: "https://s.example/", feedUrl: "https://s.example/feed" }],
      {
        now: send,
        read: async (url) => {
          calls.push(url);
          return { feedUrl: url, items: [] };
        },
      },
    );
    expect(calls).toEqual([]);
  });
});
