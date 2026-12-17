import type {
  CollectConfig,
  CollectedMentionItem,
  CollectedMentions,
} from "../backgroundJobs/results";
import type { KVLike } from "../morningBriefing.server";
import {
  canonicalWebUrl,
  containsExactPhrase,
  isGoogleNewsUrl,
  matchIdentity,
} from "../intelligenceQuality";
import {
  bareHost,
  isMutedCoverage,
  isOwnedDomainCoverage,
  mapLimited,
} from "../intelligenceRunQuality";
import { organic } from "../mentionSearch.server";
import { type Check, type Desk, DAY, newDesk, pacificDay } from "./model";
import { attribution, gaToken, properties, readQueries, referrals } from "./google.server";
import { configured, discover, networks, youtubeComments, type Hit } from "./discovery.server";
import { checkBody, proveGroup, setProof, type Watch } from "./article.server";
import { problem, safeUrl, SourceError, type Bindings } from "./http.server";
import { allowance, backlinks, demand, exactTerm, reserve } from "./paid.server";

interface Unit {
  key: string;
  provider: string;
  subject: string;
  scope: Check["scope"];
  cost: number;
  priority: number;
  paid?: number;
  youtube?: boolean;
  interval?: number;
  disabled?: string;
  run: () => Promise<{ count: number; partial?: boolean }>;
}
const stamp = (time?: string) => Date.parse(time || "") || 0;
const canonical = (id: string, url: string) => `${id}|${canonicalWebUrl(url)}`;
const errorText = (e: unknown) => (e instanceof SourceError ? e.message : problem(e));
function checkFailure(
  old: Check | undefined,
  details: Pick<Check, "provider" | "subject" | "scope">,
  at: string,
  e: unknown,
): Check {
  const prior = old?.subject === details.subject ? old : undefined;
  return {
    ...details,
    attempted: at,
    success: prior?.success,
    count: prior?.count,
    error: errorText(e),
    retryAt: e instanceof SourceError ? e.retryAt : undefined,
  };
}
function active(watch: Watch, item: { url: string; sourceUrl?: string }, owned: string[]) {
  return !isOwnedDomainCoverage(watch, item, owned) && !isMutedCoverage(item, watch.mutedHosts);
}

