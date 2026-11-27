// Shell-level background collection: Trends, Mentions and Audience refresh
// when their saved data is stale, whichever page is open, so Home and the
// morning email do not depend on visiting each page. What the email Worker
// collected while the app was closed is merged first, so only what it did not
// cover is fetched again here. The same shell keeps the morning email's data copy
// fresh from every page (morningBriefingClient.installBriefingSnapshotKeeper), the
// signal sweep turns saved signals into findings (see signalSweep.ts), and SEO actions
// follow their linked tasks as soon as one changes (seoActionTasks.installSeoActionMirror).
import { useEffect } from "react";
import type { SweepScheduler } from "@/lib/signalSweep";
import type { CloudReadiness } from "@/lib/cloudSync";
import { db } from "@/lib/db";
import { BACKGROUND_STALE_MS, staleAudienceIds, staleCollectors } from "@/lib/backgroundCollection";

/** Let the first screen settle before any network work starts. */
const START_DELAY_MS = 15_000;
const PULL_KEY = "mc-worker-collected-at";
const PULL_EVERY_MS = 30 * 60_000;
let lastCheckAt = 0;
let checking = false;
let sweep: SweepScheduler | null = null;
let lastPullAt = 0;
let pulling: Promise<void> | null = null;

/**
 * Worker rows merge only onto current data: after this device's first cloud pull in this
 * session (so tombstones, archive states and decisions from other devices are here), or on a
 * device that has never been connected to cloud sync. A browser connected before reads as
 * signed out until its cloud start (or after its Google hour runs out), so it waits for this
 * session's pull too, as the signal sweep does.
 */
export function readyForWorkerMerge(status: string, needsReconnect: boolean, readiness?: CloudReadiness) {
  if (status === "synced") return true;
  if (status !== "signed-out" || needsReconnect) return false;
  return !readiness?.remembered || readiness.pulledThisSession;
}

/**
 * Cloud sync, once loaded (it is part of the shell, so this resolves at once in the app).
 * Until then the merge waits; the app's own collection is never held up by it.
 */
let cloud: typeof import("@/lib/cloudSync") | null = null;
export function prepareWorkerMerge() {
  return import("@/lib/cloudSync").then((module) => { cloud = module; return module; });
}

/** Pull and merge the Worker's results, at most every 30 minutes. Never throws. */
export function pullWorkerResults(now = Date.now()): Promise<void> {
  if (pulling) return pulling;
  if (now - lastPullAt < PULL_EVERY_MS || !cloud || !readyForWorkerMerge(cloud.getCloudStatus(), cloud.cloudNeedsReconnect(), cloud.cloudReadiness())) return Promise.resolve();
  lastPullAt = now;
  pulling = (async () => {
    let since: string | undefined;
    try { since = localStorage.getItem(PULL_KEY) || undefined; } catch { /* storage unavailable: pull everything */ }
    // Owner-gated: a locked device or a local preview is refused, and nothing changes.
    const { pullCollected } = await import("@/lib/collectedResults.functions");
    const result = await pullCollected({ data: { since } });
    if (!result.available) return;
    const { applyCollectedResults } = await import("@/lib/backgroundJobs/applyCollected");
    await applyCollectedResults(result.bundle);
    // What the Worker found while the app was closed becomes findings now.
    sweep?.afterCollection();
    void noteEmailData();
    try { localStorage.setItem(PULL_KEY, result.at); } catch { /* next pull repeats; merging is idempotent */ }
  })().catch(() => undefined).finally(() => { pulling = null; });
  return pulling;
}

/** New data for the morning email: its copy refreshes soon (loaded on demand, never blocks). */
function noteEmailData() {
  return import("@/lib/morningBriefingClient").then((m) => m.noteBriefingDataChanged()).catch(() => undefined);
}

async function collectIfStale() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  lastCheckAt = Date.now();
  await pullWorkerResults();
  const [feedSources, watchTerms, audienceAccounts] = await Promise.all([
    db.feedSources.toArray(),
    db.watchTerms.toArray(),
    db.audienceAccounts.toArray(),
  ]);
  const now = Date.now();
  const stale = staleCollectors({ now, feedSources, watchTerms, audienceAccounts });
  if (!stale.industry && !stale.mentions && !stale.audience) return;
  // Loaded on demand so the collectors stay out of the shell's first bundle.
  const { runAudienceCollector, runIndustryCollector, runMentionCollector } =
    await import("@/lib/controlCenter");
  // One collector at a time. Each is single-flight, so a page refresh that is
  // already running is joined rather than repeated. Failures are recorded in
  // collector health by the collectors themselves. Like the Mentions and
  // Audience pages' own auto-refresh, only stale rules and profiles are checked.
  if (stale.industry) await runIndustryCollector(false).catch(() => undefined);
  if (stale.mentions) await runMentionCollector(false, { staleOnly: true }).catch(() => undefined);
  const audienceIds = stale.audience ? staleAudienceIds({ now, audienceAccounts }) : [];
  if (audienceIds.length) await runAudienceCollector(audienceIds).catch(() => undefined);
  // New mentions and readings become findings now rather than at the next pass.
  sweep?.afterCollection();
  void noteEmailData();
}

function whenIdle(task: () => void) {
  const idle = (
    window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof idle === "function") idle(task, { timeout: 10_000 });
  else window.setTimeout(task, 0);
}

export function useBackgroundIntelligence() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const run = () => {
      if (checking || document.visibilityState !== "visible") return;
      if (lastCheckAt && Date.now() - lastCheckAt < BACKGROUND_STALE_MS) return;
      checking = true;
      whenIdle(() => {
        void collectIfStale()
          .catch(() => undefined)
          .finally(() => {
            checking = false;
          });
      });
    };
    const timer = window.setTimeout(run, START_DELAY_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // Loaded on demand so the findings engine stays out of the shell's first bundle.
    let cancelled = false;
    void import("@/lib/signalSweep")
      .then(async ({ installSignalSweep }) => {
        const installed = await installSignalSweep();
        if (cancelled) installed.stop();
        else sweep = installed;
      })
      .catch(() => undefined);
    // SEO actions follow their tasks the moment Tasks, Today or any page changes one.
    let stopSeoMirror = () => {};
    void import("@/lib/seoActionTasks")
      .then(({ installSeoActionMirror }) => {
        if (!cancelled) stopSeoMirror = installSeoActionMirror();
      })
      .catch(() => undefined);
    // A device that reconnects to cloud sync later still gets the Worker's results.
    let disposed = false;
    let offCloud = () => {};
    let offKeeper = () => {};
    const mountedAt = Date.now();
    void prepareWorkerMerge()
      .then(async (cloudSync) => {
        if (disposed) return;
        offCloud = cloudSync.onCloudStatus((status) => {
          // The first pull waits for the first screen to settle, like the collectors.
          if (status !== "synced" || document.visibilityState !== "visible" || Date.now() - mountedAt < START_DELAY_MS) return;
          void pullWorkerResults();
        });
        // The morning email's data copy, refreshed from whichever page is open.
        const { installBriefingSnapshotKeeper } = await import("@/lib/morningBriefingClient");
        if (!disposed) offKeeper = installBriefingSnapshotKeeper(cloudSync);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      sweep?.stop();
      sweep = null;
      stopSeoMirror();
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      offCloud();
      offKeeper();
    };
  }, []);
}

export function BackgroundIntelligence() {
  useBackgroundIntelligence();
  return null;
}
