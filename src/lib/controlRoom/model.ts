/**
 * Pure view models for the Growth Control Room: launchpad rows, KPI strip and ranked actions.
 * Every value carries its source; anything not observed renders as unknown, never as zero or green.
 */
import { CAPABILITIES } from "./capabilities";
import type {
  CoordinationState,
  DeploymentCheck,
  DeploymentHealth,
  IndexEngineEvidence,
  LaunchpadStatus,
  RankedAction,
  RegistryRepo,
  RepoGroup,
  RepoLiveState,
  SiteEvidence,
} from "./types";

export const DORMANT_DAYS = 120;
export const DEFAULT_WEEKLY_INTERVENTIONS = 3;
/** Index Engine runs daily; a summary older than this is stale and is labelled so. */
export const EVIDENCE_STALE_HOURS = 36;

export type Lifecycle =
  "active" | "dormant" | "variant" | "archived" | "fork" | "outside" | "unclassified";
export type Tone = "good" | "warn" | "bad" | "unknown" | "neutral";

export interface Badge {
  label: string;
  tone: Tone;
  title: string;
}

export interface LaunchpadRow {
  repo: string;
  group: RepoGroup | "Unclassified";
  role: string;
  sites: string[];
  lifecycle: Lifecycle;
  variantOf: string | null;
  note: string | null;
  githubUrl: string;
  actionsUrl: string;
  primaryLink: { url: string; kind: string } | null;
  links: { url: string; kind: string; evidence: string }[];
  ci: Badge;
  deploy: Badge;
  pushedAt: string | null;
  lastCheck: string | null;
  capabilities: string[];
  visibility: "public" | "private" | "unknown";
}

const ageDays = (iso: string | null, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? (now - t) / 86_400_000 : null;
};

export function lifecycleOf(
  entry: RegistryRepo | null,
  live: RepoLiveState | null,
  now = Date.now(),
): Lifecycle {
  if (!entry) return "unclassified";
  if (live?.archived ?? entry.archived) return "archived";
  if (entry.fork) return "fork";
  if (entry.variantOf) return "variant";
  if (entry.outOfScope) return "outside";
  const age = ageDays(live?.pushedAt ?? null, now);
  if (age !== null && age > DORMANT_DAYS) return "dormant";
  return "active";
}

export function ciBadge(live: RepoLiveState | null, hasWorkflows: boolean): Badge {
  if (!live)
    return { label: "Unknown", tone: "unknown", title: "GitHub was not read for this repository" };
  if (live.runState === "not_checked") {
    return hasWorkflows
      ? { label: "Unknown", tone: "unknown", title: "Workflow runs were not read" }
      : { label: "No CI", tone: "neutral", title: "No workflow files at audit time" };
  }
  if (live.runState === "unavailable")
    return {
      label: "Unknown",
      tone: "unknown",
      title: live.runError || "Actions API unavailable for this repository",
    };
  if (live.runState === "no_runs" || !live.latestRun)
    return { label: "No runs", tone: "neutral", title: "No workflow runs on the default branch" };
  const r = live.latestRun;
  const when = r.createdAt ? ` · ${r.createdAt.slice(0, 16).replace("T", " ")} UTC` : "";
  if (r.status !== "completed")
    return { label: "Running", tone: "warn", title: `${r.name}: ${r.status}${when}` };
  if (r.conclusion === "success")
    return { label: "Passing", tone: "good", title: `${r.name}: success${when}` };
  if (r.conclusion === "skipped" || r.conclusion === "neutral")
    return { label: "Skipped", tone: "neutral", title: `${r.name}: ${r.conclusion}${when}` };
  return { label: "Failing", tone: "bad", title: `${r.name}: ${r.conclusion ?? "unknown"}${when}` };
}

export function deployBadge(check: DeploymentCheck | null | undefined): Badge {
  if (!check) return { label: "Unknown", tone: "unknown", title: "Not checked" };
  if (check.status === null)
    return { label: "Unreachable", tone: "bad", title: check.error || "No HTTP response" };
  const at = ` · checked ${check.checkedAt.slice(0, 16).replace("T", " ")} UTC`;
  if (check.status >= 200 && check.status < 400) {
    return check.gated
      ? { label: "Up · sign-in", tone: "good", title: `HTTP ${check.status}, sign-in wall${at}` }
      : {
          label: `Up · ${check.status}`,
          tone: "good",
          title: `HTTP ${check.status} at ${check.finalUrl ?? check.url}${at}`,
        };
  }
  return { label: `HTTP ${check.status}`, tone: "bad", title: `HTTP ${check.status}${at}` };
}

