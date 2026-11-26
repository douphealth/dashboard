// Server-only collection helpers for the Control Center.
// Pure fetch + string parsing — no DOM, no native deps (Worker-safe).


export interface RawItem {
  title: string;
  url: string;
  summary?: string;
  publishedAt?: string;
  source?: string;
  sourceUrl?: string;
}

import { assertFeedDocument, fetchPublicFeed, publicFeedUrl } from "./publicFeedFetch.server";
export const httpGet = fetchPublicFeed;

const NAMED_ENTITIES: Record<string, string> = {
  rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d", sbquo: "\u201a", bdquo: "\u201e",
  mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", bull: "\u2022", middot: "\u00b7", laquo: "\u00ab", raquo: "\u00bb",
  trade: "\u2122", copy: "\u00a9", reg: "\u00ae", deg: "\u00b0", euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2",
  times: "\u00d7", frac12: "\u00bd", eacute: "\u00e9", egrave: "\u00e8", ecirc: "\u00ea", aacute: "\u00e1", agrave: "\u00e0",
  acirc: "\u00e2", iacute: "\u00ed", oacute: "\u00f3", uacute: "\u00fa", ntilde: "\u00f1", ccedil: "\u00e7", uuml: "\u00fc",
  ouml: "\u00f6", auml: "\u00e4", szlig: "\u00df", Eacute: "\u00c9", Uuml: "\u00dc", Ouml: "\u00d6", Auml: "\u00c4",
};

function codePoint(value: number, original: string): string {
  // fromCodePoint throws on invalid values; leave such entities as written.
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : original;
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (entity, d) => codePoint(Number(d), entity))
    .replace(/&#x([0-9a-f]+);/gi, (entity, h) => codePoint(parseInt(h, 16), entity))
    .replace(/&([a-z][a-z0-9]+);/gi, (entity, name) => NAMED_ENTITIES[name] ?? entity)
    // Last, so double-escaped input (&amp;rsquo;) resolves on the next decode pass.
    .replace(/&amp;/g, "&");
}

function stripTags(s: string): string {
  // Escaped HTML in descriptions resolves in a second decode after tag removal.
  // Any "<" left is plain text, which React renders safely.
  return decodeEntities(
    decodeEntities(s.replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim(),
  );
}

const ZONE_OFFSETS: Record<string, string> = {
  CET: "+0100", CEST: "+0200", EET: "+0200", EEST: "+0300", WET: "+0000", WEST: "+0100",
  BST: "+0100", AEST: "+1000", AEDT: "+1100", ACST: "+0930", AWST: "+0800", NZST: "+1200", NZDT: "+1300",
  // IST is deliberately absent: it means both India (+0530) and Ireland (+0100).
};

/** RFC 822 dates plus common non-standard zone abbreviations publishers emit. */
export function parseFeedDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim();
  let parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) {
    const zone = clean.match(/\s([A-Z]{3,4})$/)?.[1];
    if (zone && ZONE_OFFSETS[zone]) parsed = new Date(clean.replace(/\s[A-Z]{3,4}$/, ` ${ZONE_OFFSETS[zone]}`));
  }
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function tag(block: string, name: string): string | undefined {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decodeEntities(m[1]).trim() : undefined;
}

function safeArticleUrl(value: string | undefined, baseUrl?: string): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value, baseUrl);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) return undefined;
    return /^https?:\/\//i.test(value) ? value : parsed.toString();
  } catch { return undefined; }
}

function linkFrom(block: string, baseUrl?: string): string | undefined {
  const plain = tag(block, "link");
  if (plain && safeArticleUrl(plain.trim(), baseUrl)) return safeArticleUrl(plain.trim(), baseUrl);
  // Atom feeds commonly put their rel=self API URL before the article link.
  for (const link of block.match(/<link\b[^>]*>/gi) ?? []) {
    const relation = link.match(/\brel=["']([^"']+)["']/i)?.[1];
    if (relation && relation.toLowerCase() !== "alternate") continue;
    const href = link.match(/\bhref=["']([^"']+)["']/i)?.[1];
    const url = safeArticleUrl(href ? decodeEntities(href) : undefined, baseUrl);
    if (url) return url;
  }
  const guid = tag(block, "guid");
  if (guid && /^https?:/i.test(guid)) return safeArticleUrl(guid);
  return undefined;
}

/** Parse RSS 2.0 / Atom into items. Tolerant of malformed feeds. */
export function parseFeed(xml: string, baseUrl?: string): RawItem[] {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  const out: RawItem[] = [];
  for (const block of blocks) {
    const title = stripTags(tag(block, "title") ?? "");
    const url = linkFrom(block, baseUrl);
    if (!title || !url) continue;
    const dateRaw =
      tag(block, "pubDate") ??
      tag(block, "published") ??
      tag(block, "updated") ??
      tag(block, "dc:date");
    const desc = tag(block, "description") ?? tag(block, "summary") ?? tag(block, "content") ?? tag(block, "content:encoded");
    // Bing News names the publisher in <News:Source> rather than <source>.
    const source = stripTags(tag(block, "source") ?? tag(block, "News:Source") ?? "") || undefined;
    const sourceTag = block.match(/<source[^>]*url=["']([^"']+)["'][^>]*>/i);
    out.push({
      title,
      url,
      summary: desc ? stripTags(desc).slice(0, 400) : undefined,
      publishedAt: parseFeedDate(dateRaw),
      source,
      sourceUrl: sourceTag ? safeArticleUrl(decodeEntities(sourceTag[1]), baseUrl) : undefined,
    });
  }
  return out;
}

