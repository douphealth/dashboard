/**
 * Growth Control Room contracts (control-room/1).
 *
 * Rules every type here encodes:
 * - `null` means "not observed", never zero. A measured zero is the number 0.
 * - Every number shown in the UI travels with a Provenance (source, endpoint, when the
 *   source produced it and when the control room fetched it).
 * - Status values are explicit: "unknown" is a first-class state, never rendered green.
 */

/** JSON passed through from a source unchanged (serializable across the server-function boundary). */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type RepoGroup =
  | "Indexation"
  | "AEO/SEO"
  | "Content"
  | "Affiliate"
  | "Backlinks"
  | "AI Orchestration"
  | "Publishing"
  | "Website Apps"
  | "Operations";

export const REPO_GROUPS: readonly RepoGroup[] = [
  "Indexation",
  "AEO/SEO",
  "Content",
  "Affiliate",
  "Backlinks",
  "AI Orchestration",
  "Publishing",
  "Website Apps",
  "Operations",
];

export type RepoRole = "engine" | "site" | "app" | "tool" | "ops" | "config" | "fork";

export interface RegistryLink {
  url: string;
  kind: "site" | "dashboard" | "app" | "preview";
  /** Where the audit found this URL (file:line, config, live check). */
  evidence: string;
  /** HTTP status seen by the 2026-12-11 audit (after redirects); null when the audit could not reach it. */
  auditStatus: number | null;
}

export interface RegistryRepo {
  repo: string;
  group: RepoGroup;
  role: RepoRole;
  sites: string[];
  visibility: "public" | "private";
  archived: boolean;
  fork: boolean;
  /** "code": a clone was inspected; "metadata": only GitHub metadata was available. */
  inspected: "code" | "metadata";
  /** Workflow files found in .github/workflows at audit time. */
  workflows: string[];
  links: RegistryLink[];
  capabilities: string[];
  /** The canonical repo of this repo's duplicate family. */
  variantOf?: string;
  outOfScope?: boolean;
  note?: string;
  description?: string;
}

export interface Provenance {
  source: string;
  endpoint: string;
  /** When the source produced the data (e.g. Index Engine summary.generated_at); null when unknown. */
  observedAt: string | null;
  /** When the control room read it. */
  fetchedAt: string;
}

export type AdapterState = "live" | "partial" | "not_connected" | "error";

export interface AdapterStatus {
  id: "github" | "index-engine" | "coordination" | "deployments" | "hermes";
  label: string;
  state: AdapterState;
  fetchedAt: string;
  /** What is wrong, in owner language. */
  errors: string[];
  /** The exact next step that fixes a not_connected/error state. */
  remediation: string | null;
  /** Names of server settings this adapter reads (never values). */
  settings: string[];
}

// ---------------------------------------------------------------- GitHub launchpad

export interface WorkflowRunSummary {
  name: string;
  status: string;
  conclusion: string | null;
  url: string;
  createdAt: string | null;
  branch: string | null;
}

export type RunState = "ok" | "no_runs" | "not_checked" | "unavailable";

export interface RepoLiveState {
  repo: string;
  visibility: "public" | "private";
  archived: boolean;
  fork: boolean;
  pushedAt: string | null;
  defaultBranch: string | null;
  description: string | null;
  homepage: string | null;
  runState: RunState;
  latestRun: WorkflowRunSummary | null;
  runError?: string;
}

export interface LaunchpadStatus {
  adapter: AdapterStatus;
  repos: Record<string, RepoLiveState>;
  /** Repos GitHub returned that the registry does not classify yet. */
  unclassified: string[];
  /** Registry repos GitHub did not return (renamed, deleted or not visible to the token). */
  missingFromGitHub: string[];
}

// ---------------------------------------------------------------- deployments

export interface DeploymentCheck {
  url: string;
  status: number | null;
  finalUrl: string | null;
  /** The check ended on a sign-in wall (Cloudflare Access or the app's own /login). */
  gated: boolean;
  checkedAt: string;
  ms: number | null;
  error?: string;
}

export interface DeploymentHealth {
  adapter: AdapterStatus;
  checks: Record<string, DeploymentCheck>;
}

// ---------------------------------------------------------------- Index Engine evidence

export interface WindowMetric {
  now: number | null;
  prev: number | null;
  /** Percent change, null when either side is missing or prev is 0. */
  pct: number | null;
  verdict: string | null;
  window: { now: [string, string]; prev: [string, string] } | null;
  daysReportedNow: number | null;
  daysReportedPrev: number | null;
  /** Both windows have every day reported; false means the sums are partial and must not be trended. */
  complete: boolean;
}

export interface SiteEvidence {
  site: string;
  disabled: boolean;
  urls: number | null;
  indexed: number | null;
  blocked: number | null;
  /** URLs not blocked by a technical/indexability state (eligible canonical candidates). */
  eligible: number | null;
  /** indexed / eligible, null when either is unknown or eligible is 0. */
  eligibleCoverage: number | null;
  counts: Record<string, number>;
  googleClicks: WindowMetric | null;
  googleImpressions: WindowMetric | null;
  bingClicks: WindowMetric | null;
  wpLogin: boolean | null;
  setupGaps: string[];
  gscProperty: string | null;
  tableAt: string | null;
  opportunities: Json;
  recovery: Json;
  revivalHeadline: string | null;
  diagnosis: string[];
}

