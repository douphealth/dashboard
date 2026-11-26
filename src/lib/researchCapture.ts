// Keep a research result: save it to the Monitor stream and optionally capture
// it as a follow-up task. Uses the collector's own persistence and stable ids,
// so a result saved twice (or later collected from a feed) stays one story.

import { db, type StreamItem } from "./db";
import {
  captureStreamItem,
  localScore,
  persistCollectedItems,
  restoreStreamItems,
} from "./controlCenter";
import { stableBootstrapId } from "./bootstrapIdentity";
import { attributedArticle, canonicalWebUrl } from "./intelligenceQuality";
import type { CompiledTopics, NicheProfile } from "./intelligenceScore";
import type { SearchStory } from "./researchStories";

/** The id persistCollectedItems assigns to a new industry story with this URL. */
export function industryStreamItemId(url: string): Promise<string> {
  return stableBootstrapId(
    "stream-v2",
    JSON.stringify(["industry", canonicalWebUrl(attributedArticle({ url }).url), ""]),
  );
}

function evidenceTypeOf(story: SearchStory): StreamItem["evidenceType"] {
  if ((story.retrievalProviders?.length ?? 0) > 1) return "multi-news";
  return story.retrievalProvider ?? story.retrievalProviders?.[0] ?? "manual";
}

export async function saveResearchStory(
  story: SearchStory,
  options: {
    capture: boolean;
    topics?: readonly string[] | CompiledTopics;
    profiles?: readonly NicheProfile[];
  },
): Promise<{ id: string; added: boolean; task?: "created" | "exists" | "trash" }> {
  const discoveredAt = new Date().toISOString();
  const dated = Boolean(story.publishedAt && Number.isFinite(Date.parse(story.publishedAt)));
  const publishedAt = dated ? (story.publishedAt as string) : discoveredAt;
  const dateBasis = dated ? "published" : "discovered";
  // The owner chose to keep this result, so it overrides a retention tombstone.
  // Without that, a story the 2,000-story cap pruned while a feed still lists
  // it could never be saved again.
  const added = await persistCollectedItems("industry", [
    {
      title: story.title,
      url: story.url,
      source: story.source || "",
      sourceUrl: story.sourceUrl,
      summary: story.summary,
      publishedAt,
      dateBasis,
      score: localScore(
        { title: story.title, summary: story.summary, publishedAt, dateBasis },
        options.topics ?? [],
        Date.now(),
        options.profiles ?? [],
      ),
      // Retrieved by topic search: publisher-attributed, not a feed the owner chose.
      verification: "topic-search",
      confidence: "medium",
      evidenceType: evidenceTypeOf(story),
      corroborationCount: story.corroborationCount,
      relevanceScore: story.relevanceScore,
    },
  ], { revive: true });

  // The story may predate stable ids, so fall back to the canonical URL.
  const key = canonicalWebUrl(attributedArticle({ url: story.url }).url);
  const stableId = await industryStreamItemId(story.url);
  const saved =
    (await db.streamItems.get(stableId)) ??
    (await db.streamItems.where("kind").equals("industry").toArray())
      .filter((row) => canonicalWebUrl(row.url) === key)
      .sort((a, b) => Number(b.status === "active") - Number(a.status === "active"))[0];
  if (!saved) throw new Error("The result could not be saved. Please try again.");
  // Saving explicitly brings an archived copy back to the reading desk.
  if (saved.status === "archived") await restoreStreamItems([saved.id]);
  if (!options.capture) return { id: saved.id, added: added > 0 };
  return { id: saved.id, added: added > 0, task: await captureStreamItem(saved.id) };
}
