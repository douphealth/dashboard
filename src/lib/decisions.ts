// ─── Decision Center ─────────────────────────────────────────────────────────
// Findings from every module are converted into decisions. A decision always
// ends: Act (creates a linked task), Ignore (with a reason), Later (dated), or
// Cleared (the source stopped reporting it, set by the automatic signal sweep).

import {
  db,
  type Decision,
  type DecisionSource,
  type SEOIssue,
  type StreamItem,
  type Task,
  type SyncHealth,
  type Payment,
  type WatchTerm,
  type Website,
} from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { todayISO, addDaysLocal, fmtLocal } from "@/lib/overdue";
import { isRotten } from "@/lib/triage";
import { dueState } from "@/lib/financeLedger";
import {
  markCloudRecordCreated,
  markCloudRecordDirty,
  queueCloudPush,
  writeInBackground,
} from "@/lib/cloudSync";
import { fingerprint, isSuppressed, isRegression, cooldownFrom } from "@/lib/fingerprint";
import { externalMentionFilter, hasMentionProof } from "@/lib/mentionVisibility";
import { deduplicateStreamItems } from "@/lib/intelligencePresentation";
import { groupWatchTerms, watchIdentityKey } from "@/lib/watchTerms";
import { stableBootstrapId } from "@/lib/bootstrapIdentity";
import { buildIntelligenceCapture, captureTaskIdFor } from "@/lib/intelligenceCapture";
import { projectForWebsite, seoActionTaskForIssue } from "@/lib/seoActionTasks";
import { attributedArticle, canonicalWebUrl, isRecentIso } from "@/lib/intelligenceQuality";
import { SITE_CHECKS, siteCheckTitle } from "@/lib/backgroundJobs/siteHealth";
import type { SiteCheckName } from "@/lib/backgroundJobs/results";

function nowISO() {
  return new Date().toISOString();
}

/**
 * Save a finding and queue it for cloud sync. Background refreshes pass the
 * fields they changed, so a sighting never overwrites a decision the owner
 * made on another device in the meantime. A new finding is fill-only: its id is
 * the same on every device, so the cloud's copy (with the owner's decision) wins.
 * `background` marks the sweep's own lifecycle writes (refresh, reopen, clear,
 * merge): on a finding the cloud has never received they stay fill-only too.
 */
async function persist(d: Decision, fields?: readonly string[], created = false, background = false) {
  if (background) await writeInBackground([db.decisions], () => db.decisions.put(d));
  else await db.decisions.put(d);
  try {
    if (created) markCloudRecordCreated("decisions", d.id);
    else markCloudRecordDirty("decisions", d.id, "put", fields, { background });
    queueCloudPush();
  } catch {
    /* offline-safe */
  }
}

// ─── Identity, scopes and observations ───────────────────────────────────────

/** Days a completed fix gets before the evidence still being seen counts as "did not work". */
export function reviewDaysFor(groupKey: string): number {
  const scope = scopeOf(groupKey);
  if (scope === "seo" || scope === "search" || scope === "search-drop" || scope === "mention")
    return 14;
  if (scope === "cf-deploy" || scope === "cf-stuck" || scope === "wp" || scope === "wp-plugins")
    return 2;
  return 7;
}

/** The source family a finding belongs to: the part of its groupKey before the first "|". */
export function scopeOf(groupKey: string): string {
  const cut = groupKey.indexOf("|");
  return cut < 0 ? "" : groupKey.slice(0, cut);
}

const SCOPE_LABEL: Record<string, string> = {
  seo: "SEO",
  mention: "Mentions",
  "task-rot": "Tasks",
  sync: "Sync health",
  "payment-overdue": "Finance",
  "cf-deploy": "Cloudflare",
  "cf-stuck": "Cloudflare",
  wp: "WordPress",
  "wp-plugins": "WordPress",
  search: "Search Console and Bing",
  "search-drop": "Search Console and Bing",
  "audience-drop": "Audience",
};

export function scopeLabel(groupKey: string): string {
  return SCOPE_LABEL[scopeOf(groupKey)] ?? "The source";
}

/** A page-2 search opportunity: acting on it is never a "fix" that can fail. */
export function isOpportunity(groupKey: string): boolean {
  return /^search\|[^|]+\|quick-win$/.test(groupKey);
}

const ms = (iso: string | undefined) => Date.parse(iso || "");
const isoOf = (iso: string) => new Date(ms(iso)).toISOString();

/** One observed problem, ready to become (or refresh) a finding. */
export interface FindingObservation {
  groupKey: string;
  /** Other keys the same problem was saved under before (e.g. another stored copy of one article). */
  aliasKeys?: string[];
  title: string;
  context: string;
  source: DecisionSource;
  severity: Decision["severity"];
  websiteId?: string;
  sourceRef?: string;
  recommendation?: string;
  cooldownDays?: number;
  /** false: still reported (so never cleared) but too old or minor to raise a new finding. */
  create?: boolean;
  /** Still reported, but an open finding for it should close with this note. */
  retireNote?: string;
  /**
   * Device-local provider readings only: when the reading behind this
   * observation was taken. An older reading than the one that last settled the
   * finding (on any device) never reopens it.
   */
  observedAt?: string;
}

export interface ObservedFindings {
  observations: FindingObservation[];
  /** Scopes read completely and untruncated: unobserved findings there may be cleared. */
  completeScopes: Set<string>;
  /** groupKey → note: positive evidence (e.g. this device's health is ok) that clears a finding. */
  positiveClears: Map<string, string>;
  /**
   * groupKey → when it was read: a reading that no longer reports a problem shared by every
   * device (the email sender). It clears only a finding last seen before then (see reconcile).
   */
  readings: Map<string, string>;
}

