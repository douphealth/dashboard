/**
 * Index Engine read adapter. Uses a GET-only credential (READ_TOKEN on the Index Engine Worker,
 * INDEX_ENGINE_READ_TOKEN here); never the engine token and never the owner password, both of which
 * can write. Reads only side-effect-free routes: /api/data/*, /api/state, /api/activity, /api/runner.
 * /api/engine/state is never called (it doubles as the engine heartbeat).
 */
import {
  arr,
  normalizeAlerts,
  normalizeRankedBlock,
  normalizeSite,
  normalizeSiteTable,
  obj,
  str,
} from "./indexEngine";
import type {
  AdapterStatus,
  IndexEngineEvidence,
  Json,
  Provenance,
  SiteEvidence,
  UrlTable,
} from "./types";

export const DEFAULT_INDEX_ENGINE_URL = "https://index-engine-dashboard.papalexios.workers.dev";
const SETTINGS = ["INDEX_ENGINE_URL", "INDEX_ENGINE_READ_TOKEN"];
const TTL_MS = 5 * 60_000;
const DOMAIN = /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;
let cache: { at: number; value: IndexEngineEvidence } | null = null;

type Env = Record<string, string | undefined>;

function config(env: Env): { base: string; token: string | null; error: string | null } {
  const raw = (env.INDEX_ENGINE_URL || DEFAULT_INDEX_ENGINE_URL).trim().replace(/\/+$/, "");
  let base = DEFAULT_INDEX_ENGINE_URL;
  let error: string | null = null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") throw new Error("not https");
    base = u.origin;
  } catch {
    error = "INDEX_ENGINE_URL is not an https origin";
  }
  const token = (env.INDEX_ENGINE_READ_TOKEN || "").trim();
  return { base, token: token.length >= 24 ? token : null, error };
}

function baseAdapter(fetchedAt: string): AdapterStatus {
  return {
    id: "index-engine",
    label: "Index Engine (read-only)",
    state: "live",
    fetchedAt,
    errors: [],
    remediation: null,
    settings: SETTINGS,
  };
}

const NOT_CONNECTED =
  "Deploy the Index Engine branch that adds READ_TOKEN, set the same random value (32+ characters) as the Worker secret READ_TOKEN and as INDEX_ENGINE_READ_TOKEN on this Pages project, then refresh.";

async function getJson(
  base: string,
  path: string,
  token: string,
  fetcher: typeof fetch,
): Promise<unknown> {
  const res = await fetcher(base + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 || res.status === 403)
    throw new Error(`refused (HTTP ${res.status}): read token not accepted`);
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!type.includes("json"))
    throw new Error("unexpected response (not JSON); is the URL the Index Engine dashboard?");
  return res.json();
}

export function emptyEvidence(adapter: AdapterStatus): IndexEngineEvidence {
  return {
    adapter,
    prov: null,
    generatedAt: null,
    fullRunAt: null,
    sites: [],
    ranked: { clicks: [], money: {}, noEstimate: null, method: null },
    ledger: null,
    experiment: null,
    verification: null,
    revenue: null,
    runner: null,
    activity: null,
    alerts: null,
  };
}