const PRIMARY_KIND_ORDER = ["site", "dashboard", "app", "preview"];

export function buildLaunchpadRows(
  registry: readonly RegistryRepo[],
  launchpad: LaunchpadStatus | null,
  deployments: DeploymentHealth | null,
  owner = "douphealth",
  now = Date.now(),
): LaunchpadRow[] {
  const rows: LaunchpadRow[] = [];
  const row = (entry: RegistryRepo | null, name: string): LaunchpadRow => {
    const live = launchpad?.repos[name] ?? null;
    const links = [...(entry?.links ?? [])].sort(
      (a, b) => PRIMARY_KIND_ORDER.indexOf(a.kind) - PRIMARY_KIND_ORDER.indexOf(b.kind),
    );
    const primary = links[0] ?? null;
    const checks = links
      .map((l) => deployments?.checks[l.url])
      .filter(Boolean) as DeploymentCheck[];
    const primaryCheck = primary ? deployments?.checks[primary.url] : null;
    const lastCheck =
      [live ? (launchpad?.adapter.fetchedAt ?? null) : null, ...checks.map((c) => c.checkedAt)]
        .filter((x): x is string => Boolean(x))
        .sort()
        .at(-1) ?? null;
    return {
      repo: name,
      group: entry?.group ?? "Unclassified",
      role: entry?.role ?? "unknown",
      sites: entry?.sites ?? [],
      lifecycle: lifecycleOf(entry, live, now),
      variantOf: entry?.variantOf ?? null,
      note: entry?.note ?? live?.description ?? null,
      githubUrl: `https://github.com/${owner}/${name}`,
      actionsUrl: `https://github.com/${owner}/${name}/actions`,
      primaryLink: primary ? { url: primary.url, kind: primary.kind } : null,
      links: links.map((l) => ({ url: l.url, kind: l.kind, evidence: l.evidence })),
      ci: ciBadge(live, (entry?.workflows.length ?? 0) > 0),
      deploy: primary
        ? deployBadge(primaryCheck)
        : { label: "No URL", tone: "neutral", title: "No verified deployment URL" },
      pushedAt: live?.pushedAt ?? null,
      lastCheck,
      capabilities: entry?.capabilities ?? [],
      visibility: live?.visibility ?? entry?.visibility ?? "unknown",
    };
  };
  for (const entry of registry) rows.push(row(entry, entry.repo));
  for (const name of launchpad?.unclassified ?? []) rows.push(row(null, name));
  return rows;
}

export interface LaunchpadFilter {
  query: string;
  site: string;
  groups: Set<string> | null;
  favoritesOnly: boolean;
  favorites: Set<string>;
  showRetired: boolean;
}

const RETIRED: Lifecycle[] = ["variant", "archived", "fork", "outside"];

export function filterLaunchpad(rows: LaunchpadRow[], f: LaunchpadFilter): LaunchpadRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.favoritesOnly && !f.favorites.has(r.repo)) return false;
    if (!f.showRetired && RETIRED.includes(r.lifecycle) && !f.favorites.has(r.repo) && !q)
      return false;
    if (f.site !== "all" && !r.sites.includes(f.site)) return false;
    if (f.groups && !f.groups.has(r.group)) return false;
    if (!q) return true;
    return (
      r.repo.toLowerCase().includes(q) ||
      r.group.toLowerCase().includes(q) ||
      r.sites.some((s) => s.includes(q)) ||
      r.capabilities.some((c) => c.includes(q)) ||
      (r.note ?? "").toLowerCase().includes(q)
    );
  });
}

// ---------------------------------------------------------------- KPI strip

export interface KpiValue {
  label: string;
  value: number | null;
  prev: number | null;
  format: "int" | "pct" | "hours";
  /** "partial" when some selected sites have no complete measurement. */
  coverage: "complete" | "partial" | "none";
  detail: string;
  source: string;
}

function sumWindow(sites: SiteEvidence[], pick: (s: SiteEvidence) => SiteEvidence["googleClicks"]) {
  let now = 0,
    prev = 0,
    measured = 0;
  for (const s of sites) {
    const w = pick(s);
    if (w && w.complete && w.now !== null && w.prev !== null) {
      now += w.now;
      prev += w.prev;
      measured++;
    }
  }
  return { now: measured ? now : null, prev: measured ? prev : null, measured };
}

