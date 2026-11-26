import type { StreamItem } from "./db";
import { stableBootstrapId } from "./bootstrapIdentity";
import { canonicalWebUrl } from "./intelligenceQuality";

export const INDUSTRY_RETENTION_DAYS = 180;

/**
 * Archived Trends stories old enough to prune. Active stories, mentions and
 * anything captured as a task (stable or legacy capture id) are always kept.
 */
export async function industryRetentionIds(
  items: ReadonlyArray<
    Pick<StreamItem, "id" | "kind" | "url" | "status" | "publishedAt" | "discoveredAt">
  >,
  taskIds: ReadonlySet<string>,
  now = Date.now(),
  days = INDUSTRY_RETENTION_DAYS,
): Promise<string[]> {
  const cutoff = now - days * 86_400_000;
  const old = (value?: string) => {
    const time = Date.parse(value || "");
    return Number.isFinite(time) && time < cutoff;
  };
  const candidates = items.filter(
    (item) =>
      item.kind === "industry" &&
      item.status === "archived" &&
      old(item.discoveredAt) &&
      old(item.publishedAt),
  );
  const out: string[] = [];
  for (const item of candidates) {
    if (taskIds.has(`intel-capture-${item.id}`)) continue;
    const captureId = await stableBootstrapId(
      "intel-capture-v2",
      JSON.stringify(["industry", canonicalWebUrl(item.url), ""]),
    );
    if (!taskIds.has(captureId)) out.push(item.id);
  }
  return out;
}
