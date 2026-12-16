/**
 * Hermes control plane read adapter (server only). Reads the Hermes API with HERMES_READ_TOKEN, an
 * API token whose scopes are runs:read + controls:read; the token never leaves the server and is
 * never returned, logged or cached. Only these GET routes are called, all of which exist in
 * Hermes (api/main.py):
 *
 *   /v1/console/summary            blockers, top missions, model spend (the console's own read)
 *   /v1/integrations/health        verified integration health (probe results, not config)
 *   /v1/opportunities?state=PRIORITIZED&limit=500   approvals waiting (the console's listing)
 *   /v1/system/status              what is running now and the kill switch
 *
 * Every value is copied from Hermes' answer; anything Hermes did not answer stays null (shown as
 * unavailable), never zero. Short timeouts; only a complete read is cached, never an error.
 */
import { arr, num, obj, str } from "./indexEngine";
import type {
  AdapterStatus,
  HermesBlocker,
  HermesIntegration,
  HermesMission,
  HermesProblem,
  HermesRunning,
  HermesSpend,
  HermesWorkspace,
} from "./types";

const SETTINGS = ["HERMES_API_URL", "HERMES_READ_TOKEN"];
const TIMEOUT_MS = 8_000;
const TTL_MS = 60_000;
export const APPROVALS_LIMIT = 500;
const MIN_TOKEN = 24;
let cache: { at: number; value: HermesWorkspace } | null = null;

type Env = Record<string, string | undefined>;

class HermesReadError extends Error {
  constructor(
    readonly problem: Exclude<HermesProblem, "not_configured">,
    message: string,
  ) {
    super(message);
  }
}

interface Config {
  base: string | null;
  token: string | null;
  error: string | null;
}

export function hermesConfig(env: Env): Config {
  const raw = (env.HERMES_API_URL || "").trim();
  const token = (env.HERMES_READ_TOKEN || "").trim();
  let base: string | null = null;
  let error: string | null = null;
  if (!raw) error = "HERMES_API_URL is not set.";
  else {
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:") throw new Error("not https");
      if (u.username || u.password || u.search || u.hash) throw new Error("extra parts");
      base = (u.origin + u.pathname).replace(/\/+$/, "");
    } catch {
      error = "HERMES_API_URL is not an https URL (no credentials, query or fragment).";
    }
  }
  // Printable ASCII without spaces (Hermes issues URL-safe tokens).
  const usable = token.length >= MIN_TOKEN && /^[!-~]+$/.test(token);
  if (!error && !usable)
    error = `HERMES_READ_TOKEN is not set (or shorter than ${MIN_TOKEN} characters).`;
  return { base, token: usable ? token : null, error };
}

function baseAdapter(fetchedAt: string): AdapterStatus {
  return {
    id: "hermes",
    label: "Hermes control plane (read-only)",
    state: "live",
    fetchedAt,
    errors: [],
    remediation: null,
    settings: SETTINGS,
  };
}

const NOT_CONFIGURED =
  "In Hermes, add an API token with scopes runs:read and controls:read to API_TOKENS_JSON (SHA-256 only). Set HERMES_API_URL (the Hermes https origin) and HERMES_READ_TOKEN (that token) on this Pages project, then refresh.";
const REMEDIATION: Record<Exclude<HermesProblem, "not_configured">, string> = {
  unreachable:
    "Check that the Hermes API is up (GET /readyz) and reachable over https from Cloudflare, then refresh.",
  refused:
    "Hermes refused the token: make HERMES_READ_TOKEN match a token in Hermes API_TOKENS_JSON with the runs:read scope.",
  bad_response:
    "HERMES_API_URL must be the Hermes API origin (the one that serves /v1 and /console), not a login page or proxy.",
};