export function buildKpis(
  evidence: IndexEngineEvidence | null,
  site: string,
  now = Date.now(),
): KpiValue[] {
  const all = (evidence?.sites ?? []).filter((s) => !s.disabled);
  const sites = site === "all" ? all : all.filter((s) => s.site === site);
  const n = sites.length;
  const coverage = (m: number): KpiValue["coverage"] =>
    m === 0 ? "none" : m < n ? "partial" : "complete";
  const src = evidence?.prov
    ? `Index Engine · ${evidence.prov.endpoint}`
    : "Index Engine (not connected)";
  const clicks = sumWindow(sites, (s) => s.googleClicks);
  const impr = sumWindow(sites, (s) => s.googleImpressions);
  let indexed = 0,
    eligible = 0,
    idxMeasured = 0;
  for (const s of sites) {
    if (s.indexed !== null && s.eligible !== null && s.eligible > 0) {
      indexed += s.indexed;
      eligible += s.eligible;
      idxMeasured++;
    }
  }
  const gen = evidence?.generatedAt ? Date.parse(evidence.generatedAt) : NaN;
  const ageH = Number.isFinite(gen) ? (now - gen) / 3_600_000 : null;
  return [
    {
      label: "Google clicks · 28 d",
      value: clicks.now,
      prev: clicks.prev,
      format: "int",
      coverage: coverage(clicks.measured),
      detail: n
        ? `${clicks.measured} of ${n} sites with two complete 28-day windows (final GSC data)`
        : "No Index Engine sites read",
      source: src,
    },
    {
      label: "Google impressions · 28 d",
      value: impr.now,
      prev: impr.prev,
      format: "int",
      coverage: coverage(impr.measured),
      detail: n
        ? `${impr.measured} of ${n} sites with two complete 28-day windows`
        : "No Index Engine sites read",
      source: src,
    },
    {
      label: "Eligible URLs indexed",
      value: idxMeasured ? indexed / eligible : null,
      prev: null,
      format: "pct",
      coverage: coverage(idxMeasured),
      detail: idxMeasured
        ? `${indexed.toLocaleString("en")} of ${eligible.toLocaleString("en")} URLs not blocked by noindex/redirect/canonical/errors`
        : "No triage counts",
      source: src,
    },
    {
      label: "Evidence age",
      value: ageH,
      prev: null,
      format: "hours",
      coverage: ageH === null ? "none" : "complete",
      detail:
        ageH === null
          ? "No Index Engine summary read"
          : ageH > EVIDENCE_STALE_HOURS
            ? `Stale: the daily run is overdue (summary ${evidence?.generatedAt})`
            : `Summary generated ${evidence?.generatedAt}`,
      source: src,
    },
  ];
}

// ---------------------------------------------------------------- ranked actions

export type ActionTier = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const TIER_LABEL: Record<ActionTier, string> = {
  1: "Evidence connection",
  2: "Technical / indexation blocker",
  3: "Search equity recovery",
  4: "Existing page with demand",
  5: "Content quality and internal links",
  6: "Coordination and safety",
  7: "Operations",
};

export interface ControlAction {
  id: string;
  tier: ActionTier;
  title: string;
  reason: string;
  site: string | null;
  url: string | null;
  owner: string;
  confidence: "high" | "medium" | "low";
  effortMin: number | null;
  risk: "low" | "medium" | "high";
  impact: { lo: number | null; hi: number | null; unit: string } | null;
  blockedBy: string[];
  next: string;
  validation: string;
  source: string;
}

const INDEX_OWNER = "index-engine";
const EDIT_OWNER = CAPABILITIES.find((c) => c.id === "on_page_edits")?.owner ?? "aeo-optimization";

function ownerForKind(kind: string): string {
  if (kind.startsWith("index") || kind.includes("equity") || kind.includes("recover"))
    return INDEX_OWNER;
  return EDIT_OWNER;
}

function tierForKind(kind: string): ActionTier {
  if (kind.includes("equity") || kind.includes("recover") || kind.includes("revival")) return 3;
  if (kind.startsWith("index")) return 2;
  if (kind === "low_ctr" || kind === "close_to_top" || kind === "engine_gap") return 4;
  return 5;
}

const KIND_TEXT: Record<string, string> = {
  low_ctr: "Rewrite title/snippet: high impressions, low CTR",
  close_to_top: "Lift a page ranking just below the top results",
  long_tail: "Cover a long-tail query the page already ranks for",
  engine_gap: "Close a Google/Bing ranking gap",
  split: "Resolve query cannibalisation between pages",
  split_topic: "Consolidate pages competing for one topic",
};

