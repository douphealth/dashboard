// ─── Signal sweep ────────────────────────────────────────────────────────────
// Turns saved signals into findings automatically while the app is open, so
// Today and the morning email no longer wait for a click on Findings.
//
// Safety rules:
// - one sweep at a time per device (module single-flight + a Web Lock across tabs)
// - at most every 30 minutes, recorded in the device-local syncMeta table
// - at most 10 new findings per pass, most severe first
// - findings only clear for sources read in full; device-local sources clear
//   only on positive evidence from this device
// - an automatic pass waits until this device has pulled the cloud copy once

import { db, type Task } from "@/lib/db";
import {
  applyObservations,
  mergeDuplicateDecisions,
  observeFindings,
  reconcileDecisions,
  reopenDueDecisions,
  type FindingObservation,
} from "@/lib/decisions";
import { deviceId } from "@/lib/deviceStatus";
import { settleFindingValidations } from "@/lib/validations";
import { reconcileSeoActionTasks } from "@/lib/seoActionTasks";
import type { CloudStatus } from "@/lib/cloudSync";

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
  const [seoIssues, mentions, allTasks, health, payments, websites, watchTerms] = await Promise.all(
    [
      db.seoIssues.toArray(),
      db.streamItems.where("kind").equals("mention").toArray(),
      db.tasks.toArray(),
      db.syncHealth.toArray(),
      db.payments.toArray(),
      db.websites.toArray(),
      db.watchTerms.toArray(),
    ],
  );
  const tasks: Task[] = allTasks.filter((task) => !task.deletedAt);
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
  const observations: FindingObservation[] = [...base.observations];
  const applied = await applyObservations(observations, {
    maxNew: MAX_NEW_FINDINGS_PER_SWEEP,
    now,
  });
  const cleared = await reconcileDecisions({
    observations,
    completeScopes: base.completeScopes,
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

/**
 * Automatic passes wait until this device has pulled the cloud copy at least
 * once (or uses no cloud sync), so it never creates a second copy of a finding
 * another device already saved, or clears one from incomplete data.
 */
export function cloudAllowsAutoSweep(status: CloudStatus, lastSync: string | null): boolean {
  if (status === "signed-out") return true;
  if (status === "connecting" || status === "syncing") return false;
  return Boolean(lastSync);
}

export interface SweepSchedulerDeps {
  run: (opts?: { force?: boolean }) => Promise<unknown>;
  cloudStatus: () => CloudStatus;
  lastCloudSync: () => string | null;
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
    cloudAllowsAutoSweep(deps.cloudStatus(), deps.lastCloudSync());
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
