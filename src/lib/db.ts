// Enterprise-grade IndexedDB persistence layer using Dexie.js
// Replaces localStorage for all data — supports larger datasets, offline-first, and proper indexing.

import "./bc-polyfill";
import Dexie, { type Table } from "dexie";
import { installTaskChangeHooks } from "@/lib/taskChangeHooks";
import { secureUuid } from "@/lib/recordId";

// ─── Core Entity Types ─────────────────────────────────────────────────────────

export interface Website {
  id: string;
  name: string;
  url: string;
  wpAdminUrl: string;
  wpUsername: string;
  wpPassword: string;
  hostingProvider: string;
  hostingLoginUrl: string;
  hostingUsername: string;
  hostingPassword: string;
  category: string;
  status: "active" | "maintenance" | "down" | "archived";
  notes: string;
  plugins: string[];
  dateAdded: string;
  lastUpdated: string;
  favicon?: string;
  tags?: string[];
  /** Mission Control portfolio priority. */
  priority?: "critical" | "high" | "medium" | "low";
  /** Relative business importance, 0-100. */
  importance?: number;
  /** Human-readable niche / audience context. */
  niche?: string;
  /** Single most important outcome for this property. */
  primaryGoal?: string;
  /** Primary monetization model. */
  revenueModel?: string;
  /** Production apps/funnels connected to this property. */
  appUrls?: string[];
  /** Repositories that power this property's apps or systems. */
  githubRepos?: string[];
}

// ─── Evidence-backed SEO control-plane entities ───────────────────────────────
// These records intentionally contain optional metrics. An empty value means
// "not observed", never zero. This keeps the dashboard from presenting demo or
// inferred data as a real Search Console, analytics, crawl, or AI-visibility
// result.

export type SEODataSource = "gsc" | "bing" | "ga4" | "crawl" | "pagespeed" | "manual";
export type SEOProfileStatus = "not-configured" | "connected" | "stale" | "error";
export type SEOPriority = "critical" | "high" | "medium" | "low";