function riskLevel(r: string | null): ControlAction["risk"] {
  return r === "high" ? "high" : r === "medium" ? "medium" : "low";
}

export function rankedToAction(
  a: RankedAction,
  evidence: IndexEngineEvidence,
  coordination: CoordinationState | null,
): ControlAction {
  const site = evidence.sites.find((s) => s.site === a.site) ?? null;
  const blockedBy: string[] = [];
  const owner = ownerForKind(a.kind);
  const writes = owner === EDIT_OWNER || a.kind.includes("link");
  if (writes && site?.wpLogin === false)
    blockedBy.push(`Index Engine has no working WordPress login for ${a.site}`);
  const dom = coordination?.domains.find((d) => d.domain === a.site);
  if (writes && dom?.verdict === "uncoordinated")
    blockedBy.push(`${a.site} is uncoordinated: another engine may edit the same post`);
  if (a.strict)
    blockedBy.push(`${a.site} is a strict site: owner approval required for every change`);
  const label =
    KIND_TEXT[a.kind] ??
    (a.kind.startsWith("index_")
      ? `Indexation: ${a.kind.slice(6).replaceAll("_", " ")}`
      : a.kind.replaceAll("_", " "));
  const range =
    a.clicksLo !== null && a.clicksHi !== null
      ? `${Math.round(a.clicksLo)}–${Math.round(a.clicksHi)} extra clicks / 28 d`
      : "no credible range";
  return {
    id: "ie:" + a.id,
    tier: tierForKind(a.kind),
    title: label,
    reason: `Index Engine rank #${a.rank ?? "?"} (${a.list})${a.query ? ` for “${a.query}”` : ""}${a.position !== null ? ` at position ${a.position.toFixed(1)}` : ""}; estimate ${range}${a.calibrated ? " (calibrated)" : " (uncalibrated)"}.`,
    site: a.site,
    url: a.url,
    owner,
    confidence: a.calibrated ? "high" : a.clicksLo !== null && a.clicksLo > 0 ? "medium" : "low",
    effortMin: a.effortMin,
    risk: riskLevel(a.risk),
    impact: { lo: a.clicksLo, hi: a.clicksHi, unit: "clicks / 28 d" },
    blockedBy,
    next:
      owner === INDEX_OWNER
        ? "Open the page in Index Engine, confirm the diagnosis and approve its proposed fix"
        : `Prepare an exact title/content diff for ${a.url ?? "the page"} and hand it to ${owner} after approval`,
    validation:
      "Measured by Index Engine's ledger at 7/28/56 days on final GSC data against matched untouched pages",
    source: `Index Engine summary.ranked (${evidence.generatedAt ?? "unknown time"})`,
  };
}

