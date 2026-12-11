import type { ReactNode } from "react";
import { CAPABILITIES, CAPABILITY_AUDITED_AT } from "@/lib/controlRoom/capabilities";
import type { ControlAction } from "@/lib/controlRoom/model";
import type {
  AdapterStatus,
  CoordinationState,
  IndexEngineEvidence,
  Json,
  LaunchpadStatus,
  RegistryRepo,
  SiteEvidence,
  WindowMetric,
} from "@/lib/controlRoom/types";
import { snapshotAge } from "@/lib/snapshotCache";
import { ActionCard } from "./Actions";
import {
  AdapterPill,
  ExtLink,
  KeyValues,
  Missing,
  Num,
  Pill,
  SectionTitle,
  SourceLine,
} from "./ui";

type O = Record<string, Json>;
const asObj = (x: Json | undefined | null): O =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as O) : {};
const asArr = (x: Json | undefined | null): Json[] => (Array.isArray(x) ? x : []);
const asNum = (x: Json | undefined): number | null =>
  typeof x === "number" && Number.isFinite(x) ? x : null;
const asStr = (x: Json | undefined): string | null => (typeof x === "string" && x ? x : null);

function EvidenceMissing({ evidence }: { evidence: IndexEngineEvidence | null }) {
  return (
    <Missing
      title="Index Engine evidence is not connected"
      why={
        evidence?.adapter.errors.join(" · ") || "The control room has not read Index Engine yet."
      }
      next={evidence?.adapter.remediation ?? "See Connections."}
      owner="index-engine"
    />
  );
}
const connected = (e: IndexEngineEvidence | null): e is IndexEngineEvidence =>
  Boolean(e && (e.adapter.state === "live" || e.adapter.state === "partial") && e.generatedAt);

