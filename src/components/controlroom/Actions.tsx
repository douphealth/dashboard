import { ExternalLink } from "lucide-react";
import { TIER_LABEL, type ControlAction, type KpiValue } from "@/lib/controlRoom/model";
import { Num, Pill, SectionTitle } from "./ui";

export function KpiStrip({ kpis }: { kpis: KpiValue[] }) {
  return (
    <section aria-labelledby="cr-kpi-title">
      <SectionTitle id="cr-kpi-title" hint="Missing data shows as —, never 0">
        Verified KPIs
      </SectionTitle>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {kpis.map((k) => {
          const pct =
            k.value !== null && k.prev !== null && k.prev !== 0
              ? ((k.value - k.prev) / k.prev) * 100
              : null;
          return (
            <div
              key={k.label}
              className="min-w-0 rounded-xl border border-border bg-card/60 p-3"
              title={`${k.detail}\nSource: ${k.source}`}
            >
              <div className="truncate text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                {k.label}
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold tracking-tight">
                  <Num value={k.value} format={k.format} />
                </span>
                {pct !== null && (
                  <span
                    className={`text-xs font-semibold tabular-nums ${pct >= 0 ? "text-success" : "text-destructive"}`}
                  >
                    {pct >= 0 ? "▲" : "▼"} {Math.abs(pct).toFixed(1)}%
                    <span className="sr-only"> versus the previous 28 days</span>
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {k.coverage !== "complete" && (
                  <Pill tone={k.coverage === "none" ? "unknown" : "warn"}>
                    {k.coverage === "none" ? "No data" : "Partial"}
                  </Pill>
                )}
                <span className="line-clamp-2 text-[11px] leading-4 text-muted-foreground">
                  {k.detail}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const RISK_TONE = { low: "neutral", medium: "warn", high: "bad" } as const;
const CONF_TONE = { high: "good", medium: "neutral", low: "unknown" } as const;

export function ActionCard({ action, index }: { action: ControlAction; index: number }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card/70 p-3">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            {TIER_LABEL[action.tier]}
          </div>
          <h3 className="text-sm font-bold leading-5">{action.title}</h3>
        </div>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{action.reason}</p>
      {action.url && (
        <a
          href={action.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-8 min-w-0 items-center gap-1 break-all text-xs font-medium text-primary hover:underline"
        >
          <ExternalLink size={12} className="shrink-0" aria-hidden />
          <span className="truncate">{action.url}</span>
        </a>
      )}
      <div className="flex flex-wrap gap-1">
        <Pill tone="neutral">Owner: {action.owner}</Pill>
        <Pill tone={CONF_TONE[action.confidence]}>Confidence: {action.confidence}</Pill>
        <Pill tone={RISK_TONE[action.risk]}>Risk: {action.risk}</Pill>
        {action.effortMin !== null && <Pill tone="neutral">Effort ≈ {action.effortMin} min</Pill>}
      </div>
      {action.blockedBy.length > 0 && (
        <div className="rounded-lg border border-warning/40 bg-warning/5 p-2 text-xs">
          <span className="font-semibold">Blocked: </span>
          {action.blockedBy.join(" · ")}
        </div>
      )}
      <dl className="grid gap-1 text-xs">
        <div>
          <dt className="inline font-semibold">Next: </dt>
          <dd className="inline">{action.next}</dd>
        </div>
        <div>
          <dt className="inline font-semibold">Validate: </dt>
          <dd className="inline text-muted-foreground">{action.validation}</dd>
        </div>
      </dl>
      <div className="mt-auto text-[10px] text-muted-foreground">Source: {action.source}</div>
    </li>
  );
}

export function TopActions({ actions, limit }: { actions: ControlAction[]; limit: number }) {
  return (
    <section aria-labelledby="cr-top-title">
      <SectionTitle
        id="cr-top-title"
        hint={`At most ${limit} per weekly cycle · ranked by tier, then credible impact per hour`}
      >
        Worth doing today
      </SectionTitle>
      {actions.length ? (
        <ol className="grid gap-2 lg:grid-cols-3">
          {actions.map((a, i) => (
            <ActionCard key={a.id} action={a} index={i} />
          ))}
        </ol>
      ) : (
        <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          No action has enough evidence to recommend. Nothing is forced when the evidence is
          insufficient.
        </p>
      )}
    </section>
  );
}
