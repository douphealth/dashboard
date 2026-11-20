/** Plain-language "needs attention" list for one WordPress site, from fetched facts only. */
export type WpAttentionInput = {
  reachable?: boolean;
  isWordPress?: boolean;
  protocol?: "https" | "http" | "unknown";
  responseMs?: number;
  hasCredentials: boolean;
  authError?: string;
  pluginUpdates?: number | null;
  inactivePlugins?: number | null;
  pendingComments?: number | null;
  pendingPosts?: number | null;
  latestPost?: string | null;
  failedHealthTests?: number | null;
  /** Installed core version vs the latest WordPress release (both must be known). */
  coreVersion?: string | null;
  latestCore?: string | null;
  noindex?: boolean;
  robotsBlocksAll?: boolean | null;
  httpsRedirect?: boolean | null;
  hasSitemap?: boolean | null;
  phpVersion?: string | null;
};
export type WpAttentionItem = { tone: "bad" | "warn" | "info"; text: string };
const DAY = 86_400_000;

function olderThan(a: string, b: string) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

export function settledValue<T>(r: PromiseSettledResult<T>): T | null {
  return r.status === "fulfilled" ? r.value : null;
}

export function wpAttention(i: WpAttentionInput, now = Date.now()): WpAttentionItem[] {
  const out: WpAttentionItem[] = [];
  if (i.reachable === false) out.push({ tone: "bad", text: "Site did not respond — check hosting or DNS." });
  if (i.protocol === "http") out.push({ tone: "bad", text: "Saved address uses http, not https." });
  if (i.reachable && i.isWordPress === false)
    out.push({ tone: "warn", text: "WordPress REST API was not found or is blocked, so remote management is limited." });
  if (i.responseMs && i.responseMs > 2500)
    out.push({ tone: "warn", text: "Slow response (" + (i.responseMs / 1000).toFixed(1) + " s) to the REST API." });
  if (!i.hasCredentials)
    out.push({ tone: "info", text: "Add a WordPress application password to see plugins, drafts and comments." });
  if (i.authError) out.push({ tone: "bad", text: "Sign-in failed: " + i.authError });
  if (i.noindex) out.push({ tone: "bad", text: "Homepage tells search engines not to index it (noindex)." });
  if (i.robotsBlocksAll) out.push({ tone: "bad", text: "robots.txt blocks all crawlers (Disallow: /)." });
  if (i.httpsRedirect === false) out.push({ tone: "warn", text: "http:// does not redirect to https://." });
  if (i.hasSitemap === false) out.push({ tone: "warn", text: "No XML sitemap found." });
  if (i.coreVersion && i.latestCore && olderThan(i.coreVersion, i.latestCore))
    out.push({ tone: "warn", text: "WordPress " + i.coreVersion + " is behind the latest " + i.latestCore + "." });
  if (i.phpVersion && olderThan(i.phpVersion, "8.1"))
    out.push({ tone: "warn", text: "PHP " + i.phpVersion + " no longer receives security fixes." });
  if (i.pluginUpdates) out.push({ tone: "warn", text: i.pluginUpdates + " plugin update(s) available." });
  if (i.failedHealthTests) out.push({ tone: "warn", text: i.failedHealthTests + " Site Health check(s) need attention." });
  if (i.pendingComments) out.push({ tone: "info", text: i.pendingComments + " comment(s) waiting for moderation." });
  if (i.pendingPosts) out.push({ tone: "info", text: i.pendingPosts + " post(s) waiting for review." });
  if (i.inactivePlugins && i.inactivePlugins >= 3)
    out.push({ tone: "info", text: i.inactivePlugins + " inactive plugins — remove unused ones to reduce risk." });
  if (i.latestPost) {
    const age = now - Date.parse(i.latestPost);
    if (Number.isFinite(age) && age > 90 * DAY)
      out.push({ tone: "warn", text: "No new post for " + Math.floor(age / DAY) + " days." });
  } else if (i.latestPost === null) out.push({ tone: "info", text: "No published posts yet." });
  return out;
}
