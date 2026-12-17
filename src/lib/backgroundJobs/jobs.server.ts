/**
 * Background collection by the email Worker, so Trends, Mentions, Audience, site health and Bing
 * search keep moving while the app is closed. Worker-safe: no database, no browser APIs.
 *
 * Each scheduled run spends a small subrequest budget (safe on the Workers Free plan) on whichever
 * jobs are due, the most overdue first. A job works through its units (sources, rules, profiles,
 * sites) a few at a time and remembers where it is in `jobs-state:v1`, so a pass can span runs.
 * Results are sealed with the scheduler secret under `collected:<job>:v1`; the email reads them,
 * and the app merges them with the same stable ids it uses for its own collection.
 *
 * What it may collect comes from `collect-config:v1`, which the site writes whenever the owner's
 * browser refreshes the email snapshot. Paid lookups stay off unless MC_ALLOW_PAID_INTELLIGENCE is
 * set on the Worker, and then run at most once per rule per day.
 */
import type { Bindings } from "@/lib/signals/http.server";
import type { Desk } from "@/lib/signals/model";
import { collectSignals } from "@/lib/signals/scheduler.server";
import { audienceReadingIdentity } from "@/lib/audienceMeasurements";
import { canonicalWebUrl, isTrustedAudienceReading } from "@/lib/intelligenceQuality";
import { mapLimited } from "@/lib/intelligenceRunQuality";
import type { MentionTerm } from "@/lib/intelligenceCollectors.server";
import { openJson, sealJson, type BriefingEnv, type KVLike } from "@/lib/morningBriefing.server";
import { beyondIndustryRetention } from "@/lib/trendRetention";
import type { WpProbe } from "@/lib/wpProbe";
import { needsConfirmation, nextSiteHealth } from "./siteHealth";
import {
  COLLECT_CONFIG_KEY, JOBS_STATE_KEY, JOB_NAMES, PAID_LEDGER_KEY, collectedKey,
  type BingHostDigest, type CollectConfig, type CollectedAudience, type CollectedBing, type CollectedFeeds,
  type CollectedMentions, type CollectedSiteHealth, type JobName, type JobState, type JobsState,
} from "./results";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Subrequests one scheduled run may spend on collection (the Free plan allows 50 in all). */
export const TICK_BUDGET = 40;
/**
 * The budget on the email's run (minute 2), when the email was checked but not sent: its own
 * storage reads and writes (settings, state, copy, heartbeat) leave less room, whether or not
 * Cloudflare counts them as subrequests.
 */
export const EMAIL_RUN_BUDGET = 30;

/** Raising the budget requires both explicit paid-plan confirmation and an operator-set limit.
 * A missing, malformed or oversized setting can never silently raise the Free budget. */
export function collectionBudget(email: boolean, env: { MC_WORKER_PLAN?: string; MC_WORKER_BUDGET?: string }) {
  const value = Number(env.MC_WORKER_BUDGET);
  const ceiling = env.MC_WORKER_PLAN === "paid" && Number.isSafeInteger(value) && value >= 40 && value <= 8_000 ? value : TICK_BUDGET;
  return email ? ceiling - (TICK_BUDGET - EMAIL_RUN_BUDGET) : ceiling;
}

type RawFeedItem = { title: string; url: string; summary?: string; publishedAt?: string; source?: string; sourceUrl?: string };
type CoverageResult = Awaited<ReturnType<typeof import("@/lib/intelligenceCollectors.server").collectMentionCoverage>>["results"][number];
type AudienceResult = Awaited<ReturnType<typeof import("@/lib/intelligenceCollectors.server").collectAudienceMetrics>>["readings"][number];
type BingList = Awaited<ReturnType<typeof import("./bing.server").listBingProperties>>;