export interface SEOProfile {
  id: string;
  websiteId: string;
  priority: SEOPriority;
  gscProperty?: string;
  bingSiteUrl?: string;
  ga4Property?: string;
  primaryCountry?: string;
  targetLanguages?: string[];
  trackedQueries?: string[];
  syncStatus: SEOProfileStatus;
  lastSyncedAt?: string;
  syncError?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SEOSnapshot {
  id: string;
  websiteId: string;
  date: string;
  source: SEODataSource;
  periodDays?: number;
  clicks?: number;
  impressions?: number;
  ctr?: number;
  avgPosition?: number;
  sessions?: number;
  conversions?: number;
  indexedPages?: number;
  indexCoverage?: number;
  schemaValidPages?: number;
  canonicalIssues?: number;
  coreWebVitalsPassRate?: number;
  aiQueriesTracked?: number;
  aiMentions?: number;
  aiCitations?: number;
  sourceRef?: string;
  notes?: string;
  importedAt: string;
}

export type SEOQueryIntent =
  | "informational"
  | "commercial"
  | "transactional"
  | "navigational"
  | "local"
  | "unknown";

export interface SEOQueryObservation {
  id: string;
  websiteId: string;
  date: string;
  source: SEODataSource;
  query: string;
  url?: string;
  clicks?: number;
  impressions?: number;
  ctr?: number;
  avgPosition?: number;
  intent?: SEOQueryIntent;
  pageType?: string;
  serpFeatures?: string[];
  aeoReady?: boolean;
  geoRelevant?: boolean;
  sourceRef?: string;
  notes?: string;
  importedAt: string;
}

export type SEOIssueCategory =
  | "indexing"
  | "canonical"
  | "sitemap"
  | "schema"
  | "performance"
  | "content"
  | "internal-links"
  | "serp"
  | "aeo"
  | "geo"
  | "ai-visibility"
  | "other";
export type SEOIssueStatus = "open" | "in-progress" | "resolved" | "ignored";

export interface SEOIssue {
  id: string;
  websiteId: string;
  title: string;
  category: SEOIssueCategory;
  severity: SEOPriority;
  status: SEOIssueStatus;
  url?: string;
  observedAt: string;
  source: SEODataSource;
  evidence?: string;
  expectedMechanism?: string;
  rollback?: string;
  validation?: string;
  lastValidatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type SEOActionStatus =
  | "backlog"
  | "ready"
  | "in-progress"
  | "blocked"
  | "done"
  | "cancelled";

export interface SEOAction {
  id: string;
  websiteId: string;
  title: string;
  priority: SEOPriority;
  status: SEOActionStatus;
  rationale: string;
  expectedMechanism: string;
  rollback: string;
  validation: string;
  issueId?: string;
  source: "manual" | "issue" | "system";
  dueDate?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** When the linked task was first created (unindexed). A task the owner later deletes is never recreated. */
  taskCreatedAt?: string;
}

export type SEOChangeObject =
  | "page"
  | "site"
  | "schema"
  | "meta"
  | "route"
  | "internal-link"
  | "indexing"
  | "other";
export type SEOChangeStatus = "observed" | "validated" | "reverted";

export interface SEOChange {
  id: string;
  websiteId: string;
  occurredAt: string;
  source: SEODataSource;
  objectType: SEOChangeObject;
  url?: string;
  field: string;
  before: string;
  after: string;
  impact?: string;
  evidence?: string;
  status: SEOChangeStatus;
  createdAt: string;
}

export type SEOVisibilityEngine =
  | "google-ai-overview"
  | "bing-copilot"
  | "chatgpt"
  | "perplexity"
  | "gemini"
  | "manual";

export interface SEOVisibilityCheck {
  id: string;
  websiteId: string;
  checkedAt: string;
  engine: SEOVisibilityEngine;
  query: string;
  mentioned: boolean;
  cited: boolean;
  citedUrl?: string;
  evidence?: string;
  sourceRef?: string;
  status: "observed" | "verified";
  createdAt: string;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
  dueDate?: string; // optional date for subtask
  dueTime?: string; // optional HH:MM for subtask
}

export interface Task {
  id: string;
  title: string;
  priority: "critical" | "high" | "medium" | "low";
  status: "todo" | "in-progress" | "blocked" | "done";
  startDate?: string; // start of date range (YYYY-MM-DD)
  dueDate: string; // end date / due date (YYYY-MM-DD)
  category: string;
  description: string;
  linkedProject: string;
  subtasks: Subtask[];
  createdAt: string;
  completedAt?: string;
  tags?: string[];
  recurring?: boolean;
  recurringInterval?:
    | "daily"
    | "weekdays"
    | "weekly"
    | "biweekly"
    | "monthly"
    | "yearly"
    | "custom";
  recurringCustomDays?: number; // custom interval in days
  recurringEndType?: "never" | "date" | "count"; // when recurrence stops
  recurringEndDate?: string; // YYYY-MM-DD — if endType is 'date'
  recurringEndCount?: number; // N occurrences — if endType is 'count'
  recurringCompletedCount?: number; // how many times completed so far
  startTime?: string; // HH:MM — calendar time support
  endTime?: string; // HH:MM — calendar time support
  allDay?: boolean; // defaults to true if not set
  gcalEventId?: string; // Google Calendar event ID if pushed
  gtaskId?: string; // Google Tasks item ID if mirrored
  /** The Google Tasks list that item lives in. */
  gtaskListId?: string;
  /** Google's `updated` stamp for the item the last time both sides agreed. */
  gtaskUpdated?: string;
  /** Fingerprint of title, notes, due date and done-ness the last time both sides agreed. */
  gtaskHash?: string;
  /** Google's `updated` stamp for this task's calendar event the last time we wrote or read it. */
  gcalUpdated?: string;
  /** Fingerprint of the calendar event we last wrote for this task. */
  gcalHash?: string;
  /** When the user last edited this task (ISO). Settles conflicts between devices and Google. */
  updatedAt?: string;
  reminder?: "none" | "at-time" | "5min" | "15min" | "30min" | "1hr" | "2hr" | "1day";
  reminderFired?: boolean; // prevents re-firing
  /** Multiple reminders — each entry is a preset key or 'custom:MINUTES' */
  reminders?: string[];
  /** Tracks which reminders have fired (by index or key) */
  remindersFired?: string[];
  /** Review loop — last time this task was actively touched (YYYY-MM-DD) */
  touchedAt?: string;
  /** Parked out of the active list without deleting */
  archived?: boolean;
  archivedAt?: string;
  /** Manual Eisenhower override */
  important?: boolean;
  /** Planning semantics — snoozing NEVER rewrites the real deadline (dueDate). */
  notBefore?: string; // YYYY-MM-DD — hide from Now/Today until this date
  scheduledAt?: string; // YYYY-MM-DD — when the user intends to work on it
  reviewAt?: string; // YYYY-MM-DD — next review checkpoint
  /** Manual pin into TODAY's three commitments */
  committedOn?: string; // YYYY-MM-DD
  /** Estimated effort in minutes — drives the capacity check. */
  estimateMin?: number;
  /** Work blocks: when you intend to work. Moving a block never touches dueDate. */
  blocks?: WorkBlock[];
  /** Visibility filter only — NOT a permission. */
  area?: TaskArea;
  /** Captured with a title only; still needs a decision (date / block / drop). */
  inbox?: boolean;
  /** Soft delete — restorable from Trash for 30 days, then purged. */
  deletedAt?: string; // ISO timestamp
  /** Accountable person for shared work (free text for now). */
  owner?: string;
}

export type TaskArea = "personal" | "work";

export interface WorkBlock {
  id: string;
  date: string; // YYYY-MM-DD
  start: string; // HH:MM
  end: string; // HH:MM
  done?: boolean;
}

export interface GitHubRepo {
  metadataCheckedAt?: string;
  id: string;
  name: string;
  url: string;
  description: string;
  language: string;
  stars: number;
  forks: number;
  status: "active" | "stable" | "archived" | "paused";
  demoUrl: string;
  progress: number;
  topics: string[];
  lastUpdated: string;
  /** Mission Control portfolio priority. */
  priority?: "critical" | "high" | "medium" | "low";
  /** Relative business/operational importance, 0-100. */
  importance?: number;
  /** Verified or explicitly known work already in place. */
  doneSummary?: string;
  /** Highest-value remaining work or verification gap. */
  pendingSummary?: string;
  /** GitHub repository visibility captured by the portfolio inventory. */
  visibility?: "public" | "private" | "internal";
  /** Default Git branch captured by the portfolio inventory. */
  defaultBranch?: string;
  /** Repository size reported by GitHub, in KiB. */
  repoSizeKb?: number;
  /** URL of the dev platform where code was built (bolt.new, lovable, replit, aistudio, etc.) */
  devPlatformUrl?: string;
  /** URL of the deployment gateway (Cloudways, Vercel, Netlify, Railway, etc.) */
  deploymentUrl?: string;
  /** Editable Cloudflare Pages/Workers dashboard URL; association, not uptime proof. */
  cloudflareDashboardUrl?: string;
  /** Database connection info */
  dbType?:
    | "supabase"
    | "firebase"
    | "planetscale"
    | "neon"
    | "railway"
    | "mongodb"
    | "postgres"
    | "mysql"
    | "other";
  dbUrl?: string; // Database URL / connection string
  dbDashboardUrl?: string; // Dashboard link (e.g., Supabase dashboard URL)
  dbName?: string; // Database name or project name
  dbNotes?: string; // Additional DB notes
}

export interface BuildProject {
  id: string;
  name: string;
  platform: "bolt" | "lovable" | "replit" | "vercel" | "other";
  projectUrl: string;
  deployedUrl: string;
  description: string;
  techStack: string[];
  status: "ideation" | "building" | "testing" | "deployed";
  startedDate: string;
  lastWorkedOn: string;
  nextSteps: string;
  githubRepo: string;
  /** Optional Cloudflare dashboard link for the deployed application. */
  cloudflareDashboardUrl?: string;
  /** Parent content/business website that owns the funnel. */
  parentWebsite?: string;
  /** WordPress or site landing page that routes traffic into the app. */
  landingPage?: string;
  /** Additional live/canonical URLs for the same app. */
  alternateUrls?: string[];
  /** Portfolio priority used by Mission Control. */
  priority?: "critical" | "high" | "medium" | "low";
  /** Relative business importance from 0-100. */
  importance?: number;
  /** Human-friendly product name when it differs from the repo/build name. */
  productName?: string;
  /** Production portfolio grouping. */
  portfolioGroup?: "growth-app" | "tool" | "internal" | "experiment";
}

export interface LinkItem {
  kind?: "standard" | "affiliate";
  merchant?: string;
  network?: string;
  website?: string;
  campaign?: string;
  trackingId?: string;
  commissionNotes?: string;
  disclosure?: string;
  vertical?: string;
  linkType?: string;
  strategyStatus?: string;
  verdict?: string;
  httpStatus?: string;
  finalUrl?: string;
  trackingEvidence?: string;
  affiliateDashboard?: string;
  id: string;
  title: string;
  url: string;
  category: string;
  status: "active" | "archived";
  description: string;
  dateAdded: string;
  pinned: boolean;
  favicon?: string;
  tags?: string[];
}

export interface Note {
  kind?: "note" | "ai-prompt" | "family-schedule";
  category?: string;
  model?: string;
  variables?: string[];
  status?: "active" | "archived";
  id: string;
  title: string;
  content: string;
  color: string;
  pinned: boolean;
  tags: string[];
  attachmentDataUrl?: string;
  attachmentName?: string;
  attachmentMimeType?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Payment {
  id: string;
  title: string;
  amount: number;
  currency: string;
  type: "income" | "expense" | "invoice" | "subscription";
  status: "paid" | "pending" | "overdue" | "cancelled";
  category: string;
  from: string;
  to: string;
  dueDate: string;
  paidDate: string;
  recurring: boolean;
  recurringInterval: string;
  linkedProject: string;
  notes: string;
  createdAt: string;
  /** Provenance is recorded with each ledger item, never inferred from its title. */
  source?: "manual" | "email-receipt" | "email-invoice" | "stripe" | "bank" | "other";
  sourceRef?: string;
  sourceUrl?: string;
  evidenceStatus?: "confirmed" | "unverified";
  verifiedAt?: string;
  /** Optional last month (YYYY-MM) a recurring bill applies; later months exclude it. */
  endMonth?: string;
}

export interface Idea {
  id: string;
  title: string;
  description: string;
  category: string;
  priority: "high" | "medium" | "low";
  status: "spark" | "exploring" | "validated" | "building" | "parked";
  tags: string[];
  linkedProject: string;
  votes: number;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialVault {
  id: string;
  label: string;
  service: string;
  url: string;
  username: string;
  password: string; // encrypted
  apiKey: string; // encrypted
  notes: string;
  category: string;
  createdAt: string;
  tags?: string[];
}

export interface WidgetLayout {
  id: string;
  widgetId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  visible: boolean;
}

export interface UserSettings {
  id: string;
  userName: string;
  userRole: string;
  theme: "light" | "dark" | "sage" | "system";
  sidebarCollapsed: boolean;
  floatingCaptureDockVisible?: boolean;
  dashboardLayout: WidgetLayout[];
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  encryptionKey?: string;
  lastSync?: string;
  digestEmailEnabled?: boolean;
  digestEmailHour?: number;
  digestEmailTimezone?: string;
  digestEmailLastSnapshotAt?: string;
  digestEmailLastSentAt?: string;
  /** One-time migration marker for the 09:00 executive briefing schedule. */
  digestEmailScheduleVersion?: number;
  /** Account-synced sidebar order, hidden sections, categories and pins (row id "navigation"). */
  deviceStatus?: Record<string, { label: string; lastSyncAt?: string; lastBackupAt?: string; seenAt: string }>;
  /** Passphrase-wrapped vault keyring published by one device (row id "private-vault-<device>"). */
  vaultEnvelope?: { envelope: { version: 1; salt: string; iv: string; data: string }; createdAt: string; updatedAt: string; device: string };
  /** Vault keyring wrapped with the owner's one-time recovery code (row `vault-recovery`). */
  vaultRecovery?: { envelope: { version: 1; salt: string; iv: string; data: string }; createdAt: string; covers: string[] };
  navigationPreference?: { sidebarLayout?: unknown; pinnedSections: string[]; closedGroups: string[]; changedAt: string };
  /**
   * Stream identities pruned by retention, keyed by stream-v2 id (one per URL of
   * the row; mentions also by a "stream-v2-subject" id that ignores the rule's
   * anchors and exclusions). Row "intelligence-stream-tombstones" holds mentions
   * (id → prunedAt, never evicted); row "intelligence-trend-tombstones" holds
   * trend stories (id → last time a feed still listed it, or a later hold time
   * for a dated story). Stops a pruned story or mention from returning as new.
   */
  streamTombstones?: Record<string, string>;
  /** Provider resources deleted from this app (row "deleted-resources"); merged per key across devices. */
  deletedResources?: { marks: Record<string, number>; cleared: Record<string, number>; changedAt: string };
  /** Dedicated non-default settings rows retain independently synced starter-source choices. */
  bootstrapSeedPreference?: {
    collection: "feedSources" | "watchTerms";
    subject: string;
    dismissed: boolean;
    changedAt: string;
    revision: string;
  };
}

export interface CustomModule {
  id: string;
  name: string;
  icon: string;
  description: string;
  fields: {
    key: string;
    label: string;
    type: "text" | "url" | "number" | "date" | "select" | "tags" | "textarea" | "boolean";
    options?: string[];
  }[];
  data: Record<string, any>[];
  createdAt: string;
  order: number;
  visible: boolean;
  color?: string;
}

export interface HabitTracker {
  id: string;
  name: string;
  icon: string;
  frequency: "daily" | "weekly" | "monthly";
  completions: string[]; // ISO date strings
  streak: number;
  createdAt: string;
  color?: string;
}

// ─── Control Center (industry news, mentions, audience, reminders) ────────────

export interface FeedSource {
  id: string;
  name: string;
  url: string; // homepage or feed url
  feedUrl?: string; // resolved feed
  topics?: string[]; // optional topic phrases
  enabled: boolean;
  lastCheckedAt?: string;
  lastError?: string;
  /** When automatic feed discovery last found no feed; discovery pauses for 24 h. Not indexed. */
  discoveryFailedAt?: string;
  createdAt: string;
}

export type StreamKind = "industry" | "mention" | "newsletter";
export type StreamStatus = "active" | "archived";

export interface StreamItem {
  id: string;
  kind: StreamKind;
  title: string;
  url: string;
  /**
   * Canonical URLs of other copies of the same article merged into this row
   * (e.g. the Google News link of a publisher page). Not indexed; dedupe and
   * retention treat each one like `url`.
   */
  alternateUrls?: string[];
  source: string; // publisher/source name
  sourceUrl?: string; // publisher/source homepage when known
  sourceId?: string; // feedSources.id or watch term id
  summary?: string;
  aiSummary?: string;
  publishedAt: string; // ISO
  /** Whether publishedAt came from source metadata or is only the discovery timestamp. */
  dateBasis?: "published" | "discovered";
  discoveredAt: string; // ISO
  score: number; // 0-100 importance
  status: StreamStatus;
  matchedTerm?: string;
  articleProof?: import("./signals/model").ArticleProof;
  discoveryProvider?: string;
  matchedAnchors?: string[];
  verification?: "exact-domain" | "exact-handle" | "anchored-name" | "exact-brand" | "topic-search" | "feed" | "search-only";
  verificationReason?: string;
  confidence?: "high" | "medium" | "low";
  corroborationCount?: number;
  relevanceScore?: number;
  /** Where this evidence was collected. */
  evidenceType?:
    | "direct-feed"
    | "tracked-feed"
    | "google-news"
    | "bing-news"
    | "dataforseo"
    | "multi-news"
    | "bing-web"
    | "multi-provider"
    | "manual";
  read?: boolean;
}

export type WatchTermType = "name" | "brand" | "handle" | "domain";

export interface WatchTerm {
  id: string;
  term: string;
  type: WatchTermType;
  anchors?: string[]; // identity anchors that must co-occur
  negatives?: string[]; // false-positive contexts
  enabled: boolean;
  lastCheckedAt?: string;
  createdAt: string;
  lastError?: string;
  lastSuccessAt?: string;
  /** Recall-only spoken names ("Plantastic Haven"). Never part of the rule identity. */
  aliases?: string[];
  /** Portfolio website this rule monitors, when seeded from the website inventory. */
  websiteId?: string;
  /** Publisher hosts the owner muted for this rule. Never part of the rule identity. */
  mutedHosts?: string[];
  /** Last time a paid provider lookup ran for this rule (cost control). */
  lastPaidAt?: string;
}

export type AudiencePlatform =
  | "youtube"
  | "x"
  | "instagram"
  | "facebook"
  | "linkedin"
  | "threads"
  | "tiktok"
  | "github"
  | "bluesky";

export interface AudienceAccount {
  id: string;
  platform: AudiencePlatform;
  handle: string;
  url: string;
  label?: string;
  createdAt: string;
  lastCheckedAt?: string;
  lastStatus?: "ok" | "unavailable" | "limited";
  lastEvidence?: string;
  lastAction?: string;
  lastError?: string;
  lastSuccessAt?: string;
  /**
   * When the profile URL was last changed to a different URL or handle (not indexed). Readings
   * captured earlier are kept but not shown for this profile unless a later reading proves the
   * new URL is the same provider account.
   */
  identityChangedAt?: string;
}

export interface AudienceReading {
  engagement?: import("./signals/model").Engagement;
  engagementError?: string;
  id: string;
  accountId: string;
  capturedAt: string; // ISO
  followers: number | null; // null = unavailable (never a false zero)
  posts?: number | null;
  status: "ok" | "unavailable" | "limited";
  method?: "official-api" | "public-page" | "none";
  provider?: string;
  confidence?: "high" | "medium" | "low";
  evidence?: string;
  /** True when a compact public value such as 12.3K was expanded approximately. */
  approximate?: boolean;
  /** True only when the returned public page was tied to the requested profile identity. */
  identityVerified?: boolean;
  verifiedHandle?: string;
  providerAccountId?: string;
  metricSemantics?: "exact" | "rounded" | "approximate" | "unavailable";
}

export interface Reminder {
  id: string;
  title: string;
  notes?: string;
  remindAt: string; // ISO datetime
  recurrence?: "none" | "daily" | "weekly" | "monthly";
  /** Original wall-clock cadence, preserved through snoozes and month-end clamping. */
  recurrenceAnchorAt?: string;
  /** Canonical ISO occurrence already claimed for an app-open notification. */
  notifiedFor?: string;
  status: "pending" | "done" | "snoozed";
  sourceUrl?: string;
  createdAt: string;
}

// ─── Decision Center ─────────────────────────────────────────────────────────
// Every finding (SEO issue, mention, trend, sync failure, stale task) becomes a
// decision record. A decision always ends: acted, ignored (with a reason), or
// explicitly deferred. Nothing is allowed to rot silently.

// "cleared": the source no longer reports the problem (set automatically by the
// signal sweep). Older app versions simply do not list it.
export type DecisionStatus = "open" | "acted" | "ignored" | "later" | "cleared";
export type DecisionSource =
  | "seo"
  | "mention"
  | "audience"
  | "sync"
  | "task"
  | "payment"
  | "site"
  | "manual";

export interface Decision {
  id: string;
  title: string;
  context: string;
  source: DecisionSource;
  sourceRef?: string; // id of the originating finding
  websiteId?: string;
  severity: "critical" | "high" | "medium" | "low";
  recommendation?: string;
  options?: string[];
  status: DecisionStatus;
  /** Grouping key — identical findings collapse into one decision with a count. */
  groupKey: string;
  occurrences: number;
  /** How many times this came back after being resolved. */
  regressions?: number;
  /** Days of silence after resolution before the finding may resurface. */
  cooldownDays?: number;
  /** ISO datetime until which this decision stays suppressed. */
  cooldownUntil?: string;
  resolutionNote?: string;
  linkedTaskId?: string;
  deferUntil?: string; // YYYY-MM-DD when status = later
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  /** Local day (YYYY-MM-DD) the evidence was last observed. Unindexed; written at most daily. */
  lastSeenOn?: string;
  /** Set when this row was a cross-device copy of another finding (kept, never deleted). */
  mergedInto?: string;
  /**
   * Device-local provider findings (Cloudflare, WordPress, Search): time of the
   * newest reading that reported or cleared this. Unindexed. An older reading on
   * any device never clears or reopens it, so two devices never undo each other.
   */
  evidenceAt?: string;
}

// ─── Audit history ───────────────────────────────────────────────────────────

export interface AuditEntry {
  id: string;
  at: string; // ISO datetime
  action: "create" | "update" | "delete" | "decision" | "sync" | "import";
  collection: string;
  recordId: string;
  label: string;
  detail?: string;
  /** Snapshot of the record before the change — enables restore. */
  before?: any;
  device?: string;
}

// ─── Reliability indicators ──────────────────────────────────────────────────

export type SyncSourceId =
  | "cloud"
  | "google-calendar"
  | "wordpress"
  | "gsc"
  | "ga4"
  | "bing"
  | "feeds"
  | "audience";

export interface SyncHealth {
  id: SyncSourceId | string;
  label: string;
  status: "ok" | "partial" | "stale" | "error" | "not-configured" | "syncing";
  lastSuccessAt?: string;
  lastAttemptAt?: string;
  pending?: number;
  error?: string;
  detail?: string;
  /** JSON of the collector's last detailed run report (Mentions scan details). */
  report?: string;
}

// ─── Validation ledger ───────────────────────────────────────────────────────
// Every change that claims to fix something must prove it. Additive model —
// nothing else in the schema depends on it.

export type ValidationStatus = "pending" | "validating" | "monitoring" | "passed" | "failed";

export interface SyncJournalRow { key: string; operation: 'put' | 'delete'; changedAt: string; revision?: string }
export interface SyncMetaRow { id: string; completedAt: string }

export interface Validation {
  id: string;
  title: string;
  /** What the change was applied to — websiteId, repo id, payment id, ... */
  entityId?: string;
  entityLabel?: string;
  /** Originating action: seoAction id, task id, decision id, ... */
  actionId?: string;
  section?: string; // where clicking should navigate
  status: ValidationStatus;
  startedAt: string; // ISO
  reviewAt?: string; // YYYY-MM-DD — when proof is expected
  successCriteria?: string;
  evidence?: string;
  result?: string;
  validatedAt?: string;
  source?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Database Class ─────────────────────────────────────────────────────────────

class MissionControlDB extends Dexie {
  websites!: Table<Website>;
  seoProfiles!: Table<SEOProfile>;
  seoSnapshots!: Table<SEOSnapshot>;
  seoQueryObservations!: Table<SEOQueryObservation>;
  seoIssues!: Table<SEOIssue>;
  seoActions!: Table<SEOAction>;
  seoChanges!: Table<SEOChange>;
  seoVisibilityChecks!: Table<SEOVisibilityCheck>;
  tasks!: Table<Task>;
  repos!: Table<GitHubRepo>;
  buildProjects!: Table<BuildProject>;
  links!: Table<LinkItem>;
  notes!: Table<Note>;
  payments!: Table<Payment>;
  ideas!: Table<Idea>;
  credentials!: Table<CredentialVault>;
  settings!: Table<UserSettings>;
  customModules!: Table<CustomModule>;
  habits!: Table<HabitTracker>;
  feedSources!: Table<FeedSource>;
  streamItems!: Table<StreamItem>;
  watchTerms!: Table<WatchTerm>;
  audienceAccounts!: Table<AudienceAccount>;
  audienceReadings!: Table<AudienceReading>;
  reminders!: Table<Reminder>;
  decisions!: Table<Decision>;
  auditLog!: Table<AuditEntry>;
  syncHealth!: Table<SyncHealth>;
  validations!: Table<Validation>;
  syncJournal!: Table<SyncJournalRow>;
  syncMeta!: Table<SyncMetaRow>;

