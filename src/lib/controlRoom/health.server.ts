/**
 * Deployment checks for the registry's own links only (no caller-supplied URL: not an open proxy).
 * One GET per URL, redirects followed, 10 s timeout, 15-minute isolate cache. A response proves the
 * URL answered at that moment; it is not uptime history.
 */
import { REGISTRY } from "./registry.data";
import type { AdapterStatus, DeploymentCheck, DeploymentHealth, RegistryRepo } from "./types";

const TTL_MS = 15 * 60_000;
const CONCURRENCY = 8;
const GATE = /(^|\.)cloudflareaccess\.com$/i;
let cache: { at: number; value: DeploymentHealth } | null = null;

export function registryUrls(registry: readonly RegistryRepo[] = REGISTRY): string[] {
  const urls = new Set<string>();
  for (const r of registry) {
    if (r.archived && !r.links.length) continue;
    for (const l of r.links) {
      try {
        const u = new URL(l.url);
        if (u.protocol === "https:") urls.add(u.toString());
      } catch {
        /* registry is static; a bad entry is skipped */
      }
    }
  }
  return [...urls].sort();
}

export async function checkUrl(
  url: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<DeploymentCheck> {
  const started = Date.now();
  try {
    const res = await fetcher(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "MissionControl-GrowthControlRoom/1.0 (+deployment check)",
        Accept: "text/html,*/*",
      },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    // Body is not needed; release it.
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    const finalUrl = res.url || url;
    let gated = false;
    try {
      const f = new URL(finalUrl);
      gated = GATE.test(f.hostname) || /^\/(login|signin|cdn-cgi\/access)/.test(f.pathname);
    } catch {
      gated = false;
    }
    if (res.status === 401 || res.status === 403) gated = true;
    return {
      url,
      status: res.status,
      finalUrl,
      gated,
      checkedAt: new Date(now).toISOString(),
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      url,
      status: null,
      finalUrl: null,
      gated: false,
      checkedAt: new Date(now).toISOString(),
      ms: null,
      error: error instanceof Error ? error.message.slice(0, 160) : "request failed",
    };
  }
}

export async function collectDeploymentHealth(
  opts: {
    force?: boolean;
    fetcher?: typeof fetch;
    registry?: readonly RegistryRepo[];
    now?: number;
  } = {},
): Promise<DeploymentHealth> {
  const now = opts.now ?? Date.now();
  if (!opts.force && !opts.fetcher && cache && now - cache.at < TTL_MS) return cache.value;
  const urls = registryUrls(opts.registry);
  const checks: Record<string, DeploymentCheck> = {};
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, urls.length) }, async () => {
      while (next < urls.length) {
        const url = urls[next++];
        checks[url] = await checkUrl(url, opts.fetcher, now);
      }
    }),
  );
  const failed = Object.values(checks).filter((c) => c.status === null).length;
  const adapter: AdapterStatus = {
    id: "deployments",
    label: "Deployment checks (registry URLs)",
    state: failed === urls.length && urls.length ? "error" : failed ? "partial" : "live",
    fetchedAt: new Date(now).toISOString(),
    errors: failed ? [`${failed} of ${urls.length} URLs did not answer`] : [],
    remediation: null,
    settings: [],
  };
  const value = { adapter, checks };
  if (!opts.fetcher) cache = { at: now, value };
  return value;
}
