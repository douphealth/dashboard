import { useMemo } from "react";
import { Activity, Cpu, ExternalLink, Gauge, RefreshCw } from "lucide-react";
import {
  FREE_DAILY_REQUESTS,
  PAID_INCLUDED,
  compactNumber,
  overageUsd,
  projectToPeriodEnd,
  type AccountUsage,
} from "@/lib/cloudflareUsage";
import { useCloudflareUsage } from "@/lib/cloudflareUsageClient";

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "?";

function Meter({
  icon: Icon,
  label,
  used,
  limit,
  unit,
  projected,
}: {
  icon: typeof Cpu;
  label: string;
  used: number;
  limit: number | null;
  unit?: string;
  projected?: number | null;
}) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  const tone = pct >= 90 ? "bg-destructive" : pct >= 70 ? "bg-warning" : "bg-primary";
  const over = limit && projected && projected > limit;
  return (
    <div className="min-w-0 rounded-xl border border-border/60 bg-background/40 p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        <Icon size={12} aria-hidden="true" /> {label}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-lg font-bold tabular-nums">{compactNumber(used)}</span>
        {limit ? (
          <span className="text-xs text-muted-foreground">
            / {compactNumber(limit)}
            {unit ? " " + unit : ""}
          </span>
        ) : unit ? (
          <span className="text-xs text-muted-foreground">{unit}</span>
        ) : null}
      </div>
      {limit ? (
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label={label}
          aria-valuenow={Math.round(pct)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className={"h-full rounded-full " + tone} style={{ width: pct + "%" }} />
        </div>
      ) : null}
      {projected != null && (
        <p className={"mt-1 text-[11px] " + (over ? "font-semibold text-destructive" : "text-muted-foreground")}>
          On pace for {compactNumber(projected)}
          {unit ? " " + unit : ""} by period end{over ? " — over the included amount" : ""}
        </p>
      )}
    </div>
  );
}

function AccountCard({ a }: { a: AccountUsage }) {
  const top = useMemo(
    () =>
      Object.entries(a.scripts)
        .sort((x, y) => y[1].cpuMs - x[1].cpuMs || y[1].requests - x[1].requests)
        .slice(0, 6),
    [a.scripts],
  );
  const paid = a.plan === "paid";
  const cost = overageUsd(a);
  const errRate = a.requests ? (a.errors / a.requests) * 100 : 0;
  return (
    <li className="rounded-2xl border border-border bg-card/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{a.label}</p>
          <p className="text-[11px] text-muted-foreground">
            {paid ? "Workers Paid" : a.plan === "free" ? "Workers Free" : "Plan not readable"} ·{" "}
            {fmtDate(a.periodStart)} – {fmtDate(a.periodEnd)}
            {a.periodSource === "billing" ? " (billing period)" : " (calendar month)"}
          </p>
        </div>
        <span
          className={
            "rounded-full px-2.5 py-1 text-xs font-bold tabular-nums " +
            (cost > 0 ? "bg-warning/15 text-warning" : "bg-success/15 text-success")
          }
          title="Estimated charge beyond the included amounts, at Cloudflare list prices"
        >
          {cost > 0 ? "≈ $" + cost.toFixed(2) + " extra" : "$0.00 extra"}
        </span>
      </div>
      {a.error ? (
        <p className="mt-3 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs">{a.error}</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Meter
              icon={Cpu}
              label="CPU time"
              used={a.cpuMs}
              limit={paid ? PAID_INCLUDED.cpuMs : null}
              unit="ms"
              projected={paid ? projectToPeriodEnd(a.cpuMs, a.periodStart, a.periodEnd) : null}
            />
            <Meter
              icon={Activity}
              label="Requests"
              used={a.requests}
              limit={paid ? PAID_INCLUDED.requests : null}
              projected={paid ? projectToPeriodEnd(a.requests, a.periodStart, a.periodEnd) : null}
            />
            <Meter
              icon={Gauge}
              label="Requests today"
              used={a.requestsToday}
              limit={paid ? null : FREE_DAILY_REQUESTS}
              unit={paid ? "since 00:00 UTC" : undefined}
            />
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Errors {compactNumber(a.errors)} ({errRate.toFixed(2)}%) · Subrequests{" "}
            {compactNumber(a.subrequests)} · Pages Functions {compactNumber(a.pagesFunctionRequests)} requests
          </p>
          {top.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Heaviest Workers this period
              </p>
              <ul className="divide-y divide-border/50 rounded-lg border border-border/50">
                {top.map(([name, s]) => (
                  <li key={name} className="flex flex-wrap items-center justify-between gap-x-3 px-3 py-1.5 text-xs">
                    <span className="min-w-0 truncate font-medium">{name}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {compactNumber(s.cpuMs)} ms CPU · {compactNumber(s.requests)} req
                      {s.errors ? " · " + compactNumber(s.errors) + " err" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <a
        href={"https://dash.cloudflare.com/" + a.accountId + "/workers/plans"}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-3 inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
      >
        Observability events and billing in Cloudflare <ExternalLink size={11} />
      </a>
    </li>
  );
}

/** Workers usage against plan allowances, per connected account. */
export default function CloudflareUsagePanel({ enabled }: { enabled: boolean }) {
  const { report, loading, error, refresh } = useCloudflareUsage(enabled);
  if (!enabled) return null;
  return (
    <section aria-labelledby="cf-usage-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="cf-usage-title" className="text-sm font-bold">
            Usage this billing period
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Read from Cloudflare analytics; refreshed at most every 15 minutes.
            {report ? " Updated " + new Date(report.fetchedAt).toLocaleTimeString() + "." : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => refresh(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> Refresh usage
        </button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {!report && loading && <p className="text-xs text-muted-foreground">Loading usage…</p>}
      {report && (
        <ul className="grid gap-3 xl:grid-cols-2">
          {report.accounts.map((a) => (
            <AccountCard key={a.accountId} a={a} />
          ))}
        </ul>
      )}
    </section>
  );
}
