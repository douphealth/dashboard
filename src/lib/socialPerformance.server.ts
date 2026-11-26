/** Metricool (analytics) + Publer (account roster, scheduled queue) read-only collector. */
import type { SocialPerformance, SocialChannel, SocialBrand, SocialProviderState, PublerAccountStats, PublerWorkspaceInsight, TopPost } from "@/lib/socialPerformance";
import { postMetrics, selectAccountTopPosts, seriesTotal } from "@/lib/socialPerformance";

type Env = Record<string, string | undefined>;
const CACHE_MS = 30 * 60_000;
const cache = new Map<number, { at: number; value: SocialPerformance }>();
/** Each provider request gets its own deadline so one slow call cannot stall the dashboard. */
const REQUEST_TIMEOUT_MS = 12_000;
const timed = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);
/** Constant configuration messages; every other error is transient and must not be cached. */
const isConfigurationError = (message: string) => / is not connected$/.test(message);

/** Metricool follower metric name per network (verified against the live API). */
const FOLLOWER_METRIC: Record<string, string> = {
  instagram: "followers", facebook: "pageFollows", tiktok: "followers_count",
  youtube: "totalSubscribers", threads: "followers_count", pinterest: "followers",
};
const PROFILE_FIELD: Record<string, string> = {
  instagram: "instagram", facebook: "facebook", tiktok: "tiktok", youtube: "youtube", threads: "threads", pinterest: "pinterest",
};

const fmt = (d: Date) => d.toISOString().slice(0, 19);

