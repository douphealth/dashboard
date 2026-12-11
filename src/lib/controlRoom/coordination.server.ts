/**
 * Coordination adapter: reads each engine's public portfolio-coord/1 file and aeo's overlap report
 * from raw.githubusercontent.com (main branch). Public repositories only; no token. 404 means the
 * engine publishes nothing for the domain, which the verdict treats as uncoordinated.
 */
import {
  COORD_PUBLISHERS,
  judgeDomain,
  parseCoordFile,
  type PublisherResult,
} from "./coordination";
import type { AdapterStatus, CoordinationState } from "./types";
import { SEED_DOMAINS } from "./sites";

export const COORD_DOMAINS = SEED_DOMAINS;
export const CONFLICT_WINDOW_DAYS = 3;
const RAW = "https://raw.githubusercontent.com/";
const TTL_MS = 15 * 60_000;
const CONCURRENCY = 8;
let cache: { at: number; value: CoordinationState } | null = null;

async function fetchJson(
  url: string,
  fetcher: typeof fetch,
): Promise<{ status: number | null; body: unknown }> {
  try {
    const res = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return { status: res.status, body: null };
    return { status: res.status, body: await res.json() };
  } catch {
    return { status: null, body: null };
  }
}

export async function collectCoordination(
  opts: { force?: boolean; fetcher?: typeof fetch; now?: number; domains?: readonly string[] } = {},
): Promise<CoordinationState> {
  const now = opts.now ?? Date.now();
  if (!opts.force && !opts.fetcher && cache && now - cache.at < TTL_MS) return cache.value;
  const fetcher = opts.fetcher ?? fetch;
  const domains = opts.domains ?? COORD_DOMAINS;
  const jobs: { domain: string; repo: string | null; url: string }[] = [];
  for (const domain of domains) {
    for (const repo of COORD_PUBLISHERS)
      jobs.push({ domain, repo, url: `${RAW}${repo}/main/data/coord/${domain}.json` });
    jobs.push({
      domain,
      repo: null,
      url: `${RAW}douphealth/aeo-optimization/main/data/coord/report/${domain}.json`,
    });
  }
  const results = new Map<string, { status: number | null; body: unknown }>();
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        results.set(job.url, await fetchJson(job.url, fetcher));
      }
    }),
  );
  let unreachable = 0;
  const state: CoordinationState = {
    adapter: {
      id: "coordination",
      label: "Engine coordination (portfolio-coord/1 on GitHub)",
      state: "live",
      fetchedAt: new Date(now).toISOString(),
      errors: [],
      remediation: null,
      settings: [],
    } satisfies AdapterStatus,
    windowDays: CONFLICT_WINDOW_DAYS,
    domains: domains.map((domain) => {
      const publishers: PublisherResult[] = COORD_PUBLISHERS.map((repo) => {
        const r = results.get(`${RAW}${repo}/main/data/coord/${domain}.json`)!;
        if (r.status === null) {
          unreachable++;
          return { repo, state: "unreachable", file: null };
        }
        if (r.status === 404) return { repo, state: "none", file: null };
        if (r.status !== 200) {
          unreachable++;
          return { repo, state: "unreachable", file: null };
        }
        const file = parseCoordFile(r.body, repo, domain);
        return file ? { repo, state: "published", file } : { repo, state: "invalid", file: null };
      });
      const report = results.get(
        `${RAW}douphealth/aeo-optimization/main/data/coord/report/${domain}.json`,
      );
      return judgeDomain(
        domain,
        publishers,
        report?.status === 200 ? report.body : null,
        CONFLICT_WINDOW_DAYS,
      );
    }),
  };
  if (unreachable) {
    state.adapter.state = "partial";
    state.adapter.errors.push(
      `${unreachable} claim files could not be read (network or GitHub error).`,
    );
  }
  if (!opts.fetcher) cache = { at: now, value: state };
  return state;
}
