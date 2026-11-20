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
  dataforseo: "Google search (DataForSEO)",
  "multi-news": "Several news sources",
  manual: "Added by you",
};
