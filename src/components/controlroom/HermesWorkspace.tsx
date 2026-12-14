import type { ReactNode } from "react";
import type { Tone } from "@/lib/controlRoom/model";
import type {
  HermesIntegration,
  HermesProblem,
  HermesSpend,
  HermesWorkspace as HermesData,
} from "@/lib/controlRoom/types";
import { AdapterPill, ExtLink, Missing, Num, Pill, SectionTitle, SourceLine } from "./ui";

const PROBLEM_TITLE: Record<HermesProblem, string> = {
  not_configured: "Hermes not configured",
  unreachable: "Hermes unreachable",
  refused: "Hermes refused the read token",
  bad_response: "Hermes answered with something other than its API",
};

/** VERIFIED is shown as good only because Hermes said so; anything else is never green. */
const HEALTH_TONE: Record<string, Tone> = {
  VERIFIED: "good",
  DEGRADED: "warn",
  FAILED: "bad",
  NOT_CONFIGURED: "neutral",
  UNVERIFIED: "unknown",
};
const SEVERITY_TONE: Record<string, Tone> = { CRITICAL: "bad", WARNING: "warn" };
const BLOCKERS_SHOWN = 5;
/** Hermes' /v1/system/status lists at most 10 items of each kind. */
const STATUS_LIST_CAP = 10;
const capped = (n: number) => `${n}${n >= STATUS_LIST_CAP ? "+" : ""}`;

function Card({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0 rounded-xl border border-border p-3">
      <SectionTitle id={id}>{title}</SectionTitle>
      {children}
    </section>
  );
}

function Unavailable() {
  return (
    <p className="text-sm text-muted-foreground">
      Unavailable: Hermes did not answer for this section.
    </p>
  );
}

function usd(value: string | null): string | null {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2);
}

function Spend({ spend }: { spend: HermesSpend }) {
  const spent = usd(spend.usd);
  const limit = usd(spend.limitUsd);
  return (
    <div className="space-y-1 text-sm">
      <p>
        <span className="text-muted-foreground">Priced spend: </span>
        <strong className="tabular-nums">{spent === null ? "not reported" : `${spent} USD`}</strong>
        {limit === null ? (
          <span className="text-muted-foreground"> (no daily USD limit set)</span>
        ) : (
          <span> of {limit} USD daily limit</span>
        )}
      </p>
      <p>
        <span className="text-muted-foreground">Tokens: </span>
        <strong>
          <Num value={spend.tokens} />
        </strong>
        {spend.limitTokens === null ? (
          <span className="text-muted-foreground"> (no daily token limit set)</span>
        ) : (
          <span>
            {" "}
            of <Num value={spend.limitTokens} /> daily limit
          </span>
        )}
      </p>
      <p className="text-muted-foreground">
        Model calls made: <Num value={spend.calls} />
        {spend.unpricedCalls !== null && spend.unpricedCalls > 0 && (
          <> · {spend.unpricedCalls} unpriced (tokens only, no USD)</>
        )}
      </p>
    </div>
  );
}

function Integration({ item }: { item: HermesIntegration }) {
  const scope = item.scope === "*" || item.scope === "global" ? "" : ` (${item.scope})`;
  return (
    <li className="min-w-0 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill tone={HEALTH_TONE[item.status] ?? "unknown"}>{item.status}</Pill>
        <span className="min-w-0 break-words text-sm font-semibold">
          {item.integration}
          <span className="font-normal text-muted-foreground">{scope}</span>
        </span>
      </div>
      {item.detail && (
        <p className="mt-0.5 break-words text-xs text-muted-foreground">{item.detail}</p>
      )}
    </li>
  );
}

