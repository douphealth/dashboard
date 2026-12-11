/**
 * Capability ownership matrix (audit 2026-12-11).
 *
 * One authoritative owner per capability. "duplicates" are other repos that implement the
 * same action today; the control room shows them so the owner can retire or fence them.
 * "evidence" separates what the audit saw in code from what committed receipts/logs show ran.
 * Nothing here is inferred from a repository name.
 */
export type Permission =
  | "read-only"
  | "proposes (owner approves)"
  | "writes after approval"
  | "writes autonomously"
  | "writes autonomously (scheduled)";

export interface Capability {
  id: string;
  label: string;
  owner: string;
  duplicates: { repo: string; note: string }[];
  contract: string;
  permission: Permission;
  freshness: string;
  evidence: "receipts in repo" | "code only" | "docs claim" | "unknown";
  failures: string[];
}

export const CAPABILITY_AUDITED_AT = "2026-12-11";

export const CAPABILITIES: readonly Capability[] = [
  {
    id: "url_state",
    label: "URL discovery, indexability and Google/Bing verdicts",
    owner: "index-engine",
    duplicates: [
      { repo: "growthscribe-os", note: "Reports page health from its own Supabase copy" },
    ],
    contract: "Index Engine KV summary + site:<domain> tables (evidence_schema 2)",
    permission: "read-only",
    freshness: "Daily full run on the owner's PC; table_at per site",
    evidence: "docs claim",
    failures: [
      "Runs only while the owner's Windows PC is on; hosted runner is off (hosted-runner.yml gated by vars.HOSTED_RUNNER)",
      "9 daily runs died in November 2026 (README); run reaper added 30 Nov",
    ],
  },
  {
    id: "inspection_quota",
    label: "URL Inspection API quota",
    owner: "index-engine",
    duplicates: [
      {
        repo: "aeo-optimization",
        note: "Inspects the same properties (787 URLs inspected by both within 7 days, 30-day window)",
      },
      {
        repo: "amazon-optimization",
        note: "Up to ~1,900 inspections per property; publishes no claims, so index-engine cannot count them",
      },
    ],
    contract: "portfolio-coord/1 kind=inspect + dashboard quota_ledger",
    permission: "writes autonomously (scheduled)",
    freshness: "Per run",
    evidence: "receipts in repo",
    failures: [
      "quota_ledger.external is never written (sibling spend not recorded)",
      "Amazon claims invisible (no data/coord)",
    ],
  },
  {
    id: "submission",
    label: "IndexNow and Bing URL submission",
    owner: "index-engine",
    duplicates: [
      {
        repo: "aeo-optimization",
        note: "Daily Bing submissions and IndexNow (1,912 URLs submitted by both over 30 days)",
      },
      { repo: "amazon-optimization", note: "IndexNow" },
      { repo: "growthpilot-ai", note: "IndexNow on by default" },
    ],
    contract: "portfolio-coord/1 kind=bing|indexnow",
    permission: "writes autonomously (scheduled)",
    freshness: "Per run",
    evidence: "receipts in repo",
    failures: ["Three to four engines submit the same URLs"],
  },
  {
    id: "on_page_edits",
    label: "Post edits (titles, meta, content, schema)",
    owner: "aeo-optimization",
    duplicates: [
      {
        repo: "amazon-optimization",
        note: "812 claims_rewritten saves on gearuptofit.com (4 and 7 Dec 2026)",
      },
      {
        repo: "alexios-hermes-control-plane",
        note: "Writes title/content via /wp-json/wp/v2; STAGING writes not gated",
      },
      {
        repo: "hermes-config-001",
        note: "Hermes cron monetization writer and bulk rewrite on the same sites",
      },
      { repo: "wise-scribe-engine-d79d3d82", note: "Browser tool with WordPress app passwords" },
      { repo: "sota-god-mode-003-love", note: "Browser tool with WordPress app passwords" },
    ],
    contract: "portfolio-coord/1 kind=edit (only aeo publishes it)",
    permission: "writes autonomously (scheduled)",
    freshness: "Hourly (aeo)",
    evidence: "receipts in repo",
    failures: [
      "226 posts edited by both aeo and amazon in 30 days; 749 gearuptofit posts re-saved 1-9 Dec (index-engine content_churn)",
      "No shared lock honoured by all writers; amazon and Hermes publish no claims",
    ],
  },
  {
    id: "internal_links",
    label: "Internal links",
    owner: "index-engine",
    duplicates: [
      { repo: "aeo-optimization", note: "Also writes internal links" },
      {
        repo: "internal-link-automation",
        note: "Suggests links; stores WordPress passwords behind an allow-all policy",
      },
      { repo: "backlink-command-center", note: "Suggestions only" },
    ],
    contract: "Index Engine link_proposals (D1) with approve/undo",
    permission: "proposes (owner approves)",
    freshness: "Per run",
    evidence: "docs claim",
    failures: [
      "gearuptofit.com and affiliatemarketingforsuccess.com have no WordPress password on the PC (9 Dec 2026)",
    ],
  },
  {
    id: "prune",
    label: "Noindex, 301 and consolidation",
    owner: "index-engine",
    duplicates: [
      { repo: "aeo-optimization", note: "prune_noindex enabled on 4 sites (no write yet)" },
    ],
    contract: "Index Engine prune_proposals (D1), owner approval",
    permission: "writes after approval",
    freshness: "Per run",
    evidence: "docs claim",
    failures: [
      "Seven gearuptofit pages with 246-762 impressions were noindexed (found 9 Dec 2026)",
    ],
  },
  {
    id: "measurement",
    label: "Intervention measurement (ledger, holdout, DiD)",
    owner: "index-engine",
    duplicates: [
      {
        repo: "alexios-hermes-control-plane",
        note: "outcomes.py: absent GSC rows become zeros; baseline not finalized; no controls",
      },
      {
        repo: "traffic-growth-engine",
        note: "Prototype experiments table without controls; nothing creates experiments",
      },
    ],
    contract: "intervention.v1 + summary.results.ledger / summary.experiment",
    permission: "read-only",
    freshness: "Cells due at t+H+3 days",
    evidence: "code only",
    failures: [
      "ledger/results: an absent after-window row reads as 0 with no empty-response guard",
      "Interventions and the full ledger live only in the PC's SQLite",
    ],
  },
  {
    id: "affiliate",
    label: "Affiliate optimisation and product boxes",
    owner: "amazon-optimization",
    duplicates: [
      { repo: "basic-app-canvas", note: "AmzWP Automator (canonical of 8 AmzWP variants)" },
      { repo: "sublime-cherish-zenith", note: "Separate AmzWP rewrite with server-side AI" },
    ],
    contract: "None shared",
    permission: "writes autonomously (scheduled)",
    freshness: "Scheduled runs",
    evidence: "receipts in repo",
    failures: ["Repo and data/ folder are public although the dashboard is behind Access"],
  },
  {
    id: "outreach",
    label: "Backlink outreach",
    owner: "backlink-command-center",
    duplicates: [],
    contract: "None shared",
    permission: "writes autonomously (scheduled)",
    freshness: "Daily (cap 12 emails)",
    evidence: "receipts in repo",
    failures: [
      "161 contacted, 0 links won (committed counts)",
      "Search Console and Bing keys missing",
    ],
  },
  {
    id: "content_generation",
    label: "Long-form content generation",
    owner: "unassigned",
    duplicates: [
      { repo: "growthscribe-os", note: "Canonical of its family" },
      { repo: "sota-god-mode-003-love", note: "WP Content Optimizer Pro" },
      { repo: "edit-ace-engine", note: "Cycle AI content operations" },
      { repo: "wise-scribe-engine-d79d3d82", note: "Authority Engine" },
    ],
    contract: "None shared",
    permission: "writes after approval",
    freshness: "On demand",
    evidence: "code only",
    failures: ["Four overlapping writers with no shared claim format; owner decision needed"],
  },
  {
    id: "coordination",
    label: "Cross-engine claims, leases and cooldowns",
    owner: "index-engine",
    duplicates: [
      {
        repo: "aeo-optimization",
        note: "Authored portfolio-coord/1; publishes claims + overlap reports",
      },
      { repo: "amazon-optimization", note: "ACE shared URL lock (ace-locks branch)" },
    ],
    contract: "contracts/portfolio-coord.v1, lease.v1, intervention.v1, runner-lease.v1",
    permission: "read-only",
    freshness: "aeo hourly; index-engine coord-publish not yet running",
    evidence: "receipts in repo",
    failures: [
      "index-engine publishes no data/coord (coord-publish needs DASHBOARD_URL and ENGINE_TOKEN secrets)",
      "Four lock/claim mechanisms; no engine honours all of them",
      "A missing sibling file (404) is read as 'nothing to coordinate' by index-engine",
    ],
  },
  {
    id: "repo_inventory",
    label: "Repository, deployment and search-performance inventory",
    owner: "mission-control-21072026",
    duplicates: [
      { repo: "mission-control", note: "Older copy" },
      { repo: "my-new-mission-control-center", note: "Early SPA" },
      { repo: "alexios-mission-control", note: "Early SPA" },
      { repo: "growthscribe-os", note: "Its own growth command center" },
    ],
    contract: "Owner-gated server functions (Cloudflare Access / owner passcode)",
    permission: "read-only",
    freshness: "On open, cached 10-30 min",
    evidence: "code only",
    failures: [
      "GitHub tokens lack Actions: read (AUTONOMY_AUDIT_2026-11)",
      "Morning-briefing Worker never deployed (secrets unset)",
    ],
  },
];