export async function collectIndexEngineEvidence(
  env: Env,
  opts: { force?: boolean; fetcher?: typeof fetch; now?: number } = {},
): Promise<IndexEngineEvidence> {
  const now = opts.now ?? Date.now();
  if (!opts.force && !opts.fetcher && cache && now - cache.at < TTL_MS) return cache.value;
  const fetchedAt = new Date(now).toISOString();
  const adapter = baseAdapter(fetchedAt);
  const { base, token, error } = config(env);
  if (error || !token) {
    adapter.state = "not_connected";
    adapter.errors.push(
      error ?? "INDEX_ENGINE_READ_TOKEN is not set (or shorter than 24 characters).",
    );
    adapter.remediation = NOT_CONNECTED;
    return emptyEvidence(adapter);
  }
  const fetcher = opts.fetcher ?? fetch;
  const [summary, state, activity, runner] = await Promise.allSettled([
    getJson(base, "/api/data/summary", token, fetcher),
    getJson(base, "/api/state", token, fetcher),
    getJson(base, "/api/activity?days=7", token, fetcher),
    getJson(base, "/api/runner", token, fetcher),
  ]);
  if (summary.status === "rejected") {
    adapter.state = "error";
    adapter.errors.push(
      "Summary: " +
        String(summary.reason instanceof Error ? summary.reason.message : summary.reason),
    );
    adapter.remediation = /refused/.test(adapter.errors[0])
      ? "The read token was refused: make INDEX_ENGINE_READ_TOKEN equal the Worker secret READ_TOKEN and deploy the READ_TOKEN branch."
      : "Check INDEX_ENGINE_URL and that the dashboard Worker is up.";
    return emptyEvidence(adapter);
  }
  const s = obj(summary.value);
  const generatedAt = str(s.generated_at, 40);
  if (!generatedAt) {
    adapter.state = "partial";
    adapter.errors.push("Index Engine has not uploaded a summary yet.");
  }
  for (const [name, r] of [
    ["State", state],
    ["Activity", activity],
    ["Runner", runner],
  ] as const) {
    if (r.status === "rejected") {
      adapter.state = "partial";
      adapter.errors.push(
        `${name}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`,
      );
    }
  }
  const prov: Provenance = {
    source: "Index Engine",
    endpoint: base + "/api/data/summary",
    observedAt: generatedAt,
    fetchedAt,
  };
  const results = obj(s.results);
  const value: IndexEngineEvidence = {
    adapter,
    prov,
    generatedAt,
    fullRunAt: str(s.full_run_at, 40),
    sites: arr(s.sites)
      .map(normalizeSite)
      .filter((x): x is SiteEvidence => x !== null),
    ranked: normalizeRankedBlock(s.ranked),
    ledger: (results.ledger ?? null) as Json,
    experiment: (s.experiment ?? null) as Json,
    verification: (s.verification ?? null) as Json,
    revenue: (s.revenue ?? null) as Json,
    runner: (runner.status === "fulfilled" ? runner.value : null) as Json,
    activity: (activity.status === "fulfilled" ? activity.value : null) as Json,
    alerts: state.status === "fulfilled" ? normalizeAlerts(state.value) : null,
  };
  if (!opts.fetcher) cache = { at: now, value };
  return value;
}

export async function collectIndexEngineSite(
  env: Env,
  site: string,
  opts: { fetcher?: typeof fetch; now?: number } = {},
): Promise<UrlTable> {
  const now = opts.now ?? Date.now();
  const fetchedAt = new Date(now).toISOString();
  const adapter = baseAdapter(fetchedAt);
  const domain = site.trim().toLowerCase();
  if (!DOMAIN.test(domain)) throw new Error("Invalid site");
  const { base, token, error } = config(env);
  if (error || !token) {
    adapter.state = "not_connected";
    adapter.errors.push(error ?? "INDEX_ENGINE_READ_TOKEN is not set.");
    adapter.remediation = NOT_CONNECTED;
    return { adapter, site: domain, prov: null, rows: [], truncated: false };
  }
  try {
    const table = obj(
      await getJson(
        base,
        "/api/data/site/" + encodeURIComponent(domain),
        token,
        opts.fetcher ?? fetch,
      ),
    );
    const { rows, truncated } = normalizeSiteTable(table);
    return {
      adapter,
      site: domain,
      prov: {
        source: "Index Engine",
        endpoint: base + "/api/data/site/" + domain,
        observedAt: str(table.generated_at, 40),
        fetchedAt,
      },
      rows,
      truncated,
    };
  } catch (e) {
    adapter.state = "error";
    adapter.errors.push(e instanceof Error ? e.message : "request failed");
    adapter.remediation = "Check the read token and that Index Engine has a table for this site.";
    return { adapter, site: domain, prov: null, rows: [], truncated: false };
  }
}

export function resetIndexEngineCache() {
  cache = null;
}
