// ─── Signal sweep ────────────────────────────────────────────────────────────
// Turns saved signals into findings automatically while the app is open, so
// Today and the morning email no longer wait for a click on Findings.
//
// Safety rules:
// - one sweep at a time per device (module single-flight + a Web Lock across tabs)
// - at most every 30 minutes, recorded in the device-local syncMeta table
// - at most 10 new findings per pass, most severe first
// - findings only clear for sources read in full; device-local sources clear
//   only on positive evidence from this device, and only when that reading is
//   newer than every sighting of the finding on any device
// - an automatic pass waits until this device has pulled the cloud copy (in this
//   page session when an account is remembered here: its copy may be old)

import { db, type AudienceAccount, type AudienceReading, type Task, type Website } from "@/lib/db";
import {
  applyObservations,
  mergeDuplicateDecisions,
  mergeObservations,
  observeFindings,
  siteCheckAliases,
  reconcileDecisions,
  reopenDueDecisions,
  type FindingObservation,
} from "@/lib/decisions";
import { deviceId } from "@/lib/deviceStatus";
import { settleFindingValidations } from "@/lib/validations";
import { fileTasksUnderSiteAddresses, reconcileSeoActionTasks } from "@/lib/seoActionTasks";
import type { CloudReadiness, CloudStatus } from "@/lib/cloudSync";
import type { CloudflareControlSnapshot } from "@/lib/cloudflareControlState";
import type { CloudflareDeploymentRow } from "@/lib/cloudflareInventory.server";
import { deployedMs, healthOf } from "@/lib/cloudflareWorkspace";
import { quickWins, type SearchPerformance } from "@/lib/searchPerformance";
import type { WpProbe } from "@/lib/wpProbe";
import type { WpPlugin } from "@/lib/wpClient";
import { audienceWeek } from "@/lib/morningBriefing/model";
import { isTrustedAudienceReading } from "@/lib/intelligenceQuality";
import { readOwnerPasscode } from "@/lib/ownerPasscode";
import { readSnapshot, writeSnapshot } from "@/lib/snapshotCache";
import { fmtLocal } from "@/lib/overdue";

export const SWEEP_ROW_ID = "signal-sweep";
export const SWEEP_INTERVAL_MS = 30 * 60_000;
export const MAX_NEW_FINDINGS_PER_SWEEP = 10;
/** Let the first screen settle before the first automatic pass. */
export const FIRST_SWEEP_DELAY_MS = 20_000;

export interface SweepResult {
  ran: boolean;
  /** Why a pass did not run. */
  skipped?: "throttled" | "busy";
  reopened: number;
  merged: number;
  created: number;
  changed: number;
  regressed: number;
  cleared: number;
  /** New findings left for the next pass because of the per-pass cap. */
  deferred: number;
  validationsOpened: number;
  validationsPassed: number;
  validationsFailed: number;
  seoTasksBackfilled: number;
  seoStatusesMirrored: number;
}

const EMPTY: Omit<SweepResult, "ran"> = {
  reopened: 0,
  merged: 0,
  created: 0,
  changed: 0,
  regressed: 0,
  cleared: 0,
  deferred: 0,
  validationsOpened: 0,
  validationsPassed: 0,
  validationsFailed: 0,
  seoTasksBackfilled: 0,
  seoStatusesMirrored: 0,
};

/** Last completed sweep on this device (ISO), or null. */
export async function lastSignalSweepAt(): Promise<string | null> {
  return (await db.syncMeta.get(SWEEP_ROW_ID))?.completedAt ?? null;
}

// ─── Provider signals (device-local snapshots) ───────────────────────────────
// Provider data stays in this device's `private:` view cache (wiped on Lock);
// only the derived finding (title, site, severity) syncs. A missing, stale or
// failed reading produces no finding and clears nothing. Each observation and
// each completeness entry carries the time its reading was taken, so an older
// reading on one device never undoes what a newer one on another device saw.

export interface ProviderObservations {
  observations: FindingObservation[];
  /** Shared (synced) sources read in full. */
  completeScopes: Set<string>;
  /** Device-local readings: exact groupKey or prefix ending in "|" → when it was read. */
  completePrefixes: Map<string, string>;
}

const HOUR = 3_600_000;
const empty = (): ProviderObservations => ({
  observations: [],
  completeScopes: new Set(),
  completePrefixes: new Map(),
});

function bareHost(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).host
      .replace(/^www\./, "")
      .toLowerCase();
  } catch {
    return "";
  }
}

function siteForHost(websites: readonly Website[], host: string): Website | undefined {
  const wanted = bareHost(host);
  return wanted ? websites.find((site) => bareHost(site.url) === wanted) : undefined;
}

