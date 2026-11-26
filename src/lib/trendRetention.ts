/** Trend stories older than this are no longer news (see STREAM_RETENTION.staleTrendDays). */
export const INDUSTRY_RETENTION_DAYS = 180;

/**
 * True when a feed item's publication date is older than the retention window.
 * The collector skips such items: a story pruned by retention must not come
 * back as a new active story while a slow feed still lists it.
 * Undated items cannot be old, so they are never skipped.
 */
export function beyondIndustryRetention(
  publishedAt: string | undefined,
  now = Date.now(),
  days = INDUSTRY_RETENTION_DAYS,
): boolean {
  const time = Date.parse(publishedAt || "");
  return Number.isFinite(time) && time < now - days * 86_400_000;
}