/** Health of something every device shares (the morning email's sender): one finding for all. */
const SHARED_HEALTH = new Set(["email-sender"]);

/** The morning email's own health rows: their own wording, and any non-error reading clears them. */
const EMAIL_HEALTH: Record<string, { title: string; recommendation: (error: string) => string }> = {
  "email-sender": {
    title: "Morning email is not being sent",
    recommendation: (error) =>
      /never checked in/i.test(error)
        ? "Deploy the email Worker and give it the same DIGEST_CRON_SECRET as the site"
        : /DIGEST_CRON_SECRET differs|no DIGEST_CRON_SECRET/i.test(error)
          ? "Set the email Worker's DIGEST_CRON_SECRET to the site's value"
          : /not checked in since/i.test(error)
            ? "Check the email Worker's deployments and cron trigger in Cloudflare, then redeploy it"
            : "Open Settings › Morning email and check the email Worker's last error",
  },
  "briefing-snapshot": {
    title: "Email data copy could not be refreshed",
    recommendation: () =>
      "On that device, sign in to Google or enter the current owner passcode in Settings so the email gets current data",
  },
};

/** The SEO issue category the email Worker files each unattended site check under. */
export const siteCheckCategory = (check: SiteCheckName) => (check === "homepage" ? "other" : "indexing");
/** The sweep's WordPress rule for each unattended site check (signalSweep.wordpressObservations). */
const WP_RULE: Record<SiteCheckName, string> = { homepage: "unreachable", noindex: "noindex", robots: "robots" };

/** The finding key of an SEO issue. */
export function seoIssueKey(issue: Pick<SEOIssue, "websiteId" | "category" | "title">): string {
  return `seo|${issue.websiteId}|${issue.category}|${issue.title.toLowerCase().slice(0, 60)}`;
}

/** Both keys one public site check is reported under: the Worker's SEO issue and the WordPress rule. */
export function siteCheckKeys(websiteId: string, check: SiteCheckName): string[] {
  return [
    seoIssueKey({ websiteId, category: siteCheckCategory(check), title: siteCheckTitle(check) }),
    `wp|${websiteId}|${WP_RULE[check]}`,
  ];
}

/** The site and check a site-check key reports, or null. */
function siteCheckOf(groupKey: string): { websiteId: string; check: SiteCheckName } | null {
  const wp = /^wp\|([^|]+)\|([^|]+)$/.exec(groupKey);
  const seo = /^seo\|([^|]+)\|/.exec(groupKey);
  const websiteId = wp?.[1] ?? seo?.[1];
  if (!websiteId) return null;
  const check = SITE_CHECKS.find((name) => siteCheckKeys(websiteId, name).includes(groupKey));
  return check ? { websiteId, check } : null;
}

/**
 * The problem a finding is about: its groupKey, except for problems reported or once saved
 * under more than one key, which are one finding:
 * - one public site check, as the Worker's SEO issue and as the WordPress check
 *   (seo|<site>|indexing|homepage is set to noindex and wp|<site>|noindex): site|<site>|<check>;
 * - the email sender's health, briefly saved per device (sync|<device>|email-sender): sync|email-sender.
 */
export function findingIdentity(groupKey: string): string {
  const perDevice = /^sync\|[^|]+\|([^|]+)$/.exec(groupKey);
  if (perDevice && SHARED_HEALTH.has(perDevice[1])) return `sync|${perDevice[1]}`;
  const site = siteCheckOf(groupKey);
  if (site) return `site|${site.websiteId}|${site.check}`;
  return groupKey;
}

/** The other key a site check is reported under, so either source finds the one finding. */
export function siteCheckAliases(groupKey: string): string[] {
  const site = siteCheckOf(groupKey);
  return site ? siteCheckKeys(site.websiteId, site.check).filter((key) => key !== groupKey) : [];
}

const validIso = (iso: string | undefined) => !!iso && Number.isFinite(Date.parse(iso));

const VERIFIED = new Set(["exact-domain", "exact-handle", "anchored-name", "exact-brand"]);

/** Cloudflare Access refused the call: no provider was contacted, so it is not a source failure. */
export function isAccessRefusal(health: Pick<SyncHealth, "error" | "detail">): boolean {
  return /Cloudflare Access/i.test(`${health.error ?? ""} ${health.detail ?? ""}`);
}

/**
 * Pure observation pass over saved records. Nothing is truncated: the full
 * observed set is what lets reconcile clear findings safely.
 */
