import { describe, expect, it } from "vitest";
import { parseFeed } from "../controlCenter.server";

const feed = (item: string) =>
  `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${item}</channel></rss>`;
const one = (item: string) =>
  parseFeed(feed(`<item>${item}<link>https://example.com/a</link></item>`))[0];

describe("feed entities are decoded (TR-7 / IN-11)", () => {
  it("decodes hex, named and astral-plane entities in titles", () => {
    expect(
      one("<title>It&#x2019;s here &mdash; Google&rsquo;s update &hellip; &#128512;</title>").title,
    ).toBe("It’s here — Google’s update … 😀");
  });

  it("decodes double-escaped entities in summaries", () => {
    expect(
      one(
        "<title>Caf&amp;eacute; guide</title><description>Caf&amp;eacute; &amp;amp; bar &amp;ndash; review</description>",
      ).summary,
    ).toBe("Café & bar – review");
  });

  it("leaves invalid numeric entities untouched instead of throwing", () => {
    expect(one("<title>Broken &#x110000; entity</title>").title).toBe("Broken &#x110000; entity");
  });

  it("uses content:encoded when a feed publishes no description", () => {
    expect(
      one(
        "<title>Full text only</title><content:encoded><![CDATA[<p>The <b>whole</b> article body.</p>]]></content:encoded>",
      ).summary,
    ).toBe("The whole article body.");
  });
});

describe("feed dates with common zone abbreviations are read (TR-8)", () => {
  it.each([
    ["Mon, 16 Nov 2026 10:00:00 CET", "2026-11-16T09:00:00.000Z"],
    ["Tue, 16 Jun 2026 10:00:00 CEST", "2026-06-16T08:00:00.000Z"],
    ["Tue, 16 Jun 2026 10:00:00 BST", "2026-06-16T09:00:00.000Z"],
    ["Mon, 16 Nov 2026 10:00:00 AEST", "2026-11-16T00:00:00.000Z"],
    ["Mon, 16 Nov 2026 10:00:00 AEDT", "2026-11-15T23:00:00.000Z"],
    ["Mon, 16 Nov 2026 10:00:00 EET", "2026-11-16T08:00:00.000Z"],
  ])("parses %s", (raw, iso) => {
    expect(one(`<title>Dated</title><pubDate>${raw}</pubDate>`).publishedAt).toBe(iso);
  });

  it("leaves the ambiguous IST abbreviation undated rather than guessing", () => {
    expect(
      one("<title>Dated</title><pubDate>Mon, 16 Nov 2026 10:00:00 IST</pubDate>").publishedAt,
    ).toBeUndefined();
  });
});