/** Provider calls, injectable so tests (and a local Worker run) never reach the network. */
export interface JobDeps {
  readFeed(url: string, feedUrl?: string): Promise<{ feedUrl: string; items: RawFeedItem[] }>;
  collectMentions(terms: MentionTerm[], options: { ownedHosts?: string[] }): Promise<{ results: CoverageResult[] }>;
  collectAudience(accounts: { id: string; platform: string; url: string }[]): Promise<{ readings: AudienceResult[] }>;
  probeSite(url: string): Promise<WpProbe>;
  listBing(): Promise<BingList>;
  readBing(source: BingList["properties"] extends Map<string, infer V> ? V : never, now: Date): Promise<BingHostDigest>;
}

async function defaultDeps(): Promise<JobDeps> {
  const [feeds, collectors, wp, bing, runtime] = await Promise.all([
    import("./savedFeed.server"),
    import("@/lib/intelligenceCollectors.server"),
    import("@/lib/wpProbe.server"),
    import("./bing.server"),
    import("@/lib/cloudflareRuntimeEnv.server"),
  ]);
  return {
    // Saved feed URLs only: a refused feed costs one request, not a crawl for a new one.
    readFeed: feeds.readSavedFeed,
    collectMentions: collectors.collectMentionCoverage,
    collectAudience: collectors.collectAudienceMetrics,
    probeSite: wp.probeSite,
    listBing: async () => bing.listBingProperties(await runtime.readCloudflareRuntimeEnv()),
    readBing: (property, now) => bing.readBingDigest(property.source, property.url, now),
  };
}

interface Ctx {
  now: Date;
  cfg: CollectConfig;
  deps: JobDeps;
  collected: <T>(job: JobName) => Promise<T | null>;
  save: (job: JobName, value: unknown) => void;
  ledger: Record<string, string>;
  ledgerChanged: boolean;
}

interface Job<U> {
  name: JobName;
  intervalMs: number;
  /** Estimated subrequests per unit. */
  cost: number;
  /** Subrequests spent once per run of this job, whatever the units (e.g. listing Bing sites). */
  setupCost?: number;
  id(unit: U): string;
  /** Units of a regular pass that still need work (stale ones only, where the app also collects). */
  units(ctx: Ctx): Promise<U[]>;
  /** Units due between passes (a site that failed once is probed again within the hour). */
  between?(ctx: Ctx): Promise<U[]>;
  run(units: U[], ctx: Ctx): Promise<void>;
}

const at = (iso?: string) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? t : 0; };
const latest = (...isos: (string | undefined)[]) => Math.max(0, ...isos.map(at));
/** Work is redone a little before the interval so a pass never slips a whole interval late. */
const staleFor = (intervalMs: number) => intervalMs - 30 * 60_000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

const feedsJob: Job<CollectConfig["feeds"][number]> = {
  // One saved feed URL and at most three redirect hops (readSavedFeed), whether it answers or not.
  name: "feeds", intervalMs: 6 * HOUR_MS, cost: 4,
  id: (s) => s.id,
  async units(ctx) {
    const prior = await ctx.collected<CollectedFeeds>("feeds");
    return ctx.cfg.feeds.filter((s) => ctx.now.getTime() - latest(s.lastCheckedAt, prior?.sources[s.id]?.checkedAt) > staleFor(this.intervalMs));
  },
  async run(units, ctx) {
    const prior = (await ctx.collected<CollectedFeeds>("feeds")) ?? { at: "", sources: {}, items: [] };
    const now = ctx.now.toISOString();
    const items = new Map(prior.items.map((item) => [`${item.sourceId}|${canonicalWebUrl(item.url)}`, item]));
    await mapLimited(units, 3, async (source) => {
      try {
        const read = await ctx.deps.readFeed(source.url, source.feedUrl);
        prior.sources[source.id] = { checkedAt: now, success: now, count: read.items.length, feedUrl: read.feedUrl, error: null, memberIds: source.memberIds };
        for (const item of read.items.slice(0, 40)) {
          // Undated stories cannot be shown as fresh; very old ones were pruned on purpose.
          if (!item.title || !/^https?:\/\//i.test(item.url) || !item.publishedAt || beyondIndustryRetention(item.publishedAt, ctx.now.getTime())) continue;
          const key = `${source.id}|${canonicalWebUrl(item.url)}`;
          items.set(key, {
            sourceId: source.id, title: item.title.slice(0, 300), url: item.url, source: item.source || source.name, sourceUrl: item.sourceUrl || source.url,
            summary: item.summary?.slice(0, 600), publishedAt: item.publishedAt, firstSeenAt: items.get(key)?.firstSeenAt ?? now,
          });
        }
      } catch (e) {
        prior.sources[source.id] = { checkedAt: now, success: prior.sources[source.id]?.success, count: prior.sources[source.id]?.count, feedUrl: source.feedUrl, error: message(e), memberIds: source.memberIds };
      }
    });
    const keepAfter = ctx.now.getTime() - 10 * DAY_MS;
    prior.items = [...items.values()].filter((item) => at(item.publishedAt) >= keepAfter)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 600);
    prior.at = now;
    ctx.save("feeds", prior);
  },
};