export function observeFindings(input: {
  seoIssues?: SEOIssue[];
  mentions?: StreamItem[];
  tasks?: Task[];
  health?: SyncHealth[];
  payments?: Payment[];
  websites?: Website[];
  watchTerms?: WatchTerm[];
  /** This device, for device-local sync health. */
  deviceId?: string;
  now?: Date;
}): ObservedFindings {
  const now = input.now ?? new Date();
  const today = fmtLocal(now);
  const observations: FindingObservation[] = [];
  const completeScopes = new Set<string>();
  const positiveClears = new Map<string, string>();
  const readings = new Map<string, string>();

  if (input.seoIssues) {
    completeScopes.add("seo");
    for (const issue of input.seoIssues) {
      // In-progress issues are still reported; they just do not need a second prompt.
      if (issue.status !== "open" && issue.status !== "in-progress") continue;
      const groupKey = seoIssueKey(issue);
      const aliasKeys = siteCheckAliases(groupKey);
      observations.push({
        groupKey,
        ...(aliasKeys.length ? { aliasKeys } : {}),
        title: issue.title,
        context: `SEO ${issue.category} issue observed ${(issue.observedAt || "date not recorded").slice(0, 19)}${issue.url ? ` on ${issue.url}` : ""}.`,
        source: "seo",
        severity: issue.severity,
        websiteId: issue.websiteId,
        sourceRef: issue.id,
        recommendation: `Fix ${issue.category} issue: ${issue.title}`,
        create: issue.status === "open",
      });
    }
  }

  if (input.mentions) {
    completeScopes.add("mention");
    // Same rule as the Mentions page: own-site pages and muted publishers are not
    // external coverage, and copies of one article (e.g. a Google News link and the
    // publisher URL) are one finding.
    const external = externalMentionFilter({
      websites: input.websites ?? [],
      watchTerms: input.watchTerms,
    });
    const watchIdentities = new Map(
      groupWatchTerms(input.watchTerms ?? []).flatMap((watch) =>
        watch.memberIds.map((id) => [id, watchIdentityKey(watch)] as const),
      ),
    );
    const siteOfWatch = new Map(
      (input.watchTerms ?? []).filter((w) => w.websiteId).map((w) => [w.id, w.websiteId!]),
    );
    // Every active external mention is still "reported" by Mentions (unverified
    // ones sit behind a toggle); only verified, recent ones raise a finding.
    const listed = input.mentions.filter(
      (m) => m.kind === "mention" && m.status === "active" && external(m),
    );
    const byId = new Map(listed.map((m) => [m.id, m]));
    for (const m of deduplicateStreamItems(listed, watchIdentities)) {
      const copyKeys = m.memberIds.map((id) => `mention|${byId.get(id)?.url ?? id}`);
      const groupKey = `mention|${m.url ?? m.id}`;
      const verified = m.memberIds.some((id) => {
        const hit = byId.get(id);
        return hasMentionProof(hit?.articleProof) && VERIFIED.has(hit?.verification || "");
      });
      const recent = isRecentIso(
        m.dateBasis === "published" ? m.publishedAt : m.discoveredAt,
        30,
        now.getTime(),
      );
      const title = m.title.slice(0, 80);
      observations.push({
        groupKey,
        aliasKeys: copyKeys.filter((key) => key !== groupKey),
        title: `Respond to mention: ${title}`,
        context: `${m.source ?? "Web"} — ${m.url ?? ""}`,
        source: "mention",
        severity: "medium",
        websiteId: siteOfWatch.get(m.sourceId || ""),
        sourceRef: m.id,
        recommendation: `Reply, amplify or request a link: ${title}`,
        create: verified && recent,
        retireNote: recent ? undefined : "Expired: mention older than 30 days",
      });
    }
  }

  if (input.tasks) {
    // Overdue tasks are listed on Review and in the email's Overdue list, so they
    // no longer raise findings. Earlier ones stay open only while still overdue.
    completeScopes.add("task-rot");
    for (const t of input.tasks.filter((x) => isRotten(x, today))) {
      observations.push({
        groupKey: `task-rot|${t.id}`,
        title: `Review overdue task: ${t.title.slice(0, 80)}`,
        context: `The recorded deadline was ${t.dueDate}. Confirm whether to recommit, rewrite, or archive this task.`,
        source: "task",
        severity: t.priority,
        sourceRef: t.id,
        create: false,
      });
    }
  }

  if (input.health) {
    // Sync health is per device: a finding names this device, and only a positive
    // reading on the same device clears it, so devices never undo each other. The
    // email sender is shared by every device: one finding, cleared by any device's
    // reading taken after its last sighting.
    const device = input.deviceId || "this-device";
    for (const h of input.health) {
      const shared = SHARED_HEALTH.has(h.id);
      const email = EMAIL_HEALTH[h.id];
      const groupKey = shared ? `sync|${h.id}` : `sync|${device}|${h.id}`;
      if (h.status !== "error") {
        // A stale or paused morning email is not a failing one; other collectors clear on "ok" only.
        if (shared) {
          if (validIso(h.lastAttemptAt)) readings.set(groupKey, isoOf(h.lastAttemptAt!));
        } else if (h.status === "ok" || email) {
          const note = `Cleared automatically: ${h.label} ${h.status === "ok" ? "synced successfully" : "is no longer failing"} on this device (checked ${today}).`;
          positiveClears.set(groupKey, note);
          positiveClears.set(`sync|${h.id}`, note);
        }
        continue;
      }
      if (isAccessRefusal(h)) continue;
      const error = (h.error ?? "The last sync attempt failed.").slice(0, 400);
      observations.push({
        groupKey,
        aliasKeys: shared ? [`sync|${device}|${h.id}`] : undefined,
        title: email?.title ?? `${h.label} is failing to sync`,
        context: shared
          ? `${error}\n\nLast checked from one of your devices (${device.slice(0, 8)}).`
          : `${error}\n\nReported by one of your devices (${device.slice(0, 8)}).`,
        source: "sync",
        severity: "high",
        sourceRef: h.id,
        recommendation: email ? email.recommendation(error) : `Reconnect ${h.label} or stop relying on its data`,
        ...(shared && validIso(h.lastAttemptAt) ? { observedAt: h.lastAttemptAt } : {}),
      });
    }
  }

  if (input.payments) {
    completeScopes.add("payment-overdue");
    for (const payment of input.payments) {
      if (dueState(payment, today) !== "overdue") continue;
      observations.push({
        groupKey: `payment-overdue|${payment.id}`,
        title: `Review overdue payment: ${payment.title.slice(0, 80)}`,
        context: `Your recorded ${payment.type} was due ${payment.dueDate || "on an unspecified date"}. This is a ledger observation, not a bank-confirmed payment failure.`,
        source: "payment",
        severity: "medium",
        sourceRef: payment.id,
        recommendation: `Verify payment status and update the record for “${payment.title}”.`,
      });
    }
  }

  return { observations, completeScopes, positiveClears, readings };
}