export async function collectSignals(input: {
  cfg: CollectConfig;
  env: Bindings;
  kv: KVLike;
  now: Date;
  budget: number;
  previous: Desk | null;
  mentions: CollectedMentions | null;
}) {
  const { cfg, env, kv, now } = input;
  const at = now.toISOString(),
    day = at.slice(0, 10);
  const desk = input.previous ?? newDesk(at);
  const mentions: CollectedMentions = input.mentions ?? { at, items: [], terms: {} };
  const watches = new Map(cfg.watches.map((w) => [w.id, w]));
  const items = new Map(
    mentions.items
      .filter(
        (i) => watches.get(i.termId)?.term === i.term && stamp(i.firstSeenAt) > +now - 30 * DAY,
      )
      .map((i) => [canonical(i.termId, i.url), i]),
  );
  const activeSites = new Map(cfg.sites.map((s) => [s.id, bareHost(s.url)]));
  const profiles = new Map(cfg.audience.map((a) => [a.id, a.url]));
  const stories = new Map(
    desk.stories
      .filter((s) => activeSites.has(s.siteId) && stamp(s.firstSeenAt) > +now - 10 * DAY)
      .map((s) => [canonical(s.siteId, s.url), s]),
  );
  const checks = desk.checks;
  const units: Unit[] = [],
    registered = new Set<string>();
  let touched = !input.previous,
    mentionsChanged = items.size !== mentions.items.length,
    budget = input.budget;
  const paidLimit =
    env.MC_ALLOW_PAID_INTELLIGENCE === "true" && env.DATAFORSEO_LOGIN && env.DATAFORSEO_PASSWORD
      ? allowance(env.MC_SIGNAL_MAX_PAID_TASKS_DAY)
      : 0;
  const ytLimit = allowance(env.MC_YOUTUBE_SEARCH_LIMIT ?? "60", 90);
  const paidDisabled = paidLimit
    ? undefined
    : "Paid source off · credentials and daily task cap required";
  const add = (unit: Unit) => {
    const { key, provider, subject, scope, disabled } = unit;
    registered.add(key);
    const old = checks[key];
    if (disabled) {
      if (old?.error !== disabled || old.subject !== subject) {
        checks[key] = checkFailure(
          old,
          { provider, subject, scope },
          at,
          new SourceError(disabled),
        );
        touched = true;
      }
      return;
    }
    const age = +now - stamp(old?.attempted);
    if (old && old.subject === subject && stamp(old.retryAt) > +now) return;
    if (
      old &&
      old.subject === subject &&
      !old.retryAt &&
      !old.error?.startsWith("Not connected") &&
      !old.error?.startsWith("Paid source off") &&
      (unit.interval ? age < unit.interval : old.attempted.slice(0, 10) === day)
    )
      return;
    units.push(unit);
  };
  function addHits(w: Watch, provider: string, rows: Hit[]) {
    let count = 0;
    for (const row of rows) {
      if (!safeUrl(row.url) || !row.title || !active(w, row, cfg.ownedHosts)) continue;
      const text = `${row.title} ${row.summary ?? ""} ${row.body ?? ""}`;
      if (w.negatives.some((v) => v.trim() && containsExactPhrase(text, v))) continue;
      if (
        !matchIdentity({ ...w, text }) &&
        !["DataForSEO backlinks", "DataForSEO web search", "GDELT"].includes(provider)
      )
        continue;
      const key = canonical(w.id, row.url);
      const old = items.get(key);
      const item: CollectedMentionItem = old ?? {
        termId: w.id,
        term: w.term,
        title: row.title.slice(0, 300),
        url: row.url,
        source: row.source || bareHost(row.url),
        sourceUrl: row.sourceUrl,
        summary: row.summary?.slice(0, 600),
        publishedAt: row.publishedAt,
        firstSeenAt: at,
        fetchedAt: at,
        verification: "search-only",
        confidence: "low",
        verificationReason:
          provider === "DataForSEO backlinks"
            ? "Backlink reported by index. Publisher not yet checked."
            : "Discovery only · body unconfirmed",
        matchedAnchors: [],
        retrievalProviders: [],
        corroborationCount: 0,
      };
      if (!item.retrievalProviders.includes(provider)) item.retrievalProviders.push(provider);
      // Complete API post bodies are primary evidence. Titles and search snippets never qualify.
      if (row.body && !item.articleProof)
        setProof(item, w, checkBody(w, row.body.slice(0, 25_000), null, at, "post"));
      items.set(key, item);
      mentionsChanged = true;
      count++;
    }
    return count;
  }
  for (const row of cfg.pending ?? []) {
    const w = watches.get(row.termId);
    if (
      !w ||
      !safeUrl(row.url) ||
      items.has(canonical(w.id, row.url)) ||
      !active(w, row, cfg.ownedHosts)
    )
      continue;
    items.set(canonical(w.id, row.url), {
      termId: w.id,
      term: w.term,
      title: row.title,
      url: row.url,
      firstSeenAt: row.firstSeenAt,
      source: bareHost(row.url),
      fetchedAt: at,
      verification: "search-only",
      confidence: "low",
      matchedAnchors: [],
      retrievalProviders: [row.provider],
      verificationReason: "Awaiting a publisher check",
      corroborationCount: 0,
    });
    mentionsChanged = true;
  }
  let listing: ReturnType<typeof properties> | undefined,
    analytics: ReturnType<typeof gaToken> | undefined;
  const sessions = {};
  function social(subject: string, id: string, scope: "trends" | "mentions", watch?: Watch) {
    for (const provider of networks) {
      if (provider === "Bluesky" && !watch) continue;
      const key = `${scope}|${provider}|${id}`;
      const yt = provider === "YouTube videos";
      const commentKey = `comments|${id}`;
      if (yt && watch) registered.add(commentKey);
      add({
        key,
        provider,
        subject,
        scope,
        cost: provider === "Reddit" || provider === "Bluesky" || (yt && watch) ? 2 : 1,
        priority: 5,
        interval: yt ? DAY : 6 * 3600000,
        youtube: yt,
        disabled: !configured(provider, env)
          ? "Not connected"
          : yt && !ytLimit
            ? "Search quota disabled"
            : undefined,
        run: async () => {
          const hits = await discover(provider, subject, env, now, !!watch, sessions);
          if (watch) {
            const count = addHits(watch, provider, hits);
            if (yt && hits[0]?.videoId) {
              const details = { scope, provider: "YouTube comments", subject };
              try {
                const comments = await youtubeComments(
                  hits[0].videoId,
                  subject,
                  env.YOUTUBE_API_KEY!,
                );
                const n = addHits(watch, details.provider, comments);
                checks[commentKey] = { ...details, attempted: at, success: at, count: n };
              } catch (e) {
                checks[commentKey] = checkFailure(checks[commentKey], details, at, e);
              }
            }
            return { count };
          }
          for (const row of hits) {
            const k = canonical(id, row.url);
            const firstSeenAt = stories.get(k)?.firstSeenAt ?? at;
            stories.set(k, {
              siteId: id,
              provider,
              title: row.title,
              url: row.url,
              source: row.source || bareHost(row.url),
              summary: row.summary,
              publishedAt: row.publishedAt ?? "",
              firstSeenAt,
            });
          }
          return { count: hits.length };
        },
      });
    }
  }
  for (const site of cfg.sites) {
    const host = bareHost(site.url);
    add({
      key: "gsc|" + site.id,
      provider: "Search Console",
      subject: host,
      scope: "trends",
      cost: 7,
      priority: 0,
      disabled:
        env.GSC_SERVICE_ACCOUNT_JSON || (env.LOVABLE_API_KEY && env.GOOGLE_SEARCH_CONSOLE_API_KEY)
          ? undefined
          : "Not connected · Search Console",
      run: async () => {
        const result = await readQueries(site, await (listing ??= properties(env)), now);
        desk.queries[site.id] = result.results;
        return { count: result.results.length, partial: result.partial };
      },
    });
    if (site.topic) social(site.topic, site.id, "trends");
    // The paid query is a public niche phrase only. Never send private GSC queries to another provider.
    if (site.topic)
      add({
        key: "demand|" + site.id,
        provider: "DataForSEO · Trends + volume",
        subject: site.topic,
        scope: "trends",
        cost: 2,
        paid: 2,
        priority: 3,
        disabled: paidDisabled,
        run: async () => {
          const result = await demand(site.id, site.topic!, env, at);
          desk.demand[site.id] = result;
          return {
            count: Number(result.interest !== null) + Number(result.volume !== null),
            partial: result.interest === null || result.volume === null,
          };
        },
      });
  }
  for (const watch of cfg.watches) {
    const exact = exactTerm(watch);
    if (!exact) continue;
    social(exact.slice(1, -1), watch.id, "mentions", watch);
    add({
      key: "organic|" + watch.id,
      provider: "DataForSEO web search",
      subject: exact,
      scope: "mentions",
      cost: 1,
      paid: 1,
      priority: 3,
      interval: DAY,
      disabled:
        paidDisabled ||
        (+now - stamp(watch.lastPaidAt) < DAY ? "Rule already checked today" : undefined),
      run: async () => {
        const hits = await organic(exact, {
          login: env.DATAFORSEO_LOGIN!,
          password: env.DATAFORSEO_PASSWORD!,
        });
        return { count: addHits(watch, "DataForSEO web search", hits) };
      },
    });
    if (watch.type === "domain")
      add({
        key: "links|" + watch.id,
        provider: "DataForSEO backlinks",
        subject: bareHost(watch.term),
        scope: "mentions",
        cost: 1,
        paid: 1,
        priority: 3,
        disabled: paidDisabled,
        run: async () => ({
          count: addHits(watch, "DataForSEO backlinks", await backlinks(watch.term, env)),
        }),
      });
  }
  for (const a of cfg.audience) {
    let tag: ReturnType<typeof attribution>, reason: string | undefined;
    try {
      tag = attribution(a.url, env.GA4_ACCOUNT_ATTRIBUTION_JSON);
    } catch (e) {
      reason = errorText(e);
    }
    const old = desk.traffic[a.id];
    if (
      old &&
      (!tag ||
        old.profileUrl !== a.url ||
        old.propertyId !== tag.propertyId ||
        old.campaign !== tag.campaign ||
        old.source !== tag.source)
    ) {
      delete desk.traffic[a.id];
      delete checks["ga4|" + a.id];
      touched = true;
    }
    add({
      key: "ga4|" + a.id,
      provider: "GA4 · tagged referrals",
      subject: a.url,
      scope: "audience",
      cost: 2,
      priority: 1,
      disabled: reason || (!tag ? "Not connected · map a unique source and campaign" : undefined),
      run: async () => {
        const result = await referrals(a.url, tag!, await (analytics ??= gaToken(env)), now);
        desk.traffic[a.id] = result;
        return { count: Number(result.visitors !== null), partial: result.visitors === null };
      },
    });
  }
  for (const k of Object.keys(checks))
    if (!registered.has(k) && !k.startsWith("article|")) {
      delete checks[k];
      touched = true;
    }
  for (const id of Object.keys(desk.traffic))
    if (desk.traffic[id].profileUrl !== profiles.get(id)) {
      delete desk.traffic[id];
      touched = true;
    }
  for (const id of Object.keys(desk.queries))
    if (!activeSites.has(id) || desk.queries[id].some((q) => q.host !== activeSites.get(id))) {
      delete desk.queries[id];
      touched = true;
    }
  for (const id of Object.keys(desk.demand))
    if (!cfg.sites.some((s) => s.id === id && s.topic === desk.demand[id].keyword)) {
      delete desk.demand[id];
      touched = true;
    }
  const oldPending = [...items.values()].some((i) => !i.articleProof);
  const aside = oldPending && budget >= 10 ? Math.min(9, Math.floor(budget / 2), budget - 7) : 0;
  const selected: Unit[] = [];
  // Oldest checked first within the eligible queue: a long portfolio always advances.
  units.sort(
    (a, b) =>
      stamp(checks[a.key]?.attempted) - stamp(checks[b.key]?.attempted) || a.priority - b.priority,
  );
  let cost = 0,
    yt = 0,
    paid = 0;
  for (const candidate of units) {
    if (cost + candidate.cost > budget - aside) continue;
    if (candidate.paid && paid + candidate.paid > paidLimit) continue;
    cost += candidate.cost;
    if (candidate.youtube) yt++;
    paid += candidate.paid ?? 0;
    selected.push(candidate);
  }
  let quotaError = false;
  async function slots(kind: "paid" | "youtube", limit: number, requested: number) {
    try {
      return await reserve(kv, kind, limit, requested, now);
    } catch {
      quotaError = true;
      return 0;
    }
  }
  let [paidLeft, ytLeft] = await Promise.all([
    slots("paid", paidLimit, paid),
    slots("youtube", ytLimit, yt),
  ]);
  const accepted = selected.filter((u) => {
    const over = (u.paid && paidLeft < u.paid) || (u.youtube && !ytLeft);
    if (over) {
      const details = { scope: u.scope, provider: u.provider, subject: u.subject };
      let next = new Date(Date.parse(day) + DAY);
      if (u.youtube) {
        // Find the next midnight in Pacific time, including daylight-saving changes.
        const today = pacificDay(now);
        next = new Date(Date.parse(today) + DAY + 7 * 3600_000);
        if (pacificDay(next) === today) next = new Date(+next + 3600_000);
      }
      checks[u.key] = checkFailure(
        checks[u.key],
        details,
        at,
        new SourceError(
          quotaError ? "Quota could not be reserved · paused" : "Daily task quota reached",
          next.toISOString(),
        ),
      );
      touched = true;
      return false;
    }
    paidLeft -= u.paid ?? 0;
    if (u.youtube) ytLeft--;
    budget -= u.cost;
    return true;
  });
  await mapLimited(accepted, 3, async (u) => {
    const { key, subject, provider, scope } = u,
      details = { subject, provider, scope };
    try {
      const result = await u.run();
      checks[key] = { ...details, attempted: at, success: at, ...result };
    } catch (e) {
      checks[key] = checkFailure(checks[key], details, at, e);
    }
    touched = true;
  });
  const queued = new Map<string, { item: CollectedMentionItem; watch: Watch }[]>();
  for (const item of items.values()) {
    const watch = watches.get(item.termId);
    if (!watch || item.articleProof || !active(watch, item, cfg.ownedHosts)) continue;
    if (isGoogleNewsUrl(item.url)) {
      setProof(item, watch, {
        outcome: "unavailable",
        linked: null,
        checkedAt: at,
        tone: "unknown",
        reason: "Google News did not provide a direct publisher link",
      });
      mentionsChanged = true;
      continue;
    }
    const key = canonicalWebUrl(item.url);
    const group = queued.get(key) ?? [];
    group.push({ item, watch });
    queued.set(key, group);
  }
  const verify = [...queued.values()].slice(0, Math.floor(budget / 3));
  const results = await mapLimited(verify, 2, async (group) => {
    try {
      await proveGroup(group, at);
      return null;
    } catch (e) {
      return errorText(e);
    }
  });
  if (verify.length) {
    const verified = verify.flat().filter((r) => r.item.articleProof?.outcome === "body").length;
    const failed = results.filter(Boolean);
    const key = "article|bodies";
    checks[key] = {
      provider: "Publisher bodies",
      subject: `${verify.length} checked · ${queued.size - verify.length} queued`,
      scope: "mentions",
      attempted: at,
      count: failed.length < verify.length ? verified : checks[key]?.count,
      success: failed.length < verify.length ? at : checks[key]?.success,
      partial: !!failed.length,
      error: failed.length ? `${failed.length} unavailable · ${failed[0]}` : undefined,
    };
    touched = mentionsChanged = true;
    budget -= verify.length * 3;
  }
  if (touched) {
    desk.stories = [...stories.values()]
      .sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt))
      .slice(0, 700);
    desk.at = at;
  }
  if (mentionsChanged) {
    mentions.items = [...items.values()]
      .filter(
        (i) => stamp(i.firstSeenAt) > +now - 30 * DAY && watches.get(i.termId)?.term === i.term,
      )
      .sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt))
      .slice(0, 500);
    mentions.at = at;
  }
  return {
    desk,
    mentions,
    touched,
    mentionsChanged,
    spent: input.budget - budget,
    units: accepted.length + verify.length,
    more: queued.size > verify.length || selected.length < units.length,
  };
}