const mentionsJob: Job<CollectConfig["watches"][number]> = {
  name: "mentions", intervalMs: 6 * HOUR_MS, cost: 5,
  id: (w) => w.id,
  async units(ctx) {
    const prior = await ctx.collected<CollectedMentions>("mentions");
    return ctx.cfg.watches.filter((w) => ctx.now.getTime() - latest(w.lastCheckedAt, prior?.terms[w.id]?.checkedAt) > staleFor(this.intervalMs));
  },
  async run(units, ctx) {
    const prior = (await ctx.collected<CollectedMentions>("mentions")) ?? { at: "", terms: {}, items: [] };
    const now = ctx.now.toISOString();
    const today = now.slice(0, 10);
    // At most one paid lookup per rule per day, counting the app's own (lastPaidAt) too.
    const allowPaid = (w: (typeof units)[number]) => ctx.ledger[w.id]?.slice(0, 10) !== today && ctx.now.getTime() - at(w.lastPaidAt) >= DAY_MS;
    const { results } = await ctx.deps.collectMentions(units.map((w) => ({
      id: w.id, term: w.term, type: w.type, anchors: w.anchors, negatives: w.negatives, aliases: w.aliases, mutedHosts: w.mutedHosts, allowPaid: allowPaid(w),
    })), { ownedHosts: ctx.cfg.ownedHosts });
    const items = new Map(prior.items.map((item) => [`${item.termId}|${canonicalWebUrl(item.url)}`, item]));
    for (const result of results) {
      const watch = units.find((w) => w.id === result.termId);
      if (!watch) continue;
      const old=prior.terms[watch.id]?.term===watch.term ? prior.terms[watch.id] : undefined;
      prior.terms[watch.id] = { checkedAt: now, checked: result.checked, success: result.checked ? result.fetchedAt : old?.success,
        count: result.checked ? result.items.length : old?.count,
        providers: result.providers.map(p => {
          const previous=old?.providers?.find(v=>v.name===p.name);
          return {...p,success:p.ok ? result.fetchedAt : previous?.success, count:p.ok ? p.count : previous?.count ?? 0};
        }), error: result.error, paidUsed: result.paidUsed, memberIds: watch.memberIds, term: watch.term };
      if (result.paidUsed) { ctx.ledger[watch.id] = now; ctx.ledgerChanged = true; }
      for (const item of result.items) {
        const key = `${watch.id}|${canonicalWebUrl(item.url)}`;
        const existing=items.get(key);
        if(existing?.articleProof && existing.term===watch.term) {
          existing.retrievalProviders=[...new Set([...existing.retrievalProviders,...item.retrievalProviders])];
          continue;
        }
        items.set(key, {
          termId: watch.id, term: watch.term, title: item.title.slice(0, 300), url: item.url, alternateUrls: item.alternateUrls,
          source: item.source, sourceUrl: item.sourceUrl, summary: item.summary?.slice(0, 600), publishedAt: item.publishedAt,
          firstSeenAt: items.get(key)?.firstSeenAt ?? now, fetchedAt: result.fetchedAt,
          articleProof: item.articleProof, verification: item.verification, verificationReason: item.verificationReason.slice(0, 400), confidence: item.confidence,
          matchedAnchors: item.matchedAnchors, retrievalProviders: item.retrievalProviders, corroborationCount: item.corroborationCount,
        });
      }
    }
    const keepAfter = ctx.now.getTime() - 30 * DAY_MS;
    prior.items = [...items.values()].filter((item) => at(item.firstSeenAt) >= keepAfter)
      .sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt)).slice(0, 500);
    prior.at = now;
    ctx.save("mentions", prior);
  },
};