async function getJson(
  base: string,
  path: string,
  token: string,
  fetcher: typeof fetch,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetcher(base + path, {
      method: "GET",
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timedOut = e instanceof Error && /timeout|abort/i.test(e.name + " " + e.message);
    throw new HermesReadError(
      "unreachable",
      timedOut ? `no answer within ${TIMEOUT_MS / 1000} s` : "connection failed",
    );
  }
  if (res.status === 401 || res.status === 403)
    throw new HermesReadError("refused", `refused (HTTP ${res.status}): read token not accepted`);
  if (res.status >= 300 && res.status < 400)
    throw new HermesReadError("bad_response", `redirected (HTTP ${res.status})`);
  if (res.status === 429 || res.status >= 500)
    throw new HermesReadError("unreachable", `HTTP ${res.status}`);
  if (!res.ok) throw new HermesReadError("bad_response", `HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!type.includes("json"))
    throw new HermesReadError("bad_response", "unexpected response (not JSON)");
  try {
    return await res.json();
  } catch {
    throw new HermesReadError("bad_response", "unreadable JSON");
  }
}

// ---------------------------------------------------------------- normalizers (pure)

export function normalizeBlockers(x: unknown): HermesBlocker[] | null {
  if (!Array.isArray(x)) return null;
  return x
    .map((b) => {
      const o = obj(b);
      const code = str(o.code, 80);
      return code
        ? { code, severity: str(o.severity, 20) ?? "UNKNOWN", detail: str(o.detail, 300) ?? "" }
        : null;
    })
    .filter((b): b is HermesBlocker => b !== null);
}

export function normalizeMissions(x: unknown): HermesMission[] | null {
  if (!Array.isArray(x)) return null;
  return x
    .slice(0, 3)
    .map((m) => {
      const o = obj(m);
      const opportunityId = str(o.opportunity_id, 128);
      const title = str(o.title, 200);
      if (!opportunityId || !title) return null;
      return {
        opportunityId,
        title,
        siteId: str(o.site_id, 255) ?? "unknown site",
        state: str(o.state, 40) ?? "UNKNOWN",
        priority: num(o.priority),
        target: str(o.target, 2000),
      };
    })
    .filter((m): m is HermesMission => m !== null);
}

export function normalizeIntegrations(x: unknown): HermesIntegration[] | null {
  if (!Array.isArray(x)) return null;
  return x
    .map((h) => {
      const o = obj(h);
      const integration = str(o.integration, 80);
      const status = str(o.status, 40);
      if (!integration || !status) return null;
      return {
        integration,
        scope: str(o.scope, 255) ?? "*",
        status,
        detail: str(o.detail, 300),
        checkedAt: str(o.checked_at, 40),
        lastVerifiedAt: str(o.last_verified_at, 40),
      };
    })
    .filter((h): h is HermesIntegration => h !== null);
}

const decimal = (x: unknown): string | null => {
  const s = typeof x === "number" && Number.isFinite(x) ? String(x) : str(x, 40);
  return s !== null && /^\d+(\.\d+)?$/.test(s) ? s : null;
};
const count = (x: unknown): number | null => {
  const n = num(x);
  return n !== null && Number.isInteger(n) && n >= 0 ? n : null;
};

export function normalizeSpend(x: unknown): HermesSpend | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = obj(x);
  return {
    usd: decimal(o.usd),
    tokens: count(o.tokens),
    calls: count(o.calls),
    unpricedCalls: count(o.unpriced_calls),
    limitUsd: decimal(o.limit_usd),
    limitTokens: count(o.limit_tokens),
  };
}

export function normalizeRunning(x: unknown): HermesRunning | null {
  const o = obj(x);
  const lists = [o.running_analyses, o.model_calls_in_flight, o.writes_in_flight];
  if (!lists.every(Array.isArray)) return null;
  return {
    analyses: arr(o.running_analyses).length,
    modelCalls: arr(o.model_calls_in_flight).length,
    writes: arr(o.writes_in_flight).length,
    killSwitch: typeof o.kill_switch === "boolean" ? o.kill_switch : null,
  };
}

// ---------------------------------------------------------------- collector

export function emptyHermes(
  adapter: AdapterStatus,
  problem: HermesProblem | null,
  consoleUrl: string | null,
): HermesWorkspace {
  return {
    adapter,
    problem,
    consoleUrl,
    generatedAt: null,
    blockers: null,
    topMissions: null,
    approvals: null,
    integrations: null,
    spend: null,
    running: null,
  };
}

const reason = (r: PromiseRejectedResult): string =>
  r.reason instanceof Error ? r.reason.message : "request failed";

export async function collectHermesWorkspace(
  env: Env,
  opts: { force?: boolean; fetcher?: typeof fetch; now?: number } = {},
): Promise<HermesWorkspace> {
  const now = opts.now ?? Date.now();
  if (!opts.force && !opts.fetcher && cache && now - cache.at < TTL_MS) return cache.value;
  const adapter = baseAdapter(new Date(now).toISOString());
  const { base, token, error } = hermesConfig(env);
  const consoleUrl = base ? base + "/console" : null;
  if (error || !base || !token) {
    adapter.state = "not_connected";
    adapter.errors.push(error ?? "Hermes is not configured.");
    adapter.remediation = NOT_CONFIGURED;
    return emptyHermes(adapter, "not_configured", consoleUrl);
  }
  const fetcher = opts.fetcher ?? fetch;
  const [summary, health, approvals, status] = await Promise.allSettled([
    getJson(base, "/v1/console/summary", token, fetcher),
    getJson(base, "/v1/integrations/health", token, fetcher),
    getJson(base, `/v1/opportunities?state=PRIORITIZED&limit=${APPROVALS_LIMIT}`, token, fetcher),
    getJson(base, "/v1/system/status", token, fetcher),
  ]);
  if (summary.status === "rejected") {
    const problem =
      summary.reason instanceof HermesReadError ? summary.reason.problem : "unreachable";
    adapter.state = "error";
    adapter.errors.push("Summary: " + reason(summary));
    adapter.remediation = REMEDIATION[problem];
    // Nothing from a failed read is kept: the other answers are dropped with it.
    return emptyHermes(adapter, problem, consoleUrl);
  }
  const s = obj(summary.value);
  const value: HermesWorkspace = {
    adapter,
    problem: null,
    consoleUrl,
    generatedAt: str(s.generated_at, 40),
    blockers: normalizeBlockers(s.blockers),
    topMissions: normalizeMissions(s.top_missions),
    approvals: null,
    integrations: null,
    spend: normalizeSpend(s.model_spend),
    running: null,
  };
  const failed: string[] = [];
  if (health.status === "fulfilled") {
    value.integrations = normalizeIntegrations(obj(health.value).integrations);
  } else {
    failed.push("Integration health: " + reason(health));
    // The summary carries the same probe results.
    value.integrations = normalizeIntegrations(s.integration_health);
  }
  if (approvals.status === "fulfilled") {
    const listed = arr(obj(approvals.value).opportunities);
    // A held-out opportunity is PRIORITIZED but can never be authorized (Hermes answers 409), so
    // it is not waiting for a decision; Hermes' console and digest leave it out the same way.
    const waiting = listed.filter((o) => obj(o).state === "PRIORITIZED" && obj(o).holdout !== true);
    value.approvals = { count: waiting.length, capped: listed.length >= APPROVALS_LIMIT };
  } else failed.push("Approvals: " + reason(approvals));
  if (status.status === "fulfilled") value.running = normalizeRunning(status.value);
  else failed.push("System status: " + reason(status));
  for (const [name, section] of [
    ["Blockers", value.blockers],
    ["Top missions", value.topMissions],
    ["Model spend", value.spend],
    ["Integration health", value.integrations],
  ] as const)
    if (section === null) failed.push(`${name}: missing from Hermes' answer`);
  if (failed.length) {
    adapter.state = "partial";
    adapter.errors.push(...failed);
  }
  if (adapter.state === "live" && !opts.fetcher) cache = { at: now, value };
  return value;
}

export function resetHermesCache() {
  cache = null;
}
