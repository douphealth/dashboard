/**
 * Google Search Console + Bing Webmaster read-only collector.
 * Sources: the GSC service account and Bing API key, plus the owner's signed-in
 * Google/Bing accounts through the connector gateway (sites the service
 * account cannot see). Each host is queried once, from one property.
 * Results are cached per isolate for 30 minutes to keep API quota low.
 */
import type { SearchPerformance, SiteSearch, EngineSearch, DailyPoint, RankRow } from "@/lib/searchPerformance";

type Env = Record<string, string | undefined>;
const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { at: number; value: SearchPerformance }>();

const b64url = (bytes: Uint8Array | string) => {
  const bin = typeof bytes === "string" ? bytes : String.fromCharCode(...bytes);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export async function googleToken(json: string, scope = "https://www.googleapis.com/auth/webmasters.readonly"): Promise<string> {
  const sa = JSON.parse(json) as { client_email: string; private_key: string; token_uri?: string };
  const tokenUri = "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope, aud: tokenUri, iat: now, exp: now + 3600,
  }))}`;
  const pem = sa.private_key.replace(/-----[^-]+-----|\s/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const res = await fetch(tokenUri, {
    signal: AbortSignal.timeout(10_000), redirect: "manual",
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64url(sig)}` }),
  });
  if (!res.ok) throw new Error(`Google sign-in failed [${res.status}]`);
  return ((await res.json()) as { access_token: string }).access_token;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
export const hostOf = (site: string) =>
  site.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "").toLowerCase();

function totals(points: DailyPoint[]) {
  const clicks = points.reduce((s, p) => s + p.clicks, 0);
  const impressions = points.reduce((s, p) => s + p.impressions, 0);
  const posW = points.reduce((s, p) => s + (p.position ?? 0) * p.impressions, 0);
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions && posW ? posW / impressions : null };
}

/** Where Search Console requests go and with which headers. */
type GscApi = { base: string; headers: Record<string, string> };
/** Bing Webmaster JSON API: direct with an API key, or through the gateway. */
type BingApi = { url: (method: string, params: Record<string, string>) => string; headers: Record<string, string> };

const GATEWAY = "https://connector-gateway.lovable.dev";

export function gscSources(env: Env, saToken: string | null): GscApi[] {
  const out: GscApi[] = [];
  if (saToken) out.push({ base: "https://www.googleapis.com", headers: { Authorization: `Bearer ${saToken}` } });
  if (env.LOVABLE_API_KEY && env.GOOGLE_SEARCH_CONSOLE_API_KEY)
    out.push({
      base: `${GATEWAY}/google_search_console`,
      headers: { Authorization: `Bearer ${env.LOVABLE_API_KEY}`, "X-Connection-Api-Key": env.GOOGLE_SEARCH_CONSOLE_API_KEY },
    });
  return out;
}

export function bingSources(env: Env): BingApi[] {
  const out: BingApi[] = [];
  // One direct API key per Bing account; duplicates are skipped.
  const keys = [...new Set([env.BING_WEBMASTER_API_KEY, env.BING_WEBMASTER_API_KEY_2].map((k) => k?.trim()).filter((k): k is string => Boolean(k)))];
  for (const key of keys)
    out.push({
      url: (m, p) => `https://ssl.bing.com/webmaster/api.svc/json/${m}?${new URLSearchParams({ apikey: key, ...p })}`,
      headers: { Accept: "application/json" },
    });
  if (env.LOVABLE_API_KEY && env.BING_WEBMASTER_TOOLS_API_KEY)
    out.push({
      url: (m, p) => `${GATEWAY}/bing_webmaster_tools/${m}${Object.keys(p).length ? `?${new URLSearchParams(p)}` : ""}`,
      headers: { Accept: "application/json", Authorization: `Bearer ${env.LOVABLE_API_KEY}`, "X-Connection-Api-Key": env.BING_WEBMASTER_TOOLS_API_KEY },
    });
  return out;
}

/**
 * One property per host across every source. Domain properties cover every
 * subdomain and protocol, so they win; otherwise the earlier source wins.
 */
export function pickProperties<T>(lists: { source: T; urls: string[] }[]): Map<string, { url: string; source: T }> {
  const chosen = new Map<string, { url: string; source: T }>();
  for (const { source, urls } of lists)
    for (const url of urls) {
      const h = hostOf(url);
      const cur = chosen.get(h);
      if (!cur || (url.startsWith("sc-domain:") && !cur.url.startsWith("sc-domain:"))) chosen.set(h, { url, source });
    }
  return chosen;
}

