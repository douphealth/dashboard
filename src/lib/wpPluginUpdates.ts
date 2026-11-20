/**
 * Plugin and core update detection. WordPress core REST does not report
 * available updates, so installed versions are compared against the public
 * WordPress.org directory. Plugins not listed there (premium/custom) stay
 * "unknown" — never counted as up to date.
 */
import type { WpPlugin } from "@/lib/wpClient";

export type PluginUpdateState = "available" | "none" | "unknown";
export type PluginWithUpdate = WpPlugin & { latest_version?: string | null; update_state?: PluginUpdateState };

const CACHE_KEY = "mc-wporg-versions-v1";
const TTL = 12 * 3_600_000;

/** Numeric dotted comparison; "6.8" == "6.8.0". Non-numeric suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split(/[.+-]/).map((x) => parseInt(x, 10));
  const pb = String(b).split(/[.+-]/).map((x) => parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** "akismet/akismet.php" → "akismet"; single-file "hello.php" → "hello-dolly" style slugs fall back to the file name. */
export function pluginSlug(plugin: string): string {
  const first = plugin.split("/")[0] ?? plugin;
  return first.replace(/\.php$/i, "").toLowerCase();
}

export function applyLatest(plugins: WpPlugin[], latest: Record<string, string | null>): PluginWithUpdate[] {
  return plugins.map((p) => {
    const v = latest[pluginSlug(p.plugin)];
    if (!v || !p.version) return { ...p, latest_version: v ?? null, update: undefined, update_state: "unknown" };
    const newer = compareVersions(v, p.version) > 0;
    return { ...p, latest_version: v, update: newer ? "available" : "none", update_state: newer ? "available" : "none" };
  });
}

type Cache = Record<string, { v: string | null; at: number }>;
function readCache(): Cache {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
  } catch {
    return {};
  }
}

/** Latest WordPress.org versions for slugs (null = not in the directory). Batched + cached 12h per device. */
export async function latestPluginVersions(slugs: string[]): Promise<Record<string, string | null>> {
  const cache = readCache();
  const now = Date.now();
  const out: Record<string, string | null> = {};
  const need: string[] = [];
  for (const s of new Set(slugs)) {
    const hit = cache[s];
    if (hit && now - hit.at < TTL) out[s] = hit.v;
    else need.push(s);
  }
  for (let i = 0; i < need.length; i += 40) {
    const batch = need.slice(i, i + 40);
    const qs = batch.map((s) => `request%5Bslugs%5D%5B%5D=${encodeURIComponent(s)}`).join("&");
    const res = await fetch(
      `https://api.wordpress.org/plugins/info/1.2/?action=plugin_information&${qs}&request%5Bfields%5D%5Bsections%5D=0&request%5Bfields%5D%5Bdescription%5D=0`,
    );
    if (!res.ok) throw new Error(`WordPress.org ${res.status}`);
    const data = (await res.json()) as Record<string, { version?: string } | false | null>;
    for (const s of batch) {
      const row = data?.[s];
      const v = row && typeof row === "object" && typeof row.version === "string" ? row.version : null;
      out[s] = v;
      cache[s] = { v, at: now };
    }
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* cache is optional */
  }
  return out;
}

export async function withPluginUpdates(plugins: WpPlugin[]): Promise<PluginWithUpdate[]> {
  const latest = await latestPluginVersions(plugins.map((p) => pluginSlug(p.plugin)));
  return applyLatest(plugins, latest);
}

let coreCache: { v: string; at: number } | null = null;
export async function latestCoreVersion(): Promise<string | null> {
  if (coreCache && Date.now() - coreCache.at < TTL) return coreCache.v;
  try {
    const r = await fetch("https://api.wordpress.org/core/version-check/1.7/");
    const j = (await r.json()) as { offers?: { version?: string }[] };
    const v = j.offers?.[0]?.version;
    if (!v) return null;
    coreCache = { v, at: Date.now() };
    return v;
  } catch {
    return null;
  }
}
