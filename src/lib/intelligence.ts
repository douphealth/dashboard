// ─── "For you today" intelligence selection ──────────────────────────────────
// Only surfaces external items that plausibly touch something the user owns.
// No RSS river on Home: three items maximum, each with a stated reason.
// Matching is token-bounded ('ai' never matches 'said', 'seo' never 'Seoul')
// and relevance is explained in the owner's own terms: a website niche, a
// tracked feed topic, or a verified brand mention. Mentions follow the Mentions
// page: pages on the owner's own sites and muted publishers are not shown.

import type { FeedSource, StreamItem, Website, Task, WatchTerm } from "@/lib/db";
import { deduplicateStreamItems } from "./intelligencePresentation";
import { externalMentionFilter, hasMentionProof } from "./mentionVisibility";
import {
  buildNicheProfiles,
  compileTopics,
  mentionIdentityRelevance,
  scoreStory,
} from "./intelligenceScore";

export interface IntelItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string;
  summary?: string;
  /** Why this matters to the user, in their own assets' terms. */
  relevance: string;
  matched: string[];
  /** The website this story matched, so a card can link to that site. */
  website?: { id: string; name: string };
}

/**
 * Search/AI-visibility phrases every portfolio site depends on; matched on word
 * boundaries. These are built in, not tracked by the owner, and are labelled so.
 * Acronyms are written in capitals so they count as distinctive topics.
 */
const FALLBACK_TOPICS = [
  "SEO",
  "google search",
  "core update",
  "algorithm update",
  "ai overviews",
  "ai mode",
  "ai search",
  "search console",
  "structured data",
  "schema markup",
  "core web vitals",
  "chatgpt",
  "LLM",
  "wordpress",
];

export function selectIntelligence(input: {
  stream: StreamItem[];
  websites: Website[];
  tasks?: Task[];
  feedSources?: FeedSource[];
  /** Watch rules, so publishers muted on Mentions stay hidden here too. */
  watchTerms?: WatchTerm[];
  limit?: number;
  now?: number;
}): IntelItem[] {
  const now = input.now ?? Date.now();
  const external = externalMentionFilter({ websites: input.websites, watchTerms: input.watchTerms });
  const profiles = buildNicheProfiles(input.websites);
  // Same enabled rule as the collector and the morning email: explicitly enabled only.
  const owned = (input.feedSources ?? [])
    .filter((source) => source.enabled === true)
    .flatMap((source) => source.topics ?? []);
  const tracked = new Set(compileTopics(owned).list.map((topic) => topic.tokens.join(" ")));
  // Owner topics come first, so a phrase both tracked and built in counts as tracked.
  const topics = compileTopics([...owned, ...FALLBACK_TOPICS]);
  const trackedLabels = new Set(
    topics.list.filter((topic) => tracked.has(topic.tokens.join(" "))).map((topic) => topic.label),
  );
  const ranked: Array<IntelItem & { rank: number }> = [];

  for (const item of deduplicateStreamItems(input.stream.filter(external))) {
    // Every writer sets a status. Home passes rows from the active status index,
    // so this default only matters for callers that pass whole-table reads.
    if ((item.status || "active") !== "active" || item.read) continue;
    const mention = item.kind === "mention";
    const identity = mention && hasMentionProof(item.articleProof) ? mentionIdentityRelevance(item) : 0;
    if (mention && !identity) continue;
    const result = scoreStory(item, { topics, profiles, extraRelevance: identity }, now);
    if (!result.relevance) continue;
    const site = result.sites[0];
    const trackedHits = result.topicHits.filter((label) => trackedLabels.has(label));
    const relevance = mention
      ? `Verified mention of ${item.matchedTerm || "a watched identity"}`
      : site?.byName
        ? `Mentions ${site.name}`
        : site
          ? `Matches ${site.name} niche: ${site.terms.join(", ")}`
          : trackedHits.length
            ? `Matches your tracked topic: ${trackedHits.slice(0, 2).join(", ")}`
            : `Matches search/AI-visibility topic: ${result.topicHits.slice(0, 2).join(", ")}`;

    ranked.push({
      id: item.id,
      title: item.title,
      url: item.url,
      source: item.source,
      publishedAt: item.publishedAt,
      summary: item.aiSummary || item.summary,
      relevance,
      matched: mention ? [item.matchedTerm || ""].filter(Boolean) : site ? site.terms : result.topicHits,
      website: site ? { id: site.websiteId, name: site.name } : undefined,
      rank: result.score,
    });
  }

  return ranked
    .sort((a, b) => b.rank - a.rank || b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, input.limit ?? 3)
    .map(({ rank: _rank, ...item }) => item);
}