export function buildActions(
  evidence: IndexEngineEvidence | null,
  coordination: CoordinationState | null,
  launchpad: LaunchpadStatus | null,
  deployments: DeploymentHealth | null,
  registry: readonly RegistryRepo[],
  site = "all",
  limit = DEFAULT_WEEKLY_INTERVENTIONS,
): ControlAction[] {
  const actions: ControlAction[] = [];
  const inSite = (s: string | null) => site === "all" || s === site;

  if (
    !evidence ||
    evidence.adapter.state === "not_connected" ||
    evidence.adapter.state === "error"
  ) {
    actions.push({
      id: "connect:index-engine",
      tier: 1,
      title: "Connect Index Engine evidence (read-only)",
      reason:
        "Without it the control room cannot see URL state, Search Console windows or Index Engine's ranked work, so it ranks nothing.",
      site: null,
      url: null,
      owner: "mission-control-21072026",
      confidence: "high",
      effortMin: 15,
      risk: "low",
      impact: null,
      blockedBy: evidence?.adapter.errors ?? [],
      next:
        evidence?.adapter.remediation ??
        "Set INDEX_ENGINE_READ_TOKEN on the Index Engine Worker and this Pages project",
      validation: "Connections shows Index Engine live and the evidence age is under 36 h",
      source: "Connections",
    });
  }

  // Sites that are down are crawl blockers before anything else.
  for (const entry of registry) {
    for (const link of entry.links) {
      if (link.kind !== "site") continue;
      const c = deployments?.checks[link.url];
      // A public homepage must answer 2xx/3xx; 4xx/5xx or no answer blocks crawling. Sign-in walls are expected for apps, not sites.
      if (!c || c.gated || (c.status !== null && c.status < 400)) continue;
      const dom = entry.sites[0] ?? null;
      if (!inSite(dom)) continue;
      actions.push({
        id: "down:" + link.url,
        tier: 2,
        title: `Site not answering: ${new URL(link.url).hostname}`,
        reason:
          c.status === null
            ? `No HTTP response (${c.error ?? "unknown error"}).`
            : `HTTP ${c.status} on the homepage.`,
        site: dom,
        url: link.url,
        owner: entry.repo,
        confidence: "high",
        effortMin: 15,
        risk: "low",
        impact: null,
        blockedBy: [],
        next: "Check hosting and the Worker routes for this host; re-run the check",
        validation: "Deployment check returns 2xx",
        source: `Deployment check ${c.checkedAt}`,
      });
    }
  }

  if (
    evidence &&
    evidence.adapter.state !== "not_connected" &&
    evidence.adapter.state !== "error"
  ) {
    for (const a of evidence.alerts?.items ?? []) {
      if (a.severity !== "high" || !inSite(a.site)) continue;
      const equity = a.kind.includes("equity");
      actions.push({
        id: "alert:" + a.kind + ":" + (a.site ?? "") + ":" + a.at,
        tier: equity ? 3 : 2,
        title: a.kind.replaceAll("_", " "),
        reason: a.title,
        site: a.site,
        url: null,
        owner: INDEX_OWNER,
        confidence: "high",
        effortMin: null,
        risk: "medium",
        impact: null,
        blockedBy: [],
        next: "Open the alert in Index Engine and follow its exact steps",
        validation: "The alert resolves on Index Engine's next run",
        source: `Index Engine alert (${a.at ?? "time unknown"})`,
      });
    }
    const ranked = [...evidence.ranked.clicks, ...Object.values(evidence.ranked.money).flat()];
    const seen = new Set<string>();
    for (const a of ranked) {
      if (seen.has(a.id) || !inSite(a.site)) continue;
      seen.add(a.id);
      actions.push(rankedToAction(a, evidence, coordination));
    }
  }

  for (const d of coordination?.domains ?? []) {
    if (!inSite(d.domain) || !d.conflicts.length) continue;
    const repos = [...new Set(d.conflicts.flatMap((c) => c.repos))].map((r) => r.split("/")[1]);
    actions.push({
      id: "coord:" + d.domain,
      tier: 6,
      title: `Stop overlapping edits on ${d.domain}`,
      reason: `${d.conflicts.length} URL(s) edited by ${repos.join(" and ")} within ${coordination?.windowDays ?? 3} days (portfolio-coord/1 claims).`,
      site: d.domain,
      url: d.conflicts[0]?.url ?? null,
      owner: EDIT_OWNER,
      confidence: "high",
      effortMin: 30,
      risk: "low",
      impact: null,
      blockedBy: d.reasons.filter((r) => r.includes("publishes no claims")),
      next: `Confirm ${EDIT_OWNER} as the single edit owner for ${d.domain} and pause scheduled edits in the other engines for this domain`,
      validation: "Next coordination read shows 0 URLs edited by two engines within the window",
      source: "portfolio-coord/1 files on GitHub",
    });
  }

  for (const [name, live] of Object.entries(launchpad?.repos ?? {})) {
    const entry = registry.find((r) => r.repo === name);
    if (!entry || entry.role !== "engine" || live.latestRun?.status !== "completed") continue;
    if (live.latestRun.conclusion !== "failure") continue;
    if (site !== "all" && !entry.sites.includes(site)) continue;
    actions.push({
      id: "ci:" + name,
      tier: 7,
      title: `Engine workflow failing: ${name}`,
      reason: `${live.latestRun.name} concluded failure on ${live.latestRun.branch ?? "the default branch"}.`,
      site: null,
      url: live.latestRun.url,
      owner: name,
      confidence: "high",
      effortMin: 30,
      risk: "low",
      impact: null,
      blockedBy: [],
      next: "Open the run log and fix the first failing step",
      validation: "Latest run on the default branch succeeds",
      source: `GitHub Actions (${live.latestRun.createdAt ?? "time unknown"})`,
    });
  }

  const impactLo = (a: ControlAction) => (a.impact?.lo ?? 0) / Math.max(10, a.effortMin ?? 60);
  return actions
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        (a.blockedBy.length ? 1 : 0) - (b.blockedBy.length ? 1 : 0) ||
        impactLo(b) - impactLo(a),
    )
    .slice(0, limit);
}