// ─── Upsert ──────────────────────────────────────────────────────────────────

export type UpsertOutcome =
  "created" | "changed" | "reopened" | "touched" | "unchanged" | "skipped";

/** The row that owns a groupKey: never a merged copy; the oldest when legacy copies exist. */
async function canonicalFor(keys: string[]): Promise<Decision | undefined> {
  const rows = new Map<string, Decision>();
  const add = (list: Decision[]) => list.forEach((row) => rows.set(row.id, row));
  for (const key of [...new Set(keys)]) add(await db.decisions.where("groupKey").equals(key).toArray());
  // Copies saved per device under a shared problem's other keys (see findingIdentity).
  const shared = new Set(
    keys.map(findingIdentity).filter((identity) => identity.startsWith("sync|") && SHARED_HEALTH.has(identity.slice(5))),
  );
  if (shared.size)
    add(
      (await db.decisions.where("groupKey").startsWith("sync|").toArray()).filter((row) =>
        shared.has(findingIdentity(row.groupKey)),
      ),
    );
  return [...rows.values()]
    .filter((row) => !row.mergedInto)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
}

/** Why a resolved finding should open again, if it should. */
async function regressionOf(
  existing: Decision,
  incoming: Decision["severity"] | undefined,
  now: Date,
  observedAt?: string,
): Promise<"fix-failed" | "regression" | null> {
  if (existing.status === "acted" && existing.linkedTaskId && !isOpportunity(existing.groupKey)) {
    const task = await db.tasks.get(existing.linkedTaskId);
    if (task && !task.deletedAt && !task.archived) {
      // The follow-up is still being worked on: seeing the problem again is expected.
      if (task.status !== "done") return null;
      // A reviewed mention is done: the article staying online is not a failed fix.
      if (scopeOf(existing.groupKey) === "mention") return null;
      const doneAt = Date.parse(task.completedAt || "");
      const waitMs = reviewDaysFor(existing.groupKey) * 86_400_000;
      if (Number.isFinite(doneAt) && now.getTime() - doneAt < waitMs) return null;
      // A reading taken before the fix was finished says nothing about the fix.
      if (observedAt && Number.isFinite(doneAt) && ms(observedAt) <= doneAt) return null;
      return "fix-failed";
    }
  }
  return isRegression(existing, incoming, now) ? "regression" : null;
}

async function applyFinding(
  input: FindingObservation & { options?: string[]; fingerprintParts?: unknown[] },
  opts: { allowCreate?: boolean; now?: Date; background?: boolean } = {},
): Promise<{ id: string | null; outcome: UpsertOutcome }> {
  const now = opts.now ?? new Date();
  const background = !!opts.background;
  const today = fmtLocal(now);
  const stamp = now.toISOString();
  const groupKey = input.groupKey;
  const existing = await canonicalFor([groupKey, ...(input.aliasKeys ?? [])]);

  if (existing) {
    // Device-local readings are ordered by when they were taken: one that is not
    // newer than the reading that last settled this finding is old news.
    const observedAt =
      input.observedAt && Number.isFinite(ms(input.observedAt))
        ? isoOf(input.observedAt)
        : undefined;
    const stale =
      !!observedAt && !!existing.evidenceAt && ms(observedAt) <= ms(existing.evidenceAt);
    // Already cleared by a newer reading (possibly on another device): leave it.
    if (stale && existing.status === "cleared") return { id: existing.id, outcome: "unchanged" };

    // A sighting is counted once per local day; that alone never bumps updatedAt.
    const seen: Partial<Decision> = {
      ...(existing.lastSeenOn === today
        ? {}
        : { lastSeenOn: today, occurrences: (existing.occurrences || 0) + 1 }),
      ...(observedAt && !stale ? { evidenceAt: observedAt } : {}),
    };
    const seenFields = Object.keys(seen);
    const touched = seenFields.length > 0;

    // Still listed but too old to act on (an expired mention): count it, never reopen it.
    if (existing.status !== "open" && input.retireNote) {
      if (!touched) return { id: existing.id, outcome: "unchanged" };
      await persist({ ...existing, ...seen }, seenFields, false, background);
      return { id: existing.id, outcome: "touched" };
    }

    if (existing.status !== "open") {
      const deferredDue =
        existing.status === "later" && !isSuppressed(existing, now) && !!existing.deferUntil;
      const why =
        deferredDue || stale ? null : await regressionOf(existing, input.severity, now, observedAt);
      if (!deferredDue && !why) {
        if (!touched) return { id: existing.id, outcome: "unchanged" };
        await persist({ ...existing, ...seen }, seenFields, false, background);
        return { id: existing.id, outcome: "touched" };
      }
      const reopened: Decision = {
        ...existing,
        ...seen,
        status: "open",
        regressions: (existing.regressions ?? 0) + (why ? 1 : 0),
        context: input.context || existing.context,
        recommendation: input.recommendation ?? existing.recommendation,
        severity: input.severity ?? existing.severity,
        websiteId: existing.websiteId ?? input.websiteId,
        cooldownUntil: undefined,
        deferUntil: undefined,
        resolvedAt: undefined,
        resolutionNote:
          why === "fix-failed"
            ? `Fix did not work: ${scopeLabel(groupKey)} still reports this after the follow-up task was completed.`
            : undefined,
        updatedAt: stamp,
      };
      await persist(reopened, undefined, false, background);
      if (why) {
        await logAudit({
          action: "decision",
          collection: "decisions",
          recordId: reopened.id,
          label: `${why === "fix-failed" ? "Fix did not work" : "Regression"}: ${reopened.title}`,
          detail: `Seen again after being resolved (${reopened.occurrences}x)`,
        });
      }
      return { id: reopened.id, outcome: "reopened" };
    }

    const material =
      (input.severity ?? existing.severity) !== existing.severity ||
      (input.context || existing.context) !== existing.context ||
      (input.recommendation ?? existing.recommendation) !== existing.recommendation ||
      (!existing.websiteId && !!input.websiteId);
    if (!material && !touched) return { id: existing.id, outcome: "unchanged" };
    await persist(
      {
        ...existing,
        ...seen,
        context: input.context || existing.context,
        recommendation: input.recommendation ?? existing.recommendation,
        severity: input.severity ?? existing.severity,
        websiteId: existing.websiteId ?? input.websiteId,
        ...(material ? { updatedAt: stamp } : {}),
      },
      material
        ? [...seenFields, "context", "recommendation", "severity", "websiteId", "updatedAt"]
        : seenFields,
      false,
      background,
    );
    return { id: existing.id, outcome: material ? "changed" : "touched" };
  }

  if (opts.allowCreate === false || input.create === false) return { id: null, outcome: "skipped" };

  const d: Decision = {
    // Same problem, same id on every device, so two devices never keep two copies.
    id: await stableBootstrapId("decision-v1", groupKey),
    title: input.title,
    context: input.context,
    source: input.source,
    sourceRef: input.sourceRef,
    websiteId: input.websiteId,
    severity: input.severity ?? "medium",
    recommendation: input.recommendation,
    options: input.options,
    status: "open",
    groupKey,
    occurrences: 1,
    regressions: 0,
    cooldownDays: input.cooldownDays,
    lastSeenOn: today,
    ...(input.observedAt && Number.isFinite(ms(input.observedAt))
      ? { evidenceAt: isoOf(input.observedAt) }
      : {}),
    createdAt: stamp,
    updatedAt: stamp,
  };
  await persist(d, undefined, true, background);
  await logAudit({
    action: "decision",
    collection: "decisions",
    recordId: d.id,
    label: `New decision: ${d.title}`,
  });
  return { id: d.id, outcome: "created" };
}

