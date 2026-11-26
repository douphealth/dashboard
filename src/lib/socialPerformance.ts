/** Browser-safe types + helpers for the social dashboard. */
export type SeriesPoint = { date: string; value: number };
export type SocialChannel = {
  network: string; handle: string | null; followers: SeriesPoint[]; reach: SeriesPoint[]; error: string | null;
  /** Set when the reach series could not be read; an empty `reach` is then unknown, not zero. */
  reachError?: string | null;
};
export type SocialBrand = { id: string; label: string; url: string | null; picture: string | null; channels: SocialChannel[] };
export type PublerAccount = {
  id: string; workspace: string; provider: string; type: string; name: string; picture: string | null;
  locked: boolean; lastSync: string | null;
  /** Posts queued in Publer; null = the scheduled-posts call failed, so the queue is unknown (never "empty"). */
  scheduled: number | null; nextPost: string | null;
  /** True when Publer returned a full 100-post page, so the queue may hold more ("100+"). */
  scheduledCapped?: boolean;
  /** Published in the selected period, as Publer reports it; null = insights unavailable for this account. */
  stats?: PublerAccountStats | null;
};
/**
 * `posts` is Publer's total for the period; reach/engagement/views are summed over the
 * `measuredPosts` that were fetched. `partial` = fewer posts measured than published.
 */
export type PublerAccountStats = {
  posts: number; reach: number | null; engagement: number | null; views: number | null;
  measuredPosts?: number; partial?: boolean;
};
/** One measured value with the equal-length previous period (null = Publer did not report it). */
export type PeriodValue = { current: number | null; previous: number | null };
export type PublerWorkspaceInsight = {
  workspace: string; followers: PeriodValue; reach: PeriodValue; engagement: PeriodValue; videoViews: PeriodValue; linkClicks: PeriodValue;
};
export type TopPost = {
  id: string; workspace: string; accountId: string; accountName: string; provider: string; link: string | null; text: string;
  publishedAt: string; type: string; reach: number | null; engagement: number | null; likes: number | null; comments: number | null;
  shares: number | null; views: number | null; clicks: number | null;
  /** Impressions are a different measurement from reach and are never summed into it. */
  impressions?: number | null;
  /** engagement / reach, when reach > 0. */
  engagementRate?: number | null;
};
/** "ok" = the provider's brand or workspace list was read; "failed" = nothing usable came back. */
export type SocialProviderState = "ok" | "not-connected" | "failed";
export type SocialPerformance = {
  generatedAt: string; days: number; brands: SocialBrand[]; publerAccounts: PublerAccount[]; errors: string[];
  publerInsights?: PublerWorkspaceInsight[]; topPosts?: TopPost[];
  /** Whether each provider could be read at all; a failed provider's totals are unknown, never 0. */
  providers?: { metricool: SocialProviderState; publer: SocialProviderState };
  /** Publer workspaces whose account list could not be read: their accounts are missing, not absent. */
  publerUnreadWorkspaces?: string[];
};

/**
 * Queue totals that never present a Publer failure as 0. `queued`/`empty` are null when no
 * account's queue is known — including when there is no account roster at all (Publer failed,
 * is not connected, or has no accounts), since there is then no queue to sum. `lowerBound` is
 * set when some queues are unknown, a list was capped, or a workspace's accounts could not be read.
 */
export function publerQueueSummary(accounts: readonly PublerAccount[], options: { unreadWorkspaces?: number } = {}) {
  const known = accounts.filter((a) => a.scheduled !== null);
  const unknown = accounts.length - known.length;
  const unreadWorkspaces = options.unreadWorkspaces ?? 0;
  const none = known.length === 0;
  return {
    queued: none ? null : known.reduce((s, a) => s + (a.scheduled as number), 0),
    lowerBound: unknown > 0 || unreadWorkspaces > 0 || known.some((a) => a.scheduledCapped),
    empty: none ? null : known.filter((a) => !a.locked && a.scheduled === 0 && !a.scheduledCapped).length,
    known: known.length,
    unknown,
    unreadWorkspaces,
  };
}

