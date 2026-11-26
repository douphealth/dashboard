// Pure review-priority model for Trends, Home and the morning email.
// No Dexie or browser APIs: the server (morning briefing) uses it too.
//
// Priority is relevance-first. A story only earns the "high" band (>= 60)
// when it matches one of the owner's tracked topics, a website niche, or a
// verified identity. Recency and headline signals only order relevant stories.

import { intelTokens, normalizeIntelText, relevanceTokens, stemToken } from "./intelligenceQuality";

export const HIGH_PRIORITY = 60;

/** Single-word topics that match far too many unrelated headlines on their own. */
const GENERIC_TOPICS = new Set(
  [
    "pages",
    "page",
    "actions",
    "action",
    "workers",
    "worker",
    "security",
    "update",
    "updates",
    "news",
    "blog",
    "release",
    "releases",
    "tools",
    "tips",
    "guide",
    "general",
    "announcements",
  ].map(stemToken),
);

/** Website tags that describe how a site is run, not what it is about. */
const OPERATIONAL_TAGS = new Set([
  "wordpress",
  "cloudflare",
  "seo",
  "seo-recovery",
  "affiliate",
  "apps",
  "app-funnel",
  "tool-funnel",
  "content",
  "product",
  "trust",
  "production",
  "portfolio",
  "verified-service",
  "developer-tools",
]);

/** Niche words too broad to establish relevance on their own. */
const NICHE_GENERIC = new Set(
  [
    "content",
    "tool",
    "tools",
    "system",
    "systems",
    "business",
    "personalized",
    "optimization",
    "research",
    "rules",
    "fees",
    "documents",
    "brands",
    "routes",
    "guide",
    "home",
    "care",
    "ownership",
    "health",
    "products",
    "service",
    "services",
    "living",
    "published",
    "cover",
    "conditions",
    "across",
    "keep",
    "working",
    "without",
    "against",
    "limits",
    "checker",
    "growth",
    "productivity",
    "general",
    "assisted",
    "trip",
    "allowances",
    "country",
    "travel",
    "smart",
    "devices",
    "subscription",
    // Everyday words that only mean something inside their niche phrase
    // ("pest prevention", "mouse control", "live status board").
    "control",
    "prevention",
    "next",
    "steps",
    "using",
    "live",
  ].map(stemToken),
);

type Sequence = { label: string; tokens: string[]; weak?: boolean };

export type CompiledTopics = { readonly compiled: true; readonly list: Sequence[] };

export interface NicheProfile {
  websiteId: string;
  name: string;
  namePattern: RegExp | null;
  hostTokens: string[];
  phrases: Sequence[];
  tokens: Map<string, string>;
  /** Niche words of each multi-word niche phrase, in the phrase's order. */
  orders: string[][];
}

export interface SiteMatch {
  websiteId: string;
  name: string;
  score: number;
  terms: string[];
  /** The site's own name or host appeared: a mention of the site, not a niche match. */
  byName?: boolean;
}

export interface StoryScore {
  score: number;
  /** Topic + niche + identity relevance, 0-60. Zero means nothing the owner tracks matched. */
  relevance: number;
  topicHits: string[];
  sites: SiteMatch[];
}

export interface ScorableStory {
  title: string;
  summary?: string;
  aiSummary?: string;
  publishedAt: string;
  dateBasis?: string;
}

/**
 * A short single word ("spam", "rank", "data") matches too many unrelated
 * headlines to establish relevance alone. Acronyms written in capitals
 * ("SEO", "LLM", "AI") and tokens with digits ("GA4") stay distinctive.
 */
function isWeakTopic(raw: string, tokens: readonly string[]): boolean {
  if (tokens.length !== 1 || tokens[0].length >= 5 || /\d/.test(tokens[0])) return false;
  const written = raw.trim();
  return written !== written.toUpperCase();
}

export function compileTopics(topics: readonly string[] | CompiledTopics = []): CompiledTopics {
  if (!Array.isArray(topics)) return topics as CompiledTopics;
  const seen = new Set<string>();
  const list: Sequence[] = [];
  for (const raw of topics) {
    if (typeof raw !== "string") continue;
    const tokens = relevanceTokens(raw);
    if (!tokens.length || (tokens.length === 1 && GENERIC_TOPICS.has(tokens[0]))) continue;
    const key = tokens.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ label: normalizeIntelText(raw), tokens, weak: isWeakTopic(raw, tokens) });
  }
  return { compiled: true, list };
}

function containsSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  if (!needle.length || needle.length > haystack.length) return false;
  outer: for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return true;
  }
  return false;
}

function segments(text: string): string[] {
  return text
    .split(/,|;|\/|&|\+|\band\b|\bor\b/i)
    .map((part) => part.replace(/-/g, " ").trim())
    .filter(Boolean);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type WebsiteLike = {
  id: string;
  name?: string;
  url?: string;
  status?: string;
  niche?: string;
  category?: string;
  tags?: string[];
};

/** Niche profiles from the owner's own website records (niche, category, subject tags). */
export function buildNicheProfiles(websites: readonly WebsiteLike[] = []): NicheProfile[] {
  const out: NicheProfile[] = [];
  for (const site of websites) {
    if (!site || !site.id || site.status === "archived") continue;
    const tags = (Array.isArray(site.tags) ? site.tags : []).filter(
      (tag) =>
        typeof tag === "string" &&
        !OPERATIONAL_TAGS.has(tag.toLowerCase()) &&
        !/^priority-/i.test(tag),
    );
    const phrases: Sequence[] = [];
    const seen = new Set<string>();
    const tokens = new Map<string, string>();
    const orders: string[][] = [];
    for (const segment of [site.niche, site.category, ...tags].flatMap((value) =>
      typeof value === "string" ? segments(value) : [],
    )) {
      const stems = relevanceTokens(segment);
      // The written word of each stem, for labels (function words are not stems).
      const words = intelTokens(segment).filter((word) => relevanceTokens(word).length > 0);
      const order: string[] = [];
      stems.forEach((stem, index) => {
        if (stem.length < 3 || NICHE_GENERIC.has(stem)) return;
        order.push(stem);
        if (!tokens.has(stem)) tokens.set(stem, words[index] ?? stem);
      });
      if (order.length > 1) orders.push(order);
      const distinctive =
        stems.length === 1 && stems[0].length >= 8 && !NICHE_GENERIC.has(stems[0]);
      if (stems.length < 2 && !distinctive) continue;
      const key = stems.join(" ");
      if (seen.has(key)) continue;
      seen.add(key);
      phrases.push({ label: normalizeIntelText(segment), tokens: stems });
    }
    let host = "";
    try {
      host = site.url ? new URL(site.url).hostname.replace(/^www\./, "") : "";
    } catch {
      host = "";
    }
    const name = (site.name || "").trim();
    out.push({
      websiteId: site.id,
      name: name || host,
      namePattern:
        name.length >= 4
          ? new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name)}($|[^\\p{L}\\p{N}])`, "u")
          : null,
      hostTokens: host.includes(".") ? intelTokens(host) : [],
      phrases,
      tokens,
      orders,
    });
  }
  return out;
}

/** Two niche words count only when they are this close in the story text. */
const PAIR_WINDOW = 3;

/** Words of one niche phrase must keep that phrase's order ("prompt … engineers", not "engineers … prompts"). */
function keepsPhraseOrder(profile: NicheProfile, first: string, second: string): boolean {
  const shared = profile.orders.filter((order) => order.includes(first) && order.includes(second));
  return !shared.length || shared.some((order) => order.indexOf(first) < order.indexOf(second));
}

type PreparedText = { raw: string; stems: string[]; plain: string[] };

function prepare(text: string): PreparedText {
  return { raw: text, stems: relevanceTokens(text), plain: intelTokens(text) };
}

/**
 * A site matches when its name or host appears, a multi-word (or distinctive)
 * niche phrase appears, or two distinct niche words appear close together
 * (words of one niche phrase in that phrase's order). Two niche words far
 * apart in a long summary are not a niche match.
 */
export function matchWebsites(
  text: string | PreparedText,
  profiles: readonly NicheProfile[],
): SiteMatch[] {
  if (!profiles.length) return [];
  const prepared = typeof text === "string" ? prepare(text) : text;
  const present = new Set(prepared.stems);
  const matches: SiteMatch[] = [];
  for (const profile of profiles) {
    if (
      (profile.namePattern && profile.namePattern.test(prepared.raw)) ||
      (profile.hostTokens.length && containsSequence(prepared.plain, profile.hostTokens))
    ) {
      matches.push({
        websiteId: profile.websiteId,
        name: profile.name,
        score: 45,
        terms: [profile.name],
        byName: true,
      });
      continue;
    }
    const phraseHits = profile.phrases.filter((phrase) =>
      containsSequence(prepared.stems, phrase.tokens),
    );
    let tokenHits = [...profile.tokens.entries()].filter(([stem]) => present.has(stem));
    if (!phraseHits.length) {
      const paired = new Set<string>();
      prepared.stems.forEach((first, at) => {
        if (!profile.tokens.has(first)) return;
        for (let next = at + 1; next <= at + PAIR_WINDOW && next < prepared.stems.length; next += 1) {
          const second = prepared.stems[next];
          if (second !== first && profile.tokens.has(second) && keepsPhraseOrder(profile, first, second))
            paired.add(first).add(second);
        }
      });
      tokenHits = tokenHits.filter(([stem]) => paired.has(stem));
    }
    if (!phraseHits.length && tokenHits.length < 2) continue;
    const score = phraseHits.length
      ? Math.min(45, 35 + 5 * (phraseHits.length - 1) + 2 * tokenHits.length)
      : Math.min(45, 12 * tokenHits.length);
    const terms = [
      ...new Set([
        ...phraseHits.map((phrase) => phrase.label),
        ...tokenHits.map(([, word]) => word),
      ]),
    ].slice(0, 4);
    matches.push({ websiteId: profile.websiteId, name: profile.name, score, terms });
  }
  return matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/** Identity checks the decision queue, Home and the morning email trust for mentions. */
export const VERIFIED_IDENTITY: ReadonlySet<string> = new Set([
  "exact-domain",
  "exact-handle",
  "anchored-name",
  "exact-brand",
]);

/** Relevance a verified mention earns from its identity match alone (0 when unverified or low). */
export function mentionIdentityRelevance(mention: {
  verification?: string;
  confidence?: string;
}): number {
  if (!VERIFIED_IDENTITY.has(mention.verification || "") || mention.confidence === "low") return 0;
  return mention.confidence === "high" ? 35 : 25;
}

const SIGNAL =
  /\b(launch(?:es|ed)?|acquisition|funding|outage|breach|update[sd]?|release[sd]?|ban(?:ned)?|lawsuit|price[sd]?)\b/i;

export function scoreStory(
  item: ScorableStory,
  context: {
    topics?: readonly string[] | CompiledTopics;
    profiles?: readonly NicheProfile[];
    extraRelevance?: number;
  } = {},
  now = Date.now(),
): StoryScore {
  const published = Date.parse(item.publishedAt);
  const dated =
    item.dateBasis !== "discovered" && Number.isFinite(published) && published <= now + 5 * 60_000;
  const ageDays = dated ? Math.max(0, (now - published) / 86_400_000) : Infinity;
  const recency = dated ? 20 * Math.pow(0.5, ageDays / 3) : 0;
  const text = prepare(`${item.title} ${item.summary ?? ""} ${item.aiSummary ?? ""}`);
  const topics = compileTopics(context.topics ?? []);
  // Distinct topic phrases only, so repeated configurations cannot multiply relevance.
  const hits = topics.list.filter((topic) => containsSequence(text.stems, topic.tokens));
  const strong = hits.filter((topic) => !topic.weak).length;
  const sites = matchWebsites(text, context.profiles ?? []);
  const nicheScore = sites[0]?.score ?? 0;
  const identity = Math.max(0, context.extraRelevance ?? 0);
  // Weak topics only add to relevance that something distinctive established.
  const counted = strong || nicheScore || identity ? hits : [];
  const topicHits = counted.map((topic) => topic.label);
  const topicScore = strong
    ? Math.min(30, 22 + 8 * (counted.length - 1))
    : Math.min(30, 8 * counted.length);
  const relevance = Math.min(60, topicScore + nicheScore + identity);
  const signal = SIGNAL.test(item.title) ? 10 : 0;
  let score = Math.round(10 + relevance + recency + signal);
  // Recency and headline words alone never make a story high priority.
  if (!relevance) score = Math.min(score, HIGH_PRIORITY - 1);
  return { score: Math.max(0, Math.min(100, score)), relevance, topicHits, sites };
}

/** The time a story is placed at: publication when known, otherwise discovery. */
export function effectiveStoryTime(item: {
  publishedAt?: string;
  discoveredAt?: string;
  dateBasis?: string;
}): number {
  return Date.parse(
    (item.dateBasis === "published" ? item.publishedAt : item.discoveredAt || item.publishedAt) ||
      "",
  );
}
