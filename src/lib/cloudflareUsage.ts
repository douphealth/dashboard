/** Browser-safe Workers usage types and maths (no secrets, no network). */
export type CloudflarePlan = "paid" | "free" | "unknown";
export interface ScriptUsage {
  requests: number;
  errors: number;
  cpuMs: number;
  subrequests: number;
}
export interface AccountUsage {
  accountId: string;
  label: string;
  plan: CloudflarePlan;
  periodStart: string;
  periodEnd: string | null;
  /** "billing" = Cloudflare's own Workers Paid billing period; "calendar" = month-to-date estimate. */
  periodSource: "billing" | "calendar";
  requests: number;
  errors: number;
  cpuMs: number;
  subrequests: number;
  requestsToday: number;
  pagesFunctionRequests: number;
  scripts: Record<string, ScriptUsage>;
  error: string | null;
}
export interface CloudflareUsageReport {
  fetchedAt: string;
  accounts: AccountUsage[];
}

/** Workers Paid includes 10M requests and 30M CPU ms per billing period. Free: 100k requests/day. */
export const PAID_INCLUDED = { requests: 10_000_000, cpuMs: 30_000_000 } as const;
export const FREE_DAILY_REQUESTS = 100_000;
/** List prices for usage beyond the included amounts (USD). */
export const OVERAGE_USD = { perMillionRequests: 0.3, perMillionCpuMs: 0.02 } as const;

export function overageUsd(u: Pick<AccountUsage, "plan" | "requests" | "cpuMs">): number {
  if (u.plan !== "paid") return 0;
  const req = Math.max(0, u.requests - PAID_INCLUDED.requests) / 1e6;
  const cpu = Math.max(0, u.cpuMs - PAID_INCLUDED.cpuMs) / 1e6;
  return Math.round((req * OVERAGE_USD.perMillionRequests + cpu * OVERAGE_USD.perMillionCpuMs) * 100) / 100;
}

/** Linear projection to the end of the period (null when the period end is unknown). */
export function projectToPeriodEnd(value: number, start: string, end: string | null, now = Date.now()): number | null {
  if (!end) return null;
  const s = Date.parse(start), e = Date.parse(end);
  const elapsed = now - s, total = e - s;
  if (!(elapsed > 3_600_000) || !(total > 0)) return null;
  return Math.round((value / elapsed) * total);
}

export function compactNumber(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
  return String(Math.round(n));
}