async function metricool(env: Env, days: number): Promise<{ brands: SocialBrand[]; state: SocialProviderState; error?: string }> {
  const token = env.METRICOOL_API_TOKEN;
  if (!token) return { brands: [], state: "not-connected", error: "Metricool is not connected" };
  const H = { "X-Mc-Auth": token };
  const r = await fetch("https://app.metricool.com/api/admin/simpleProfiles", { headers: H, signal: timed() });
  if (!r.ok) return { brands: [], state: "failed", error: `Metricool ${r.status}` };
  const profiles = (await r.json()) as Record<string, unknown>[];
  if (!Array.isArray(profiles)) return { brands: [], state: "failed", error: "Metricool brands could not be read (unexpected response)." };
  const to = new Date(); const from = new Date(to.getTime() - days * 86_400_000);
  const brands = await Promise.all(profiles.map(async (p): Promise<SocialBrand> => {
    const base = `userId=${p.userId}&blogId=${p.id}&from=${fmt(from)}&to=${fmt(to)}&subject=account`;
    const nets = Object.keys(FOLLOWER_METRIC).filter((n) => p[PROFILE_FIELD[n]]);
    const channels = await Promise.all(nets.map(async (network): Promise<SocialChannel> => {
      const series = async (metric: string) => {
        const res = await fetch(`https://app.metricool.com/api/v2/analytics/timelines?${base}&metric=${metric}&network=${network}`, { headers: H, signal: timed() });
        if (!res.ok) throw new Error(`${res.status}`);
        const j = (await res.json()) as { data?: { values?: { dateTime: string; value: number }[] }[] };
        return (j.data?.[0]?.values ?? []).map((v) => ({ date: v.dateTime.slice(0, 10), value: v.value })).sort((a, b) => a.date.localeCompare(b.date));
      };
      try {
        let reachError: string | null = null;
        const [followers, reach] = await Promise.all([
          series(FOLLOWER_METRIC[network]),
          network === "instagram"
            ? series("reach").catch((e) => { reachError = `Metricool reach ${(e as Error).message}`; return []; })
            : Promise.resolve([]),
        ]);
        const handle = typeof p[PROFILE_FIELD[network]] === "string" ? String(p[PROFILE_FIELD[network]]) : null;
        return { network, handle, followers, reach, error: null, reachError };
      } catch (e) {
        return { network, handle: null, followers: [], reach: [], error: `Metricool ${(e as Error).message}` };
      }
    }));
    return { id: String(p.id), label: String(p.label ?? p.title ?? p.id), url: (p.url as string) || null, picture: (p.picture as string) || null, channels };
  }));
  // Channel failures are kept on each channel; name them in the banner too so a missing
  // channel is never silently read as part of a total.
  const failed = brands.flatMap((b) => b.channels.flatMap((c) => [
    ...(c.error ? [`${b.label}/${c.network}: ${c.error}`] : []),
    ...(c.reachError ? [`${b.label}/${c.network}: ${c.reachError}`] : []),
  ]));
  return {
    brands, state: "ok",
    error: failed.length ? `Metricool partly unavailable (${failed.length}) — ` + failed.slice(0, 4).join("; ") : undefined,
  };
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const QUEUE_PAGE = 100;
type ChartPoint = { value?: number | null; last_value?: number | null };
type PubPost = { id: number | string; text?: string; title?: string | null; post_link?: string | null; scheduled_at?: string; type?: string; account_id?: string; analytics?: Record<string, { value?: number | null }> };

type PublerResult = {
  accounts: SocialPerformance["publerAccounts"]; insights: PublerWorkspaceInsight[]; posts: TopPost[];
  state: SocialProviderState; unreadWorkspaces: string[]; error?: string;
};
const publerFailed = (error: string): PublerResult => ({ accounts: [], insights: [], posts: [], state: "failed", unreadWorkspaces: [], error });

async function publer(env: Env, days: number): Promise<PublerResult> {
  const key = env.PUBLER_API_KEY;
  if (!key) return { accounts: [], insights: [], posts: [], state: "not-connected", unreadWorkspaces: [], error: "Publer is not connected" };
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  const range = `from=${ymd(from)}&to=${ymd(to)}`;
  const auth = { Authorization: `Bearer-API ${key}` };
  const r = await fetch("https://app.publer.com/api/v1/workspaces", { headers: auth, signal: timed() });
  if (!r.ok)
    return publerFailed(
      r.status === 401 || r.status === 403
        ? `Publer refused the API key (HTTP ${r.status}) — the key may be revoked, or the plan or workspace no longer allows API access. This is not "no accounts".`
        : `Publer workspaces could not be read (HTTP ${r.status}).`,
    );
  const ws = await r.json().catch(() => null) as { id: string; name: string }[] | null;
  if (!Array.isArray(ws)) return publerFailed("Publer workspaces could not be read (unexpected response).");
  const failures: string[] = [];
  const unreadWorkspaces: string[] = [];
  const insights: PublerWorkspaceInsight[] = [];
  const posts: TopPost[] = [];
  /**
   * One workspace call, read to the end. Any failure — network, HTTP status, a timeout while
   * the body streams, or a body that is not the expected JSON — is recorded and returns null,
   * so it degrades only this workspace and never rejects the whole Publer roster.
   */
  const read = async (w: { name: string }, what: string, url: string, headers: Record<string, string>, valid: (body: unknown) => boolean) => {
    try {
      const x = await fetch(url, { headers, signal: timed() });
      if (!x.ok) { failures.push(`${w.name}: ${what} HTTP ${x.status}`); return null; }
      const body: unknown = await x.json();
      if (!valid(body)) { failures.push(`${w.name}: ${what} unexpected response`); return null; }
      return body;
    } catch (e) {
      failures.push(`${w.name}: ${what} ${(e as Error).message}`);
      return null;
    }
  };
  const isObject = (b: unknown) => typeof b === "object" && b !== null && !Array.isArray(b);
  const lists = await Promise.all(ws.map(async (w) => {
    const h = { ...auth, "Publer-Workspace-Id": w.id };
    const [acc, sched, chart] = await Promise.all([
      read(w, "accounts", "https://app.publer.com/api/v1/accounts", h, Array.isArray),
      // A failed queue read is unknown (null), never an empty queue.
      read(w, "scheduled posts", `https://app.publer.com/api/v1/posts?state=scheduled&limit=${QUEUE_PAGE}`, h, (b) => isObject(b) && Array.isArray((b as { posts?: unknown }).posts)),
      read(w, "analytics", `https://app.publer.com/api/v1/analytics/chart_data?chart_ids[]=followers&chart_ids[]=post_reach&chart_ids[]=post_engagement&chart_ids[]=video_views&chart_ids[]=link_clicks&${range}`, h, isObject),
    ]) as [Record<string, unknown>[] | null, { posts?: { account_id?: string; scheduled_at?: string }[] } | null, { current?: Record<string, ChartPoint[]>; previous?: Record<string, { value?: number | null } | undefined> } | null];
    // An unread account list means this workspace's accounts are missing, not absent.
    if (!acc) unreadWorkspaces.push(w.name);
    const cur = chart?.current ?? {}, prev = chart?.previous ?? {};
    const pv = (id: string, cumulative = false) => ({
      current: seriesTotal(cur[id], cumulative),
      // Publer reports the equal-length previous period as { value, percentage }.
      previous: typeof prev[id]?.value === "number" ? (prev[id]!.value as number) : null,
    });
    if (chart) insights.push({ workspace: w.name, followers: pv("followers", true), reach: pv("post_reach"), engagement: pv("post_engagement"), videoViews: pv("video_views"), linkClicks: pv("link_clicks") });

    const queue = new Map<string, { count: number; next: string | null }>();
    // Publer's pagination for this list is not verified, so a full page is reported as "100+".
    const queueCapped = (sched?.posts?.length ?? 0) >= QUEUE_PAGE;
    for (const p of sched?.posts ?? []) {
      if (!p.account_id) continue;
      const q = queue.get(p.account_id) ?? { count: 0, next: null };
      q.count++; if (p.scheduled_at && (!q.next || p.scheduled_at < q.next)) q.next = p.scheduled_at;
      queue.set(p.account_id, q);
    }
    const accounts = acc ?? [];
    // Per-account post insights (published posts in range); up to 3 pages each, 4 accounts at a time.
    const stats = new Map<string, PublerAccountStats | null>();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, accounts.length) }, async () => {
      while (next < accounts.length) {
        const a = accounts[next++];
        const id = String(a.id);
        if (a.locked) { stats.set(id, null); continue; }
        const rows: PubPost[] = [];
        let total = Infinity;
        try {
          for (let page = 0; page < 3 && rows.length < total; page++) {
            const x = await fetch(`https://app.publer.com/api/v1/analytics/${encodeURIComponent(id)}/post_insights?${range}&page=${page}`, { headers: h, signal: timed() });
            if (!x.ok) throw new Error(`HTTP ${x.status}`);
            const j = (await x.json()) as { posts?: PubPost[]; total?: number };
            const batch = j.posts ?? [];
            total = typeof j.total === "number" ? j.total : batch.length;
            rows.push(...batch);
            if (!batch.length) break;
          }
        } catch (e) {
          failures.push(`${w.name}/${String(a.name ?? id)}: post insights ${(e as Error).message}`);
          stats.set(id, null);
          continue;
        }
        let reach: number | null = null, engagement: number | null = null, views: number | null = null;
        const accountPosts: TopPost[] = [];
        for (const p of rows) {
          const m = postMetrics(p.analytics);
          if (m.reach !== null) reach = (reach ?? 0) + m.reach;
          if (m.engagement !== null) engagement = (engagement ?? 0) + m.engagement;
          if (m.views !== null) views = (views ?? 0) + m.views;
          accountPosts.push({
            id: String(p.id), workspace: w.name, accountId: id, accountName: String(a.name ?? ""), provider: String(a.provider),
            link: p.post_link ?? null, text: String(p.title || p.text || "").replace(/\s+/g, " ").slice(0, 180),
            publishedAt: p.scheduled_at ?? "", type: String(p.type ?? ""), reach: m.reach, engagement: m.engagement,
            likes: m.likes, comments: m.comments, shares: m.shares, views: m.views, clicks: m.clicks, impressions: m.impressions,
            engagementRate: m.engagement !== null && m.reach ? m.engagement / m.reach : null,
          });
        }
        posts.push(...selectAccountTopPosts(accountPosts));
        const published = Number.isFinite(total) ? Math.max(total, rows.length) : rows.length;
        // Reach/engagement/views cover only the fetched pages; say so when that is not every post.
        stats.set(id, { posts: published, reach, engagement, views, measuredPosts: rows.length, partial: rows.length < published });
      }
    }));
    return accounts.map((a) => ({
      id: String(a.id), workspace: w.name, provider: String(a.provider), type: String(a.type ?? ""), name: String(a.name ?? ""),
      picture: (a.picture as string) || null, locked: Boolean(a.locked), lastSync: (a.last_posts_sync as string) || null,
      scheduled: sched ? (queue.get(String(a.id))?.count ?? 0) : null,
      // When the workspace list was capped every account's count (even 0) is only a lower bound.
      scheduledCapped: sched ? queueCapped : undefined,
      nextPost: sched ? (queue.get(String(a.id))?.next ?? null) : null,
      stats: stats.get(String(a.id)) ?? null,
    }));
  }));
  posts.sort((x, y) => (y.engagement ?? -1) - (x.engagement ?? -1) || (y.reach ?? -1) - (x.reach ?? -1));
  return {
    accounts: lists.flat(),
    insights,
    posts,
    state: "ok",
    unreadWorkspaces,
    error: failures.length ? `Publer partly unavailable (${failures.length}) — ` + failures.slice(0, 4).join("; ") : undefined,
  };
}

