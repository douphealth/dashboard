// ─── "For you today" intelligence selection ──────────────────────────────────
// Only surfaces external items that plausibly touch something the user owns.
// No RSS river on Home: three items maximum, each with a stated reason.
// Matching is token-bounded ('ai' never matches 'said', 'seo' never 'Seoul')
// and relevance is explained in the owner's own terms: a website niche, a
// tracked feed topic, or a verified brand mention.

import type { FeedSource, StreamItem, Website, Task } from "@/lib/db";
import { deduplicateStreamItems } from "./intelligencePresentation";
import { buildNicheProfiles, compileTopics, scoreStory } from "./intelligenceScore";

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

/** Search/AI-visibility phrases every portfolio site depends on; matched on word boundaries. */
const FALLBACK_TOPICS = [
  "seo",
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
  "llm",
  "wordpress",
];

/** The same identity checks the decision queue trusts for mentions. */
const VERIFIED_IDENTITY = new Set(["exact-domain", "exact-handle", "anchored-name", "exact-brand"]);

export function selectIntelligence(input: {
  stream: StreamItem[];
  websites: Website[];
  tasks?: Task[];
  feedSources?: FeedSource[];
  limit?: number;
  now?: number;
}): IntelItem[] {
  const now = input.now ?? Date.now();
  const profiles = buildNicheProfiles(input.websites);
  const topics = compileTopics([
    ...(input.feedSources ?? []).filter((source) => source.enabled).flatMap((source) => source.topics ?? []),
    ...FALLBACK_TOPICS,
  ]);
  const ranked: Array<IntelItem & { rank: number }> = [];

  for (const item of deduplicateStreamItems(input.stream)) {
    if (item.status !== "active" || item.read) continue;
    const mention = item.kind === "mention";
    if (mention && (!VERIFIED_IDENTITY.has(item.verification || "") || item.confidence === "low")) continue;
    const result = scoreStory(item, { topics, profiles, extraRelevance: mention ? 35 : 0 }, now);
    if (!result.relevance) continue;
    const site = result.sites[0];
    const relevance = mention
      ? `Verified mention of ${item.matchedTerm || "a watched identity"}`
      : site
        ? `Matches ${site.name} niche: ${site.terms.join(", ")}`
        : `Matches your tracked topic: ${result.topicHits.slice(0, 2).join(", ")}`;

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