const audienceJob: Job<CollectConfig["audience"][number]> = {
  name: "audience", intervalMs: DAY_MS, cost: 4,
  id: (a) => a.id,
  async units(ctx) {
    const prior = await ctx.collected<CollectedAudience>("audience");
    return ctx.cfg.audience.filter((a) => {
      const previous = prior?.accounts[a.id];
      const checkedAt = previous?.sourceUrl === a.url ? previous.checkedAt : undefined;
      return latest(a.lastCheckedAt, checkedAt) < Date.parse(ctx.now.toISOString().slice(0,10));
    });
  },
  async run(units, ctx) {
    const prior = (await ctx.collected<CollectedAudience>("audience")) ?? { at: "", accounts: {}, readings: [] };
    const { readings } = await ctx.deps.collectAudience(units.map((a) => ({ id: a.id, platform: a.platform, url: a.url })));
    const byKey = new Map(prior.readings.map((r) => [JSON.stringify([...audienceReadingIdentity(r), r.capturedAt.slice(0, 10)]), r]));
    for (const reading of readings) {
      if (!units.some((a) => a.id === reading.accountId)) continue;
      const trusted = reading.method === "official-api" && isTrustedAudienceReading(reading);
      const old = prior.accounts[reading.accountId];
      prior.accounts[reading.accountId] = { checkedAt: reading.capturedAt, sourceUrl: reading.sourceUrl,
        success:trusted?reading.capturedAt:old?.sourceUrl===reading.sourceUrl?old?.success:undefined, trusted, status: reading.status, evidence: reading.evidence, action: reading.action, errorCode: reading.errorCode };
      // Like the app: one identity-verified reading per profile identity and UTC day, the latest wins.
      if (trusted) byKey.set(JSON.stringify([...audienceReadingIdentity(reading), reading.capturedAt.slice(0, 10)]), reading);
    }
    const keepAfter = ctx.now.getTime() - 45 * DAY_MS;
    prior.readings = [...byKey.values()].filter((r) => at(r.capturedAt) >= keepAfter).sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
    prior.at = ctx.now.toISOString();
    ctx.save("audience", prior);
  },
};

const siteHealthJob: Job<CollectConfig["sites"][number]> = {
  name: "siteHealth", intervalMs: DAY_MS, cost: 8,
  id: (s) => s.id,
  async units(ctx) { return ctx.cfg.sites; },
  async between(ctx) {
    const prior = await ctx.collected<CollectedSiteHealth>("siteHealth");
    return ctx.cfg.sites.filter((s) => needsConfirmation(prior?.sites[s.id], ctx.now.getTime()));
  },
  async run(units, ctx) {
    const prior = (await ctx.collected<CollectedSiteHealth>("siteHealth")) ?? { at: "", sites: {} };
    await mapLimited(units, 2, async (site) => {
      let probe: WpProbe;
      try { probe = await ctx.deps.probeSite(site.url); }
      catch (e) { probe = { url: site.url, ok: false, status: null, error: message(e) } as WpProbe; }
      prior.sites[site.id] = nextSiteHealth(site, probe, prior.sites[site.id], ctx.now);
    });
    // Sites removed or paused since are no longer reported.
    const current = new Set(ctx.cfg.sites.map((s) => s.id));
    for (const id of Object.keys(prior.sites)) if (!current.has(id)) delete prior.sites[id];
    prior.at = ctx.now.toISOString();
    ctx.save("siteHealth", prior);
  },
};

