import { domainStem } from "./intelligenceRunQuality";
export type IdentityVerification =
  | "exact-domain"
  | "exact-handle"
  | "anchored-name"
  | "exact-brand"
  /** A spaced brand window with no identity anchor: kept only as an unverified search hit. */
  | "search-only";

export type IdentityMatch = {
  verification: IdentityVerification;
  confidence: "high" | "medium" | "low";
  matchedAnchors: string[];
  reason: string;
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "about",
  "after",
  "before",
  "στη",
  "στην",
  "στο",
  "στον",
  "στις",
  "στους",
  "και",
  "για",
  "από",
  "των",
  "της",
  "του",
  "ένα",
  "μια",
]);

export function normalizeIntelText(value: string): string {
  return (value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function intelTokens(value: string): string[] {
  return normalizeIntelText(value).match(/[\p{L}\p{N}_]+/gu) ?? [];
}

function meaningfulTokens(value: string): string[] {
  return intelTokens(value).filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

/** English function words that carry no topic meaning in a research query. */
const RELEVANCE_STOP = new Set([
  "how", "to", "in", "of", "on", "at", "by", "is", "are", "a", "an", "what", "why", "when",
  "does", "do", "your", "my", "vs", "or", "as", "it", "its", "be", "was", "were", "will", "can",
]);

/**
 * Light English suffix folding for relevance only (shoes/shoe, growing/grow,
 * tomatoes/tomato). Identity matching and title similarity keep exact tokens.
 */
export function stemToken(token: string): string {
  let s = token;
  if (s.length > 4) {
    if (s.endsWith("ies")) s = s.slice(0, -3) + "y";
    else if (/(?:sses|shes|ches|xes)$/.test(s)) s = s.slice(0, -2);
    else if (s.endsWith("s") && !/(?:ss|us|is)$/.test(s)) s = s.slice(0, -1);
  }
  if (s.length > 5) {
    const before = s;
    if (s.endsWith("ing")) s = s.slice(0, -3);
    else if (s.endsWith("ed")) s = s.slice(0, -2);
    if (s !== before && /([b-df-hj-np-tv-z])\1$/.test(s) && !/(?:ll|ss|zz)$/.test(s)) s = s.slice(0, -1);
  }
  if (s.length > 4 && s.endsWith("e")) s = s.slice(0, -1);
  return s;
}

/** Stemmed topic tokens for relevance scoring; function words are dropped. */
export function relevanceTokens(value: string): string[] {
  return intelTokens(value)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token) && !RELEVANCE_STOP.has(token))
    .map(stemToken);
}

export function containsExactPhrase(text: string, phrase: string): boolean {
  const haystack = intelTokens(text);
  const needle = intelTokens(phrase.replace(/^@/, ""));
  if (!haystack.length || !needle.length || needle.length > haystack.length) return false;

  outer: for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return true;
  }
  return false;
}