/** Official links verified from the publishers' own pages, 2026-11-03. */
export function knownPublisherFeed(pageUrl: string): string | null {
  const page = publicFeedUrl(pageUrl);
  const path = page.pathname.replace(/\/$/, "");
  if (page.hostname === "developers.google.com" && path === "/search/blog") return "https://feeds.feedburner.com/blogspot/amDG";
  if (page.hostname === "github.blog" && path === "/changelog") return "https://github.blog/changelog/feed/";
  // Verified 2026-11-26: serves application/rss+xml.
  if (page.hostname === "blog.cloudflare.com" && path === "") return "https://blog.cloudflare.com/rss/";
  return null;
}

/** Find the selected section's feed, including publishers using normal RSS anchors. */
export async function discoverFeed(pageUrl: string): Promise<string | null> {
  const base = publicFeedUrl(pageUrl);
  const known = knownPublisherFeed(pageUrl);
  if (known) return known;
  const candidates: string[] = [];
  let homepageError = "";
  try {
    const html = await httpGet(base.toString(), 6000, 0);
    try { assertFeedDocument(html); return base.toString(); } catch { /* Read advertised feed links below. */ }
    const links = html.match(/<link[^>]+>/gi) ?? [];
    for (const l of links) {
      if (!/rel=["']?alternate/i.test(l)) continue;
      if (!/type=["'][^"']*(rss|atom)\+xml/i.test(l)) continue;
      const href = l.match(/href=["']([^"']+)["']/i);
      if (href) candidates.push(publicFeedUrl(new URL(decodeEntities(href[1]), base).toString()).toString());
    }
    for (const anchor of html.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) ?? []) {
      if (!/\b(?:rss|atom)\b|(?:subscribe|copy)\s+(?:to\s+)?(?:our\s+)?(?:\w+\s+)?feed/i.test(stripTags(anchor))) continue;
      const href = anchor.match(/\bhref=["']([^"']+)["']/i)?.[1];
      if (!href) continue;
      try { candidates.push(publicFeedUrl(new URL(decodeEntities(href), base).toString()).toString()); } catch { /* Ignore unsupported links. */ }
    }
  } catch (error) {
    // The homepage may be blocked; common feed paths are still tried below.
    homepageError = error instanceof Error ? error.message : String(error);
  }
  const basePath = base.pathname.replace(/\/$/, "");
  candidates.sort((a, b) => {
    const scoped = (url: string) => { const u = new URL(url); return u.origin === base.origin && basePath && u.pathname.startsWith(`${basePath}/`) ? 1 : 0; };
    return scoped(b) - scoped(a);
  });
  const paths = [
    ...(basePath ? [`${basePath}/feed/`, `${basePath}/rss.xml`] : []),
    "/feed",
    "/rss",
    "/rss.xml",
    "/feed.xml",

  ];
  candidates.push(...paths.map(path => new URL(path, base).toString()));
  let answered = !homepageError;
  for (const url of [...new Set(candidates)].slice(0, 6)) {
    let body: string;
    try {
      body = await httpGet(url, 4500, 0);
    } catch (error) {
      // A 404 on a guessed path means the publisher answered: the feed is just not there.
      if (/^HTTP (?:404|410)\b/.test(error instanceof Error ? error.message : "")) answered = true;
      continue;
    }
    answered = true;
    try {
      assertFeedDocument(body);
      return url;
    } catch {
      /* try next */
    }
  }
  // Network, timeout and access failures everywhere are not a missing feed.
  if (!answered) throw new Error(`Publisher unreachable (${homepageError.slice(0, 140)}). Check the address or try again later.`);
  return null;
}

/** A cached webpage/challenge must not trap a source in a permanent failure loop. */
export async function readSourceFeed(pageUrl: string, savedFeedUrl?: string): Promise<{ feedUrl: string; items: RawItem[] }> {
  const known = knownPublisherFeed(pageUrl);
  let feedUrl = known || savedFeedUrl || await discoverFeed(pageUrl);
  if (!feedUrl) throw new Error("No readable RSS/Atom feed found. Add the publisher's exact feed URL.");
  const read = async (url: string) => { const xml = await httpGet(url); assertFeedDocument(xml); return parseFeed(xml, url); };
  try { return { feedUrl, items: await read(feedUrl) }; }
  catch (error) {
    // Known publisher links must fail honestly, never fall back to unrelated feeds.
    if (known || !savedFeedUrl) throw error;
    // Keep the saved feed's own failure when rediscovery cannot help.
    const discovered = await discoverFeed(pageUrl).catch(() => null);
    if (!discovered || discovered === savedFeedUrl) throw error;
    feedUrl = discovered;
    return { feedUrl, items: await read(feedUrl) };
  }
}

// Shared with client code (niche source pack, "Track this topic"); see googleNews.ts.
export { googleNewsUrl } from "./googleNews";

export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}
export { readAudience } from "./audienceProviders.server";