/** Failed and stuck Cloudflare builds (Pages and Workers), from the last good inventory. */
export function cloudflareObservations(
  snapshot: CloudflareControlSnapshot | null,
  websites: readonly Website[],
  now: Date = new Date(),
): ProviderObservations {
  const out = empty();
  const inventory = snapshot?.inventory;
  const fetched = Date.parse(snapshot?.fetchedAt || inventory?.fetchedAt || "");
  if (!inventory || !Number.isFinite(fetched) || now.getTime() - fetched > 24 * HOUR) return out;
  const checked = fmtLocal(new Date(fetched));
  const readAt = new Date(fetched).toISOString();
  const siteOf = (row: CloudflareDeploymentRow) =>
    [...row.domains, row.publicUrl, row.pagesDevUrl]
      .map((host) => siteForHost(websites, host || ""))
      .find(Boolean)?.id;
  for (const row of inventory.rows) {
    const kind = row.kind === "worker" ? "Worker" : "Pages";
    const health = healthOf(row);
    if (health === "failing") {
      out.observations.push({
        groupKey: `cf-deploy|${row.key}`,
        title: `Latest production build failed: ${row.name}`,
        context: `Cloudflare ${kind}${row.domains[0] ? ` · ${row.domains[0]}` : ""}. The last good deployment keeps serving. Checked ${checked}.`,
        source: "site",
        severity: "high",
        websiteId: siteOf(row),
        sourceRef: row.key,
        recommendation: `Open the build log for ${row.name}, fix the error and redeploy`,
        observedAt: readAt,
      });
    } else if (health === "building") {
      const started = Date.parse(row.latestProduction?.createdAt || row.deployedAt || "");
      const minutes = Math.floor((fetched - started) / 60_000);
      if (Number.isFinite(started) && minutes >= 30) {
        out.observations.push({
          groupKey: `cf-stuck|${row.key}|${row.latestProduction?.id || deployedMs(row)}`,
          title: `Deploy still building after ${minutes} min: ${row.name}`,
          context: `Cloudflare ${kind}. A production build started ${new Date(started).toISOString().slice(0, 16).replace("T", " ")} UTC is still in progress. Checked ${checked}.`,
          source: "site",
          severity: "medium",
          websiteId: siteOf(row),
          sourceRef: row.key,
          recommendation: `Check whether the ${row.name} build is stuck and retry it`,
          observedAt: readAt,
        });
      }
    }
  }
  // Only a complete, recent inventory may clear Cloudflare findings (AGENTS.md).
  if (
    snapshot?.status === "live" &&
    inventory.errors.length === 0 &&
    now.getTime() - fetched <= 12 * HOUR
  ) {
    out.completePrefixes.set("cf-deploy|", readAt);
    out.completePrefixes.set("cf-stuck|", readAt);
  }
  return out;
}

export type WpFleetEntry = {
  probe?: WpProbe;
  health?: { reachable?: boolean };
  plugins?: Pick<WpPlugin, "update">[];
  lastChecked?: string;
};

const WP_FRESH_MS = 48 * HOUR;

export function isWordPressSite(site: Website): boolean {
  return (
    site.status !== "archived" &&
    Boolean(site.wpAdminUrl || site.tags?.some((tag) => tag.toLowerCase() === "wordpress"))
  );
}

/** No response at all, or a server error: the site looks down (not merely blocking the check). */
export function isWpOutage(probe: Pick<WpProbe, "ok" | "status">): boolean {
  return !probe.ok && (probe.status === null || probe.status >= 500);
}

/** The sweep's own check; `outageSince` is the earlier failed check this one confirms. */
export type SweepProbe = WpProbe & { outageSince?: string };

/**
 * A site is down only when its newest check failed and two separate failed
 * checks (different times, both fresh) agree: the WordPress page's check and
 * the sweep's, or two sweep passes. One timeout never raises it.
 */
export function confirmedOutage(
  fleetProbe: WpProbe | undefined,
  sweepProbe: SweepProbe | undefined,
  freshSince: number,
): boolean {
  const newest = newestProbe(fleetProbe ? { probe: fleetProbe } : undefined, sweepProbe);
  if (!newest || !isWpOutage(newest)) return false;
  const failedAt = new Set<number>();
  const note = (iso: string | undefined) => {
    const at = Date.parse(iso || "");
    if (Number.isFinite(at) && at >= freshSince) failedAt.add(at);
  };
  if (fleetProbe && isWpOutage(fleetProbe)) note(fleetProbe.checkedAt);
  if (sweepProbe && isWpOutage(sweepProbe)) {
    note(sweepProbe.checkedAt);
    note(sweepProbe.outageSince);
  }
  return failedAt.size >= 2;
}

