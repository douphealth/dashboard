/** Fleet-wide WordPress rows: one summary per site, filters and sorting — from observed evidence only. */
import { wpAttention, type WpAttentionItem } from "@/lib/wpAttention";
import type { WpProbe } from "@/lib/wpProbe";
import type { WpPlugin } from "@/lib/wpClient";

export type FleetSiteInput = {
  id: string;
  name: string;
  url: string;
  hasCredentials: boolean;
  reachable?: boolean;
  isWordPress?: boolean;
  protocol?: "https" | "http" | "unknown";
  responseMs?: number;
  authError?: string;
  plugins?: WpPlugin[];
  failedHealthTests?: number | null;
  pendingComments?: number | null;
  pendingPosts?: number | null;
  drafts?: number | null;
  latestPost?: string | null;
  probe?: WpProbe | null;
  lastChecked?: string;
};

export type FleetRow = {
  id: string;
  name: string;
  url: string;
  state: "unchecked" | "offline" | "attention" | "ok";
  wpVersion: string | null;
  php: string | null;
  responseMs: number | null;
  pluginUpdates: number | null;
  unknownPlugins: number | null;
  pendingComments: number | null;
  drafts: number | null;
  latestPost: string | null | undefined;
  connected: boolean;
  items: WpAttentionItem[];
  bad: number;
  lastChecked: string | null;
};

export type FleetFilter = "all" | "attention" | "offline" | "updates" | "core" | "unconnected" | "seo";
export type FleetSort = "attention" | "name" | "speed" | "lastPost";

export function fleetRow(s: FleetSiteInput, latestCore: string | null): FleetRow {
  const p = s.probe ?? null;
  const reachable = s.reachable ?? (p ? p.ok : undefined);
  const pluginUpdates = s.plugins ? s.plugins.filter((x) => x.update === "available").length : null;
  const unknownPlugins = s.plugins ? s.plugins.filter((x) => x.update !== "available" && x.update !== "none").length : null;
  const items = s.lastChecked || p
    ? wpAttention({
        reachable,
        isWordPress: s.isWordPress ?? (p?.restApi ?? undefined),
        protocol: s.protocol,
        responseMs: p?.responseMs ?? s.responseMs,
        hasCredentials: s.hasCredentials,
        authError: s.authError,
        pluginUpdates,
        inactivePlugins: s.plugins ? s.plugins.filter((x) => x.status !== "active").length : null,
        pendingComments: s.pendingComments ?? null,
        pendingPosts: s.pendingPosts ?? null,
        latestPost: s.latestPost,
        failedHealthTests: s.failedHealthTests ?? null,
        coreVersion: p?.wpVersion ?? null,
        latestCore,
        noindex: p?.noindex,
        robotsBlocksAll: p?.robots?.blocksAll ?? null,
        httpsRedirect: p?.httpsRedirect ?? null,
        hasSitemap: p ? Boolean(p.sitemapUrl) : null,
        phpVersion: p?.phpVersion ?? null,
      }).filter((i) => i.tone !== "info" || !/application password/i.test(i.text))
    : [];
  const bad = items.filter((i) => i.tone === "bad").length;
  const state: FleetRow["state"] =
    reachable === undefined ? "unchecked" : reachable === false ? "offline" : items.some((i) => i.tone !== "info") ? "attention" : "ok";
  return {
    id: s.id,
    name: s.name,
    url: s.url,
    state,
    wpVersion: p?.wpVersion ?? null,
    php: p?.phpVersion ?? null,
    responseMs: p?.responseMs ?? s.responseMs ?? null,
    pluginUpdates,
    unknownPlugins,
    pendingComments: s.pendingComments ?? null,
    drafts: s.drafts ?? null,
    latestPost: s.latestPost,
    connected: s.hasCredentials,
    items,
    bad,
    lastChecked: s.lastChecked ?? p?.checkedAt ?? null,
  };
}

const coreBehind = (r: FleetRow) => r.items.some((i) => i.text.startsWith("WordPress ") && i.text.includes("behind"));
const seoIssue = (r: FleetRow) => r.items.some((i) => /noindex|robots\.txt|sitemap/i.test(i.text));

export function filterFleet(rows: FleetRow[], f: FleetFilter, q = ""): FleetRow[] {
  const needle = q.trim().toLowerCase();
  return rows.filter((r) => {
    if (needle && !`${r.name} ${r.url}`.toLowerCase().includes(needle)) return false;
    switch (f) {
      case "attention": return r.state === "attention" || r.state === "offline";
      case "offline": return r.state === "offline";
      case "updates": return (r.pluginUpdates ?? 0) > 0;
      case "core": return coreBehind(r);
      case "unconnected": return !r.connected;
      case "seo": return seoIssue(r);
      default: return true;
    }
  });
}

export function fleetCounts(rows: FleetRow[]): Record<FleetFilter, number> {
  return {
    all: rows.length,
    attention: filterFleet(rows, "attention").length,
    offline: filterFleet(rows, "offline").length,
    updates: filterFleet(rows, "updates").length,
    core: filterFleet(rows, "core").length,
    unconnected: filterFleet(rows, "unconnected").length,
    seo: filterFleet(rows, "seo").length,
  };
}

const STATE_RANK = { offline: 0, attention: 1, unchecked: 2, ok: 3 } as const;
export function sortFleet(rows: FleetRow[], by: FleetSort): FleetRow[] {
  const out = [...rows];
  out.sort((a, b) => {
    if (by === "name") return a.name.localeCompare(b.name);
    if (by === "speed") return (b.responseMs ?? -1) - (a.responseMs ?? -1);
    if (by === "lastPost") return (a.latestPost ? Date.parse(a.latestPost) : Infinity) - (b.latestPost ? Date.parse(b.latestPost) : Infinity);
    return STATE_RANK[a.state] - STATE_RANK[b.state] || b.bad - a.bad || b.items.length - a.items.length || a.name.localeCompare(b.name);
  });
  return out;
}

/** Run async work over items with at most `limit` in flight. */
export async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await work(items[i++]);
  }));
}