const bingJob: Job<string> = {
  name: "bing", intervalMs: DAY_MS, cost: 3, setupCost: 3,
  id: (host) => host,
  async units(ctx) { return ctx.cfg.ownedHosts; },
  async run(hosts, ctx) {
    const prior = (await ctx.collected<CollectedBing>("bing")) ?? { at: "", error: null, hosts: {} };
    const { properties, error } = await ctx.deps.listBing();
    prior.error = error;
    await mapLimited(hosts.filter((host) => properties.has(host)), 2, async (host) => {
      prior.hosts[host] = await ctx.deps.readBing(properties.get(host)!, ctx.now);
    });
    const owned = new Set(ctx.cfg.ownedHosts);
    for (const host of Object.keys(prior.hosts)) if (!owned.has(host)) delete prior.hosts[host];
    prior.at = ctx.now.toISOString();
    ctx.save("bing", prior);
  },
};

export const JOBS: readonly Job<any>[] = [feedsJob, mentionsJob, audienceJob, siteHealthJob, bingJob];

async function readPlain<T>(kv: KVLike, key: string, fallback: T): Promise<T> {
  try { return (JSON.parse((await kv.get(key)) || "null") as T) ?? fallback; } catch { return fallback; }
}

export type JobRun = { job: JobName; units: number; completed: boolean; error: string | null };

/**
 * Spend one run's budget on the jobs that are due. Never throws for a provider failure: those
 * are recorded per job (and per source, rule or site) for the app and the email to show.
 */
