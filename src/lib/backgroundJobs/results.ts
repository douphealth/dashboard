/**
 * Shapes of what the email Worker collects while the app is closed, and the KV keys they live
 * under (the MC_BRIEFING_KV namespace shared with the Pages site). Pure: no I/O, Worker-safe.
 *
 * Every collected payload is sealed with the scheduler secret (DIGEST_CRON_SECRET), like the
 * data snapshot. The job state is plain JSON and holds no data, only times, cursors and errors.
 */
import type { AudienceReading, WatchTerm } from "@/lib/db";

export const COLLECT_CONFIG_KEY = "collect-config:v1";
export const JOBS_STATE_KEY = "jobs-state:v1";
export const PAID_LEDGER_KEY = "paid-ledger:v1";

export const JOB_NAMES = ["feeds", "mentions", "audience", "siteHealth", "bing", "signals"] as const;
export type JobName = (typeof JOB_NAMES)[number];
export const collectedKey = (job: JobName) => `collected:${job}:v1`;

/**
 * What the Worker may collect, written (sealed) by the site whenever the owner's browser
 * refreshes the email snapshot. Only names, URLs and rule settings: never credentials or notes.
 */
export interface CollectConfig {
  version: 1;
  at: string;
  /** Enabled trend sources with a verified feed URL (the Worker never crawls for feeds). */
  feeds: { id: string; name: string; url: string; feedUrl: string; topics: string[]; memberIds: string[]; lastCheckedAt?: string }[];
  /** Enabled watch rules, grouped as on the Mentions page. */
  watches: {
    id: string; term: string; type: WatchTerm["type"]; anchors: string[]; negatives: string[]; aliases: string[]; mutedHosts: string[];
    memberIds: string[]; lastCheckedAt?: string; lastPaidAt?: string; target?: string;
  }[];
  /** Only unreviewed external URLs returned by enabled search/feed rules, never owner notes. */
  pending?: { termId: string; url: string; title: string; firstSeenAt: string; provider: string }[];
  /** Tracked social profiles. */
  audience: { id: string; platform: string; url: string; lastCheckedAt?: string }[];
  /** Active portfolio websites, for the unattended site health check. */
  sites: { id: string; name: string; url: string; topic?: string }[];
  /** Every portfolio host: their pages are never external mentions, and Bing is read only for them. */
  ownedHosts: string[];
}

export interface JobState {
  /** Units (sources, rules, profiles, sites) already done in the current pass. */
  done?: string[];
  passStartedAt?: string;
  lastRunAt?: string;
  lastCompletedAt?: string;
  lastError?: string | null;
}
export type JobsState = { version: 1; jobs: Partial<Record<JobName, JobState>> };

export interface CollectedFeedItem {
  sourceId: string;
  title: string;
  url: string;
  source?: string;
  sourceUrl?: string;
  summary?: string;
  publishedAt: string;
  firstSeenAt: string;
}
export interface CollectedFeeds {
  at: string;
  sources: Record<string, { checkedAt: string; success?: string; count?: number; feedUrl: string | null; error: string | null; memberIds: string[] }>;
  items: CollectedFeedItem[];
}

export interface CollectedMentionItem {
  articleProof?: import("../signals/model").ArticleProof;
  termId: string;
  term: string;
  title: string;
  url: string;
  alternateUrls?: string[];
  source?: string;
  sourceUrl?: string;
  summary?: string;
  publishedAt?: string;
  firstSeenAt: string;
  fetchedAt: string;
  verification: "exact-domain" | "exact-handle" | "anchored-name" | "exact-brand" | "search-only";
  verificationReason: string;
  confidence: "high" | "medium" | "low";
  matchedAnchors: string[];
  retrievalProviders: string[];
  corroborationCount: number;
}
export interface CollectedMentions {
  at: string;
  terms: Record<string, { checkedAt: string; success?: string; count?: number; providers?: Array<{name: string; ok: boolean; count: number; error?: string; success?: string}>; checked: boolean; error: string | null; paidUsed: boolean; memberIds: string[]; term: string }>;
  items: CollectedMentionItem[];
}

/** A reading as the collector returns it, with the profile URL it was read from. */
export type CollectedReading = Omit<AudienceReading, "id"> & { sourceUrl: string; action?: string; errorCode?: string };
export interface CollectedAudience {
  at: string;
  accounts: Record<string, { checkedAt: string; success?: string; sourceUrl?: string; trusted: boolean; status: string; evidence?: string; action?: string; errorCode?: string }>;
  /** Identity-verified readings only: the latest per profile identity and UTC day, 45 days kept. */
  readings: CollectedReading[];
}

/** One site check. "unknown" means the probe could not tell (timeout, challenge page), never "down". */
export type SiteCheckName = "homepage" | "noindex" | "robots";
export interface SiteCheck {
  state: "pass" | "fail" | "unknown";
  detail: string;
  /** Consecutive failing probes; an alert needs two, so one blip never raises it. */
  failures: number;
  firstFailedAt?: string;
}
export interface SiteHealth {
  websiteId: string;
  name: string;
  url: string;
  host: string;
  checkedAt: string;
  checks: Record<SiteCheckName, SiteCheck>;
}
export interface CollectedSiteHealth {
  at: string;
  sites: Record<string, SiteHealth>;
}

export interface BingHostDigest {
  host: string;
  property: string;
  checkedAt: string;
  range: { start: string; end: string };
  clicks: number;
  impressions: number;
  previousClicks: number;
  previousImpressions: number;
  /** Latest crawl figures, when Bing returned them. */
  inIndex: number | null;
  errors5xx: number | null;
  error: string | null;
}
export interface CollectedBing {
  at: string;
  /** Why nothing could be read (no key, Bing refused); null when the account list loaded. */
  error: string | null;
  hosts: Record<string, BingHostDigest>;
}

export interface CollectedBundle {
  signals?: import("../signals/model").Desk | null;
  feeds?: CollectedFeeds | null;
  mentions?: CollectedMentions | null;
  audience?: CollectedAudience | null;
  siteHealth?: CollectedSiteHealth | null;
  bing?: CollectedBing | null;
}