/**
 * Only a result with no provider failure anywhere may be cached: no top-level error other than
 * the constant "not connected" messages, no Metricool channel or reach error, and no Publer
 * account whose queue or insights could not be read (locked accounts have no insights by design).
 */
function isCacheable(value: SocialPerformance): boolean {
  if (!value.errors.every(isConfigurationError)) return false;
  if (value.publerUnreadWorkspaces?.length) return false;
  if (value.brands.some((b) => b.channels.some((c) => c.error || c.reachError))) return false;
  return !value.publerAccounts.some((a) => a.scheduled === null || (!a.locked && a.stats === null));
}

export async function collectSocialPerformance(env: Env, days: number, options: { force?: boolean } = {}): Promise<SocialPerformance> {
  const hit = cache.get(days);
  if (!options.force && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const [m, p] = await Promise.all([
    metricool(env, days).catch((e) => ({ brands: [], state: "failed" as const, error: `Metricool: ${(e as Error).message}` })),
    publer(env, days).catch((e) => publerFailed(`Publer: ${(e as Error).message}`)),
  ]);
  const value: SocialPerformance = {
    generatedAt: new Date().toISOString(), days, brands: m.brands, publerAccounts: p.accounts,
    publerInsights: p.insights, topPosts: p.posts,
    errors: [m.error, p.error].filter(Boolean) as string[],
    providers: { metricool: m.state, publer: p.state },
    publerUnreadWorkspaces: p.unreadWorkspaces,
  };
  // A provider failure is never cached: the next load or Refresh retries it.
  if (isCacheable(value)) cache.set(days, { at: Date.now(), value });
  else cache.delete(days);
  return value;
}
