// ─── Validation ledger helpers ───────────────────────────────────────────────
// A change is not "done" until it is proven. This module owns the lifecycle:
// pending → validating → monitoring → passed / failed.

import { db, type Decision, type Task, type Validation, type ValidationStatus } from "@/lib/db";
import { todayISO, addDaysLocal, fmtLocal } from "@/lib/overdue";
import { stableBootstrapId } from "@/lib/bootstrapIdentity";
import {
  markCloudRecordCreated,
  markCloudRecordDirty,
  queueCloudPush,
  writeInBackground,
} from "@/lib/cloudSync";
import { reviewDaysFor, scopeLabel, scopeOf } from "@/lib/decisions";
import { failedCheckListed } from "@/lib/failedChecks";

export const OPEN_STATUSES: ValidationStatus[] = ["pending", "validating", "monitoring"];

export function isOpenValidation(v: Validation): boolean {
  return OPEN_STATUSES.includes(v.status);
}

/**
 * Only things needing proof now, or very soon. Newest review date first. A
 * failed check shows for two weeks, and only until a newer check of the same
 * change exists (the reopened finding carries the problem from there).
 */
export function pendingValidations(all: Validation[], today = todayISO(), limit = 4): Validation[] {
  return all
    .filter((v) => failedCheckListed(v, all, today) || isOpenValidation(v))
    .sort((a, b) => {
      if (a.status === "failed" && b.status !== "failed") return -1;
      if (b.status === "failed" && a.status !== "failed") return 1;
      return (a.reviewAt || "9999").localeCompare(b.reviewAt || "9999");
    })
    .slice(0, limit);
}

export function isDueForReview(v: Validation, today = todayISO()): boolean {
  return !!v.reviewAt && v.reviewAt <= today && isOpenValidation(v);
}

export function statusLabel(v: Validation, today = todayISO()): string {
  switch (v.status) {
    case "pending":
      return "Waiting for validation";
    case "validating":
      return isDueForReview(v, today) ? "Ready to verify" : "Validating";
    case "monitoring":
      return isDueForReview(v, today) ? "Observation window closed" : "Monitoring";
    case "passed":
      return "Verified";
    default:
      return "Failed";
  }
}

export async function recordValidation(input: {
  title: string;
  /** Stable id, so the same check made on two devices is one record. Defaults to a new id. */
  id?: string;
  entityId?: string;
  entityLabel?: string;
  actionId?: string;
  section?: string;
  successCriteria?: string;
  observationDays?: number;
  /** Explicit review date (YYYY-MM-DD); wins over observationDays. */
  reviewAt?: string;
  status?: ValidationStatus;
  source?: string;
}): Promise<Validation> {
  if (input.id) {
    const existing = await db.validations.get(input.id);
    if (existing) return existing;
  }
  const now = new Date().toISOString();
  const v: Validation = {
    id: input.id ?? `val_${now}_${Math.random().toString(36).slice(2, 8)}`,
    title: input.title,
    entityId: input.entityId,
    entityLabel: input.entityLabel,
    actionId: input.actionId,
    section: input.section,
    status: input.status ?? "validating",
    startedAt: now,
    reviewAt: input.reviewAt ?? addDaysLocal(todayISO(), input.observationDays ?? 7),
    successCriteria: input.successCriteria,
    source: input.source,
    createdAt: now,
    updatedAt: now,
  };
  await db.validations.put(v);
  try {
    // A stable id names the check, so another device may hold it already, with the owner's
    // verdict: the create only fills the cloud and never replaces that copy.
    if (input.id) markCloudRecordCreated("validations", v.id);
    else markCloudRecordDirty("validations", v.id);
    queueCloudPush();
  } catch {
    /* offline-safe */
  }
  return v;
}

/**
 * Scopes the signal sweep observes in full, so it can judge a fix by itself.
 * Anything else (manual findings) asks the owner.
 */
const OBSERVED_SCOPES = new Set([
  "seo",
  "sync",
  "cf-deploy",
  "cf-stuck",
  "wp",
  "wp-plugins",
  "search",
  "search-drop",
  "audience-drop",
]);