/** Newest public probe for a site: the WordPress page's check or the sweep's own. */
export function newestProbe(
  fleet: WpFleetEntry | undefined,
  sweepProbe: WpProbe | undefined,
): WpProbe | undefined {
  const candidates = [fleet?.probe, sweepProbe].filter((p): p is WpProbe => Boolean(p?.checkedAt));
  return candidates.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
}

/**
 * WordPress problems from observed evidence only: an unreadable field is
 * unknown and raises nothing. Each check clears only after a fresh reading of
 * that site that actually read it (a site that is down tells nothing about its
 * robots.txt or noindex).
 */
export function wordpressObservations(input: {
  websites: readonly Website[];
  fleet: Record<string, WpFleetEntry>;
  sweepProbes: Record<string, SweepProbe>;
  now?: Date;
}): ProviderObservations {
  const out = empty();
  const now = input.now ?? new Date();
  for (const site of input.websites.filter(isWordPressSite)) {
    const sweepProbe = input.sweepProbes[site.id];
    const probe = newestProbe(input.fleet[site.id], sweepProbe);
    const age = now.getTime() - Date.parse(probe?.checkedAt || "");
    if (probe && Number.isFinite(age) && age <= WP_FRESH_MS) {
      const checked = probe.checkedAt.slice(0, 10);
      const add = (
        rule: string,
        severity: FindingObservation["severity"],
        title: string,
        recommendation: string,
        source: FindingObservation["source"] = "seo",
      ) => {
        const groupKey = `wp|${site.id}|${rule}`;
        // The email Worker's site check reports the same problem as an SEO issue: one finding.
        const aliasKeys = siteCheckAliases(groupKey);
        out.observations.push({
          groupKey,
          ...(aliasKeys.length ? { aliasKeys } : {}),
          title: `${title}: ${site.name}`,
          context: `Public check of ${probe.finalUrl || probe.url} on ${checked}.`,
          source,
          severity,
          websiteId: site.id,
          sourceRef: site.id,
          recommendation,
          observedAt: probe.checkedAt,
        });
      };
      const read = (rule: string) =>
        out.completePrefixes.set(`wp|${site.id}|${rule}`, probe.checkedAt);
      if (confirmedOutage(input.fleet[site.id]?.probe, sweepProbe, now.getTime() - WP_FRESH_MS)) {
        add(
          "unreachable",
          "critical",
          "Site is not responding",
          "Check hosting and DNS, then confirm the homepage loads",
          "site",
        );
      } else if (probe.ok) {
        read("unreachable");
        read("noindex");
        read("sitemap");
        if (probe.robots?.found || probe.robots?.blocksAll === false) read("robots");
        if (probe.httpsRedirect !== null) read("https");
        if (probe.noindex === true)
          add(
            "noindex",
            "critical",
            "Homepage tells search engines not to index it",
            "Remove the noindex setting (Settings › Reading or the SEO plugin)",
          );
        if (probe.robots?.found && probe.robots.blocksAll === true)
          add(
            "robots",
            "critical",
            "robots.txt blocks all crawlers",
            "Remove the blanket Disallow rule from robots.txt",
          );
        if (probe.sitemapUrl === null)
          add(
            "sitemap",
            "medium",
            "No XML sitemap found",
            "Publish a sitemap and list it in robots.txt and Search Console",
          );
        if (probe.httpsRedirect === false)
          add(
            "https",
            "medium",
            "HTTP does not redirect to HTTPS",
            "Force HTTPS for every request",
          );
      }
      // A failed check (outage or refusal) proves nothing about the other checks.
    }
    const entry = input.fleet[site.id];
    const pluginAge = now.getTime() - Date.parse(entry?.lastChecked || "");
    if (entry?.plugins && Number.isFinite(pluginAge) && pluginAge <= WP_FRESH_MS) {
      const updates = entry.plugins.filter((plugin) => plugin.update === "available").length;
      if (updates > 0)
        out.observations.push({
          groupKey: `wp-plugins|${site.id}`,
          title: `${updates} plugin update${updates === 1 ? "" : "s"} waiting: ${site.name}`,
          context: `Signed-in WordPress check on ${(entry.lastChecked || "").slice(0, 10)}. Plugins WordPress.org does not list stay unknown and are not counted.`,
          source: "site",
          severity: "medium",
          websiteId: site.id,
          sourceRef: site.id,
          recommendation: `Back up ${site.name}, then update its plugins`,
          observedAt: entry.lastChecked,
        });
      // Exact key: a check of "s1" says nothing about "s10".
      out.completePrefixes.set(`wp-plugins|${site.id}`, entry.lastChecked!);
    }
  }
  return out;
}

