import { describe, it, expect } from "vitest";
import { buildNicheProfiles, compileTopics } from "../intelligenceScore";
import type { StreamItemGroup } from "../intelligencePresentation";
import { compareQueries, DAY, periods, rankEvents, newDesk } from "./model";

const now = Date.parse("2026-12-17T09:00:00Z");
const dates = periods(new Date(now));
const row = (query: string, impressions: number, position: number) => ({
  keys: [query],
  impressions,
  position,
});
const queries = compareQueries(
  "x",
  "portfolio.org",
  dates.end,
  [
    row("running shoes", 70, 8),
    row("new term", 4, 30),
    row("over", 120, 30.1),
    row("under", 900, 7.99),
    row("flat", 4, 9),
    row("down", 10, 17),
  ],
  [row("running shoes", 140, 9), row("flat", 16, 11), row("down", 80, 18)],
  [
    { keys: ["running shoes", "https://elsewhere.org/"], impressions: 100 },
    { keys: ["running shoes", "https://portfolio.org/shoes"], impressions: 60 },
  ],
);
describe("First-party publication decisions", () => {
  it("uses seven final Pacific days and the preceding four full weeks across month boundaries", () => {
    expect(dates).toEqual({
      start: "2026-12-08",
      end: "2026-12-14",
      previousStart: "2026-11-10",
      previousEnd: "2026-12-07",
    });
    expect(periods(new Date("2026-12-17T04:00:00Z")).end).toBe("2026-12-13");
  });
  it("filters inclusive positions, infers no zero, picks a real matching property page, and excludes declines", () => {
    expect(queries).toHaveLength(2);
    expect(queries[0]).toMatchObject({
      query: "running shoes",
      weeklyBaseline: 35,
      growth: 1,
      page: "https://portfolio.org/shoes",
    });
    expect(queries[1]).toMatchObject({ query: "new term", weeklyBaseline: null, growth: null });
  });
  it("groups close titles and independent hosts without merging years, archives, or changing the originals", () => {
    const stories = Array.from({ length: 14 }, (_, i): StreamItemGroup => ({
      id: String(i),
      memberIds: [String(i)],
      duplicateCount: 0,
      kind: "industry",
      score: 90,
      status: i === 13 ? "archived" : "active",
      source: "Daily",
      url: `https://paper${i}.org/post`,
      dateBasis: "published",
      title: `New racing running shoes launch ahead of marathon season ${i === 12 ? "2025" : "2026"}${i === 11 ? " worldwide" : ""}`,
      discoveredAt: new Date(now - 1000).toISOString(),
      publishedAt: new Date(now - 1000).toISOString(),
    }));
    const topics = compileTopics(["running shoes"]);
    const profiles = buildNicheProfiles([
      { id: "x", name: "Runner", url: "https://portfolio.org", niche: "running shoes" },
    ]);
    const desk = newDesk(new Date(now - 10 * DAY).toISOString());
    const capped = rankEvents(stories, topics, profiles, desk, now);
    expect(capped).toHaveLength(3);
    expect(capped[0].decision).toMatchObject({ outlets: 12, newOutlets: 12, action: "Ignore" });
    expect(capped[0].score).toBeLessThan(60);
    desk.queries.x = queries;
    const ranked = rankEvents(stories, topics, profiles, desk, now);
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
    expect(ranked[0].decision).toMatchObject({
      action: "Update post",
      siteId: "x",
      page: "https://portfolio.org/shoes",
    });
    expect(stories[0].memberIds).toHaveLength(1);
    expect(rankEvents(stories, topics, profiles, desk, now + 7 * DAY)[0].decision.action).toBe(
      "Ignore",
    );
  });
});
