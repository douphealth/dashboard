// Shell-level background collection: Trends, Mentions and Audience refresh
// when their saved data is stale, whichever page is open, so Home and the
// morning email do not depend on visiting each page. The signal sweep then
// turns saved signals into findings (see signalSweep.ts).
import { useEffect } from "react";
import type { SweepScheduler } from "@/lib/signalSweep";
import { db } from "@/lib/db";
import { BACKGROUND_STALE_MS, staleAudienceIds, staleCollectors } from "@/lib/backgroundCollection";

/** Let the first screen settle before any network work starts. */
const START_DELAY_MS = 15_000;
let lastCheckAt = 0;
let checking = false;
let sweep: SweepScheduler | null = null;

async function collectIfStale() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  lastCheckAt = Date.now();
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
    return () => {
      cancelled = true;
      sweep?.stop();
      sweep = null;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
}

export function BackgroundIntelligence() {
  useBackgroundIntelligence();
  return null;
}