/**
 * Create or merge a finding into a decision.
 *
 * Identity is the fingerprint (`groupKey`), so the same underlying problem
 * seen by ten scans stays exactly one decision with one id on every device.
 * A rescan that sees nothing new writes nothing; a sighting is counted at
 * most once a day. Resolved decisions stay quiet during their cooldown and
 * only reopen as an explicit regression.
 */
export async function upsertDecision(input: {
  title: string;
  context: string;
  source: DecisionSource;
  /** Pass either a precomputed groupKey or the parts to fingerprint. */
  groupKey?: string;
  fingerprintParts?: unknown[];
  severity?: Decision["severity"];
  recommendation?: string;
  options?: string[];
  websiteId?: string;
  sourceRef?: string;
  /** Days of silence after this decision is resolved. */
  cooldownDays?: number;
}): Promise<string> {
  const groupKey =
    input.groupKey ??
    fingerprint(input.source, input.fingerprintParts ?? [input.title, input.websiteId]);
  const result = await applyFinding({
    ...input,
    groupKey,
    severity: input.severity ?? "medium",
  });
  return result.id!;
}

const SEVERITY_ORDER: Record<Decision["severity"], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * Apply observations. New findings are created most-severe first, at most
 * `maxNew` per pass; the rest wait for the next pass. Existing ones are always refreshed.
 * These are automatic writes (see persist's `background`).
 */
export async function applyObservations(
  observations: FindingObservation[],
  opts: { maxNew?: number; now?: Date } = {},
): Promise<{ created: number; changed: number; reopened: number; deferred: number }> {
  const ordered = [...observations].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const counts = { created: 0, changed: 0, reopened: 0, deferred: 0 };
  for (const observation of ordered) {
    const room = opts.maxNew === undefined || counts.created < opts.maxNew;
    const { outcome } = await applyFinding(observation, {
      allowCreate: room,
      now: opts.now,
      background: true,
    });
    if (outcome === "created") counts.created++;
    else if (outcome === "changed") counts.changed++;
    else if (outcome === "reopened") counts.reopened++;
    else if (outcome === "skipped" && !room && observation.create !== false) counts.deferred++;
  }
  return counts;
}

/**
 * One observation per problem (see findingIdentity): when two sources report one site check,
 * the more severe (or the dated device reading) speaks for both, and every key either was
 * reported under stays observed, so one pass never writes the finding twice or clears it.
 */
export function mergeObservations(observations: readonly FindingObservation[]): FindingObservation[] {
  const groups = new Map<string, FindingObservation[]>();
  for (const o of observations) {
    const identity = findingIdentity(o.groupKey);
    groups.set(identity, [...(groups.get(identity) ?? []), o]);
  }
  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0];
    const [primary] = [...group].sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        Number(!!b.observedAt) - Number(!!a.observedAt) ||
        a.groupKey.localeCompare(b.groupKey),
    );
    const keys = new Set(group.flatMap((o) => [o.groupKey, ...(o.aliasKeys ?? [])]));
    keys.delete(primary.groupKey);
    // Acting on an SEO finding links the action planned for its SEO issue, when there is one.
    const issue = group.find((o) => scopeOf(o.groupKey) === "seo" && o.sourceRef);
    return {
      ...primary,
      ...(primary.source === "seo" && issue ? { sourceRef: issue.sourceRef } : {}),
      aliasKeys: [...keys],
      create: group.some((o) => o.create !== false) ? undefined : false,
      retireNote: group.every((o) => o.retireNote) ? primary.retireNote : undefined,
    };
  });
}

