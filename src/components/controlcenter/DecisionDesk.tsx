import { useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight, Check, ClipboardPlus, RefreshCw } from "lucide-react";
import { stableBootstrapId } from "@/lib/bootstrapIdentity";
import { db, type AudienceAccount } from "@/lib/db";
import { markCloudRecordDirty, queueCloudPush } from "@/lib/cloudSync";
import { archiveStreamItems, captureStreamItem } from "@/lib/controlCenter";
import type { audienceMeasurementSummary } from "@/lib/audienceMeasurements";
import { bareHost } from "@/lib/intelligenceRunQuality";
import type { StreamItemGroup } from "@/lib/intelligencePresentation";
import {
  DAY,
  freshQueries,
  type Check as SourceCheck,
  type Decision,
  type EventStory,
  type Opportunity,
  type Referral,
} from "@/lib/signals/model";
import type { Signals } from "@/hooks/useSignalDesk";

const number = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
const stamp = (time?: string) =>
  time && Number.isFinite(Date.parse(time))
    ? new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "unknown";
const signed = (n: number) => (n > 0 ? "+" : "") + number(n);
const linkClass =
  "inline-flex max-w-full items-center gap-1 break-all font-medium text-primary underline underline-offset-2";
const note = "text-xs leading-relaxed text-muted-foreground";
const box = "min-w-0 rounded-2xl border border-border bg-card p-4 [overflow-wrap:anywhere]";