export type CrawlHistory = Record<string, { date: string; inIndex: number; crawled: number }[]>;

/** Keeps the last few distinct Bing crawl readings per host (device-local). */
export function nextCrawlHistory(history: CrawlHistory, perf: SearchPerformance): CrawlHistory {
  const next: CrawlHistory = { ...history };
  for (const site of perf.sites) {
    if (!site.crawl?.date) continue;
    const rows = (next[site.host] ?? []).filter((row) => row.date !== site.crawl!.date);
    rows.push({ date: site.crawl.date, inIndex: site.crawl.inIndex, crawled: site.crawl.crawled });
    next[site.host] = rows.sort((a, b) => a.date.localeCompare(b.date)).slice(-4);
  }
  return next;
}

const fmt = (n: number) => Math.round(n).toLocaleString("en-GB");

/** Which engine an error belongs to; null when it names neither. */
function engineOfError(error: string): "google" | "bing" | null {
  if (/^\s*(google|search console)\b/i.test(error)) return "google";
  if (/^\s*bing\b/i.test(error)) return "bing";
  return null;
}

/** Engines an error list makes untrustworthy. An error naming neither blocks both. */
function blockedEngines(errors: readonly string[] | undefined) {
  const blocked = { google: false, bing: false };
  for (const error of errors ?? []) {
    const engine = engineOfError(error);
    if (engine) blocked[engine] = true;
    else blocked.google = blocked.bing = true;
  }
  return blocked;
}

/**
 * Search Console and Bing: click drops, Bing crawl errors and de-indexing,
 * and each site's best page-2 opportunity. Each engine's findings clear only
 * when that engine was read for the site without any error, globally or for
 * the site: a Bing outage never reads as "Bing reports no problems".
 */
export function searchObservations(input: {
  perf: SearchPerformance | null;
  websites: readonly Website[];
  crawlHistory?: CrawlHistory;
  now?: Date;
}): ProviderObservations {
  const out = empty();
  const now = input.now ?? new Date();
  const perf = input.perf;
  const generated = Date.parse(perf?.generatedAt || "");
  if (
    !perf ||
    perf.days !== 28 ||
    !Number.isFinite(generated) ||
    now.getTime() - generated > 48 * HOUR
  )
    return out;
  const readAt = new Date(generated).toISOString();
  const globalBlock = blockedEngines(perf.errors);
  for (const site of perf.sites) {
    const website = siteForHost(input.websites, site.host);
    const base = { websiteId: website?.id, sourceRef: site.host, observedAt: readAt };
    const name = website?.name || site.host;
    const window = `${perf.range.start} to ${perf.range.end} vs the previous ${perf.days} days`;
    for (const [engine, data] of [
      ["Google", site.google],
      ["Bing", site.bing],
    ] as const) {
      if (!data) continue;
      const before = data.previous.clicks;
      const change = before ? (data.current.clicks - before) / before : 0;
      if (before >= 50 && change <= -0.3)
        out.observations.push({
          ...base,
          groupKey: `search-drop|${site.host}|${engine.toLowerCase()}`,
          title: `${engine} clicks down ${Math.round(-change * 100)}%: ${name}`,
          context: `${fmt(data.current.clicks)} clicks, down from ${fmt(before)} (${window}).`,
          source: "seo",
          severity: "high",
          recommendation: `Compare the top pages for ${name} in ${engine} and check for lost rankings or indexing problems`,
        });
    }
    const crawl = site.crawl;
    if (crawl) {
      if (crawl.errors5xx > 0)
        out.observations.push({
          ...base,
          groupKey: `search|${site.host}|bing-5xx`,
          title: `Bing hit ${fmt(crawl.errors5xx)} server error${crawl.errors5xx === 1 ? "" : "s"}: ${name}`,
          context: `Bing crawl report for ${crawl.date}.`,
          source: "seo",
          severity: "high",
          recommendation: "Check the server logs for 5xx responses and fix the failing pages",
        });
      if (crawl.errors4xx >= 20)
        out.observations.push({
          ...base,
          groupKey: `search|${site.host}|bing-4xx`,
          title: `Bing found ${fmt(crawl.errors4xx)} missing pages: ${name}`,
          context: `Bing crawl report for ${crawl.date}.`,
          source: "seo",
          severity: "medium",
          recommendation: "Redirect or restore the missing URLs Bing keeps requesting",
        });
      // A single zero can be Bing's reporting lag or a new site: require two crawl dates.
      const zeroDays = (input.crawlHistory?.[site.host] ?? []).filter(
        (row) => row.inIndex === 0 && row.crawled > 0,
      ).length;
      if (crawl.inIndex === 0 && crawl.crawled > 0 && zeroDays >= 2)
        out.observations.push({
          ...base,
          groupKey: `search|${site.host}|bing-not-indexed`,
          title: `Bing crawls but indexes no pages: ${name}`,
          context: `Bing reported ${fmt(crawl.crawled)} pages crawled and 0 in the index on ${zeroDays} crawl dates (latest ${crawl.date}).`,
          source: "seo",
          severity: "high",
          recommendation: "Check Bing Webmaster Tools for a block, a penalty or a noindex rule",
        });
    }
    const [win] = quickWins([site], 1);
    // One opportunity per site, refreshed when the best query changes.
    if (win)
      out.observations.push({
        ...base,
        groupKey: `search|${site.host}|quick-win`,
        title: `Page-2 search opportunity: ${name}`,
        context: `Best page-2 query “${win.key}”: Google position ${win.position?.toFixed(1)} with ${fmt(win.impressions)} impressions (${window}).`,
        source: "seo",
        severity: "low",
        cooldownDays: 30,
        recommendation: `Refresh the page ranking for “${win.key}” (pos ${win.position?.toFixed(1)}, ${fmt(win.impressions)} impr.)`,
      });
    const siteBlock = blockedEngines(site.errors);
    if (site.google && !globalBlock.google && !siteBlock.google) {
      out.completePrefixes.set(`search-drop|${site.host}|google`, readAt);
      out.completePrefixes.set(`search|${site.host}|quick-win`, readAt);
    }
    if (!globalBlock.bing && !siteBlock.bing) {
      if (site.bing) out.completePrefixes.set(`search-drop|${site.host}|bing`, readAt);
      if (site.crawl)
        for (const rule of ["bing-5xx", "bing-4xx", "bing-not-indexed"])
          out.completePrefixes.set(`search|${site.host}|${rule}`, readAt);
    }
  }
  return out;
}