// ─── Reconcile ───────────────────────────────────────────────────────────────

/** The time of the device-local reading that covered this groupKey, if any. */
function readingFor(groupKey: string, readings: ReadonlyMap<string, string>): string | undefined {
  let at: string | undefined;
  for (const [entry, time] of readings) {
    const covers = groupKey === entry || (entry.endsWith("|") && groupKey.startsWith(entry));
    if (covers && Number.isFinite(ms(time)) && (!at || ms(time) > ms(at))) at = time;
  }
  return at;
}

/** A reading may clear a finding only if it is newer than every sighting of it, on any device. */
function readingIsNewer(readAt: string, d: Decision): boolean {
  if (d.evidenceAt) return ms(readAt) > ms(d.evidenceAt);
  // Rows saved before reading times were recorded: compare whole days only.
  const lastSeen = d.lastSeenOn || fmtLocal(new Date(d.createdAt));
  return fmtLocal(new Date(ms(readAt))) > lastSeen;
}

/**
 * Close findings whose source no longer reports them. Only scopes that were
 * read completely may clear (never on partial or failed data), and positive
 * evidence clears device-local findings. Ignored findings keep the owner's call;
 * nothing is deleted.
 */
export async function reconcileDecisions(input: {
  observations: FindingObservation[];
  /** Shared (synced) sources read completely, e.g. "seo". */
  completeScopes: ReadonlySet<string>;
  /**
   * Device-local readings: exact groupKey, or a prefix ending in "|" (one site's
   * fresh WordPress check: "wp|site-a|"), mapped to when the reading was taken.
   * Only findings last seen before that time clear.
   */
  completePrefixes?: ReadonlyMap<string, string>;
  positiveClears?: ReadonlyMap<string, string>;
  now?: Date;
}): Promise<number> {
  const readings = input.completePrefixes ?? new Map<string, string>();
  const now = input.now ?? new Date();
  const today = fmtLocal(now);
  const observed = new Set<string>();
  const retire = new Map<string, string>();
  for (const o of input.observations) {
    for (const key of [o.groupKey, ...(o.aliasKeys ?? [])]) {
      observed.add(key);
      observed.add(findingIdentity(key));
      if (o.retireNote) retire.set(key, o.retireNote);
    }
  }
  let cleared = 0;
  for (const d of await db.decisions.toArray()) {
    if (d.mergedInto || !["open", "later", "acted"].includes(d.status)) continue;
    let note: string | undefined;
    let evidenceAt: string | undefined;
    const identity = findingIdentity(d.groupKey);
    if (input.positiveClears?.has(d.groupKey)) note = input.positiveClears.get(d.groupKey);
    else if (observed.has(d.groupKey) || observed.has(identity)) {
      if (d.status !== "acted") note = retire.get(d.groupKey);
    } else if (input.completeScopes.has(scopeOf(d.groupKey))) {
      note = `Cleared automatically: ${scopeLabel(d.groupKey)} no longer reports this (checked ${today}).`;
    } else {
      const readAt = [readingFor(d.groupKey, readings), readingFor(identity, readings)]
        .filter((at): at is string => !!at)
        .sort((a, b) => ms(b) - ms(a))[0];
      if (readAt && readingIsNewer(readAt, d)) {
        evidenceAt = isoOf(readAt);
        note = `Cleared automatically: ${scopeLabel(d.groupKey)} no longer reports this (checked ${fmtLocal(new Date(ms(readAt)))}).`;
      }
    }
    if (!note) continue;
    await persist(
      {
        ...d,
        status: "cleared",
        resolutionNote: note,
        resolvedAt: now.toISOString(),
        deferUntil: undefined,
        cooldownUntil: undefined,
        ...(evidenceAt ? { evidenceAt } : {}),
        updatedAt: now.toISOString(),
      },
      undefined,
      false,
      true,
    );
    await logAudit({
      action: "decision",
      collection: "decisions",
      recordId: d.id,
      label: `Cleared: ${d.title}`,
      detail: note,
    });
    cleared++;
  }
  return cleared;
}

/**
 * Legacy findings had random ids, so two devices could each save one for the
 * same problem. Keep the oldest as the finding, give it the newest decision,
 * and mark the others as merged copies (kept, never deleted).
 */
export async function mergeDuplicateDecisions(now: Date = new Date()): Promise<number> {
  const groups = new Map<string, Decision[]>();
  for (const d of await db.decisions.toArray()) {
    if (d.mergedInto || !d.groupKey) continue;
    const identity = findingIdentity(d.groupKey);
    groups.set(identity, [...(groups.get(identity) ?? []), d]);
  }
  let merged = 0;
  const stamp = now.toISOString();
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    const [keep, ...copies] = [...rows].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    const newest = [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    // A copy another device created after the owner's decision, without knowing it (still
    // open), never undoes that decision.
    const unawareCopy =
      newest.status === "open" && keep.status !== "open" && newest.createdAt > keep.updatedAt;
    const lifecycle =
      !unawareCopy && newest.id !== keep.id && newest.updatedAt > keep.updatedAt
        ? {
            status: newest.status,
            linkedTaskId: newest.linkedTaskId ?? keep.linkedTaskId,
            resolvedAt: newest.resolvedAt,
            resolutionNote: newest.resolutionNote,
            cooldownUntil: newest.cooldownUntil,
            deferUntil: newest.deferUntil,
            updatedAt: stamp,
          }
        : {};
    await persist(
      { ...keep, ...lifecycle, occurrences: Math.max(...rows.map((r) => r.occurrences || 0)) },
      undefined,
      false,
      true,
    );
    for (const copy of copies) {
      await persist(
        {
          ...copy,
          status: "cleared",
          mergedInto: keep.id,
          resolutionNote: `Merged duplicate of ${keep.id}`,
          resolvedAt: copy.resolvedAt ?? stamp,
          updatedAt: stamp,
        },
        undefined,
        false,
        true,
      );
      merged++;
    }
  }
  return merged;
}

