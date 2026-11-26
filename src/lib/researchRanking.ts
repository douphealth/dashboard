import type { NewsCoverageItem } from "./newsProviders.server";
import {
  independentPublisherCorroboration,
  isRecentIso,
  queryRelevance,
} from "./intelligenceQuality";

/** Provider results are already ranked for the query, so a lower lexical bar applies. */
export const PROVIDER_RELEVANCE_THRESHOLD = 25;
export const RESEARCH_RESULT_LIMIT = 90;

export type RankedCoverage = NewsCoverageItem & {
  corroborationCount: number;
  publisherHosts: string[];
  relevanceScore: number;
};

/**
 * Score every recent result first, then rank, then truncate. Truncating in
 * provider order would drop later providers (Bing) whenever an earlier one
 * filled the limit, whatever their relevance.
 */
export function rankResearchCoverage(
  query: string,
  coverage: readonly NewsCoverageItem[],
  days: number,
  now = Date.now(),
  hostOf: (url: string) => string = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  },
): RankedCoverage[] {
  const recent = coverage
    .filter((item) => isRecentIso(item.publishedAt, days, now))
    .map((item) => ({
      ...item,
      source: item.source || hostOf(item.sourceUrl || "") || "News coverage",
      sourceUrl: item.sourceUrl,
    }));
  return recent
    .map((item) => {
      const corroboration = independentPublisherCorroboration(item, recent);
      return {
        ...item,
        // Search-engine duplication is not independent reporting or fact verification.
        corroborationCount: Math.max(0, corroboration.independentPublishers - 1),
        publisherHosts: corroboration.publisherHosts,
        relevanceScore: queryRelevance(query, item.title, item.summary),
      };
    })
    .filter((item) => item.relevanceScore >= PROVIDER_RELEVANCE_THRESHOLD)
    .sort(
      (a, b) =>
        b.relevanceScore - a.relevanceScore ||
        b.corroborationCount - a.corroborationCount ||
        new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime(),
    )
    .slice(0, RESEARCH_RESULT_LIMIT);
}
