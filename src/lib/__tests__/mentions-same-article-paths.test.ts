// Distinct pages that share a title on one host stay apart (TRMN-9), and a
// merged article remembers every URL it was found under (TRMN-1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSameArticle } from "../intelligenceQuality";
import { deduplicateStreamItems } from "../intelligencePresentation";
import type { StreamItem } from "../db";

const TITLE = "Plantastic Haven spider plant care tips that actually work";

describe("same-title pages on one host (TRMN-9)", () => {
  it("keeps two different YouTube videos with the same title apart", () => {
    expect(isSameArticle(
      { title: TITLE, url: "https://www.youtube.com/watch?v=AAAAAAAAAAA", sourceUrl: "https://www.youtube.com", source: "www.youtube.com" },
      { title: TITLE, url: "https://www.youtube.com/watch?v=BBBBBBBBBBB", sourceUrl: "https://www.youtube.com", source: "www.youtube.com" },
    )).toBe(false);
  });

  it("keeps two Facebook group posts with the generic group title apart", () => {
    expect(isSameArticle(
      { title: "Houseplant Lovers Community | Facebook", url: "https://www.facebook.com/groups/houseplantlovers/posts/111/" },
      { title: "Houseplant Lovers Community | Facebook", url: "https://www.facebook.com/groups/houseplantlovers/posts/222/" },
    )).toBe(false);
  });

  it("still merges the AMP and tracking-parameter copies of one publisher page", () => {
    const page = { title: TITLE, url: "https://garden.test/care/spider-plants" };
    expect(isSameArticle(page, { title: TITLE, url: "https://garden.test/care/spider-plants/amp/" })).toBe(true);
    expect(isSameArticle(page, { title: TITLE, url: "https://garden.test/amp/care/spider-plants" })).toBe(true);
    expect(isSameArticle(page, { title: TITLE, url: "https://garden.test/care/spider-plants?amp=1&utm_source=x" })).toBe(true);
    expect(isSameArticle(page, { title: TITLE, url: "https://www.garden.test/care/spider-plants.amp" })).toBe(true);
  });

  it("still merges a Google News copy into the publisher page", () => {
    expect(isSameArticle(
      { title: `${TITLE} - Example Daily`, url: "https://news.google.com/rss/articles/CBMi", sourceUrl: "https://example-daily.test", source: "Example Daily", publishedAt: "2026-11-20T08:00:00.000Z" },
      { title: TITLE, url: "https://example-daily.test/garden/winter" },
    )).toBe(true);
  });

  it("keeps two stored same-title videos as two inbox rows", () => {
    const row = (id: string, url: string): StreamItem => ({
      id, kind: "mention", title: TITLE, url, source: "www.youtube.com", sourceUrl: "https://www.youtube.com", sourceId: "w1",
      publishedAt: "2026-11-20T08:00:00.000Z", dateBasis: "discovered", discoveredAt: "2026-11-20T08:00:00.000Z",
      score: 40, status: "active", matchedTerm: "plantastichaven.com",
    });
    expect(deduplicateStreamItems([
      row("a", "https://www.youtube.com/watch?v=AAAAAAAAAAA"),
      row("b", "https://www.youtube.com/watch?v=BBBBBBBBBBB"),
    ])).toHaveLength(2);
  });
});

describe("mention search keeps distinct pages and records merged copies", () => {
  const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel>${items}</channel></rss>`;
  const item = (title: string, link: string, desc: string, extra = "") =>
    `<item><title>${title}</title><link>${link}</link><description>${desc}</description>${extra}</item>`;
  let bing = "";
  let news = "";
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      new Response(String(url).includes("news.google.com") ? rss(news) : rss(bing), { status: 200 })));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("returns both of two same-title YouTube videos (TRMN-9)", async () => {
    bing = item(TITLE, "https://www.youtube.com/watch?v=AAAAAAAAAAA", "Video one about plantastichaven.com")
      + item(TITLE, "https://www.youtube.com/watch?v=BBBBBBBBBBB", "Different video citing plantastichaven.com");
    news = "";
    const { searchExternalMentions } = await import("../mentionSearch.server");
    const result = await searchExternalMentions(`q-yt-${Math.random()}`);
    expect(result.items.map((i) => i.url).sort()).toEqual([
      "https://www.youtube.com/watch?v=AAAAAAAAAAA",
      "https://www.youtube.com/watch?v=BBBBBBBBBBB",
    ]);
  });

  it("records the Google News URL on the publisher copy it was merged into (TRMN-1)", async () => {
    const headline = "GearUpToFit review: the running shoe quiz that actually works";
    const pub = new Date(Date.now() - 2 * 3_600_000).toUTCString();
    bing = item(headline, "https://www.runnersworld.com/gear/a6123/gearuptofit-review/", "We tried GearUpToFit's quiz.", `<pubDate>${pub}</pubDate>`);
    news = item(`${headline} - Runner's World`, "https://news.google.com/rss/articles/CBMiXGh0dHBz", headline,
      `<pubDate>${pub}</pubDate><source url="https://www.runnersworld.com">Runner's World</source>`);
    const { searchExternalMentions } = await import("../mentionSearch.server");
    const result = await searchExternalMentions(`q-gn-${Math.random()}`);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].url).toBe("https://www.runnersworld.com/gear/a6123/gearuptofit-review/");
    expect(result.items[0].alternateUrls).toEqual(["https://news.google.com/rss/articles/CBMiXGh0dHBz"]);
  });
});
