// Trend sources derived from the owner's own data. The only URLs generated
// here are Google News RSS searches built by googleNewsUrl from the owner's
// niche text or research query; nothing else is invented.

import type { FeedSource, StreamItem } from "./db";
import { googleNewsUrl } from "./googleNews";
import { normalizeIntelText, relevanceTokens } from "./intelligenceQuality";

const AGGREGATOR_HOSTS = new Set(["news.google.com", "bing.com"]);

function hostOf(value?: string): string {
  if (!value) return "";
  try {
    return new URL(value).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/** A search aggregator is not direct publisher evidence, even when the owner tracks it. */
export function feedSourceEvidence(source: { url: string; feedUrl?: string }): {
  evidenceType: NonNullable<StreamItem["evidenceType"]>;
  verification: NonNullable<StreamItem["verification"]>;
  confidence: NonNullable<StreamItem["confidence"]>;
} {
  const aggregator = [source.url, source.feedUrl].some((value) =>
    AGGREGATOR_HOSTS.has(hostOf(value)),
  );
  return aggregator
    ? { evidenceType: "tracked-feed", verification: "topic-search", confidence: "medium" }
    : { evidenceType: "direct-feed", verification: "feed", confidence: "high" };
}

const GENERIC_NICHE_WORDS = new Set([
  "content",
  "tools",
  "tool",
  "systems",
  "system",
  "business",
  "personalized",
  "optimization",
  "growth",
  "productivity",
  "home",
  "care",
  "health",
  "ownership",
  "general",
  "marketing",
]);

function nichePhrases(site: { niche?: string; category?: string }): string[] {
  const seen = new Set<string>();
  const multi: string[] = [];
  const single: string[] = [];
  for (const raw of [site.niche, site.category]) {
    if (typeof raw !== "string") continue;
    for (const part of raw.split(/,|;|\/|&|\band\b/i)) {
      const phrase = normalizeIntelText(part)
        .replace(/[^\p{L}\p{N}\s'-]/gu, "")
        .trim();
      const key = relevanceTokens(phrase).join(" ");
      if (!phrase || !key || seen.has(key)) continue;
      seen.add(key);
      const words = phrase.split(/\s+/);
      if (words.length >= 2) multi.push(phrase);
      else if (!GENERIC_NICHE_WORDS.has(phrase) && phrase.length >= 4) single.push(phrase);
    }
  }
  return [...multi, ...single];
}

/**
 * Only multi-word or distinctive (8+ character) phrases become feed topics,
 * the same rule buildNicheProfiles uses. Single niche words ("running",
 * "shoes") match unrelated headlines, so they stay in the search query only.
 */
function topicPhrase(phrase: string): boolean {
  const stems = relevanceTokens(phrase);
  return stems.length >= 2 || (stems.length === 1 && stems[0].length >= 8);
}

/** One Google News search per active website with a niche (offered, never silently seeded). */
export function nicheStarterSources(
  websites: ReadonlyArray<{
    id: string;
    name: string;
    status?: string;
    niche?: string;
    category?: string;
  }>,
  createdAt = new Date().toISOString(),
): Array<Omit<FeedSource, "id">> {
  const out: Array<Omit<FeedSource, "id">> = [];
  for (const site of websites) {
    if (!site?.name || site.status === "archived" || !site.niche?.trim()) continue;
    const phrases = nichePhrases(site);
    if (!phrases.length) continue;
    const terms = phrases
      .slice(0, 4)
      .map((phrase) => (phrase.includes(" ") ? `"${phrase}"` : phrase));
    out.push({
      name: `${site.name} · Google News`,
      url: googleNewsUrl(`${terms.join(" OR ")} when:7d`),
      topics: phrases.filter(topicPhrase).slice(0, 20),
      enabled: true,
      createdAt,
    });
  }
  return out;
}

/** SEO trade press offered with the niche pack; its feed is found by discovery from the homepage. */
export function tradePressSources(
  createdAt = new Date().toISOString(),
): Array<Omit<FeedSource, "id">> {
  return [
    {
      name: "Search Engine Roundtable",
      url: "https://www.seroundtable.com/",
      topics: ["Google Search", "core update", "AI Overviews", "Search Console"],
      enabled: true,
      createdAt,
    },
  ];
}

/** The feed service accepts at most this many topics per source, each this long. */
export const FEED_TOPIC_LIMIT = 20;
export const FEED_TOPIC_MAX_LENGTH = 120;

/**
 * Topics in the shape the feed service accepts: trimmed, without blanks or
 * repeats, at most 20, each cut to 120 characters at a word boundary. One
 * over-long topic would otherwise make the refresh of its whole batch fail.
 */
export function feedTopics(topics: readonly unknown[] = []): string[] {
  const out: string[] = [];
  for (const raw of topics) {
    if (typeof raw !== "string") continue;
    let topic = raw.trim().replace(/\s+/g, " ");
    if (topic.length > FEED_TOPIC_MAX_LENGTH) {
      const cut = topic.slice(0, FEED_TOPIC_MAX_LENGTH + 1);
      const space = cut.lastIndexOf(" ");
      topic = (space > 0 ? cut.slice(0, space) : cut.slice(0, FEED_TOPIC_MAX_LENGTH)).trim();
    }
    if (!topic || out.includes(topic)) continue;
    out.push(topic);
    if (out.length === FEED_TOPIC_LIMIT) break;
  }
  return out;
}

/** "Track this topic": the researched query as a 7-day Google News search source. */
export function trackTopicSource(
  query: string,
  createdAt = new Date().toISOString(),
): Omit<FeedSource, "id"> {
  const clean = query.trim().replace(/\s+/g, " ");
  return {
    name: `Topic · ${clean}`.slice(0, 120),
    // The search uses the whole query; the URL is also the source's identity.
    url: googleNewsUrl(`${clean} when:7d`),
    topics: feedTopics([clean]),
    enabled: true,
    createdAt,
  };
}