/** ISO week key (e.g. 2026-W48) of a date, used to keep one drop finding per week. */
export function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Verified, like-for-like follower drops of 3% or 50 followers week over week. */
export function audienceObservations(input: {
  accounts: readonly AudienceAccount[];
  readings: readonly AudienceReading[];
  now?: Date;
}): ProviderObservations {
  const out = empty();
  const now = input.now ?? new Date();
  const week = isoWeek(now);
  out.completeScopes.add("audience-drop");
  for (const account of input.accounts) {
    const [move] = audienceWeek(
      [account as never],
      input.readings.filter((r) => r.accountId === account.id) as never[],
      now.getTime(),
    );
    if (!move || move.delta >= 0) continue;
    const latest = input.readings
      .filter((r) => r.accountId === account.id && isTrustedAudienceReading(r))
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))[0];
    const current = typeof latest?.followers === "number" ? latest.followers : null;
    const lost = -move.delta;
    const before = current === null ? null : current + lost;
    const share = before ? lost / before : 0;
    if (lost < 50 && share < 0.03) continue;
    out.observations.push({
      groupKey: `audience-drop|${account.id}|${week}`,
      title: `Lost ${fmt(lost)} followers this week: ${move.label}`,
      context: `Verified like-for-like reading${move.approximate ? " (rounded by the platform)" : ""}${before ? `: ${fmt(current!)} now, ${fmt(before)} a week ago (${(share * 100).toFixed(1)}%)` : ""}.`,
      source: "audience",
      severity: "medium",
      sourceRef: account.id,
      recommendation: `Look at ${move.label}'s recent posts and anything that changed this week`,
    });
  }
  return out;
}

export const SEARCH_SNAPSHOT_KEY = "private:search-performance-v1";
const CRAWL_HISTORY_KEY = "private:search-crawl-history-v1";
const WP_FLEET_KEY = "private:wp-fleet-v1";
const WP_SWEEP_PROBES_KEY = "private:wp-probe-sweep-v1";
const CF_REFRESH_MS = 6 * HOUR;
const SEARCH_REFRESH_MS = 24 * HOUR;
const WP_REFRESH_MS = 24 * HOUR;
const MAX_WP_PROBES_PER_SWEEP = 12;
/** Background WordPress checks stop after this long; the rest wait for the next pass. */
const WP_PROBE_BUDGET_MS = 2 * 60_000;
const PROVIDER_TIMEOUT_MS = 60_000;
const WP_PROBE_TIMEOUT_MS = 30_000;
/** The probe server caches each site for 15 minutes, failures included: re-check after that. */
const WP_RECHECK_MS = 20 * 60_000;