export function HermesWorkspace({
  hermes,
  savedAt,
  error,
  loading,
}: {
  hermes: HermesData | null;
  savedAt: number | null;
  error: string | null;
  loading: boolean;
}) {
  if (!hermes) {
    if (loading) return <p className="text-sm text-muted-foreground">Reading Hermes…</p>;
    return (
      <Missing
        title={error ? "Hermes unreachable" : "Hermes not read yet"}
        why={error ?? "The control room has not read Hermes in this session."}
        next="Refresh. If it persists, see Connections."
        owner="hermes"
      />
    );
  }
  if (hermes.problem) {
    return (
      <div className="space-y-2">
        <Missing
          title={PROBLEM_TITLE[hermes.problem]}
          why={hermes.adapter.errors.join(" · ") || "Hermes could not be read."}
          next={hermes.adapter.remediation ?? "See Connections."}
          owner="hermes"
        />
        {hermes.consoleUrl && hermes.problem !== "not_configured" && (
          <ExtLink href={hermes.consoleUrl}>Open the Hermes console</ExtLink>
        )}
      </div>
    );
  }
  const blockers = hermes.blockers;
  const missions = hermes.topMissions;
  const approvals = hermes.approvals;
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <AdapterPill adapter={hermes.adapter} savedAt={savedAt} />
        <span>As of {hermes.generatedAt ?? "unknown time"}</span>
        {hermes.consoleUrl && <ExtLink href={hermes.consoleUrl}>Hermes console</ExtLink>}
      </div>
      {error && (
        <p className="break-words text-xs text-destructive">
          The last refresh failed ({error}); this is the previous read.
        </p>
      )}
      {hermes.adapter.state === "partial" && (
        <p className="break-words text-xs text-warning">
          Partly read: {hermes.adapter.errors.join(" · ")}
        </p>
      )}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Card title="Blockers" id="hermes-blockers">
          {blockers === null ? (
            <Unavailable />
          ) : blockers.length === 0 ? (
            <p className="text-sm">None reported by Hermes.</p>
          ) : (
            <>
              <p className="text-sm font-semibold">
                {blockers.length} {blockers.length === 1 ? "blocker" : "blockers"}
              </p>
              <ul className="mt-1 space-y-1.5">
                {blockers.slice(0, BLOCKERS_SHOWN).map((b, i) => (
                  <li key={`${b.code}-${i}`} className="min-w-0">
                    <Pill tone={SEVERITY_TONE[b.severity] ?? "neutral"}>{b.severity}</Pill>{" "}
                    <span className="break-words text-sm font-semibold">{b.code}</span>
                    {b.detail && (
                      <p className="break-words text-xs text-muted-foreground">{b.detail}</p>
                    )}
                  </li>
                ))}
              </ul>
              {blockers.length > BLOCKERS_SHOWN && (
                <SourceLine>
                  {blockers.length - BLOCKERS_SHOWN} more in the Hermes console.
                </SourceLine>
              )}
            </>
          )}
        </Card>
        <Card title="Approvals waiting" id="hermes-approvals">
          {approvals === null ? (
            <Unavailable />
          ) : (
            <div className="space-y-1">
              <p className="text-2xl font-bold tabular-nums">
                {approvals.count}
                {approvals.capped ? "+" : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                Prioritized opportunities waiting for your decision.
              </p>
              {hermes.consoleUrl && (
                <ExtLink href={hermes.consoleUrl}>Decide in the Hermes console</ExtLink>
              )}
            </div>
          )}
        </Card>
        <Card title="Top missions" id="hermes-missions">
          {missions === null ? (
            <Unavailable />
          ) : missions.length === 0 ? (
            <p className="text-sm">
              No open missions (nothing prioritized, authorized or executing).
            </p>
          ) : (
            <ol className="space-y-2">
              {missions.map((m, i) => (
                <li key={m.opportunityId} className="min-w-0">
                  <p className="break-words text-sm font-semibold">
                    {i + 1}. {m.title}
                  </p>
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Pill tone={m.state === "PRIORITIZED" ? "warn" : "neutral"}>{m.state}</Pill>
                    <span className="break-all">{m.siteId}</span>
                    <span>
                      · priority <Num value={m.priority} format="dec1" />
                    </span>
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Card>
        <Card title="Model spend today (UTC)" id="hermes-spend">
          {hermes.spend === null ? <Unavailable /> : <Spend spend={hermes.spend} />}
        </Card>
        <Card title="Integration health" id="hermes-health">
          {hermes.integrations === null ? (
            <Unavailable />
          ) : hermes.integrations.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Unknown: Hermes has not run an integration probe yet.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {hermes.integrations.map((h) => (
                <Integration key={`${h.integration}/${h.scope}`} item={h} />
              ))}
            </ul>
          )}
          <SourceLine>VERIFIED only where a real Hermes probe succeeded.</SourceLine>
        </Card>
        <Card title="Running now" id="hermes-running">
          {hermes.running === null ? (
            <Unavailable />
          ) : (
            <p className="text-sm">
              {capped(hermes.running.analyses)} analyses · {capped(hermes.running.modelCalls)} model
              calls · {capped(hermes.running.writes)} writes
              {hermes.running.killSwitch === true && (
                <>
                  {" "}
                  · <Pill tone="bad">Kill switch on</Pill>
                </>
              )}
            </p>
          )}
        </Card>
      </div>
      <SourceLine>
        Read-only, from the Hermes API (console summary, integration health, opportunities and
        system status). Decisions and changes happen in Hermes.
      </SourceLine>
    </div>
  );
}