async function gscSite(api: GscApi, siteUrl: string, start: string, end: string, prevStart: string, prevEnd: string): Promise<EngineSearch> {
  const q = async (body: Record<string, unknown>) => {
    const r = await fetch(`${api.base}/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
      method: "POST", headers: { ...api.headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`Search Console ${r.status}`);
    return ((await r.json()) as { rows?: { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number }[] }).rows ?? [];
  };
  const [daily, prev, queries, pages] = await Promise.all([
    q({ startDate: start, endDate: end, dimensions: ["date"], rowLimit: 500 }),
    q({ startDate: prevStart, endDate: prevEnd, rowLimit: 1 }),
    q({ startDate: start, endDate: end, dimensions: ["query"], rowLimit: 25 }),
    q({ startDate: start, endDate: end, dimensions: ["page"], rowLimit: 15 }),
  ]);
  const points: DailyPoint[] = daily.map((r) => ({ date: r.keys![0], clicks: r.clicks, impressions: r.impressions, position: r.position }));
  const row = (r: (typeof queries)[number]): RankRow => ({ key: r.keys![0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
  const p = prev[0];
  return {
    daily: points, current: totals(points),
    previous: p ? { clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position } : { clicks: 0, impressions: 0, ctr: 0, position: null },
    topQueries: queries.map(row), topPages: pages.map(row),
  };
}

const bingDate = (v: string) => { const m = /\/Date\((\d+)/.exec(v); return m ? new Date(Number(m[1])) : new Date(v); };

async function bingSite(api: BingApi, siteUrl: string, start: Date, prevStart: Date, end: Date): Promise<EngineSearch & { crawl: SiteSearch["crawl"] }> {
  const get = async <T,>(path: string) => {
    // Bing answers bursts with 400/429 throttling; retry briefly before giving up.
    let r = await fetch(api.url(path, { siteUrl }), { headers: api.headers });
    for (let attempt = 1; attempt < 3 && (r.status === 400 || r.status === 429 || r.status >= 500); attempt++) {
      await new Promise((ok) => setTimeout(ok, 700 * attempt + Math.random() * 400));
      r = await fetch(api.url(path, { siteUrl }), { headers: api.headers });
    }
    if (!r.ok) throw new Error(`Bing ${r.status}`);
    return ((await r.json()) as { d?: T[] }).d ?? [];
  };
  const [traffic, queries, crawl] = await Promise.all([
    get<{ Date: string; Clicks: number; Impressions: number }>("GetRankAndTrafficStats"),
    get<{ Query: string; Date: string; Clicks: number; Impressions: number; AvgClickPosition: number; AvgImpressionPosition: number }>("GetQueryStats"),
    get<{ Date: string; InIndex: number; CrawledPages: number; Code4xx: number; Code5xx: number; CrawlErrors?: number }>("GetCrawlStats").catch(() => []),
  ]);
  const all = traffic.map((t) => ({ d: bingDate(t.Date), clicks: t.Clicks, impressions: t.Impressions })).sort((a, b) => +a.d - +b.d);
  const points: DailyPoint[] = all.filter((t) => t.d >= start && t.d <= addDays(end, 1)).map((t) => ({ date: iso(t.d), clicks: t.clicks, impressions: t.impressions, position: null }));
  const prevPts = all.filter((t) => t.d >= prevStart && t.d < start).map((t) => ({ date: iso(t.d), clicks: t.clicks, impressions: t.impressions, position: null }));
  const qmap = new Map<string, RankRow>();
  for (const q of queries) {
    if (bingDate(q.Date) < start) continue; // weekly rows: keep only the selected range
    const r = qmap.get(q.Query) ?? { key: q.Query, clicks: 0, impressions: 0, ctr: 0, position: q.AvgImpressionPosition > 0 ? q.AvgImpressionPosition : null };
    r.clicks += q.Clicks; r.impressions += q.Impressions; qmap.set(q.Query, r);
  }
  const topQueries = [...qmap.values()].map((r) => ({ ...r, ctr: r.impressions ? r.clicks / r.impressions : 0 }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 25);
  const last = [...crawl].sort((a, b) => +bingDate(b.Date) - +bingDate(a.Date))[0];
  return {
    daily: points, current: totals(points), previous: totals(prevPts), topQueries, topPages: [],
    crawl: last ? { inIndex: last.InIndex, crawled: last.CrawledPages, errors4xx: last.Code4xx, errors5xx: last.Code5xx, date: iso(bingDate(last.Date)) } : null,
  };
}

export async function collectSearchPerformance(env: Env, days: number): Promise<SearchPerformance> {
  const hit = cache.get(String(days));
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const end = addDays(new Date(), -2); // Search Console data lags ~2 days
  const start = addDays(end, -(days - 1));
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -(days - 1));
  const sites = new Map<string, SiteSearch>();
  const site = (host: string) => {
    let s = sites.get(host);
    if (!s) { s = { host, google: null, bing: null, crawl: null, errors: [] }; sites.set(host, s); }
    return s;
  };
  const errors: string[] = [];

  const googleTask = (async () => {
    let saToken: string | null = null;
    if (env.GSC_SERVICE_ACCOUNT_JSON) {
      try { saToken = await googleToken(env.GSC_SERVICE_ACCOUNT_JSON); }
      catch (e) { errors.push(`Google: ${(e as Error).message}`); }
    }
    const sources = gscSources(env, saToken);
    if (!sources.length) { errors.push("Google Search Console is not connected"); return; }
    const lists = await Promise.all(sources.map(async (api, i) => {
      try {
        const r = await fetch(`${api.base}/webmasters/v3/sites`, { headers: api.headers });
        if (!r.ok) throw new Error(`Search Console sites ${r.status}${i ? " (signed-in Google account)" : ""}`);
        const urls = (((await r.json()) as { siteEntry?: { siteUrl: string; permissionLevel: string }[] }).siteEntry ?? [])
          .filter((s) => s.permissionLevel !== "siteUnverifiedUser").map((s) => s.siteUrl);
        return { source: api, urls };
      } catch (e) { errors.push(`Google: ${(e as Error).message}`); return { source: api, urls: [] }; }
    }));
    await Promise.all([...pickProperties(lists)].map(async ([h, { url, source }]) => {
      try { const g = await gscSite(source, url, iso(start), iso(end), iso(prevStart), iso(prevEnd)); Object.assign(site(h), { google: { ...g, property: url } }); }
      catch (e) { site(h).errors.push(`Google: ${(e as Error).message}`); }
    }));
  })().catch((e) => errors.push(`Google: ${(e as Error).message}`));

  const bingTask = (async () => {
    const sources = bingSources(env);
    if (!sources.length) { errors.push("Bing Webmaster is not connected"); return; }
    const lists = await Promise.all(sources.map(async (api, i) => {
      try {
        let r: Response | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          r = await fetch(api.url("GetUserSites", {}), { headers: api.headers });
          if (r.ok || (r.status < 500 && r.status !== 400 && r.status !== 429)) break;
          await new Promise((ok) => setTimeout(ok, 800 * (attempt + 1)));
        }
        if (!r || !r.ok) {
          const detail = r ? ((await r.text().catch(() => "")).match(/"Message":"([^"]{1,140})/)?.[1] ?? "") : "";
          throw new Error(`Bing sites ${r?.status ?? "unreachable"}${i ? " (signed-in Bing account)" : ""}${detail ? ` – ${detail}` : " – Bing is temporarily refusing requests; try Refresh in a minute"}`);
        }
        const urls = (((await r.json()) as { d?: { Url: string; IsVerified: boolean }[] }).d ?? []).filter((s) => s.IsVerified).map((s) => s.Url);
        return { source: api, urls };
      } catch (e) { errors.push(`Bing: ${(e as Error).message}`); return { source: api, urls: [] }; }
    }));
    await Promise.all([...pickProperties(lists)].map(async ([h, { url, source }]) => {
      try { const { crawl, ...b } = await bingSite(source, url, start, prevStart, end); Object.assign(site(h), { bing: { ...b, property: url }, crawl }); }
      catch (e) { site(h).errors.push(`Bing: ${(e as Error).message}`); }
    }));
  })().catch((e) => errors.push(`Bing: ${(e as Error).message}`));

  await Promise.all([googleTask, bingTask]);
  const value: SearchPerformance = {
    generatedAt: new Date().toISOString(), days, range: { start: iso(start), end: iso(end) },
    sites: [...sites.values()].sort((a, b) => (b.google?.current.clicks ?? 0) + (b.bing?.current.clicks ?? 0) - (a.google?.current.clicks ?? 0) - (a.bing?.current.clicks ?? 0)),
    errors,
  };
  cache.set(String(days), { at: Date.now(), value });
  return value;
}