export async function runDueJobs(
  env: BriefingEnv,
  opts: { now?: Date; budget?: number; deps?: Partial<JobDeps>; signals?: Bindings } = {},
): Promise<{ ran: JobRun[]; skipped: string | null }> {
  const now = opts.now ?? new Date();
  const kv = env.kv;
  if (!kv) return { ran: [], skipped: "no-storage" };
  if (env.cronSecret.length < 16) return { ran: [], skipped: "worker-missing-secret" };
  const rawConfig = await kv.get(COLLECT_CONFIG_KEY);
  if (!rawConfig) return { ran: [], skipped: "not-configured" };
  let cfg: CollectConfig;
  try { cfg = await openJson<CollectConfig>(rawConfig, env.cronSecret); }
  catch { return { ran: [], skipped: "secret_mismatch" }; }

  const state = await readPlain<JobsState>(kv, JOBS_STATE_KEY, { version: 1, jobs: {} });
  state.jobs ??= {};
  const cache = new Map<JobName, unknown>();
  const changed = new Set<JobName>();
  const ctx: Ctx = {
    now, cfg, deps: { ...(await defaultDeps()), ...opts.deps },
    async collected<T>(job: JobName) {
      if (!cache.has(job)) {
        const raw = await kv.get(collectedKey(job));
        cache.set(job, raw ? await openJson<T>(raw, env.cronSecret).catch(() => null) : null);
      }
      return cache.get(job) as T | null;
    },
    save(job, value) { cache.set(job, value); changed.add(job); },
    ledger: await readPlain<Record<string, string>>(kv, PAID_LEDGER_KEY, {}),
    ledgerChanged: false,
  };

  // Due jobs, a pass in progress first, then the most overdue; never-run jobs count as most overdue.
  const order = JOBS.map((job) => {
    const s = state.jobs[job.name] ?? {};
    const inPass = !!s.passStartedAt;
    const passDue = inPass || now.getTime() - at(s.lastCompletedAt) >= job.intervalMs;
    return { job, s, inPass, passDue, overdue: inPass ? Infinity : now.getTime() - at(s.lastCompletedAt) - job.intervalMs };
  }).sort((a, b) => b.overdue - a.overdue || JOB_NAMES.indexOf(a.job.name) - JOB_NAMES.indexOf(b.job.name));

  let budget = opts.budget ?? TICK_BUDGET;
  const signals = opts.signals && (cfg.sites.length || cfg.watches.length || cfg.audience.length) ? opts.signals : undefined;
  const reserved = signals ? Math.floor(budget * .44) : 0;
  budget -= reserved;
  let stateChanged = false;
  const ran: JobRun[] = [];
  for (const { job, s, passDue } of order) {
    const done = new Set(passDue ? s.done ?? [] : []);
    const candidates = passDue
      ? (await job.units(ctx)).filter((unit) => !done.has(job.id(unit)))
      : (await job.between?.(ctx)) ?? [];
    if (!candidates.length) {
      // A due pass with nothing left (all fresh, or all done) is complete without spending anything.
      if (passDue) {
        state.jobs[job.name] = { ...s, done: [], passStartedAt: undefined, lastCompletedAt: now.toISOString() };
        stateChanged = true;
      }
      continue;
    }
    const room = Math.floor((budget - (job.setupCost ?? 0)) / job.cost);
    if (room < 1) continue;
    const chunk = candidates.slice(0, room);
    let error: string | null = null;
    try { await job.run(chunk, ctx); }
    catch (e) { error = message(e); }
    budget -= (job.setupCost ?? 0) + chunk.length * job.cost;
    const next: JobState = { ...s, lastRunAt: now.toISOString(), lastError: error };
    if (passDue) {
      chunk.forEach((unit) => done.add(job.id(unit)));
      const completed = candidates.length <= chunk.length;
      Object.assign(next, completed
        ? { done: [], passStartedAt: undefined, lastCompletedAt: now.toISOString() }
        : { done: [...done], passStartedAt: s.passStartedAt ?? now.toISOString() });
      ran.push({ job: job.name, units: chunk.length, completed, error });
    } else ran.push({ job: job.name, units: chunk.length, completed: true, error });
    state.jobs[job.name] = next;
    stateChanged = true;
  }

  if (signals) {
    try {
      const result = await collectSignals({cfg, env:signals, kv, now, budget:budget+reserved,
        previous:await ctx.collected<Desk>("signals"), mentions:await ctx.collected<CollectedMentions>("mentions")});
      if(result.mentionsChanged) ctx.save("mentions",result.mentions);
      if(result.touched) {
        ctx.save("signals",result.desk);
        state.jobs.signals={lastRunAt:now.toISOString(),lastCompletedAt:result.more?state.jobs.signals?.lastCompletedAt:now.toISOString(),lastError:null};
        stateChanged=true;
        ran.push({job:"signals",units:result.units,completed:!result.more,error:null});
      }
    } catch {
      const error="Decision sources could not complete this pass. Previous results retained.";
      state.jobs.signals={...state.jobs.signals,lastRunAt:now.toISOString(),lastError:error};
      stateChanged=true;
      ran.push({job:"signals",units:0,completed:false,error});
    }
  }

  // One write per changed result, one for the state: well inside KV's daily write limits.
  for (const job of changed) await kv.put(collectedKey(job), await sealJson(cache.get(job), env.cronSecret));
  if (ctx.ledgerChanged) await kv.put(PAID_LEDGER_KEY, JSON.stringify(ctx.ledger));
  // Nothing due means no write at all, so quiet runs cost one KV read.
  if (stateChanged) await kv.put(JOBS_STATE_KEY, JSON.stringify(state));
  return { ran, skipped: null };
}

