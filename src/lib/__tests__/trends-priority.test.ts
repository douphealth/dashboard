import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {}, genId: () => "x" }));
vi.mock("@/lib/cloudSync", () => ({ markCloudRecordDirty: vi.fn(), queueCloudPush: vi.fn() }));
vi.mock("@/lib/controlCenter.functions", () => ({
  collectAudience: vi.fn(),
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  rankStories: vi.fn(),
}));

import { localScore } from "../controlCenter";
import {
  buildNicheProfiles,
  compileTopics,
  effectiveStoryTime,
  scoreStory,
} from "../intelligenceScore";
import { planStarterTopicUpgrade } from "../starterFeedSources";

const now = Date.parse("2026-11-16T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const STARTER_TOPICS = [
  "Google Search",
  "ranking",
  "indexing",
  "spam",
  "structured data",
  "GitHub",
  "Actions",
  "security",
  "Copilot",
  "Cloudflare",
  "Workers",
  "Pages",
  "security",
];
const profiles = buildNicheProfiles([
  {
    id: "plants",
    name: "Plantastic Haven",
    url: "https://plantastichaven.com",
    status: "active",
    niche: "Houseplants and plant care",
    category: "Plant Care",
  },
]);

describe("review priority is relevance-first (TR-3)", () => {
  it("never marks a fresh but irrelevant story as high priority", () => {
    expect(
      localScore(
        { title: "Celebrity couple announces wedding date", publishedAt: ago(2) },
        STARTER_TOPICS,
        now,
      ),
    ).toBeLessThan(60);
  });

  it("ranks a relevant week-old story above a fresh irrelevant one", () => {
    const relevant = localScore(
      { title: "Google Search ranking and indexing changes explained", publishedAt: ago(24 * 7) },
      STARTER_TOPICS,
      now,
    );
    const fresh = localScore(
      { title: "Celebrity couple announces wedding date", publishedAt: ago(2) },
      STARTER_TOPICS,
      now,
    );
    expect(relevant).toBeGreaterThan(fresh);
  });

  it("does not let generic seed words such as 'Pages' boost unrelated headlines", () => {
    const pages = localScore(
      { title: "Free coloring pages for kids", publishedAt: ago(24) },
      STARTER_TOPICS,
      now,
    );
    const plain = localScore(
      { title: "Free coloring sheets for kids", publishedAt: ago(24) },
      STARTER_TOPICS,
      now,
    );
    expect(pages).toBe(plain);
  });

  it("gives a fresh story squarely in a website's niche the high badge", () => {
    expect(
      localScore(
        { title: "How to save overwatered houseplants", publishedAt: ago(3) },
        [],
        now,
        profiles,
      ),
    ).toBeGreaterThanOrEqual(60);
  });

  it("explains which site and terms drove the score", () => {
    const result = scoreStory(
      { title: "How to save overwatered houseplants", publishedAt: ago(3) },
      { profiles },
      now,
    );
    expect(result.sites[0]?.websiteId).toBe("plants");
    expect(result.relevance).toBeGreaterThan(0);
  });
});

describe("scoring stays cheap and consistent (TR-10)", () => {
  it("gives the same score for precompiled and raw topics", () => {
    const item = {
      title: "Cloudflare Workers adds a new structured data tool",
      publishedAt: ago(10),
    };
    expect(localScore(item, compileTopics(STARTER_TOPICS) as never, now)).toBe(
      localScore(item, STARTER_TOPICS, now),
    );
  });
});

describe("undated discoveries are placed by discovery time (TR-8)", () => {
  it("uses the discovery timestamp when no publication date is known", () => {
    expect(
      effectiveStoryTime({
        publishedAt: "2026-11-01T00:00:00Z",
        discoveredAt: "2026-11-15T00:00:00Z",
        dateBasis: "discovered",
      }),
    ).toBe(Date.parse("2026-11-15T00:00:00Z"));
    expect(
      effectiveStoryTime({
        publishedAt: "2026-11-01T00:00:00Z",
        discoveredAt: "2026-11-15T00:00:00Z",
        dateBasis: "published",
      }),
    ).toBe(Date.parse("2026-11-01T00:00:00Z"));
  });
});

describe("starter source topics are upgraded in place (TR-3)", () => {
  it("rewrites every member row of an untouched starter source, but never a user-edited one", () => {
    const rows = [
      {
        id: "a",
        url: "https://blog.cloudflare.com/",
        topics: ["Cloudflare", "Workers", "Pages", "security"],
      },
      {
        id: "b",
        url: "https://blog.cloudflare.com",
        topics: ["Cloudflare", "Workers", "Pages", "security"],
      },
      { id: "c", url: "https://blog.cloudflare.com/", topics: ["Cloudflare", "my own topic"] },
      {
        id: "d",
        url: "https://github.blog/changelog/",
        topics: ["GitHub", "Actions", "security", "Copilot"],
      },
    ];
    const plan = planStarterTopicUpgrade(rows);
    expect(plan.map((p) => p.id).sort()).toEqual(["a", "b", "d"]);
    const cloudflare = plan.find((p) => p.id === "a")!.topics;
    expect(cloudflare).toContain("Cloudflare Workers");
    expect(cloudflare).not.toContain("Pages");
    expect(plan.find((p) => p.id === "a")!.topics).toEqual(plan.find((p) => p.id === "b")!.topics);
    expect(plan.find((p) => p.id === "d")!.topics).toContain("GitHub Actions");
  });
});