type Metric = { value?: number | null } | undefined;
const mv = (m: Metric) => (typeof m?.value === "number" && Number.isFinite(m.value) ? m.value : null);
/** Engagement as Publer defines it: reactions + comments + shares + post clicks (+ saves where reported). */
export function postMetrics(a: Record<string, Metric> | undefined) {
  const likes = mv(a?.likes ?? a?.reactions), comments = mv(a?.comments), shares = mv(a?.shares ?? a?.reposts);
  const saves = mv(a?.saves ?? a?.saved), clicks = mv(a?.post_clicks);
  const parts = [likes, comments, shares, saves, clicks].filter((x): x is number => x !== null);
  return {
    reach: mv(a?.reach), impressions: mv(a?.impressions), views: mv(a?.video_views ?? a?.views), likes, comments, shares,
    clicks: mv(a?.link_clicks), engagement: parts.length ? parts.reduce((x, y) => x + y, 0) : null,
  };
}

export type TopPostSort = "engagement" | "reach" | "views" | "newest" | "rate";
/** Below this reach an engagement rate is small-sample noise and is not ranked. */
export const RATE_MIN_REACH = 100;
export function sortTopPosts(posts: TopPost[], sort: TopPostSort): TopPost[] {
  const list = sort === "rate" ? posts.filter((p) => (p.reach ?? 0) >= RATE_MIN_REACH && typeof p.engagementRate === "number") : posts;
  const key = (p: TopPost) => sort === "newest" ? Date.parse(p.publishedAt) || 0 : sort === "rate" ? (p.engagementRate as number) : (p[sort] ?? -1);
  return [...list].sort((a, b) => key(b) - key(a));
}

/**
 * Per-account selection so one big account cannot take every slot and each sort
 * has real candidates: top 10 by engagement, top 5 by reach, top 5 by views, 5 newest.
 */
export function selectAccountTopPosts(posts: TopPost[]): TopPost[] {
  const picked = new Map<string, TopPost>();
  const take = (sort: TopPostSort, n: number) => sortTopPosts(posts, sort).slice(0, n).forEach((p) => picked.set(p.id, p));
  take("engagement", 10); take("reach", 5); take("views", 5); take("newest", 5);
  return [...picked.values()];
}

