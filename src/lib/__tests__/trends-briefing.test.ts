import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { describe, expect, it } from "vitest";
import { buildMorningBriefing, sourceFromBackupRecords } from "../morningBriefing/model";
import { trendTopUpCandidates } from "../briefingTrendsTopUp.server";

const TZ = "Europe/Athens";
const now = new Date("2026-11-16T05:05:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

type Row = Record<string, unknown>;
const story = (id: string, patch: Row = {}): Row => ({
  id,
  kind: "industry",
  title: `Google confirms the November core update rollout ${id}`,
  url: `https://publisher.example/${id}`,
  source: "Publisher",
  publishedAt: hoursAgo(3),
  discoveredAt: hoursAgo(2),
  dateBasis: "published",
  score: 65,
  status: "active",
  ...patch,
});

function records(rows: Row[], extra: Record<string, { deleted: boolean; data: Row }> = {}) {
  const out: Record<string, { deleted: boolean; data: Row | null }> = {
    "feedSources::f1": {
      deleted: false,
      data: {
        id: "f1",
        name: "Search Central",
        url: "https://developers.google.com/search/blog",
        topics: ["core update"],
        enabled: true,
      },
    },
    "websites::w1": {
      deleted: false,
      data: {
        id: "w1",
        name: "Plantastic Haven",
        url: "https://plantastichaven.com",
        status: "active",
        niche: "Houseplants and plant care",
        category: "Plant Care",
      },
    },
    ...extra,
  };
  for (const row of rows) out[`streamItems::${row.id}`] = { deleted: false, data: row };
  return out;
}

const build = (rows: Row[], extraNews?: Row[]) =>
  buildMorningBriefing(sourceFromBackupRecords(records(rows) as never), {
    now,
    timeZone: TZ,
    extraNews,
  } as never);

describe("morning briefing 'Worth reading' (TR-1 / MN-8)", () => {
  it("never emails a story the owner archived in Trends", () => {
    const b = build([story("archived", { status: "archived" }), story("active")]);
    expect(b.news.map((n) => n.url)).toEqual(["https://publisher.example/active"]);
  });

  it("never emails a mention the owner archived in Mentions", () => {
    const b = build([
      story("mention-archived", {
        kind: "mention",
        status: "archived",
        articleProof: verifiedBody("Plantastic Haven"),
        verification: "exact-brand",
        confidence: "high",
        title: "Plantastic Haven reviewed by a gardening blog",
      }),
    ]);
    expect(b.news).toEqual([]);
  });

  it("keeps legacy rows that were backed up without a status", () => {
    const b = build([story("legacy", { status: undefined })]);
    expect(b.news.map((n) => n.url)).toEqual(["https://publisher.example/legacy"]);
  });

  it("recomputes relevance instead of trusting a stale stored score", () => {
    const b = build([
      story("noise", { title: "Celebrity chef said the new menu launches today", score: 90 }),
      story("relevant", {
        title: "Fungus gnats: how to protect houseplants this winter",
        score: 0,
      }),
    ]);
    expect(b.news.map((n) => n.url)).toEqual(["https://publisher.example/relevant"]);
  });

  it("does not present an old article as fresh just because it was discovered recently", () => {
    const b = build([story("old", { publishedAt: hoursAgo(24 * 5), discoveredAt: hoursAgo(1) })]);
    expect(b.news).toEqual([]);
  });

  it("only includes identity-verified mentions and lists new ones as a watch line", () => {
    const b = build([
      story("verified", {
        kind: "mention",
        matchedTerm: "Plantastic Haven",
        articleProof: verifiedBody("Plantastic Haven"),
        verification: "exact-brand",
        confidence: "high",
        title: "Plantastic Haven named a top plant blog",
        sourceId: "t1",
      }),
      story("unverified", {
        kind: "mention",
        matchedTerm: "Plantastic Haven",
        confidence: "low",
        title: "Plantastic something unrelated",
        sourceId: "t1",
      }),
    ]);
    expect(b.news.map((n) => n.url)).toEqual(["https://publisher.example/verified"]);
    expect(b.watch.some((w) => /1 new verified mention/.test(w.label))).toBe(true);
  });

  it("loads trend sources from the backup so topics can be scored on the server", () => {
    const source = sourceFromBackupRecords(records([]) as never);
    expect((source as unknown as { feedSources: Row[] }).feedSources).toHaveLength(1);
  });
});

describe("server-side top-up for the morning email (TR-12)", () => {
  it("adds fresh relevant stories but never one the owner archived", () => {
    const b = build(
      [story("kept-archived", { status: "archived" })],
      [
        {
          kind: "industry",
          title: "Google confirms the November core update rollout kept-archived",
          url: "https://publisher.example/kept-archived",
          source: "Publisher",
          publishedAt: hoursAgo(2),
          dateBasis: "published",
          status: "active",
        },
        {
          kind: "industry",
          title: "Google begins the November core update rollout today",
          url: "https://other.example/new",
          source: "Other",
          publishedAt: hoursAgo(2),
          dateBasis: "published",
          status: "active",
        },
      ],
    );
    expect(b.news.map((n) => n.url)).toEqual(["https://other.example/new"]);
  });

  it("reads at most six enabled sources with a saved feed URL and keeps only dated items", async () => {
    const calls: string[] = [];
    const sources = Array.from({ length: 9 }, (_, i) => ({
      id: `s${i}`,
      name: `Source ${i}`,
      url: `https://s${i}.example/`,
      feedUrl: i === 8 ? undefined : `https://s${i}.example/feed`,
      enabled: i !== 7,
      topics: [],
    }));
    const out = await trendTopUpCandidates(sources, {
      now,
      read: async (url: string, feedUrl?: string) => {
        calls.push(url);
        if (url.includes("s1.")) throw new Error("HTTP 503");
        return {
          feedUrl: feedUrl || url,
          items: [
            { title: `Dated story from ${url}`, url: `${url}a`, publishedAt: hoursAgo(1) },
            { title: `Undated story from ${url}`, url: `${url}b` },
          ],
        };
      },
    });
    expect(calls).toHaveLength(6);
    expect(calls.some((url) => url.includes("s7.") || url.includes("s8."))).toBe(false);
    expect(out.every((item) => item.dateBasis === "published" && item.publishedAt)).toBe(true);
    expect(out).toHaveLength(5);
  });
});