/**
 * An existing task that already is this finding's follow-up, so acting never
 * creates a second task for the same thing:
 * - an overdue-task finding: the task itself
 * - an SEO issue with a planned SEO action: that action's task
 * - a mention: the Mentions "Capture" task for that article (created if missing)
 */
async function existingFollowUp(
  finding: Decision,
  due: string,
): Promise<{ id: string; create?: Task } | null> {
  if (finding.source === "task" && finding.sourceRef) return { id: finding.sourceRef };
  if (finding.source === "seo" && finding.sourceRef) {
    // An SEO action planned for this issue already has its task.
    const id = await seoActionTaskForIssue(finding.websiteId, finding.sourceRef);
    return id ? { id } : null;
  }
  if (finding.source === "mention" && finding.sourceRef) {
    const item = await db.streamItems.get(finding.sourceRef);
    if (!item || item.kind !== "mention") return null;
    const watches = await db.watchTerms.toArray();
    const identities = new Map(watches.map((watch) => [watch.id, watchIdentityKey(watch)]));
    const id = await captureTaskIdFor(item, identities);
    const websiteId =
      finding.websiteId || watches.find((watch) => watch.id === item.sourceId)?.websiteId || "";
    for (const candidate of [id, `intel-capture-${item.id}`]) {
      const existing = await db.tasks.get(candidate);
      if (existing && !existing.deletedAt) return { id: candidate };
    }
    const capture = buildIntelligenceCapture(attributedArticle(item), nowISO(), websiteId);
    return {
      id,
      create: {
        ...capture,
        id,
        linkedProject: await projectForWebsite(websiteId),
        priority: finding.severity,
        scheduledAt: due,
        reviewAt: due,
        inbox: false,
        touchedAt: todayISO(),
      },
    };
  }
  return null;
}

/** Act: turns the decision into a real, dated, linked task (or links the one that exists). */
export async function actOnDecision(
  decision: Decision,
  opts?: { dueInDays?: number },
): Promise<string> {
  const due = addDaysLocal(todayISO(), opts?.dueInDays ?? 1);
  const reuse =
    decision.source === "task" || decision.source === "mention" || decision.source === "seo"
      ? await existingFollowUp(decision, due)
      : null;
  const result = await db.transaction("rw", db.decisions, db.tasks, db.websites, async () => {
    const current = await db.decisions.get(decision.id);
    if (!current) throw new Error("This finding no longer exists. Refresh the findings list.");
    const linked = current.linkedTaskId ? await db.tasks.get(current.linkedTaskId) : undefined;
    if (linked && !linked.deletedAt && current.status === "acted")
      return { id: linked.id, changed: false, created: false };
    if (current.status !== "open")
      throw new Error("This finding has already changed. Review its current status before acting.");
    const reusable = reuse && !linked ? await db.tasks.get(reuse.id) : undefined;
    let created = false;
    let taskId: string;
    if (reuse && !linked && (reusable ? !reusable.deletedAt : reuse.create)) {
      taskId = reuse.id;
      if (!reusable && reuse.create) {
        await db.tasks.put(reuse.create);
        created = true;
      }
    } else {
      taskId =
        linked && !linked.deletedAt && !linked.archived && linked.status !== "done"
          ? linked.id
          : linked
            ? `finding-task-${current.id}-${fingerprint("followup", [linked.id, linked.completedAt || linked.createdAt])}`
            : `finding-task-${current.id}-${current.regressions || 0}`;
      if (!linked || taskId !== linked.id) {
        const task: Task = {
          id: taskId,
          title: current.recommendation?.slice(0, 140) || current.title,
          priority: current.severity,
          status: "todo",
          dueDate: "",
          scheduledAt: due,
          reviewAt: due,
          category: current.source,
          description: `${current.context}\n\nFrom Findings (${current.source}). Planned for ${due}; confirm any real deadline separately.`,
          linkedProject: await projectForWebsite(current.websiteId),
          subtasks: [],
          createdAt: nowISO(),
          touchedAt: todayISO(),
        };
        await db.tasks.put(task);
        created = true;
      }
    }
    await db.decisions.put({
      ...current,
      status: "acted",
      linkedTaskId: taskId,
      resolvedAt: nowISO(),
      cooldownUntil: cooldownFrom(current.cooldownDays ?? 7),
      updatedAt: nowISO(),
    });
    return { id: taskId, changed: true, created };
  });
  if (result.changed) {
    if (result.created) markCloudRecordDirty("tasks", result.id);
    markCloudRecordDirty("decisions", decision.id);
    queueCloudPush();
    await logAudit({
      action: "decision",
      collection: "decisions",
      recordId: decision.id,
      label: `Acted: ${decision.title}`,
      detail: result.created ? `Task linked and planned for ${due}` : "Linked to the existing task",
    });
  }
  return result.id;
}

/**
 * The Mentions "Capture" action made the follow-up task for an article: mark
 * that article's open finding (saved under any stored copy's URL) as acted.
 */