export interface RankedAction {
  id: string;
  site: string | null;
  kind: string;
  src: string | null;
  url: string | null;
  title: string | null;
  query: string | null;
  position: number | null;
  /** Expected extra clicks per 28 days (point estimate) and its credible range. */
  gain: number | null;
  clicksLo: number | null;
  clicksHi: number | null;
  effortMin: number | null;
  risk: string | null;
  calibrated: boolean;
  strict: boolean;
  list: string;
  rank: number | null;
  moneyLo: number | null;
  moneyHi: number | null;
  currency: string | null;
}

export interface IndexEngineEvidence {
  adapter: AdapterStatus;
  prov: Provenance | null;
  generatedAt: string | null;
  fullRunAt: string | null;
  sites: SiteEvidence[];
  ranked: {
    clicks: RankedAction[];
    money: Record<string, RankedAction[]>;
    noEstimate: number | null;
    method: Json;
  };
  ledger: Json;
  experiment: Json;
  verification: Json;
  revenue: Json;
  runner: Json;
  activity: Json;
  /** Open alerts counted by severity, from /api/state; null when not read. */
  alerts: {
    high: number;
    warn: number;
    items: {
      kind: string;
      site: string | null;
      title: string;
      severity: string;
      at: string | null;
    }[];
  } | null;
}

export interface UrlRow {
  url: string;
  bucket: string | null;
  reason: string | null;
  action: string | null;
  httpStatus: number | null;
  canonicalState: string | null;
  canonical: string | null;
  noindex: boolean | null;
  inSitemap: boolean | null;
  googleVerdict: string | null;
  googleCoverage: string | null;
  inspectedAt: string | null;
  lastCrawl: string | null;
  gscClicks: number | null;
  gscImpr: number | null;
  gscAt: string | null;
  bingClicks: number | null;
  words: number | null;
  title: string | null;
  linkedAt: string | null;
  cause: string | null;
  confidence: string | null;
  causeAction: string | null;
}

export interface UrlTable {
  adapter: AdapterStatus;
  site: string;
  prov: Provenance | null;
  rows: UrlRow[];
  truncated: boolean;
}

// ---------------------------------------------------------------- coordination

export type CoordKind = "bing" | "indexnow" | "inspect" | "edit";

export interface CoordClaim {
  kind: CoordKind;
  url: string | null;
  day: string;
  exact: boolean;
  postId: string | null;
}

export interface CoordFile {
  repo: string;
  domain: string;
  updated: string | null;
  acts: CoordKind[];
  covers: CoordKind[];
  claims: CoordClaim[];
}

export type PublisherState = "published" | "none" | "invalid" | "unreachable";

export interface EditConflict {
  domain: string;
  url: string;
  repos: string[];
  days: string[];
}

export interface DomainCoordination {
  domain: string;
  publishers: {
    repo: string;
    state: PublisherState;
    updated: string | null;
    claims: number;
    covers: CoordKind[];
    acts: CoordKind[];
  }[];
  /** Same URL edited by two or more engines within the conflict window. */
  conflicts: EditConflict[];
  /** "coordinated" only when every engine known to edit this domain publishes complete edit claims. */
  verdict: "coordinated" | "uncoordinated";
  reasons: string[];
  /** AEO's committed overlap report for this domain, when present. */
  overlapReport: {
    day: string | null;
    windowDays: number | null;
    submittedByBoth: number | null;
    inspectedByBoth7d: number | null;
    postsEditedByBoth: number | null;
    postsEditedByBoth3d: number | null;
  } | null;
}

export interface CoordinationState {
  adapter: AdapterStatus;
  windowDays: number;
  domains: DomainCoordination[];
}

// ---------------------------------------------------------------- Hermes control plane

/** Why Hermes could not be read; null when the summary was read. */
export type HermesProblem = "not_configured" | "unreachable" | "refused" | "bad_response";

export interface HermesBlocker {
  code: string;
  severity: string;
  detail: string;
}

export interface HermesMission {
  opportunityId: string;
  title: string;
  siteId: string;
  state: string;
  priority: number | null;
  target: string | null;
}

export interface HermesIntegration {
  integration: string;
  scope: string;
  /** As Hermes reports it: VERIFIED, DEGRADED, FAILED, NOT_CONFIGURED or UNVERIFIED. */
  status: string;
  detail: string | null;
  checkedAt: string | null;
  lastVerifiedAt: string | null;
}

export interface HermesSpend {
  /** Priced spend in USD as Hermes reports it (a decimal string); unpriced calls add none. */
  usd: string | null;
  tokens: number | null;
  calls: number | null;
  /** Charged calls Hermes could not price; null when this Hermes does not report it. */
  unpricedCalls: number | null;
  limitUsd: string | null;
  limitTokens: number | null;
}

export interface HermesRunning {
  analyses: number;
  modelCalls: number;
  writes: number;
  killSwitch: boolean | null;
}

export interface HermesWorkspace {
  adapter: AdapterStatus;
  problem: HermesProblem | null;
  /** `${HERMES_API_URL}/console`, only when HERMES_API_URL is a valid https URL. */
  consoleUrl: string | null;
  generatedAt: string | null;
  /** Each section is null when Hermes did not answer for it (never zero-filled). */
  blockers: HermesBlocker[] | null;
  topMissions: HermesMission[] | null;
  /** PRIORITIZED opportunities waiting for a decision; capped when the listing limit was hit. */
  approvals: { count: number; capped: boolean } | null;
  integrations: HermesIntegration[] | null;
  spend: HermesSpend | null;
  running: HermesRunning | null;
}