function withTimeout<T>(work: Promise<T>, limitMs = PROVIDER_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out")), limitMs);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Background public checks, one site per server call (as the WordPress page
 * does), so one slow site cannot exhaust a call's outbound budget. A failed
 * check remembers the earlier failed check it follows, so an outage is raised
 * only from two separate failures (see confirmedOutage).
 */
async function probeStaleWordPressSites(
  stale: readonly Website[],
  previous: Record<string, SweepProbe>,
  probeOne: (url: string) => Promise<WpProbe | null>,
): Promise<Record<string, SweepProbe>> {
  const results: Record<string, SweepProbe> = {};
  const deadline = Date.now() + WP_PROBE_BUDGET_MS;
  for (const site of stale) {
    if (Date.now() > deadline) break;
    const probe = await probeOne(site.url);
    if (!probe?.checkedAt) continue;
    const before = previous[site.id];
    const follows =
      isWpOutage(probe) && before && isWpOutage(before) && before.checkedAt !== probe.checkedAt;
    results[site.id] = follows
      ? { ...probe, outageSince: before.outageSince || before.checkedAt }
      : probe;
  }
  return results;
}

/**
 * Read (and, when old and the owner passcode is saved on this device, refresh)
 * the provider snapshots. Calls go through the same owner-gated server
 * functions as the pages; a refusal or error records nothing.
 */
async function observeProviders(websites: Website[], now: Date): Promise<ProviderObservations> {
  const unlocked = Boolean(readOwnerPasscode());
  const out = empty();
  const merge = (part: ProviderObservations) => {
    out.observations.push(...part.observations);
    part.completeScopes.forEach((scope) => out.completeScopes.add(scope));
    part.completePrefixes.forEach((readAt, key) => {
      const held = out.completePrefixes.get(key);
      if (!held || Date.parse(readAt) > Date.parse(held)) out.completePrefixes.set(key, readAt);
    });
  };

  // Cloudflare: failed and stuck builds for every Pages project and Worker, this app included.
  try {
    const cf = await import("@/lib/cloudflareControlClient");
    await cf.hydrateCloudflareControl();
    let snapshot = cf.peekCloudflareControl();
    const age = now.getTime() - Date.parse(snapshot?.fetchedAt || "");
    if (unlocked && (!snapshot?.inventory || !(age <= CF_REFRESH_MS)))
      snapshot = await withTimeout(cf.loadCloudflareControl()).catch(() => snapshot);
    merge(cloudflareObservations(snapshot, websites, now));
  } catch {
    /* no Cloudflare reading: nothing observed, nothing cleared */
  }

  // Search Console and Bing.
  try {
    let saved = await readSnapshot<SearchPerformance>(SEARCH_SNAPSHOT_KEY);
    if (unlocked && (!saved || now.getTime() - saved.at > SEARCH_REFRESH_MS)) {
      const { getSearchPerformance } = await import("@/lib/growthData.functions");
      const fresh = await withTimeout(getSearchPerformance({ data: { days: 28 } })).catch(
        () => null,
      );
      if (fresh) {
        await writeSnapshot(SEARCH_SNAPSHOT_KEY, fresh);
        saved = { at: Date.now(), value: fresh };
      }
    }
    if (saved?.value) {
      const history = nextCrawlHistory(
        (await readSnapshot<CrawlHistory>(CRAWL_HISTORY_KEY))?.value ?? {},
        saved.value,
      );
      await writeSnapshot(CRAWL_HISTORY_KEY, history);
      merge(searchObservations({ perf: saved.value, websites, crawlHistory: history, now }));
    }
  } catch {
    /* nothing observed */
  }

  // WordPress public checks (and signed-in plugin checks the WordPress page saved).
  try {
    const fleet = (await readSnapshot<Record<string, WpFleetEntry>>(WP_FLEET_KEY))?.value ?? {};
    const sweepProbes =
      (await readSnapshot<Record<string, SweepProbe>>(WP_SWEEP_PROBES_KEY))?.value ?? {};
    if (unlocked) {
      const stale = websites
        .filter(isWordPressSite)
        .filter((site) => {
          const probe = newestProbe(fleet[site.id], sweepProbes[site.id]);
          const age = now.getTime() - Date.parse(probe?.checkedAt || "");
          if (!probe || !(age <= WP_REFRESH_MS)) return true;
          // A single failed check: check again once the server's cached result has expired.
          const confirmed = confirmedOutage(
            fleet[site.id]?.probe,
            sweepProbes[site.id],
            now.getTime() - WP_FRESH_MS,
          );
          return isWpOutage(probe) && !confirmed && age >= WP_RECHECK_MS;
        })
        .slice(0, MAX_WP_PROBES_PER_SWEEP);
      if (stale.length) {
        const { probeWordPressSites } = await import("@/lib/wpProbe.functions");
        const fresh = await probeStaleWordPressSites(stale, sweepProbes, async (url) => {
          const probes = await withTimeout(
            probeWordPressSites({ data: { urls: [url] } }),
            WP_PROBE_TIMEOUT_MS,
          ).catch(() => null);
          return probes?.length === 1 ? probes[0] : null;
        });
        if (Object.keys(fresh).length) {
          Object.assign(sweepProbes, fresh);
          await writeSnapshot(WP_SWEEP_PROBES_KEY, sweepProbes);
        }
      }
    }
    merge(wordpressObservations({ websites, fleet, sweepProbes, now }));
  } catch {
    /* nothing observed */
  }
  return out;
}

