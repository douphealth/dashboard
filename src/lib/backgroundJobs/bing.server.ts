/**
 * Bing Webmaster digest for the unattended search check: clicks and impressions per site for the
 * last 7 days against the 7 before, plus the latest crawl figures. Direct Bing API keys only
 * (BING_WEBMASTER_API_KEY, _2): the email Worker never uses the Lovable connector gateway, and
 * Search Console needs a Google Cloud secret, so it is not read here.
 */
import { bingSources, hostOf, pickProperties } from "@/lib/searchPerformance.server";
import type { BingHostDigest } from "./results";

type Env = Record<string, string | undefined>;
type BingApi = ReturnType<typeof bingSources>[number];

/** Only the direct keys, so a gateway key in the environment is never used from the Worker. */
export const directBingSources = (env: Env) =>
  bingSources({ BING_WEBMASTER_API_KEY: env.BING_WEBMASTER_API_KEY, BING_WEBMASTER_API_KEY_2: env.BING_WEBMASTER_API_KEY_2 });

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const bingDate = (v: string) => { const m = /\/Date\((\d+)/.exec(v); return m ? new Date(Number(m[1])) : new Date(v); };

async function bingGet<T>(api: BingApi, method: string, params: Record<string, string>, fetcher: typeof fetch): Promise<T[]> {
  let r = await fetcher(api.url(method, params), { headers: api.headers });
  // Bing answers bursts with 400/429 throttling; one short retry, then give up honestly.
  if (r.status === 400 || r.status === 429 || r.status >= 500) {
    await new Promise((ok) => setTimeout(ok, 600));
    r = await fetcher(api.url(method, params), { headers: api.headers });
  }
  if (!r.ok) throw new Error(`Bing ${method} ${r.status}`);
  return ((await r.json()) as { d?: T[] }).d ?? [];
}

/** Verified Bing sites across the configured keys, one property per host. */
export async function listBingProperties(env: Env, fetcher: typeof fetch = fetch) {
  const sources = directBingSources(env);
  if (!sources.length) return { properties: new Map<string, { url: string; source: BingApi }>(), error: "Bing Webmaster is not connected: the email Worker has no BING_WEBMASTER_API_KEY." };
  const errors: string[] = [];
  const lists = await Promise.all(sources.map(async (api) => {
    try {
      const sites = await bingGet<{ Url: string; IsVerified: boolean }>(api, "GetUserSites", {}, fetcher);
      return { source: api, urls: sites.filter((s) => s.IsVerified).map((s) => s.Url) };
    } catch (e) { errors.push((e as Error).message); return { source: api, urls: [] as string[] }; }
  }));
  const properties = pickProperties(lists);
  return { properties, error: properties.size || !errors.length ? null : `Bing refused the site list (${errors.join("; ")}).` };
}

export async function readBingDigest(api: BingApi, property: string, now: Date, fetcher: typeof fetch = fetch): Promise<BingHostDigest> {
  // Bing data lags about two days; compare two full, non-overlapping 7-day windows.
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 2 * DAY_MS);
  const start = new Date(end.getTime() - 6 * DAY_MS);
  const prevStart = new Date(start.getTime() - 7 * DAY_MS);
  const base = {
    host: hostOf(property), property, checkedAt: now.toISOString(), range: { start: iso(start), end: iso(end) },
    clicks: 0, impressions: 0, previousClicks: 0, previousImpressions: 0, inIndex: null, errors5xx: null, error: null,
  };
  try {
    const [traffic, crawl] = await Promise.all([
      bingGet<{ Date: string; Clicks: number; Impressions: number }>(api, "GetRankAndTrafficStats", { siteUrl: property }, fetcher),
      bingGet<{ Date: string; InIndex: number; Code5xx: number }>(api, "GetCrawlStats", { siteUrl: property }, fetcher).catch(() => []),
    ]);
    const sum = (from: Date, to: Date, key: "Clicks" | "Impressions") => traffic
      .filter((t) => { const d = bingDate(t.Date).getTime(); return d >= from.getTime() && d < to.getTime() + DAY_MS; })
      .reduce((s, t) => s + (Number(t[key]) || 0), 0);
    const last = [...crawl].sort((a, b) => +bingDate(b.Date) - +bingDate(a.Date))[0];
    return {
      ...base,
      clicks: sum(start, end, "Clicks"), impressions: sum(start, end, "Impressions"),
      previousClicks: sum(prevStart, new Date(start.getTime() - DAY_MS), "Clicks"),
      previousImpressions: sum(prevStart, new Date(start.getTime() - DAY_MS), "Impressions"),
      inIndex: last && Number.isFinite(last.InIndex) ? last.InIndex : null,
      errors5xx: last && Number.isFinite(last.Code5xx) ? last.Code5xx : null,
    };
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}
