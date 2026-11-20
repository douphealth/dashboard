/**
 * Workers usage per account for the current billing period, read from the
 * GraphQL Analytics API (Account Analytics: Read). One GraphQL call plus one
 * subscriptions read per account, cached 15 minutes per worker isolate.
 */
import {
  configuredAccountLabels,
  configuredAccounts,
  workersTokenFor,
} from "@/lib/cloudflareInventory.server";
import type { AccountUsage, CloudflarePlan, CloudflareUsageReport, ScriptUsage } from "@/lib/cloudflareUsage";

const API = "https://api.cloudflare.com/client/v4";
const TTL = 15 * 60_000;
let cached: { at: number; key: string; value: CloudflareUsageReport } | null = null;

type Env = Record<string, string | undefined>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

async function cf(path: string, token: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  try {
    const res = await fetch(API + path, {
      ...init,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    let body: any = null;
    try { body = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** Billing period from the Workers Paid subscription; falls back to calendar month (UTC). */
export function periodFrom(subscriptions: unknown, now = new Date()): {
  plan: CloudflarePlan; start: string; end: string | null; source: "billing" | "calendar";
} {
  const list = Array.isArray(subscriptions) ? subscriptions : null;
  const paid = list?.find((s: any) => /workers_paid|workers_bundled|workers_standard/i.test(String(s?.rate_plan?.id || "")));
  if (paid && paid.current_period_start) {
    return { plan: "paid", start: String(paid.current_period_start), end: paid.current_period_end ? String(paid.current_period_end) : null, source: "billing" };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  return { plan: list ? (paid ? "paid" : "free") : "unknown", start, end, source: "calendar" };
}

const QUERY = `query($a:String!,$s:Time!,$e:Time!,$d:Time!){viewer{accounts(filter:{accountTag:$a}){
w:workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests errors subrequests cpuTimeUs} dimensions{scriptName}}
t:workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$d,datetime_leq:$e}){sum{requests}}
p:pagesFunctionsInvocationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests}}
}}}`;

async function accountUsage(accountId: string, label: string, env: Env, now: Date): Promise<AccountUsage> {
  const token = workersTokenFor(accountId, env);
  const base = (error: string | null, p = periodFrom(null, now)): AccountUsage => ({
    accountId, label, plan: p.plan, periodStart: p.start, periodEnd: p.end, periodSource: p.source,
    requests: 0, errors: 0, cpuMs: 0, subrequests: 0, requestsToday: 0, pagesFunctionRequests: 0, scripts: {}, error,
  });
  if (!token) return base("No Cloudflare key for this account.");
  const subs = await cf("/accounts/" + accountId + "/subscriptions", token);
  const period = periodFrom(subs.status === 200 && subs.body?.success ? subs.body.result : null, now);
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const gql = await cf("/graphql", token, {
    method: "POST",
    body: JSON.stringify({ query: QUERY, variables: { a: accountId, s: period.start, e: now.toISOString(), d: day } }),
  });
  if (gql.status === 403 || gql.status === 401)
    return base("The Cloudflare key lacks “Account Analytics: Read”, so usage is unavailable.", period);
  if (gql.status !== 200 || !gql.body?.data) {
    const msg = String(gql.body?.errors?.[0]?.message || "");
    return base(/not authorized|permission|access/i.test(msg)
      ? "The Cloudflare key lacks “Account Analytics: Read”, so usage is unavailable."
      : "Cloudflare usage could not be read right now (HTTP " + gql.status + ").", period);
  }
  const acc = gql.body.data.viewer?.accounts?.[0] || {};
  const scripts: Record<string, ScriptUsage> = {};
  let requests = 0, errors = 0, cpuUs = 0, subrequests = 0;
  for (const row of Array.isArray(acc.w) ? acc.w : []) {
    const name = String(row?.dimensions?.scriptName || "");
    const s = row?.sum || {};
    requests += num(s.requests); errors += num(s.errors); cpuUs += num(s.cpuTimeUs); subrequests += num(s.subrequests);
    if (!name) continue;
    const cur = scripts[name] || { requests: 0, errors: 0, cpuMs: 0, subrequests: 0 };
    cur.requests += num(s.requests); cur.errors += num(s.errors);
    cur.cpuMs += num(s.cpuTimeUs) / 1000; cur.subrequests += num(s.subrequests);
    scripts[name] = cur;
  }
  const sum = (rows: unknown) => (Array.isArray(rows) ? rows : []).reduce((t: number, r: any) => t + num(r?.sum?.requests), 0);
  return {
    accountId, label, plan: period.plan, periodStart: period.start, periodEnd: period.end, periodSource: period.source,
    requests, errors, cpuMs: Math.round(cpuUs / 1000), subrequests,
    requestsToday: sum(acc.t), pagesFunctionRequests: sum(acc.p), scripts, error: null,
  };
}

export async function collectCloudflareUsage(env: Env, force = false): Promise<CloudflareUsageReport> {
  const ids = configuredAccounts(env);
  const key = ids.join(",");
  if (!force && cached && cached.key === key && Date.now() - cached.at < TTL) return cached.value;
  const labels = configuredAccountLabels(env);
  const now = new Date();
  const accounts = await Promise.all(
    ids.map((id) => accountUsage(id, labels[id] || "Account …" + id.slice(-6), env, now)),
  );
  const value = { fetchedAt: now.toISOString(), accounts };
  if (accounts.some((a) => !a.error)) cached = { at: Date.now(), key, value };
  return value;
}