  constructor() {
    super("MissionControlDB");

    this.version(1).stores({
      websites: "id, name, status, category, dateAdded",
      tasks: "id, title, priority, status, dueDate, category, createdAt",
      repos: "id, name, status, language, lastUpdated",
      buildProjects: "id, name, platform, status, startedDate",
      links: "id, title, category, status, pinned, dateAdded",
      notes: "id, title, pinned, createdAt, updatedAt",
      payments: "id, type, status, category, dueDate, createdAt",
      ideas: "id, priority, status, votes, createdAt",
      credentials: "id, service, category, createdAt",
      settings: "id",
      customModules: "id, name, order, visible",
      habits: "id, name, frequency, createdAt",
    });

    this.version(2).stores({
      tasks: "id, title, priority, status, dueDate, category, createdAt, gcalEventId",
    });

    this.version(3).stores({
      seoProfiles: "id, websiteId, priority, syncStatus, updatedAt",
      seoSnapshots: "id, websiteId, date, source, [websiteId+date]",
      seoQueryObservations: "id, websiteId, date, source, query, url, [websiteId+date]",
      seoIssues: "id, websiteId, status, severity, category, observedAt",
      seoActions: "id, websiteId, status, priority, dueDate, updatedAt",
      seoChanges: "id, websiteId, occurredAt, status",
      seoVisibilityChecks: "id, websiteId, checkedAt, engine, mentioned, cited",
    });

    // Review loop reads tasks by staleness and archive state — index both.
    this.version(4).stores({
      tasks: "id, title, priority, status, dueDate, category, createdAt, gcalEventId, touchedAt",
    });

    // Control Center: industry news, brand mentions, audience, reminders.
    this.version(5).stores({
      feedSources: "id, name, url, enabled, createdAt",
      streamItems:
        "id, kind, status, publishedAt, discoveredAt, score, url, sourceId, [kind+status]",
      watchTerms: "id, term, type, enabled, createdAt",
      audienceAccounts: "id, platform, handle, createdAt",
      audienceReadings: "id, accountId, capturedAt, [accountId+capturedAt]",
      reminders: "id, status, remindAt, createdAt",
    });

    // Cockpit: Decision Center, audit history, reliability indicators.
    this.version(6).stores({
      decisions: "id, status, source, severity, websiteId, groupKey, createdAt, updatedAt",
      auditLog: "id, at, action, collection, recordId",
      syncHealth: "id, status, lastSuccessAt",
    });

    // Validation ledger: proof that shipped changes actually worked.
    this.version(7).stores({
      validations: "id, status, entityId, actionId, reviewAt, startedAt, updatedAt",
    });

    // Durable sync queue: independent from all record-backed cloud collections.
    this.version(8).stores({
      syncJournal: "key, changedAt",
      syncMeta: "id",
    });
  }
}

export const db = new MissionControlDB();
installTaskChangeHooks(db.tasks);

// ─── Migration from localStorage ─────────────────────────────────────────────

export async function migrateFromLocalStorage(): Promise<boolean> {
  try {
    const raw = localStorage.getItem("mission-control-data");
    if (!raw) return false;

    const data = JSON.parse(raw);
    const existing = await db.settings.get("default");
    if (existing) return false; // Already migrated

    // Migrate all entities
    if (data.websites?.length) await db.websites.bulkPut(data.websites);
    if (data.tasks?.length) await db.tasks.bulkPut(data.tasks);
    if (data.repos?.length) await db.repos.bulkPut(data.repos);
    if (data.buildProjects?.length) await db.buildProjects.bulkPut(data.buildProjects);
    if (data.links?.length) await db.links.bulkPut(data.links);
    if (data.notes?.length) await db.notes.bulkPut(data.notes);
    if (data.payments?.length) await db.payments.bulkPut(data.payments);
    if (data.ideas?.length) await db.ideas.bulkPut(data.ideas);
    if (data.credentials?.length) await db.credentials.bulkPut(data.credentials);

    // Migrate settings
    await db.settings.put({
      id: "default",
      userName: data.userName || "Alex",
      userRole: data.userRole || "Digital Creator & Developer",
      theme: (localStorage.getItem("mc-theme") as any) || "dark",
      sidebarCollapsed: false,
      dashboardLayout: [],
    });

    console.log("✅ Migrated from localStorage to IndexedDB");
    return true;
  } catch (e) {
    console.error("Migration failed:", e);
    return false;
  }
}

// ─── ID Generator ─────────────────────────────────────────────────────────────

export function genId(): string {
  return secureUuid();
}