export async function linkMentionFindingsToTask(urls: string[], taskId: string): Promise<number> {
  let linked = 0;
  const stamp = nowISO();
  for (const key of [...new Set(urls.map((url) => `mention|${url}`))]) {
    for (const d of await db.decisions.where("groupKey").equals(key).toArray()) {
      if (d.mergedInto || (d.status !== "open" && d.status !== "later")) continue;
      await persist({
        ...d,
        status: "acted",
        linkedTaskId: taskId,
        resolvedAt: stamp,
        deferUntil: undefined,
        cooldownUntil: cooldownFrom(d.cooldownDays ?? 7),
        updatedAt: stamp,
      });
      linked++;
    }
  }
  return linked;
}

/**
 * Home's "Create finding" on an intelligence card: the same identity the
 * automatic review uses, so one mention or story is one finding.
 */
export function intelFindingInput(
  item: StreamItem,
  website?: { id: string; name: string },
  watchWebsiteId?: string,
): FindingObservation {
  if (item.kind === "mention") {
    const title = item.title.slice(0, 80);
    return {
      groupKey: `mention|${item.url ?? item.id}`,
      title: `Respond to mention: ${title}`,
      context: `${item.source ?? "Web"} — ${item.url ?? ""}`,
      source: "mention",
      severity: "medium",
      websiteId: watchWebsiteId || website?.id,
      sourceRef: item.id,
      recommendation: `Reply, amplify or request a link: ${title}`,
    };
  }
  return {
    groupKey: `story|${canonicalWebUrl(item.url)}`,
    title: item.title.slice(0, 140),
    context: `${website ? `Matches ${website.name}. ` : ""}Source: ${item.source ?? "Web"} — ${item.url}`,
    source: "site",
    severity: "medium",
    websiteId: website?.id,
    sourceRef: item.id,
    recommendation: website
      ? `Decide whether ${website.name} should cover or respond to this story`
      : "Decide whether this story needs a response",
  };
}

export async function ignoreDecision(decision: Decision, reason: string): Promise<void> {
  if (!reason.trim()) throw new Error("Add a reason before dismissing this finding.");
  const current = await db.decisions.get(decision.id);
  if (!current || current.status !== "open")
    throw new Error("This finding has already changed. Review its current status.");
  await persist({
    ...current,
    status: "ignored",
    resolutionNote: reason,
    resolvedAt: nowISO(),
    cooldownUntil: cooldownFrom(decision.cooldownDays ?? 30),
    updatedAt: nowISO(),
  });
  await logAudit({
    action: "decision",
    collection: "decisions",
    recordId: decision.id,
    label: `Ignored: ${decision.title}`,
    detail: reason,
  });
}

/**
 * Reopen a resolved finding (the Findings page's Reopen). A merged copy is
 * not a finding of its own: its problem lives on the row it was merged into.
 */
export async function reopenDecision(decision: Decision): Promise<void> {
  const current = await db.decisions.get(decision.id);
  if (!current) throw new Error("This finding no longer exists. Refresh the findings list.");
  if (current.mergedInto)
    throw new Error("This is a merged copy of another finding. Reopen that finding instead.");
  if (current.status === "open") return;
  await persist({
    ...current,
    status: "open",
    deferUntil: undefined,
    cooldownUntil: undefined,
    resolvedAt: undefined,
    updatedAt: nowISO(),
  });
  await logAudit({
    action: "decision",
    collection: "decisions",
    recordId: current.id,
    label: `Reopened: ${current.title}`,
  });
}

export async function deferDecision(decision: Decision, days = 7): Promise<void> {
  const current = await db.decisions.get(decision.id);
  if (!current || current.status !== "open")
    throw new Error("This finding has already changed. Review its current status.");
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new Error("Choose a deferral between 1 and 365 days.");
  const until = addDaysLocal(todayISO(), days);
  await persist({ ...current, status: "later", deferUntil: until, updatedAt: nowISO() });
  await logAudit({
    action: "decision",
    collection: "decisions",
    recordId: decision.id,
    label: `Deferred: ${decision.title}`,
    detail: `Until ${until}`,
  });
}

/** Deferred decisions come back on their date — nothing disappears quietly. */
export async function reopenDueDecisions(): Promise<number> {
  const today = todayISO();
  const later = await db.decisions.where("status").equals("later").toArray();
  const due = later.filter((d) => (d.deferUntil ?? today) <= today);
  for (const d of due)
    await persist({ ...d, status: "open", updatedAt: nowISO() }, undefined, false, true);
  return due.length;
}

// ─── Finding → decision generators ───────────────────────────────────────────

/** Turn saved records into findings (no creation cap; the sweep applies one). */
export async function generateDecisions(input: {
  seoIssues?: SEOIssue[];
  mentions?: StreamItem[];
  tasks?: Task[];
  health?: SyncHealth[];
  payments?: Payment[];
  /** Portfolio sites and watch rules, so mentions hidden on Mentions are skipped here too. */
  websites?: Website[];
  watchTerms?: WatchTerm[];
  deviceId?: string;
}): Promise<number> {
  const { observations } = observeFindings(input);
  return (await applyObservations(observations)).created;
}

/** Findings waiting for the owner's call: open ones and deferred ones now due. */
export function findingsToDecide(decisions: readonly Decision[], today: string): number {
  return decisions.filter(
    (d) =>
      !d.mergedInto &&
      (d.status === "open" || (d.status === "later" && (d.deferUntil ?? today) <= today)),
  ).length;
}

export const SEVERITY_STYLE: Record<Decision["severity"], string> = {
  critical: "text-red-600 bg-red-500/10 border-red-500/20",
  high: "text-orange-600 bg-orange-500/10 border-orange-500/20",
  medium: "text-amber-600 bg-amber-500/10 border-amber-500/20",
  low: "text-muted-foreground bg-secondary/60 border-border/40",
};