function Window({ w, format = "int" }: { w: WindowMetric | null; format?: "int" | "compact" }) {
  if (!w) return <Num value={null} />;
  return (
    <span className="inline-flex flex-col items-end leading-4">
      <Num value={w.now} format={format} />
      <span className="text-[10px] text-muted-foreground">
        prev <Num value={w.prev} format={format} />
        {w.pct !== null && w.complete && (
          <span className={w.pct >= 0 ? " text-success" : " text-destructive"}>
            {" "}
            {w.pct >= 0 ? "+" : ""}
            {w.pct.toFixed(0)}%
          </span>
        )}
        {!w.complete && (
          <span title="One or both windows have missing days; not trended"> · partial</span>
        )}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------- TODAY

export function TodayWorkspace({ actions }: { actions: ControlAction[] }) {
  if (!actions.length)
    return (
      <Missing
        title="Nothing ranked"
        why="No source produced an action with enough evidence. Recommendations are never forced."
      />
    );
  return (
    <ol className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
      {actions.map((a, i) => (
        <ActionCard key={a.id} action={a} index={i} />
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- PORTFOLIO

export function PortfolioWorkspace({
  evidence,
  coordination,
  site,
  onOpenSite,
}: {
  evidence: IndexEngineEvidence | null;
  coordination: CoordinationState | null;
  site: string;
  onOpenSite: (site: string) => void;
}) {
  if (!connected(evidence)) return <EvidenceMissing evidence={evidence} />;
  const rows = evidence.sites.filter((s) => site === "all" || s.site === site);
  const coord = (d: string) => coordination?.domains.find((x) => x.domain === d);
  return (
    <div>
      <div
        className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        tabIndex={0}
        role="region"
        aria-label="Table, scrolls sideways"
      >
        <table className="w-full min-w-[960px] text-xs">
          <caption className="sr-only">Site matrix from Index Engine</caption>
          <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2">
                Site
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Google clicks 28 d
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Impressions 28 d
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Eligible indexed
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                URLs / blocked
              </th>
              <th scope="col" className="px-3 py-2">
                WordPress login
              </th>
              <th scope="col" className="px-3 py-2">
                Coordination
              </th>
              <th scope="col" className="px-3 py-2">
                Table age
              </th>
              <th scope="col" className="px-3 py-2">
                Blockers
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const c = coord(s.site);
              return (
                <tr key={s.site} className="border-t border-border align-top">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">
                    <button
                      type="button"
                      onClick={() => onOpenSite(s.site)}
                      className="text-left text-primary hover:underline"
                    >
                      {s.site}
                    </button>
                    {s.disabled && <Pill tone="neutral">Paused</Pill>}
                  </th>
                  <td className="px-3 py-2 text-right">
                    <Window w={s.googleClicks} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Window w={s.googleImpressions} format="compact" />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Num value={s.eligibleCoverage} format="pct" />
                    <div className="text-[10px] text-muted-foreground">
                      <Num value={s.indexed} /> / <Num value={s.eligible} />
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Num value={s.urls} /> / <Num value={s.blocked} />
                  </td>
                  <td className="px-3 py-2">
                    {s.wpLogin === null ? (
                      <Pill tone="unknown">Unknown</Pill>
                    ) : s.wpLogin ? (
                      <Pill tone="good">Works</Pill>
                    ) : (
                      <Pill tone="bad">Refused / missing</Pill>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {c ? (
                      <Pill
                        tone={c.verdict === "coordinated" ? "good" : "bad"}
                        title={c.reasons.join("\n")}
                      >
                        {c.verdict === "coordinated"
                          ? "Coordinated"
                          : `Uncoordinated${c.conflicts.length ? ` · ${c.conflicts.length} conflicts` : ""}`}
                      </Pill>
                    ) : (
                      <Pill tone="unknown">Not read</Pill>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {s.tableAt ? snapshotAge(s.tableAt) : <Num value={null} />}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {[...s.setupGaps, ...s.diagnosis].slice(0, 3).join(" · ") || "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <SourceLine>
        Source: Index Engine summary generated {evidence.generatedAt} (read{" "}
        {snapshotAge(evidence.prov?.fetchedAt)}). Clicks and impressions are final Search Console
        data over two 28-day windows ending at the last reported day; a window with missing days is
        marked partial and is not trended. Eligible = URLs minus noindex, redirect,
        canonical-elsewhere, robots-blocked, broken and error buckets.
      </SourceLine>
    </div>
  );
}

// ---------------------------------------------------------------- SEARCH DEMAND

export function DemandWorkspace({
  evidence,
  site,
}: {
  evidence: IndexEngineEvidence | null;
  site: string;
}) {
  if (!connected(evidence)) return <EvidenceMissing evidence={evidence} />;
  const items = [...evidence.ranked.clicks, ...Object.values(evidence.ranked.money).flat()]
    .filter((a) => a.query && (site === "all" || a.site === site))
    .slice(0, 60);
  if (!items.length)
    return (
      <Missing
        title="No query-level opportunity"
        why="Index Engine's ranked list has no query-to-page items for this selection."
        owner="index-engine"
      />
    );
  return (
    <div
      className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      tabIndex={0}
      role="region"
      aria-label="Table, scrolls sideways"
    >
      <table className="w-full min-w-[820px] text-xs">
        <caption className="sr-only">Query to page opportunities</caption>
        <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2">
              Query
            </th>
            <th scope="col" className="px-3 py-2">
              Existing page
            </th>
            <th scope="col" className="px-3 py-2">
              Kind
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              Position
            </th>
            <th scope="col" className="px-3 py-2 text-right">
              Extra clicks / 28 d (range)
            </th>
            <th scope="col" className="px-3 py-2">
              Estimate
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id} className="border-t border-border">
              <td className="px-3 py-2 font-medium">{a.query}</td>
              <td className="max-w-[22rem] truncate px-3 py-2">
                {a.url ? <ExtLink href={a.url}>{a.url.replace(/^https?:\/\//, "")}</ExtLink> : "—"}
              </td>
              <td className="px-3 py-2">{a.kind.replaceAll("_", " ")}</td>
              <td className="px-3 py-2 text-right">
                <Num value={a.position} format="dec1" />
              </td>
              <td className="px-3 py-2 text-right">
                <Num value={a.clicksLo} />–<Num value={a.clicksHi} />
              </td>
              <td className="px-3 py-2">
                {a.calibrated ? (
                  <Pill tone="good">Calibrated</Pill>
                ) : (
                  <Pill tone="unknown">Uncalibrated</Pill>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <SourceLine>
        Source: Index Engine summary.ranked ({evidence.generatedAt}). Existing URLs only; no
        new-page proposals.
      </SourceLine>
    </div>
  );
}

// ---------------------------------------------------------------- RECOVERY

export function RecoveryWorkspace({
  evidence,
  site,
}: {
  evidence: IndexEngineEvidence | null;
  site: string;
}) {
  if (!connected(evidence)) return <EvidenceMissing evidence={evidence} />;
  const equity = [...evidence.ranked.clicks, ...Object.values(evidence.ranked.money).flat()].filter(
    (a) => /equity|recover|revival/.test(a.kind) && (site === "all" || a.site === site),
  );
  const alerts = (evidence.alerts?.items ?? []).filter(
    (a) => a.kind.includes("equity") && (site === "all" || a.site === site),
  );
  const sites = evidence.sites.filter(
    (s) => (site === "all" || s.site === site) && (s.revivalHeadline || s.recovery),
  );
  return (
    <div className="space-y-4">
      <div>
        <SectionTitle>Search equity at risk (alerts)</SectionTitle>
        {alerts.length ? (
          <ul className="space-y-1.5 text-xs">
            {alerts.map((a, i) => (
              <li key={i} className="rounded-lg border border-border p-2">
                <span className="font-semibold">{a.site ?? "portfolio"}</span> · {a.title}
                <span className="text-muted-foreground"> · {a.at}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            No open equity_at_risk alert{evidence.alerts ? "" : " (alerts were not readable)"}.
          </p>
        )}
      </div>
      <div>
        <SectionTitle>Recoverable pages ranked by Index Engine</SectionTitle>
        {equity.length ? (
          <ul className="space-y-1.5 text-xs">
            {equity.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2"
              >
                <span className="font-semibold">{a.kind.replaceAll("_", " ")}</span>
                {a.url && <ExtLink href={a.url}>{a.url.replace(/^https?:\/\//, "")}</ExtLink>}
                <span className="text-muted-foreground">
                  <Num value={a.clicksLo} />–<Num value={a.clicksHi} /> clicks / 28 d · risk{" "}
                  {a.risk ?? "unknown"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            No equity item in the ranked list for this selection.
          </p>
        )}
      </div>
      {sites.length > 0 && (
        <div>
          <SectionTitle>Revival and recovery per site</SectionTitle>
          <ul className="space-y-1.5 text-xs">
            {sites.map((s) => (
              <li key={s.site} className="rounded-lg border border-border p-2">
                <span className="font-semibold">{s.site}</span>:{" "}
                {s.revivalHeadline ?? "Recovery summary available in Index Engine"}
              </li>
            ))}
          </ul>
        </div>
      )}
      <SourceLine>
        Redirects, restorations and consolidations are proposals in Index Engine and always need
        owner approval there (prune queue, rollback via undo). This workspace does not execute them.
      </SourceLine>
    </div>
  );
}

// ---------------------------------------------------------------- EXPERIMENTS

export function ExperimentsWorkspace({ evidence }: { evidence: IndexEngineEvidence | null }) {
  if (!connected(evidence)) return <EvidenceMissing evidence={evidence} />;
  const exp = asObj(evidence.experiment);
  const meta = asObj(exp._meta);
  const kinds = Object.entries(exp).filter(([k]) => !k.startsWith("_"));
  const ledger = asObj(evidence.ledger);
  const cells = Object.entries(asObj(ledger.kinds));
  return (
    <div className="space-y-4">
      <div>
        <SectionTitle
          hint={
            meta.pct !== undefined
              ? `${asNum(meta.pct) ?? "?"}% randomized holdout · outcome after ${asNum(meta.outcome_days) ?? "?"} days`
              : undefined
          }
        >
          Randomized holdout (indexation)
        </SectionTitle>
        {kinds.length ? (
          <div
            className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways"
          >
            <table className="w-full min-w-[640px] text-xs">
              <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Intervention
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Treated n / indexed rate
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Holdout n / indexed rate
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Unobserved
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Decision
                  </th>
                </tr>
              </thead>
              <tbody>
                {kinds.map(([k, v]) => {
                  const o = asObj(v),
                    t = asObj(o.treat),
                    h = asObj(o.hold);
                  const tn = asNum(t.n),
                    hn = asNum(h.n),
                    tr = asNum(t.rate),
                    hr = asNum(h.rate);
                  const enough =
                    tn !== null &&
                    hn !== null &&
                    tn >= (asNum(meta.min_arm) ?? 15) &&
                    hn >= (asNum(meta.min_arm) ?? 15);
                  return (
                    <tr key={k} className="border-t border-border">
                      <td className="px-3 py-2 font-medium">{k.replaceAll("_", " ")}</td>
                      <td className="px-3 py-2 text-right">
                        <Num value={tn} /> / <Num value={tr} format="pct" />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Num value={hn} /> / <Num value={hr} format="pct" />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Num value={asNum(o.unobserved)} />
                      </td>
                      <td className="px-3 py-2">
                        {!enough ? (
                          <Pill tone="unknown">Insufficient evidence · hold</Pill>
                        ) : tr !== null && hr !== null && tr > hr ? (
                          <Pill tone="good">Treated ahead · keep measuring</Pill>
                        ) : (
                          <Pill tone="warn">No lift observed</Pill>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No holdout enrolled yet.</p>
        )}
      </div>
      <div>
        <SectionTitle hint="Effect = treated vs matched untouched controls (difference in log change)">
          Measured interventions (ledger)
        </SectionTitle>
        {cells.length ? (
          <div
            className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways"
          >
            <table className="w-full min-w-[720px] text-xs">
              <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Cell
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    n
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Treated
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Control
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Effect
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Interval
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Confounded
                  </th>
                </tr>
              </thead>
              <tbody>
                {cells.map(([k, v]) => {
                  const o = asObj(v);
                  const ci = asArr(o.ci).map((x) => asNum(x));
                  return (
                    <tr key={k} className="border-t border-border">
                      <td className="px-3 py-2 font-medium">{k.replaceAll("|", " · ")}</td>
                      <td className="px-3 py-2 text-right">
                        <Num value={asNum(o.n)} />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Num value={asNum(o.treated)} format="dec1" />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Num value={asNum(o.control)} format="dec1" />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Num value={asNum(o.effect)} format="dec1" />
                      </td>
                      <td className="px-3 py-2 text-right">
                        {ci.length === 2 ? (
                          <>
                            <Num value={ci[0]} format="dec1" /> …{" "}
                            <Num value={ci[1]} format="dec1" />
                          </>
                        ) : (
                          <Num value={null} />
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Num value={asNum(o.confounded)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No measured cell yet (cells are due 3 days after each 7/28/56-day horizon).
          </p>
        )}
      </div>
      <SourceLine>
        Source: Index Engine summary.experiment and summary.results.ledger ({evidence.generatedAt}).
        Known limitation, being fixed on the index-engine branch: an absent after-window Search
        Console row was read as 0; cells flagged as confounded or site-wide swings are not causal
        evidence.
      </SourceLine>
    </div>
  );
}

// ---------------------------------------------------------------- RESULTS

export function ResultsWorkspace({
  evidence,
  site,
}: {
  evidence: IndexEngineEvidence | null;
  site: string;
}) {
  if (!connected(evidence)) return <EvidenceMissing evidence={evidence} />;
  const ledger = asObj(evidence.ledger);
  const rows = asArr(ledger.rows)
    .map(asObj)
    .filter((r) => site === "all" || r.site === site)
    .slice(0, 100);
  const ver = asObj(evidence.verification);
  const vcols = asArr(ver.cols).map(String);
  const vrows = asArr(ver.rows).filter(Array.isArray).slice(0, 50) as Json[][];
  return (
    <div className="space-y-4">
      <div>
        <SectionTitle hint="Observed outcomes; a change with matched controls is labelled DiD, otherwise observed only">
          Changes and what followed
        </SectionTitle>
        {rows.length ? (
          <div
            className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways"
          >
            <table className="w-full min-w-[860px] text-xs">
              <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Executed
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Kind
                  </th>
                  <th scope="col" className="px-3 py-2">
                    URL
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Actor
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Outcomes
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Next due
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const url = asStr(r.url);
                  const outcomes = Object.entries(asObj(r.outcomes));
                  return (
                    <tr key={String(r.id ?? i)} className="border-t border-border align-top">
                      <td className="whitespace-nowrap px-3 py-2">
                        {asStr(r.executed_at)?.slice(0, 10) ?? "—"}
                      </td>
                      <td className="px-3 py-2">{asStr(r.kind) ?? "—"}</td>
                      <td className="max-w-[18rem] truncate px-3 py-2">
                        {url ? (
                          <ExtLink href={url}>{url.replace(/^https?:\/\//, "")}</ExtLink>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2">{asStr(r.actor) ?? "—"}</td>
                      <td className="px-3 py-2">{asStr(r.status) ?? "—"}</td>
                      <td className="px-3 py-2">
                        {outcomes.length ? (
                          outcomes.slice(0, 4).map(([h, v]) => {
                            const o = asObj(v);
                            const verdict =
                              asStr(o.verdict) ??
                              asStr(o.state) ??
                              (typeof v === "string" ? v : null);
                            return (
                              <div key={h}>
                                <span className="text-muted-foreground">{h}: </span>
                                {verdict ?? "measured"}
                              </div>
                            );
                          })
                        ) : (
                          <span className="text-muted-foreground">pending</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {asStr(r.next_due)?.slice(0, 10) ?? "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No ledger rows for this selection (the dashboard carries the newest 100 only).
          </p>
        )}
      </div>
      <div>
        <SectionTitle hint={asStr(ver.at) ? `verified ${asStr(ver.at)}` : undefined}>
          Changes seen live + Google's verdict after
        </SectionTitle>
        {vrows.length && vcols.length ? (
          <div
            className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways"
          >
            <table className="w-full min-w-[720px] text-xs">
              <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                <tr>
                  {vcols.slice(0, 7).map((c) => (
                    <th key={c} scope="col" className="px-3 py-2">
                      {c.replaceAll("_", " ")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {vrows.map((r, i) => (
                  <tr key={i} className="border-t border-border">
                    {vcols.slice(0, 7).map((c, j) => (
                      <td key={c} className="max-w-[16rem] truncate px-3 py-2">
                        {r[j] === null || r[j] === "" ? "—" : String(r[j])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No verified live change yet.</p>
        )}
      </div>
      <SourceLine>
        Correlation is not causation: rows without matched controls report what was observed after a
        change. Cost per validated intervention is not shown because no adapter reports engine cost
        yet.
      </SourceLine>
    </div>
  );
}

// ---------------------------------------------------------------- EXECUTION

export function ExecutionWorkspace({
  launchpad,
  evidence,
  coordination,
  registry,
}: {
  launchpad: LaunchpadStatus | null;
  evidence: IndexEngineEvidence | null;
  coordination: CoordinationState | null;
  registry: readonly RegistryRepo[];
}) {
  const engines = registry.filter(
    (r) => r.role === "engine" || r.repo === "mission-control-21072026",
  );
  const runner = asObj(evidence?.runner);
  const lease = asObj(runner.lease);
  const policy = asObj(runner.policy);
  const quota = asArr(runner.quota);
  return (
    <div className="space-y-4">
      <div>
        <SectionTitle
          hint={launchpad ? `read ${snapshotAge(launchpad.adapter.fetchedAt)}` : undefined}
        >
          Engine workflows (latest run, default branch)
        </SectionTitle>
        <div
          className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          tabIndex={0}
          role="region"
          aria-label="Table, scrolls sideways"
        >
          <table className="w-full min-w-[720px] text-xs">
            <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Engine
                </th>
                <th scope="col" className="px-3 py-2">
                  Workflow
                </th>
                <th scope="col" className="px-3 py-2">
                  Result
                </th>
                <th scope="col" className="px-3 py-2">
                  When
                </th>
                <th scope="col" className="px-3 py-2">
                  Log
                </th>
              </tr>
            </thead>
            <tbody>
              {engines.map((e) => {
                const live = launchpad?.repos[e.repo];
                const run = live?.latestRun;
                return (
                  <tr key={e.repo} className="border-t border-border">
                    <th scope="row" className="px-3 py-2 text-left font-mono font-semibold">
                      {e.repo}
                    </th>
                    <td className="px-3 py-2">
                      {run?.name ?? (e.workflows.length ? "—" : "No workflows")}
                    </td>
                    <td className="px-3 py-2">
                      {!live ? (
                        <Pill tone="unknown">Unknown</Pill>
                      ) : !run ? (
                        <Pill
                          tone={live.runState === "unavailable" ? "unknown" : "neutral"}
                          title={live.runError}
                        >
                          {live.runState === "unavailable"
                            ? "Unknown"
                            : live.runState === "no_runs"
                              ? "No runs"
                              : e.workflows.length
                                ? "Not read"
                                : "No CI"}
                        </Pill>
                      ) : run.status !== "completed" ? (
                        <Pill tone="warn">{run.status}</Pill>
                      ) : (
                        <Pill
                          tone={
                            run.conclusion === "success"
                              ? "good"
                              : run.conclusion === "skipped"
                                ? "neutral"
                                : "bad"
                          }
                        >
                          {run.conclusion ?? "unknown"}
                        </Pill>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {run?.createdAt ? snapshotAge(run.createdAt) : "—"}
                    </td>
                    <td className="px-3 py-2">
                      {run ? (
                        <ExtLink href={run.url}>Open run</ExtLink>
                      ) : (
                        <ExtLink href={`https://github.com/douphealth/${e.repo}/actions`}>
                          Actions
                        </ExtLink>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-border p-3">
          <SectionTitle>Index Engine runner</SectionTitle>
          {connected(evidence) && evidence.runner ? (
            <KeyValues
              rows={[
                ["Hosted runner policy", asStr(policy.hosted) ?? "—"],
                ["Fencing", asStr(policy.fencing) ?? "—"],
                [
                  "Lease holder",
                  asStr(lease.runner_id)
                    ? `${asStr(lease.runner_id)} (${asStr(lease.kind) ?? "?"})`
                    : "none",
                ],
                [
                  "Lease live",
                  lease.live === true ? "yes" : lease.live === false ? "no (expired)" : "—",
                ],
                ["Lease expires", asStr(lease.expires_at) ?? "—"],
                ["Last full run", evidence.fullRunAt ?? "—"],
                ["Quota ledger rows (2 days)", String(quota.length)],
              ]}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Runner state not read (Index Engine not connected).
            </p>
          )}
        </div>
        <div className="rounded-xl border border-border p-3">
          <SectionTitle
            hint={coordination ? `read ${snapshotAge(coordination.adapter.fetchedAt)}` : undefined}
          >
            Write coordination
          </SectionTitle>
          {coordination ? (
            <ul className="space-y-1.5 text-xs">
              {coordination.domains.map((d) => (
                <li key={d.domain} className="rounded-lg border border-border p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{d.domain}</span>
                    <Pill tone={d.verdict === "coordinated" ? "good" : "bad"}>{d.verdict}</Pill>
                    {d.overlapReport && (
                      <span className="text-muted-foreground">
                        aeo report {d.overlapReport.day}:{" "}
                        <Num value={d.overlapReport.postsEditedByBoth3d} /> posts edited by two
                        engines within 3 d · <Num value={d.overlapReport.submittedByBoth} /> URLs
                        submitted twice
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {d.publishers.map((p) => (
                      <Pill
                        key={p.repo}
                        tone={
                          p.state === "published" ? "good" : p.state === "none" ? "unknown" : "bad"
                        }
                        title={
                          p.state === "published"
                            ? `${p.claims} claims · covers ${p.covers.join(", ") || "nothing"}`
                            : p.state
                        }
                      >
                        {p.repo.split("/")[1]}:{" "}
                        {p.state === "published" ? `${p.claims} claims` : p.state}
                      </Pill>
                    ))}
                  </div>
                  {d.reasons.length > 0 && (
                    <p className="mt-1 text-muted-foreground">
                      {d.reasons.slice(0, 3).join(" · ")}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Coordination not read yet.</p>
          )}
        </div>
      </div>
      <SourceLine>
        Controls here are links to the authoritative tool. The control room starts no job and writes
        nothing: Index Engine runs, approvals and undo stay in its dashboard; GitHub workflows run
        from GitHub.
      </SourceLine>
    </div>
  );
}

// ---------------------------------------------------------------- CONNECTIONS

export function ConnectionsWorkspace({
  adapters,
}: {
  adapters: {
    adapter: AdapterStatus | null;
    savedAt: number | null;
    error: string | null;
    label: string;
  }[];
}) {
  return (
    <div className="space-y-4">
      <div className="grid gap-2 md:grid-cols-2">
        {adapters.map(({ adapter, savedAt, error, label }) => (
          <div key={label} className="rounded-xl border border-border p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold">{adapter?.label ?? label}</span>
              <AdapterPill adapter={adapter} savedAt={savedAt} />
            </div>
            <div className="mt-2">
              <KeyValues
                rows={[
                  [
                    "Last refresh",
                    adapter ? `${adapter.fetchedAt} (${snapshotAge(adapter.fetchedAt)})` : "never",
                  ],
                  [
                    "Settings read",
                    adapter?.settings.length
                      ? adapter.settings.join(", ")
                      : "none (public sources)",
                  ],
                  [
                    "Errors",
                    [error, ...(adapter?.errors ?? [])].filter(Boolean).join(" · ") || "none",
                  ],
                ]}
              />
            </div>
            {adapter?.remediation && (
              <p className="mt-2 rounded-lg bg-muted/50 p-2">
                <span className="font-semibold">Fix: </span>
                {adapter.remediation}
              </p>
            )}
          </div>
        ))}
      </div>
      <div>
        <SectionTitle hint={`audit ${CAPABILITY_AUDITED_AT}`}>Capability ownership</SectionTitle>
        <div
          className="overflow-x-auto rounded-xl border border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          tabIndex={0}
          role="region"
          aria-label="Table, scrolls sideways"
        >
          <table className="w-full min-w-[980px] text-xs">
            <caption className="sr-only">
              Which engine owns each capability, and its duplicates
            </caption>
            <thead className="bg-muted/50 text-left text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Capability
                </th>
                <th scope="col" className="px-3 py-2">
                  Owner
                </th>
                <th scope="col" className="px-3 py-2">
                  Duplicates
                </th>
                <th scope="col" className="px-3 py-2">
                  Permission
                </th>
                <th scope="col" className="px-3 py-2">
                  Evidence
                </th>
                <th scope="col" className="px-3 py-2">
                  Known failures
                </th>
              </tr>
            </thead>
            <tbody>
              {CAPABILITIES.map((c) => (
                <tr key={c.id} className="border-t border-border align-top">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">
                    {c.label}
                  </th>
                  <td className="px-3 py-2 font-mono">
                    {c.owner === "unassigned" ? <Pill tone="warn">Unassigned</Pill> : c.owner}
                  </td>
                  <td className="px-3 py-2">
                    {c.duplicates.length
                      ? c.duplicates.map((d) => (
                          <div key={d.repo}>
                            <span className="font-mono">{d.repo}</span>{" "}
                            <span className="text-muted-foreground">— {d.note}</span>
                          </div>
                        ))
                      : "—"}
                  </td>
                  <td className="px-3 py-2">{c.permission}</td>
                  <td className="px-3 py-2">{c.evidence}</td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {c.failures.join(" · ") || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function WorkspacePanel({ children }: { children: ReactNode }) {
  return <div className="min-w-0">{children}</div>;
}

export type { SiteEvidence };
