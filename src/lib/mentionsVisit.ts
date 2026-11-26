/** Device-local "new since your last visit" marker for Mentions (never synced; no user data). */
const KEY = "mc-mentions-last-visit";

export function readLastVisit(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}
export function markVisit(at = Date.now()) {
  try {
    localStorage.setItem(KEY, String(at));
  } catch {
    /* optional */
  }
}
/** Discovered after the previous visit. First visit (no marker) shows nothing as new. */
export function isNewSince(discoveredAt: string | undefined, since: number | null): boolean {
  if (!since || !discoveredAt) return false;
  const t = Date.parse(discoveredAt);
  return Number.isFinite(t) && t > since;
}

export const EVIDENCE_LABEL: Record<string, string> = {
  "direct-feed": "Publisher feed",
  "tracked-feed": "Tracked feed",
  "google-news": "Google News",
  "bing-news": "Bing News",
  "bing-web": "Bing web search",
  dataforseo: "Google search (DataForSEO)",
  "multi-provider": "Found by several providers",
  // Older mention rows were all stamped "multi-news" whatever their provider.
  "multi-news": "Search result (legacy label)",
  manual: "Added by you",
};

/** Label for a stored evidence type; rows without one never get a guessed provider. */
export function evidenceLabel(type: string | undefined): string {
  if (!type || type === "unknown") return "Search result (provider not recorded)";
  return EVIDENCE_LABEL[type] ?? type;
}

type DatedRow = { dateBasis?: string; publishedAt: string; discoveredAt: string };
export const hasPublishedDate = (item: DatedRow) => item.dateBasis === "published";

/**
 * "Newest first": rows with a real publication date first (newest published),
 * then undated discoveries by when they were found. A page found today with no
 * date is not newer coverage than yesterday's dated article.
 */
export function compareMentionsNewest(a: DatedRow, b: DatedRow): number {
  const dated = Number(hasPublishedDate(b)) - Number(hasPublishedDate(a));
  if (dated) return dated;
  return hasPublishedDate(a)
    ? b.publishedAt.localeCompare(a.publishedAt)
    : b.discoveredAt.localeCompare(a.discoveredAt);
}