const SECTION_OF_SCOPE: Record<string, string> = {
  seo: "seo",
  search: "seo",
  "search-drop": "seo",
  wp: "wp-manage",
  "wp-plugins": "wp-manage",
  "cf-deploy": "cloudflare",
  "cf-stuck": "cloudflare",
  "audience-drop": "audience",
  "payment-overdue": "payments",
};

const MAX_FIX_AGE_DAYS = 30;

/**
 * The "did it work" step for findings: every completed follow-up (last 30
 * days) gets one validation, and on its review date the sweep decides it from
 * the finding: cleared means passed, reopened as "Fix did not work" means
 * failed. Checks no source can observe are left "monitoring" for the owner.
 */
export async function settleFindingValidations(input: {
  decisions: Decision[];
  tasks: ReadonlyMap<string, Task>;
  now?: Date;
}): Promise<{ created: number; passed: number; failed: number }> {
  const now = input.now ?? new Date();
  const today = fmtLocal(now);
  const counts = { created: 0, passed: 0, failed: 0 };
  const byTask = new Map<string, Decision>();
  for (const d of input.decisions) {
    if (d.mergedInto || !d.linkedTaskId) continue;
    byTask.set(d.linkedTaskId, d);
    // Paying a bill or finishing an overdue task is bookkeeping, and reviewing a
    // mention or story is a reply, not a fix: none of them has a result to verify.
    if (d.source === "payment" || d.source === "task") continue;
    if (scopeOf(d.groupKey) === "mention" || scopeOf(d.groupKey) === "story") continue;
    const task = input.tasks.get(d.linkedTaskId);
    if (!task || task.deletedAt || task.status !== "done") continue;
    const doneAt = new Date(task.completedAt || "");
    if (!Number.isFinite(doneAt.getTime())) continue;
    if (now.getTime() - doneAt.getTime() > MAX_FIX_AGE_DAYS * 86_400_000) continue;
    const id = await stableBootstrapId("validation-v1", `${d.groupKey}|${task.id}`);
    if (await db.validations.get(id)) continue;
    const scope = scopeOf(d.groupKey);
    const automatic = OBSERVED_SCOPES.has(scope);
    await recordValidation({
      id,
      title: `Check the fix: ${d.title}`.slice(0, 200),
      entityId: d.websiteId,
      actionId: task.id,
      section: SECTION_OF_SCOPE[scope] ?? "decisions",
      successCriteria: automatic
        ? `${scopeLabel(d.groupKey)} no longer reports: ${d.title}`
        : `Confirm the problem is gone: ${d.title}`,
      reviewAt: addDaysLocal(fmtLocal(doneAt), reviewDaysFor(d.groupKey)),
      status: automatic ? "validating" : "monitoring",
      source: "findings",
    });
    counts.created++;
  }

  const due = await db.validations.where("status").equals("validating").toArray();
  for (const v of due) {
    if (v.source !== "findings" || !v.actionId || !v.reviewAt || v.reviewAt > today) continue;
    const finding = byTask.get(v.actionId);
    if (!finding) continue;
    let status: ValidationStatus | null = null;
    let result = "";
    if (finding.status === "cleared") {
      status = "passed";
      result = `Passed: ${scopeLabel(finding.groupKey)} no longer reports this (checked ${today}).`;
    } else if (finding.status === "open" && (finding.regressions ?? 0) > 0) {
      status = "failed";
      result = `Failed: ${scopeLabel(finding.groupKey)} still reports this (checked ${today}). The finding was reopened.`;
    }
    if (!status) continue;
    await setValidationResult(v.id, status, result, { background: true });
    counts[status === "passed" ? "passed" : "failed"]++;
  }
  return counts;
}

/**
 * Record a check's verdict. `background` marks the sweep's own verdict: on a check the cloud
 * has never received it stays fill-only, so a verdict the owner gave on another device wins.
 */
export async function setValidationResult(
  id: string,
  status: ValidationStatus,
  result?: string,
  options: { background?: boolean } = {},
): Promise<void> {
  const now = new Date().toISOString();
  const update = () =>
    db.validations.update(id, {
      status,
      result,
      validatedAt: status === "passed" || status === "failed" ? now : undefined,
      updatedAt: now,
    });
  if (options.background) await writeInBackground([db.validations], update);
  else await update();
  try {
    markCloudRecordDirty("validations", id, "put", undefined, { background: options.background });
    queueCloudPush();
  } catch {
    /* offline-safe */
  }
}