/** Sum a chart series' values, or take the last reading for cumulative charts (followers). Null when nothing was reported. */
export function seriesTotal(points: { value?: number | null; last_value?: number | null }[] | undefined, cumulative = false): number | null {
  if (!Array.isArray(points) || !points.length) return null;
  if (cumulative) {
    for (let i = points.length - 1; i >= 0; i--) { const v = points[i]?.last_value ?? points[i]?.value; if (typeof v === "number") return v; }
    return null;
  }
  const vals = points.map((p) => p?.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}

export function pctChange(v: PeriodValue): number | null {
  if (v.current === null || v.previous === null || v.previous <= 0) return null;
  return ((v.current - v.previous) / v.previous) * 100;
}

export function sumPeriod(list: PeriodValue[]): PeriodValue {
  const measured = list.filter((x) => x.current !== null);
  if (!measured.length) return { current: null, previous: null };
  const current = measured.reduce((a, x) => a + (x.current as number), 0);
  // A previous total is only comparable when every measured workspace reported one.
  const previous = measured.every((x) => x.previous !== null) ? measured.reduce((a, x) => a + (x.previous as number), 0) : null;
  return { current, previous };
}

/** First and last real reading, and the change between them. */
export function growth(series: SeriesPoint[]) {
  // Valid, dated, non-negative readings in date order; one reading per date.
  const byDate = new Map<string, number>();
  const limit = Date.now() + 86_400_000;
  for (const p of series) {
    const t = Date.parse(p.date);
    if (!Number.isFinite(t) || t > limit || typeof p.value !== "number" || !Number.isFinite(p.value) || p.value < 0) continue;
    byDate.set(p.date, p.value);
  }
  const points = [...byDate].sort(([a], [b]) => Date.parse(a) - Date.parse(b));
  const latest = points.length ? points[points.length - 1][1] : null;
  // A change needs two different days; one reading is not "no change".
  if (latest === null || points.length < 2)
    return { latest, change: null as number | null, pct: null as number | null };
  const first = points[0][1];
  const change = latest - first;
  return { latest, change, pct: first > 0 ? (change / first) * 100 : null };
}

/**
 * Followers summed over the channels that returned a count. A channel whose Metricool read
 * failed (or returned no readings) is counted in `unmeasured`, never added as 0, so callers can
 * show the total as a lower bound ("N+") or as unknown when no channel was measured.
 */
export function totalAudience(brands: SocialBrand[]) {
  let latest = 0, change = 0, measured = 0, channels = 0, unmeasured = 0;
  for (const b of brands) for (const c of b.channels) {
    channels++;
    const g = growth(c.followers);
    if (g.latest === null) { unmeasured++; continue; }
    latest += g.latest;
    if (g.change !== null) { change += g.change; measured++; }
  }
  return { latest, change, measured, channels, unmeasured };
}

/** One headline tile: `value` null = unknown ("—"); `lowerBound` = some inputs could not be read ("N+"). */
export type SocialKpi = { value: number | null; lowerBound: boolean; hint: string };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const providerHint = (state: SocialProviderState | undefined, name: string) =>
  state === "not-connected" ? `${name} not connected` : state === "failed" ? `${name} unavailable` : null;

/**
 * The four headline tiles of the social dashboard. `data` is null when nothing was loaded (or the
 * request failed): every tile is then unknown. A provider that could not be read, a failed channel
 * or an unread queue is never presented as a real 0.
 */
export function socialKpis(data: SocialPerformance | null, brands: SocialBrand[], days: number) {
  const unloaded: SocialKpi = { value: null, lowerBound: false, hint: "social data not loaded" };
  if (!data) return { followers: { ...unloaded, change: null as number | null }, igReach: unloaded, queued: unloaded, empty: unloaded };
  const metricoolDown = providerHint(data.providers?.metricool, "Metricool");

  const tot = totalAudience(brands);
  const followers = !tot.channels || tot.unmeasured === tot.channels
    ? {
      value: null, lowerBound: false, change: null,
      hint: metricoolDown ?? (tot.channels ? `${plural(tot.channels, "channel")} unavailable` : "no Metricool channels"),
    }
    : {
      value: tot.latest, lowerBound: tot.unmeasured > 0, change: tot.measured ? tot.change : null,
      hint: tot.unmeasured
        ? `${tot.channels - tot.unmeasured} of ${tot.channels} channels measured · ${tot.unmeasured} unavailable`
        : plural(tot.channels, "tracked channel"),
    };

  const ig = brands.flatMap((b) => b.channels).filter((c) => c.network === "instagram");
  // A channel whose follower read failed has no reach either, even without a reachError.
  const igFailed = ig.filter((c) => c.error || c.reachError).length;
  const igReach: SocialKpi = !ig.length
    ? { value: null, lowerBound: false, hint: metricoolDown ?? "no Instagram channel" }
    : igFailed === ig.length
      ? { value: null, lowerBound: false, hint: `${igFailed} of ${ig.length} Instagram channels unavailable` }
      : {
        value: ig.filter((c) => !c.error && !c.reachError).reduce((s, c) => s + c.reach.reduce((x, p) => x + p.value, 0), 0),
        lowerBound: igFailed > 0,
        hint: igFailed ? `${igFailed} of ${ig.length} Instagram channels unavailable` : `sum over ${days} days`,
      };

  const pub = data.publerAccounts;
  const publerDown = providerHint(data.providers?.publer, "Publer");
  const unread = data.publerUnreadWorkspaces?.length ?? 0;
  const q = publerQueueSummary(pub, { unreadWorkspaces: unread });
  const unreadHint = unread ? `accounts of ${plural(unread, "workspace")} unreadable` : null;
  const noQueue = publerDown
    ?? (!pub.length ? unreadHint ?? "no Publer accounts" : `queue unknown for all ${plural(pub.length, "account")} (Publer error)`);
  const queued: SocialKpi = q.queued === null
    ? { value: null, lowerBound: false, hint: noQueue }
    : {
      value: q.queued, lowerBound: q.lowerBound,
      hint: [q.unknown ? `queue unknown for ${q.unknown} of ${pub.length} accounts (Publer error)` : null, unreadHint]
        .filter(Boolean).join(" · ") || "scheduled in Publer",
    };
  const empty: SocialKpi = q.empty === null
    ? { value: null, lowerBound: false, hint: noQueue }
    : { value: q.empty, lowerBound: unread > 0, hint: [`of ${q.known} Publer accounts with a known queue`, unreadHint].filter(Boolean).join(" · ") };
  return { followers, igReach, queued, empty };
}

/**
 * Sum all followers per day (carrying forward each channel's last value so gaps don't dip the line).
 * The series starts on the first date every channel has a reading, so a channel whose data begins
 * mid-period is not added as a one-day spike. Channels without follower data are left out.
 */
export function audienceSeries(brands: SocialBrand[], network = "all") {
  const chans = brands.flatMap((b) => b.channels).filter((c) => (network === "all" || c.network === network) && c.followers.length)
    .map((c) => ({ ...c, followers: [...c.followers].sort((x, y) => x.date.localeCompare(y.date)) }));
  const start = chans.reduce((latest, c) => (c.followers[0].date > latest ? c.followers[0].date : latest), "");
  const dates = [...new Set(chans.flatMap((c) => c.followers.map((p) => p.date)))].filter((d) => d >= start).sort();
  return dates.map((date) => {
    let v = 0;
    for (const c of chans) { let last: number | null = null; for (const p of c.followers) { if (p.date > date) break; last = p.value; } v += last ?? 0; }
    return { date, value: v };
  });
}

/**
 * One row per brand: Metricool brands plus every Publer workspace, matched by normalized name.
 * `publerUnread` = a matching Publer workspace exists but its account list could not be read.
 */
export type UnifiedBrand = { key: string; label: string; brand: SocialBrand | null; accounts: PublerAccount[]; insights: PublerWorkspaceInsight[]; publerUnread?: boolean };
export const norm = (s: string) => s.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\.(com|net|org|io|co)(\/.*)?$/, "").replace(/[^a-z0-9]/g, "");
export function unifiedBrands(data: Pick<SocialPerformance, "brands" | "publerAccounts" | "publerInsights" | "publerUnreadWorkspaces">): UnifiedBrand[] {
  const out = new Map<string, UnifiedBrand>();
  for (const b of data.brands) {
    const k = norm(b.url ?? "") || norm(b.label);
    out.set(k, { key: k, label: b.label, brand: b, accounts: [], insights: [] });
    if (norm(b.label) !== k) out.set(norm(b.label), out.get(k)!);
  }
  for (const a of data.publerAccounts) {
    const k = norm(a.workspace);
    let u = out.get(k);
    if (!u) { u = { key: k, label: a.workspace, brand: null, accounts: [], insights: [] }; out.set(k, u); }
    u.accounts.push(a);
  }
  for (const w of data.publerUnreadWorkspaces ?? []) {
    const k = norm(w);
    const u = out.get(k) ?? { key: k, label: w, brand: null, accounts: [], insights: [] };
    u.publerUnread = true;
    out.set(k, u);
  }
  // Insights belong to the brand row matched by the same normalized workspace name.
  for (const i of data.publerInsights ?? []) out.get(norm(i.workspace))?.insights.push(i);
  return [...new Set(out.values())].sort((x, y) => Number(!!y.brand) - Number(!!x.brand) || x.label.localeCompare(y.label));
}

