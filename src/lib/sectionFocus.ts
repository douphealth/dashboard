/**
 * One-shot hand-off of a website focus to the SEO page, e.g. from a Home card.
 * In-memory for this tab only; it never touches saved data. The page reads it
 * once when it mounts and clears it, so a later visit opens unfiltered.
 */
let pendingSeoWebsite: string | null = null;

export function focusSeoWebsite(websiteId: string): void {
  pendingSeoWebsite = websiteId || null;
}

export function peekSeoWebsiteFocus(): string | null {
  return pendingSeoWebsite;
}

export function clearSeoWebsiteFocus(): void {
  pendingSeoWebsite = null;
}