export function SourceStatus({
  signals,
  scope,
}: {
  signals: Signals;
  scope: SourceCheck["scope"];
}) {
  const [issuesOnly, setIssuesOnly] = useState(false);
  const rows = signals.checks.filter((r) => r.scope === scope);
  const needs = (r: SourceCheck) =>
    r.error || r.partial || !r.success || Date.now() - Date.parse(r.success) > 2 * DAY;
  const issues = rows.filter(needs),
    shown = issuesOnly ? issues : rows;
  const [limit, setLimit] = useState(12);
  return (
    <section className={box} aria-label="Source status">
      <details>
        <summary className="cursor-pointer text-sm font-semibold">
          Source status{" "}
          <span className="ml-1 font-normal text-muted-foreground">
            {signals.loading
              ? "Checking…"
              : rows.length
                ? `${rows.length} checks · ${issues.length} need attention`
                : "No checks reported"}
          </span>
        </summary>
        {!!rows.length && (
          <div className="mt-3 space-y-3">
            <p className={note}>
              Counts reflect each source’s last successful check, not lifetime totals. A partial
              response may omit records.
            </p>
            <label className="inline-flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={issuesOnly}
                onChange={(e) => setIssuesOnly(e.target.checked)}
              />{" "}
              Needs attention only
            </label>
            <ul className="divide-y divide-border">
              {shown.slice(0, limit).map((r, i) => (
                <li
                  className="grid gap-1 py-2 text-xs sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
                  key={r.provider + r.subject + i}
                >
                  <div className="min-w-0">
                    <strong>{r.provider}</strong>
                    <p className={note}>{r.subject}</p>
                  </div>
                  <div>
                    <p>
                      Last success: {stamp(r.success)} ·{" "}
                      {r.count === undefined ? "Count unknown" : `${number(r.count)} items`}
                    </p>
                    <p className={note}>
                      Checked {stamp(r.attempted)}
                      {r.partial ? " · Partial coverage" : ""}
                    </p>
                    {r.error && (
                      <p className="text-warning">
                        {r.error}
                        {r.retryAt ? ` · retry after ${stamp(r.retryAt)}` : ""}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {shown.length > limit && (
              <button
                className="btn-secondary"
                type="button"
                onClick={() => setLimit((n) => n + 25)}
              >
                Show more checks
              </button>
            )}
          </div>
        )}
      </details>
      {signals.warning && (
        <p className="mt-2 text-xs leading-relaxed text-warning">{signals.warning}</p>
      )}
    </section>
  );
}
const queryText = (q: Opportunity) =>
  `${q.query} · position ${number(q.position)} · ${number(q.impressions)} impressions · ${q.weeklyBaseline === null ? "prior baseline unavailable" : `${number(q.weeklyBaseline)} previous weekly average`} · week ending ${q.end}`;

async function createPublication(decision: Decision) {
  const { siteId, site, action, page, topic, queries, urls, demand } = decision;
  if (!siteId || action === "Ignore") throw new Error("Missing publication target");
  const id = await stableBootstrapId(
    "decision-task-v1",
    JSON.stringify([
      siteId,
      topic.trim().toLowerCase(),
      queries[0]?.end || demand?.at.slice(0, 10),
    ]),
  );
  const result = await db.transaction("rw", db.tasks, async () => {
    const old = await db.tasks.get(id);
    if (old) return old.deletedAt ? ("trash" as const) : ("exists" as const);
    await db.tasks.add({
      id,
      title: `${action}${page ? "" : " on"} ${topic} · ${site}`,
      description: [
        page
          ? `Review the existing page: ${page}`
          : "Check existing pages for overlap before drafting. No matching URL was returned.",
        ...queries.map(queryText),
        demand
          ? `${demand.keyword} · ${demand.market} · monthly volume ${demand.volume ?? "unknown"} · Trends index ${demand.interest ?? "unknown"}`
          : "",
        ...urls.slice(0, 12),
      ]
        .filter(Boolean)
        .join("\n"),
      linkedProject: siteId,
      priority: "medium",
      status: "todo",
      category: "Research",
      area: "work",
      inbox: true,
      dueDate: "",
      subtasks: [],
      tags: ["intelligence", "industry"],
      createdAt: new Date().toISOString(),
    });
    return "created" as const;
  });
  if (result === "created") {
    markCloudRecordDirty("tasks", id);
    queueCloudPush();
  }
  return result;
}

function ActionButton({
  label,
  run,
}: {
  label: string;
  run: () => Promise<"created" | "exists" | "trash" | void>;
}) {
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={label === "Ignore" ? "btn-secondary" : "btn-primary"}
      disabled={busy || done}
      onClick={async () => {
        setBusy(true);
        try {
          const result = await run();
          if (result === "trash")
            return toast.info("Existing task is in Trash. Restore it to continue.");
          setDone(true);
          toast.success(
            result === "created"
              ? "Task saved to Captures"
              : result === "exists"
                ? "Already captured"
                : "Story archived",
          );
        } catch {
          toast.error("Could not save your decision. Refresh and retry.");
        } finally {
          setBusy(false);
        }
      }}
    >
      {done ? <Check size={14} /> : label !== "Ignore" ? <ClipboardPlus size={14} /> : null}
      {done ? "Saved" : busy ? "Saving…" : label}
    </button>
  );
}

function Publication({ decision: d }: { decision: Decision }) {
  return (
    <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
      <div className="min-w-0">
        <p className="text-sm font-semibold">
          {d.action === "Update post" ? "Update post: " : "Write new post on "}
          {d.topic}
        </p>
        {d.page ? (
          <a
            className={linkClass + " text-xs"}
            href={d.page}
            target="_blank"
            rel="noopener noreferrer"
          >
            {d.page}
            <ArrowUpRight size={13} />
          </a>
        ) : (
          <p className={note}>No page returned. Check {d.site} for existing coverage first.</p>
        )}
      </div>
      <ActionButton run={() => createPublication(d)} label="Create task" />
    </div>
  );
}

export function PublicationQueue({ signals }: { signals: Signals }) {
  const [site, setSite] = useState(""),
    [limit, setLimit] = useState(4);
  const list = freshQueries(signals.desk).filter((q) => !site || q.siteId === site);
  const ready = list.filter((q) => q.weeklyBaseline !== null),
    explore = list.filter((q) => q.weeklyBaseline === null);
  const reported = signals.checks.filter(
    (c) =>
      c.provider.startsWith("Search Console") &&
      c.success &&
      Date.now() - Date.parse(c.success) < 2 * DAY,
  );
  return (
    <section className={box + " space-y-3"} aria-label="What to publish this week">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-primary">SEARCH CONSOLE · WEB</p>
          <h2 className="text-lg font-semibold">What to publish this week</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            className="min-h-10 max-w-full rounded-xl border border-border bg-background px-3 text-xs"
            aria-label="Filter opportunities by site"
            value={site}
            onChange={(e) => {
              setSite(e.target.value);
              setLimit(4);
            }}
          >
            <option value="">All active sites</option>
            {signals.active.map((s) => (
              <option key={s.id} value={s.id}>
                {bareHost(s.url)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-secondary"
            disabled={!signals.active.length || signals.loading || signals.refreshing}
            onClick={() => void signals.refresh()}
          >
            <RefreshCw size={14} className={signals.refreshing ? "animate-spin" : ""} />
            {signals.refreshing ? "Checking…" : "Check queries"}
          </button>
        </div>
      </div>
      <p className={note}>
        Positions 8–30 · 7 final days vs. weekly average of the preceding 28. Search Console returns
        top rows only (up to 5,000 per report); missing terms are not zeros.
      </p>
      {!ready.length && (
        <p className="rounded-xl bg-muted/50 p-3 text-sm">
          {signals.loading
            ? "Loading search opportunities…"
            : !signals.active.length
              ? "Add an active website to check search demand."
              : reported.some(
                    (row) =>
                      !site ||
                      signals.active.some((s) => s.id === site && bareHost(s.url) === row.subject),
                  )
                ? "No confirmed rises in the returned rows."
                : "No recent query report for this view. Check queries or review source status."}
        </p>
      )}
      {ready.slice(0, limit).map((q) => (
        <article key={q.siteId + q.query + q.end} className="space-y-2 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <span className="intel-pill" data-tone="success">
              {q.growth !== null ? signed(q.growth * 100) + "%" : "Above measured baseline"}
            </span>
            <strong>{q.host}</strong>
            <span>Position {number(q.position)}</span>
            <span>
              {number(q.impressions)} impressions vs {number(q.weeklyBaseline!)}/week
            </span>
            <span className="text-muted-foreground">Through {q.end}</span>
          </div>
          <Publication
            decision={{
              siteId: q.siteId,
              site: q.host,
              queries: [q],
              action: q.page ? "Update post" : "Write new post",
              topic: q.query,
              page: q.page,
              reason: "Rising impressions",
              outlets: 0,
              newOutlets: 0,
              baseline: null,
              urls: [],
            }}
          />
        </article>
      ))}
      {ready.length > limit && (
        <button type="button" className="intel-link-button" onClick={() => setLimit((n) => n + 8)}>
          Show more opportunities ({ready.length - limit})
        </button>
      )}
      {!!explore.length && (
        <details>
          <summary className="cursor-pointer text-xs font-medium">
            Explore {explore.length} queries without a comparable baseline · not confirmed rising
          </summary>
          <ul className={note + " mt-2 space-y-2"}>
            {explore.map((q) => (
              <li key={q.siteId + q.query}>
                {q.host} · {queryText(q)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function EventAction({ story }: { story: EventStory }) {
  const d = story.decision;
  return (
    <div className="mx-1 space-y-2 rounded-b-xl border border-t-0 border-border bg-muted/30 p-3 [overflow-wrap:anywhere]">
      <div className={note}>
        <strong>{d.site || d.queries[0]?.host || "No site matched"}</strong>
        {story.discoveryProvider && ` · ${story.discoveryProvider}`} · {d.outlets} publisher domains
        · {d.newOutlets} new in 24h ·{" "}
        {d.baseline === null
          ? "building 7-day baseline"
          : `${number(d.baseline)}/day in prior 7 days`}{" "}
        (observed coverage)
        <p>{d.reason}</p>
        {d.queries.map((q) => (
          <p key={q.query}>{queryText(q)}</p>
        ))}
        {d.demand && (
          <p>
            {d.demand.keyword} · {d.demand.market} · {d.demand.volume ?? "unknown"} monthly searches
            · Trends {d.demand.interest ?? "unknown"}/100 · {stamp(d.demand.at)}
          </p>
        )}
        {d.urls.length > 1 && (
          <details>
            <summary className="cursor-pointer">Review {d.urls.length} sources</summary>
            {d.urls
              .filter((url) => /^https?:\/\//i.test(url))
              .map((url) => (
                <div key={url}>
                  <a className={linkClass} href={url} target="_blank" rel="noopener noreferrer">
                    {url}
                  </a>
                </div>
              ))}
          </details>
        )}
      </div>
      {story.status === "active" &&
        (d.action === "Ignore" ? (
          <ActionButton label="Ignore" run={() => archiveStreamItems(story.memberIds)} />
        ) : (
          <Publication decision={d} />
        ))}
    </div>
  );
}
export function MentionEvidence({ item }: { item: StreamItemGroup }) {
  const p = item.articleProof;
  return (
    <div className="mx-1 space-y-2 rounded-b-xl border border-t-0 border-border bg-muted/30 p-3 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <span className={note}>
        {item.discoveryProvider || "Discovery"} · {p ? stamp(p.checkedAt) : "Body check pending"}
      </span>
      {p?.outcome === "body" && p.sentence ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="intel-pill" data-tone="success">
              {p.origin === "post" ? "Verified post" : "Verified article"}
            </span>
            <span className="intel-pill">Estimated tone: {p.tone}</span>
            {p.linked === false ? (
              <strong>Mentions you without a link to {p.target}</strong>
            ) : p.linked ? (
              "Links to " + p.target
            ) : (
              "Link status unknown"
            )}
          </div>
          <blockquote className="border-l-2 border-primary/40 pl-3">{p.sentence}</blockquote>
          {p.linked === false && p.target && item.status === "active" && (
            <div className="flex flex-wrap items-center gap-3">
              <ActionButton
                label="Request link"
                run={() => captureStreamItem(item.id, item.memberIds, "request-link")}
              />
              <span className={note}>Creates a review task. Nothing is sent.</span>
            </div>
          )}
        </div>
      ) : (
        <p>
          {p?.outcome === "link-only" ? "Link only · " : "Unverified · "}
          {p?.reason || "No matching body sentence confirmed."}
        </p>
      )}
    </div>
  );
}

type AudienceSummary = ReturnType<typeof audienceMeasurementSummary>;
function comparison(period: AudienceSummary["week"]) {
  if (!period) return "Not enough history";
  if (period.rounded)
    return `${signed(period.rounded.low)} to ${signed(period.rounded.high)} (rounded)`;
  return signed(period.value) + (period.percent === null ? "" : ` (${signed(period.percent)}%)`);
}
export function AudienceSignal({
  summary,
  account,
  traffic,
}: {
  summary: AudienceSummary;
  account: AudienceAccount;
  traffic?: Referral;
}) {
  const { week, month, latest, suddenDrop } = summary;
  const e = latest?.engagement;
  const referral = traffic?.profileUrl === account.url ? traffic : undefined;
  const fresh = referral && Date.now() - Date.parse(referral.at) < 2 * DAY;
  const visitors = fresh ? referral.visitors : null;
  const low =
    summary.current &&
    visitors !== null &&
    latest &&
    latest.followers! >= 1000 &&
    visitors / latest.followers! <= 0.001;
  return (
    <div className="mt-2 space-y-1 rounded-xl border border-border bg-muted/30 p-3 text-xs leading-relaxed whitespace-normal [overflow-wrap:anywhere]">
      {account.lastError === "api-not-configured" && <strong>Not connected</strong>}
      {suddenDrop && (
        <p className="font-semibold text-destructive">
          Sudden drop · {signed(summary.delta!)} since previous reading
        </p>
      )}
      <p>
        <strong>7d</strong> {comparison(week)} · <strong>30d</strong> {comparison(month)}
      </p>
      {e && (
        <p>
          Latest {e.sample} posts{e.views !== undefined ? ` · ${number(e.views)} views` : ""}
          {e.likes !== undefined ? ` · ${number(e.likes)} likes` : ""}
          {e.reposts !== undefined ? ` · ${number(e.reposts)} reposts` : ""}
          {e.impressions !== undefined ? ` · ${number(e.impressions)} impressions` : ""}
        </p>
      )}
      {latest?.engagementError && <p className="text-warning">{latest.engagementError}</p>}
      <p>
        <strong>GA4</strong> ·{" "}
        {visitors === null ? "Visitors unknown" : `${number(visitors)} tagged visitors`}
        {referral
          ? ` · ${referral.start} to ${referral.end} · ${referral.source} / ${referral.campaign}${fresh ? "" : " · stale"}`
          : " · no account-level report"}
      </p>
      {low && (
        <p className="font-medium text-warning">
          Low referral yield (≤1 per 1,000 followers). Check campaign tags before shifting effort.
        </p>
      )}
    </div>
  );
}