/**
 * A brand card's headline numbers. Followers sum only the channels that returned a count
 * (null when none did); the queue is unknown when the brand has no readable Publer roster.
 */
export function brandSummary(u: UnifiedBrand, publer?: SocialProviderState) {
  const counts = (u.brand?.channels ?? []).map((c) => growth(c.followers).latest);
  const measured = counts.filter((v): v is number => v !== null);
  const unmeasured = counts.length - measured.length;
  const followers = measured.length ? measured.reduce((a, b) => a + b, 0) : null;
  const queue = publerQueueSummary(u.accounts, { unreadWorkspaces: u.publerUnread ? 1 : 0 });
  const publerLabel = u.accounts.length
    ? `Publer · ${u.accounts.length}`
    : u.publerUnread || publer === "failed" ? "Publer unavailable" : "No Publer";
  return { followers, followersLowerBound: followers !== null && unmeasured > 0, unmeasured, queue, publerLabel };
}

/** What an empty list says: a failed load or provider is never presented as "none found". */
export function socialEmptyText(data: SocialPerformance | null, list: "brands" | "metricool" | "posts" | "publer"): string {
  if (!data) return "Social data could not be loaded.";
  const say = (name: string, state?: SocialProviderState) =>
    state === "failed" ? `${name} could not be read.` : state === "not-connected" ? `${name} is not connected.` : null;
  const metricool = say("Metricool", data.providers?.metricool);
  const publer = say("Publer", data.providers?.publer);
  const unread = data.publerUnreadWorkspaces?.length ?? 0;
  const publerUnread = unread ? `Publer accounts could not be read for ${unread} workspace${unread === 1 ? "" : "s"}.` : null;
  if (list === "metricool") return metricool ?? "No Metricool brands found.";
  if (list === "posts") return publer ?? publerUnread ?? "No measured posts in this period.";
  if (list === "publer") return publer ?? publerUnread ?? "No Publer accounts found.";
  const failed = [data.providers?.metricool === "failed" ? metricool : null, data.providers?.publer === "failed" ? publer : null].filter(Boolean);
  return failed.length ? failed.join(" ") : "No brands found.";
}