/** Device readings from every source, the newest per key. */
function mergeReadings(...sources: ReadonlyMap<string, string>[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const source of sources)
    for (const [key, readAt] of source) {
      const held = out.get(key);
      if (!held || Date.parse(readAt) > Date.parse(held)) out.set(key, readAt);
    }
  return out;
}

async function sweepOnce(opts: { force?: boolean; now?: Date }): Promise<SweepResult> {
  const now = opts.now ?? new Date();
  if (!opts.force) {
    const last = Date.parse((await lastSignalSweepAt()) || "");
    if (Number.isFinite(last) && now.getTime() - last < SWEEP_INTERVAL_MS)
      return { ran: false, skipped: "throttled", ...EMPTY };
  }
  const reopened = await reopenDueDecisions();
  const merged = await mergeDuplicateDecisions(now);
  // SEO actions reach Today and the email as tasks; settle status first so a
  // completed action task is seen as done below.
  const seoTasks = await reconcileSeoActionTasks(now);
  const [
    seoIssues,
    mentions,
    allTasks,
    health,
    payments,
    websites,
    watchTerms,
    audienceAccounts,
    audienceReadings,
  ] = await Promise.all([
    db.seoIssues.toArray(),
    db.streamItems.where("kind").equals("mention").toArray(),
    db.tasks.toArray(),
    db.syncHealth.toArray(),
    db.payments.toArray(),
    db.websites.toArray(),
    db.watchTerms.toArray(),
    db.audienceAccounts.toArray(),
    db.audienceReadings.toArray(),
  ]);
  const tasks: Task[] = allTasks.filter((task) => !task.deletedAt);
  // Tasks the app filed under a website's id name its address instead (one field each).
  await fileTasksUnderSiteAddresses(allTasks, websites);
  const base = observeFindings({
    seoIssues,
    mentions,
    tasks,
    health,
    payments,
    websites,
    watchTerms,
    deviceId: deviceId(),
    now,
  });
  const providers = await observeProviders(websites, now);
  const audience = audienceObservations({
    accounts: audienceAccounts,
    readings: audienceReadings,
    now,
  });
  const observations: FindingObservation[] = mergeObservations([
    ...base.observations,
    ...providers.observations,
    ...audience.observations,
  ]);
  const applied = await applyObservations(observations, {
    maxNew: MAX_NEW_FINDINGS_PER_SWEEP,
    now,
  });
  const cleared = await reconcileDecisions({
    observations,
    completeScopes: new Set([
      ...base.completeScopes,
      ...providers.completeScopes,
      ...audience.completeScopes,
    ]),
    completePrefixes: mergeReadings(providers.completePrefixes, base.readings),
    positiveClears: base.positiveClears,
    now,
  });
  const checks = await settleFindingValidations({
    decisions: await db.decisions.toArray(),
    tasks: new Map(allTasks.map((task) => [task.id, task])),
    now,
  });
  await db.syncMeta.put({ id: SWEEP_ROW_ID, completedAt: now.toISOString() });
  return {
    ran: true,
    reopened,
    merged,
    created: applied.created,
    changed: applied.changed,
    regressed: applied.reopened,
    cleared,
    deferred: applied.deferred,
    validationsOpened: checks.created,
    validationsPassed: checks.passed,
    validationsFailed: checks.failed,
    seoTasksBackfilled: seoTasks.backfilled,
    seoStatusesMirrored: seoTasks.mirrored,
  };
}

