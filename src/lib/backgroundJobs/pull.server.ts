/**
 * What the app pulls from the email Worker's collection: result payloads and per-job times and
 * errors only. Never the configuration, the snapshot or any secret.
 */
import { loadCollected, type BriefingEnv } from "@/lib/morningBriefing.server";
import { JOBS_STATE_KEY, type CollectedBundle, type JobsState } from "./results";

export type CollectedForApp =
  | { available: false; reason: string; at: string; bundle: null; jobs: JobsState["jobs"] }
  | { available: true; reason: null; at: string; bundle: CollectedBundle; jobs: JobsState["jobs"] };

/** Items first seen before `since` (less an hour of overlap) were already pulled by this device. */
export async function collectedForApp(env: BriefingEnv, since?: string, now = new Date()): Promise<CollectedForApp> {
  const at = now.toISOString();
  if (!env.kv) return { available: false, reason: "Collection while the app is closed runs only on the live site.", at, bundle: null, jobs: {} };
  if (env.cronSecret.length < 16)
    return { available: false, reason: "Not configured: the site has no DIGEST_CRON_SECRET, so the email Worker's results cannot be opened.", at, bundle: null, jobs: {} };
  let jobs: JobsState["jobs"] = {};
  try { jobs = (JSON.parse((await env.kv.get(JOBS_STATE_KEY)) || "null") as JobsState | null)?.jobs ?? {}; } catch { /* no state yet */ }
  const bundle = await loadCollected(env);
  const cutoff = Date.parse(since || "") - 3_600_000;
  if (Number.isFinite(cutoff)) {
    const after = (iso?: string) => Date.parse(iso || "") >= cutoff;
    if (bundle.signals) bundle.signals = {...bundle.signals,stories:bundle.signals.stories.filter(i=>after(i.firstSeenAt))};
    if (bundle.feeds) bundle.feeds = { ...bundle.feeds, items: bundle.feeds.items.filter((i) => after(i.firstSeenAt)) };
    if (bundle.mentions) bundle.mentions = { ...bundle.mentions, items: bundle.mentions.items.filter((i) => after(i.firstSeenAt) || after(i.articleProof?.checkedAt)) };
    if (bundle.audience) bundle.audience = { ...bundle.audience, readings: bundle.audience.readings.filter((r) => after(r.capturedAt)) };
  }
  return { available: true, reason: null, at, bundle, jobs };
}