function normalizeDomain(value: string): string {
  const clean = normalizeIntelText(value).replace(/^https?:\/\//, "").replace(/^www\./, "");
  return clean.split(/[/?#]/)[0].replace(/\.$/, "");
}

function hostOf(value?: string): string {
  if (!value) return "";
  try {
    return new URL(value).hostname.replace(/^www\./, "").toLocaleLowerCase();
  } catch {
    return "";
  }
}

function containsExactDomain(text: string, domain: string): boolean {
  const haystack = normalizeIntelText(text);
  if (!domain) return false;
  let start = 0;
  while (start < haystack.length) {
    const index = haystack.indexOf(domain, start);
    if (index < 0) return false;
    const before = index > 0 ? haystack[index - 1] : "";
    // A terminating period is prose punctuation, but the dot in domain.org.other is not.
    const tail = haystack.slice(index + domain.length);
    const after = /^\.(?:\s|$)/.test(tail) ? "" : tail[0] ?? "";
    const domainChar = /[\p{L}\p{N}_.-]/u;
    if ((!before || !domainChar.test(before)) && (!after || !domainChar.test(after))) return true;
    start = index + domain.length;
  }
  return false;
}

function containsExactHandle(text: string, rawHandle: string): boolean {
  const clean = normalizeIntelText(rawHandle).replace(/^@/, "");
  if (!clean) return false;
  const handles = normalizeIntelText(text).match(/@[\p{L}\p{N}_]+/gu) ?? [];
  return handles.some((handle) => handle.slice(1) === clean);
}

type PositionedToken = { lower: string; raw: string; start: number; end: number };

function positionedTokens(text: string): { source: string; tokens: PositionedToken[] } {
  const source = (text || "").normalize("NFKC");
  const tokens = [...source.matchAll(/[\p{L}\p{N}_]+/gu)].map((match) => ({
    lower: match[0].toLocaleLowerCase(),
    raw: match[0],
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  return { source, tokens };
}

// Short joining words that stay lowercase inside a written brand ("Gear Up to Fit").
const BRAND_CONNECTORS = new Set(["a", "an", "and", "for", "in", "of", "on", "or", "the", "to", "my", "your"]);

/**
 * How a window of adjacent words is written:
 * - "joined": one word ("PlantasticHaven") or hyphen-joined ("openclaw-skillshub"),
 *   which ordinary prose rarely produces by accident;
 * - "spaced": separate words in brand casing ("Plantastic Haven", "STOP THAT"). A
 *   Title Case headline produces the same shape for descriptive names ("Best Outdoor
 *   Misting Systems"), so a spaced window alone does not prove identity;
 * - null: ordinary lowercase prose ("stop that autoplay") or other punctuation.
 */
type BrandWindow = "joined" | "spaced";

function brandWindowKind(source: string, window: PositionedToken[]): BrandWindow | null {
  if (window.length === 1) return "joined";
  const separators = window.slice(1).map((token, index) => source.slice(window[index].end, token.start));
  if (separators.every((separator) => /^[-\u2010\u2011]$/.test(separator))) return "joined";
  if (!separators.every((separator) => /^[\s\u00a0]+$/.test(separator))) return null;
  const cased = window.every(
    (token, index) => /^[\p{Lu}\p{N}]/u.test(token.raw) || (index > 0 && BRAND_CONNECTORS.has(token.lower)),
  );
  return cased ? "spaced" : null;
}

const strongerWindow = (a: BrandWindow | null, b: BrandWindow | null): BrandWindow | null =>
  a === "joined" || b === "joined" ? "joined" : a || b;

/** The concatenated domain stem written as 1-6 adjacent words ("Gear Up To Fit" → gearuptofit). */
function compactBrandWindow(text: string, stem: string): BrandWindow | null {
  const compact = stem.toLocaleLowerCase().replace(/-/g, "");
  if (compact.length < 7) return null;
  const { source, tokens } = positionedTokens(text);
  let best: BrandWindow | null = null;
  for (let start = 0; start < tokens.length && best !== "joined"; start += 1) {
    let joined = "";
    for (let size = 1; size <= 6 && start + size <= tokens.length; size += 1) {
      joined += tokens[start + size - 1].lower;
      if (joined.length > compact.length || !compact.startsWith(joined)) break;
      if (joined === compact) best = strongerWindow(best, brandWindowKind(source, tokens.slice(start, start + size)));
    }
  }
  return best;
}

/** An alias ("Plantastic Haven") written as a brand, not as ordinary prose. */
function brandAliasWindow(text: string, alias: string): BrandWindow | null {
  const needle = intelTokens(alias);
  if (!needle.length) return null;
  const { source, tokens } = positionedTokens(text);
  let best: BrandWindow | null = null;
  outer: for (let start = 0; start + needle.length <= tokens.length && best !== "joined"; start += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (tokens[start + offset].lower !== needle[offset]) continue outer;
    }
    best = strongerWindow(best, brandWindowKind(source, tokens.slice(start, start + needle.length)));
  }
  return best;
}

/** The best-written alias match: a joined form beats a spaced one. */
function bestAliasMatch(text: string, aliases: string[]): { alias: string; window: BrandWindow } | null {
  let found: { alias: string; window: BrandWindow } | null = null;
  for (const alias of aliases) {
    const window = brandAliasWindow(text, alias);
    if (!window) continue;
    if (window === "joined") return { alias, window };
    found ??= { alias, window };
  }
  return found;
}

/** A spaced name with no identity anchor: recall only, never a verified match. */
function unverifiedSpacedName(name: string): IdentityMatch {
  return {
    verification: "search-only",
    confidence: "low",
    matchedAnchors: [],
    reason: `"${name}" appears as separate words, which ordinary headlines can also produce. No identity anchor corroborates it, so this is an unverified search hit; add an identity anchor to the rule to verify such hits.`,
  };
}

export function matchIdentity(input: {
  term: string;
  type: string;
  anchors?: string[];
  negatives?: string[];
  /** Recall-only spoken names for the identity (e.g. "Plantastic Haven"). */
  aliases?: string[];
  text: string;
  sourceUrl?: string;
}): IdentityMatch | null {
  const term = input.term.trim();
  const anchors = (input.anchors ?? []).map((value) => value.trim()).filter(Boolean);
  const negatives = (input.negatives ?? []).map((value) => value.trim()).filter(Boolean);
  const aliases = (input.aliases ?? []).map((value) => value.trim()).filter(Boolean);

  if (!term || negatives.some((negative) => containsExactPhrase(input.text, negative))) return null;

  const matchedAnchors = anchors.filter((anchor) => containsExactPhrase(input.text, anchor));

  if (input.type === "domain") {
    const domain = normalizeDomain(term);
    const sourceHost = hostOf(input.sourceUrl);
    const exactSource =
      sourceHost === domain || (domain.length > 0 && sourceHost.endsWith("." + domain));
    if (!exactSource && !containsExactDomain(input.text, domain)) {
      const stem = domainStem(domain);
      const stemWindow = stem ? compactBrandWindow(input.text, stem) : null;
      const aliasMatch = bestAliasMatch(input.text, aliases);
      const anchored = matchedAnchors.length > 0;
      // A spaced window needs an anchor; a joined one keeps its confidence.
      if (aliasMatch && (aliasMatch.window === "joined" || anchored)) {
        return {
          verification: "exact-brand",
          confidence: anchored ? "high" : "medium",
          matchedAnchors,
          reason: anchored
            ? `The brand name "${aliasMatch.alias}" and at least one configured identity anchor co-occur.`
            : `The brand name "${aliasMatch.alias}" for the watched domain appears in the coverage.`,
        };
      }
      if (!stem || !stemWindow) return aliasMatch ? unverifiedSpacedName(aliasMatch.alias) : null;
      if (stemWindow === "spaced" && !anchored) return unverifiedSpacedName(aliasMatch?.alias ?? stem);
      return {
        verification: "exact-brand",
        confidence: "medium",
        matchedAnchors,
        reason: `The brand name "${stem}" from the watched domain appears in the coverage.`,
      };
    }
    return {
      verification: "exact-domain",
      confidence: "high",
      matchedAnchors,
      reason: exactSource
        ? "The publisher/source host exactly matches the watched domain."
        : "The watched domain appears as a bounded domain identity in the coverage.",
    };
  }

  if (input.type === "handle") {
    if (!containsExactHandle(input.text, term)) return null;
    return {
      verification: "exact-handle",
      confidence: "high",
      matchedAnchors,
      reason: "The exact @handle appears in the coverage.",
    };
  }

  if (!containsExactPhrase(input.text, term)) {
    // A brand rule's own phrase is the owner's explicit choice; its aliases are
    // recall aids, so a spaced alias needs an anchor like a domain alias does.
    const aliasMatch = input.type === "brand" ? bestAliasMatch(input.text, aliases) : null;
    if (!aliasMatch) return null;
    if (aliasMatch.window === "spaced" && !matchedAnchors.length) return unverifiedSpacedName(aliasMatch.alias);
  }

  if (input.type === "name") {
    if (!matchedAnchors.length) return null;
    return {
      verification: "anchored-name",
      confidence: "high",
      matchedAnchors,
      reason: "The exact name and at least one configured identity anchor co-occur.",
    };
  }

  return {
    verification: "exact-brand",
    confidence: matchedAnchors.length ? "high" : "medium",
    matchedAnchors,
    reason: matchedAnchors.length
      ? "The exact brand phrase and at least one configured identity anchor co-occur."
      : "The exact brand phrase appears, but no identity anchor corroborates it.",
  };
}

export function queryRelevance(query: string, title: string, summary = ""): number {
  const queryTokens = [...new Set(relevanceTokens(query))];
  if (!queryTokens.length) return 0;

  const titleTokens = new Set(relevanceTokens(title));
  const bodyTokens = new Set(relevanceTokens(title + " " + summary));
  const titleHits = queryTokens.filter((token) => titleTokens.has(token)).length;
  const bodyHits = queryTokens.filter((token) => bodyTokens.has(token)).length;
  const titleCoverage = titleHits / queryTokens.length;
  const bodyCoverage = bodyHits / queryTokens.length;
  const exactTitle = containsExactPhrase(title, query);
  const exactBody = exactTitle || containsExactPhrase(title + " " + summary, query);

  let score = bodyCoverage * 55 + titleCoverage * 25;
  if (exactTitle) score += 20;
  else if (exactBody) score += 12;

  // Multi-token searches should not score highly on a single coincidental token.
  if (queryTokens.length >= 3 && bodyCoverage < 0.5) score = Math.min(score, 39);
  return Math.max(0, Math.min(100, Math.round(score)));
}

export function titleSimilarity(left: string, right: string): number {
  const a = new Set(meaningfulTokens(left).filter((token) => token.length >= 3));
  const b = new Set(meaningfulTokens(right).filter((token) => token.length >= 3));
  if (!a.size || !b.size) return 0;

  let overlap = 0;
  a.forEach((token) => {
    if (b.has(token)) overlap += 1;
  });

  const containment = overlap / Math.min(a.size, b.size);
  const jaccard = overlap / (a.size + b.size - overlap);
  return Math.max(containment * 0.7 + jaccard * 0.3, 0);
}


export function publisherHost(item: { sourceUrl?: string; url?: string }): string {
  const preferred = item.sourceUrl || (item.url ? canonicalWebUrl(item.url) : "");
  try {
    const host = new URL(preferred).hostname.replace(/^www\./, "").toLocaleLowerCase();
    // A search intermediary is not an independent publisher.
    return ["news.google.com", "bing.com"].includes(host) ? "" : host;
  } catch {
    return "";
  }
}

/** Trailing " - Publisher" / " | Publisher" that news aggregators append to headlines. */
export const PUBLISHER_SUFFIX = /\s[-|–—]\s[^-|–—]{2,60}$/;

export function stripPublisherSuffix(title: string): string {
  return (title || "").replace(PUBLISHER_SUFFIX, "").trim();
}

type ArticleRef = { title: string; url?: string; sourceUrl?: string; source?: string; publishedAt?: string };

/**
 * A trailing " - X" is a publisher label only on an aggregator copy (Google News)
 * or when X is that item's own source label. On an ordinary web page it can be
 * part of the headline ("Weekly roundup - January"), so it is kept.
 */
function hasPublisherSuffix(item: ArticleRef): boolean {
  const suffix = (item.title || "").match(PUBLISHER_SUFFIX)?.[0];
  if (!suffix) return false;
  if (isGoogleNewsUrl(item.url)) return true;
  const label = intelTokens(item.source || "").join(" ");
  return Boolean(label) && intelTokens(suffix).join(" ") === label;
}

function headlineForms(item: ArticleRef): string[][] {
  const forms = [intelTokens(item.title)];
  if (hasPublisherSuffix(item)) forms.push(intelTokens(stripPublisherSuffix(item.title)));
  return forms.filter((tokens) => tokens.join(" ").length >= 25);
}

/**
 * The part of a publisher URL that names one page on its host: path and query,
 * with AMP variants folded together (canonicalWebUrl already drops tracking
 * parameters). Empty for an aggregator or search-redirect copy (Google News,
 * Bing) and when there is no usable URL.
 */
function articlePath(url: string | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(canonicalWebUrl(url));
    if (["news.google.com", "bing.com"].includes(parsed.hostname.replace(/^www\./, ""))) return "";
    parsed.searchParams.delete("amp");
    if ((parsed.searchParams.get("outputType") || "").toLowerCase() === "amp") parsed.searchParams.delete("outputType");
    const path = parsed.pathname
      .replace(/\/amp\/?$/i, "")
      .replace(/^\/amp(?=\/)/i, "")
      .replace(/\.amp(?=\.html?$|$)/i, "")
      .replace(/\/$/, "");
    const query = parsed.searchParams.toString();
    return `${path || "/"}${query ? `?${query}` : ""}`;
  } catch {
    return "";
  }
}

/** Precomputed comparison form of an article; build once per row when comparing many. */
export type ArticleSignature = { host: string; time: number; title: string; forms: string[][]; path: string };

export function articleSignature(item: ArticleRef): ArticleSignature {
  return { host: publisherHost(item), time: Date.parse(item.publishedAt || ""), title: item.title, forms: headlineForms(item), path: articlePath(item.url) };
}

function sameHeadline(left: ArticleSignature, right: ArticleSignature): boolean {
  const truncated = (title: string) => /(?:\.\.\.|…)\s*$/.test(title.trim());
  for (const a of left.forms) {
    for (const b of right.forms) {
      if (a.join(" ") === b.join(" ")) return true;
      // Search snippets truncate long headlines with an ellipsis.
      const [short, long, shortTitle] = a.length <= b.length ? [a, b, left.title] : [b, a, right.title];
      if (!truncated(shortTitle) || short.length < 6) continue;
      const head = short.slice(0, -1);
      if (head.every((token, index) => token === long[index]) && long[short.length - 1]?.startsWith(short.at(-1) ?? "")) return true;
    }
  }
  return false;
}

export function isSameArticleSignature(left: ArticleSignature, right: ArticleSignature): boolean {
  if (!left.host || left.host !== right.host) return false;
  // Two direct publisher URLs are one article only when they name the same page:
  // sites such as YouTube or Facebook reuse one title for many distinct pages.
  // A headline match alone merges only an aggregator copy (Google News).
  if (left.path && right.path && left.path !== right.path) return false;
  if (Number.isFinite(left.time) && Number.isFinite(right.time) && Math.abs(left.time - right.time) > 36 * 3_600_000) return false;
  return sameHeadline(left, right);
}

/**
 * One article retrieved twice (e.g. an opaque Google News link and the publisher
 * URL from web search): same publisher host, the same headline once a trailing
 * " - Publisher" is removed, and no conflicting publication days. Two direct
 * publisher URLs must also name the same page (AMP variants aside).
 */
export function isSameArticle(left: ArticleRef, right: ArticleRef): boolean {
  return isSameArticleSignature(articleSignature(left), articleSignature(right));
}

export function isGoogleNewsUrl(url: string | undefined): boolean {
  try {
    return new URL(url || "").hostname.toLowerCase() === "news.google.com";
  } catch {
    return false;
  }
}

export function independentPublisherCorroboration(
  target: { title: string; sourceUrl?: string; url?: string },
  items: Array<{ title: string; sourceUrl?: string; url?: string }>,
  similarityThreshold = 0.56,
): { independentPublishers: number; publisherHosts: string[] } {
  const targetHost = publisherHost(target);
  const hosts = new Set<string>();
  if (targetHost) hosts.add(targetHost);

  for (const item of items) {
    if (item === target) continue;
    if (titleSimilarity(target.title, item.title) < similarityThreshold) continue;
    const host = publisherHost(item);
    if (host) hosts.add(host);
  }

  return {
    independentPublishers: hosts.size,
    publisherHosts: [...hosts].sort(),
  };
}

export function canonicalWebUrl(raw: string): string {
  try {
    let url = new URL(raw.trim());
    // Resolve only documented/observed outbound envelopes; never guess opaque
    // Google News article IDs or strip arbitrary application query parameters.
    for (let hop = 0; hop < 3; hop += 1) {
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      const target = host === "bing.com" && url.pathname.toLowerCase() === "/news/apiclick.aspx"
        ? url.searchParams.get("url")
        : host === "google.com" && url.pathname === "/url"
          ? url.searchParams.get("url") || url.searchParams.get("q")
          : null;
      if (!target) break;
      const next = new URL(target);
      if (!/^https?:$/.test(next.protocol) || next.username || next.password) break;
      if (next.toString() === url.toString()) break;
      url = next;
    }
    url.hash = "";
    [...url.searchParams.keys()].forEach((key) => {
      if (/^(utm_.+|fbclid|gclid|msclkid|dclid|gbraid|wbraid|mc_cid|mc_eid|ref|source)$/i.test(key)) url.searchParams.delete(key);
    });
    url.hostname = url.hostname.toLocaleLowerCase();
    if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/$/, "");
    url.searchParams.sort();
    return url.toString().replace(/\?$/, "");
  } catch {
    return raw.trim();
  }
}

/** Preserve publisher metadata; repair legacy attribution to a search redirector. */
export function attributedArticle<T extends { url: string; source?: string; sourceUrl?: string }>(item: T): T {
  const url = canonicalWebUrl(item.url);
  try {
    const target = new URL(url);
    if (!/^https?:$/.test(target.protocol) || target.username || target.password) return item;
    const host = target.hostname.replace(/^www\./, "").toLowerCase();
    const intermediary = (value: string | undefined) => {
      if (!value) return true;
      try { return ["bing.com", "news.google.com"].includes(new URL(value).hostname.replace(/^www\./, "").toLowerCase()); }
      catch { return false; }
    };
    const actualPublisher = !["bing.com", "news.google.com"].includes(host);
    const sourceUrl = actualPublisher && intermediary(item.sourceUrl) ? `${target.origin}/` : item.sourceUrl;
    const source = actualPublisher && (!item.source || /^(?:www\.)?bing\.com$|^bing news$|^google news$/i.test(item.source)) ? host : item.source;
    return { ...item, url, source, sourceUrl };
  } catch { return item; }
}

export function isRecentIso(value: string | undefined, days: number, now = Date.now()): boolean {
  if (!value) return false;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return false;
  return timestamp <= now + 5 * 60_000 && timestamp >= now - days * 86_400_000;
}

export function isTrustedAudienceReading(reading: {
  status: string;
  followers: number | null;
  method?: string;
  identityVerified?: boolean;
  provider?: string;
}): boolean {
  return (
    reading.status === "ok" &&
    typeof reading.followers === "number" &&
    Number.isSafeInteger(reading.followers) &&
    reading.followers >= 0 &&
    reading.identityVerified === true &&
    // Older Facebook readings may contain Page likes substituted for followers.
    // Preserve those records, but require a new followers-only observation to display them.
    reading.provider !== "Facebook Graph API" &&
    (reading.method === "official-api" || reading.method === "public-page")
  );
}