let inflight: Promise<SweepResult> | null = null;

type LockManagerLike = {
  request: (
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<SweepResult>,
  ) => Promise<SweepResult>;
};

/**
 * Run one sweep. Automatic passes respect the 30-minute throttle and skip when
 * another tab is sweeping; `force` (the Findings button) waits its turn instead.
 */
export function runSignalSweep(opts: { force?: boolean; now?: Date } = {}): Promise<SweepResult> {
  // A forced review runs after a pass in progress (which may be skipping as throttled).
  if (inflight && opts.force) {
    const pending = inflight;
    return pending.catch(() => undefined).then(() => runSignalSweep(opts));
  }
  if (inflight) return inflight;
  const locks = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
  const work = () => sweepOnce(opts);
  inflight = (
    locks?.request
      ? locks.request("mc-signal-sweep", { ifAvailable: !opts.force }, (lock) =>
          lock ? work() : Promise.resolve({ ran: false, skipped: "busy", ...EMPTY } as SweepResult),
        )
      : work()
  ).finally(() => {
    inflight = null;
  });
  return inflight;
}

const LOCAL_ONLY: CloudReadiness = { remembered: false, pulledThisSession: false };

/**
 * Automatic passes wait until this device has pulled the cloud copy (or uses no
 * cloud sync), so it never creates a second copy of a finding another device
 * already saved, undoes a decision made there, or clears one from incomplete
 * data. A browser connected to an account before waits for this page session's
 * pull whatever its status: after its Google hour runs out it reads as signed
 * out, yet its copy may be days old.
 */
export function cloudAllowsAutoSweep(
  status: CloudStatus,
  lastSync: string | null,
  readiness: CloudReadiness = LOCAL_ONLY,
): boolean {
  if (status === "connecting" || status === "syncing") return false;
  if (readiness.remembered) return readiness.pulledThisSession;
  if (status === "signed-out") return true;
  return Boolean(lastSync);
}

export interface SweepSchedulerDeps {
  run: (opts?: { force?: boolean }) => Promise<unknown>;
  cloudStatus: () => CloudStatus;
  lastCloudSync: () => string | null;
  /** Whether an account is remembered here and this page session has pulled (cloudReadiness). */
  cloudReadiness?: () => CloudReadiness;
  onCloudStatus: (callback: (status: CloudStatus) => void) => () => void;
  visible: () => boolean;
  onVisible: (callback: () => void) => () => void;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export interface SweepScheduler {
  stop: () => void;
  /** After background collection: sweep now, past the throttle, so new signals land quickly. */
  afterCollection: () => void;
}

/**
 * Sweep 20 s after the first paint, whenever the tab becomes visible again,
 * and after each cloud pull, so other devices' rows are merged first. Every
 * trigger goes through the 30-minute throttle and the cloud-readiness rule.
 */
export function startSignalSweepScheduler(deps: SweepSchedulerDeps): SweepScheduler {
  let ready = false;
  let stopped = false;
  const allowed = () =>
    !stopped &&
    ready &&
    deps.visible() &&
    cloudAllowsAutoSweep(deps.cloudStatus(), deps.lastCloudSync(), deps.cloudReadiness?.());
  const trigger = (force = false) => {
    if (!allowed()) return;
    void deps.run(force ? { force: true } : undefined).catch(() => undefined);
  };
  const timer = deps.setTimer(() => {
    ready = true;
    trigger();
  }, FIRST_SWEEP_DELAY_MS);
  const offVisible = deps.onVisible(() => trigger());
  let previous: CloudStatus | null = null;
  const offCloud = deps.onCloudStatus((status) => {
    if (status === "synced" && previous !== null && previous !== "synced") trigger();
    previous = status;
  });
  return {
    stop: () => {
      stopped = true;
      deps.clearTimer(timer);
      offVisible();
      offCloud();
    },
    afterCollection: () => trigger(true),
  };
}

/** Browser wiring for the shell (see useBackgroundIntelligence). */
export async function installSignalSweep(): Promise<SweepScheduler> {
  const cloud = await import("@/lib/cloudSync");
  return startSignalSweepScheduler({
    run: (opts) => runSignalSweep(opts),
    cloudStatus: cloud.getCloudStatus,
    lastCloudSync: cloud.getLastCloudSync,
    cloudReadiness: cloud.cloudReadiness,
    onCloudStatus: (callback) => cloud.onCloudStatus((status) => callback(status)),
    visible: () => document.visibilityState === "visible",
    onVisible: (callback) => {
      const listener = () => {
        if (document.visibilityState === "visible") callback();
      };
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
  });
}
