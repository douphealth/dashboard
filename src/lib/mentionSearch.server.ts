import { parseFeed, googleNewsUrl, hostOf, type RawItem } from './controlCenter.server';
import { canonicalWebUrl, isGoogleNewsUrl, isRecentIso, isSameArticle } from './intelligenceQuality';
import { mapLimited } from './intelligenceRunQuality';
import { paidIntelligenceSettings } from './paidIntelligence.server';

export interface MentionSearchItem extends RawItem {
  retrievalProviders: string[];
  /** Canonical URLs of other copies of this article that were merged into it. */
  alternateUrls?: string[];
}
export interface MentionCoverage {
  items: MentionSearchItem[];
  providers: Array<{ name: string; ok: boolean; count: number; error?: string }>;
  fetchedAt: string;
  cached: boolean;
  /** Minutes since the reused lookup ran (0 for a fresh lookup). */
  cacheAgeMinutes?: number;
  /** True only when this lookup made a successful paid provider call. */
  paidUsed?: boolean;
}
const cache = new Map<string, { expires: number; value: MentionCoverage }>();
const pending = new Map<string, Promise<MentionCoverage>>();
const cooldown = new Map<string, number>();
/** Per-isolate record of paid lookups; the shared edge cache extends it across isolates. */
const paidLedger = new Map<string, number>();
const PAID_INTERVAL_MS = 24 * 60 * 60_000;

// Unofficial RSS endpoints: at most two requests in flight per host, so one
// burst cannot trip a 429 that puts every remaining rule on cooldown.
const HOST_LIMIT = 2;
const hostActive = new Map<string, number>();
const hostWaiters = new Map<string, Array<() => void>>();
async function withHostSlot<T>(host: string, run: () => Promise<T>): Promise<T> {
  const key = host.toLowerCase().replace(/^www\./, '');
  if (key !== 'bing.com' && key !== 'news.google.com') return run();
  while ((hostActive.get(key) || 0) >= HOST_LIMIT) {
    await new Promise<void>(resolve => { const queue = hostWaiters.get(key) || []; queue.push(resolve); hostWaiters.set(key, queue); });
  }
  hostActive.set(key, (hostActive.get(key) || 0) + 1);
  try { return await run(); }
  finally {
    hostActive.set(key, (hostActive.get(key) || 1) - 1);
    hostWaiters.get(key)?.shift()?.();
  }
}

/**
 * Cloudflare's per-data-centre edge cache, shared by every isolate there. It is
 * absent in Node and a no-op on some hostnames, so every call is best effort and
 * the in-memory cache remains the fallback.
 */
function edgeCache(): Cache | null {
  try {
    const store = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    return store && typeof store.match === 'function' ? store : null;
  } catch { return null; }
}
const edgeKey = (kind: 'result' | 'paid', query: string) =>
  `https://mention-cache.mission-control.invalid/${kind}?q=${encodeURIComponent(query)}`;
async function edgeRead<T>(kind: 'result' | 'paid', query: string): Promise<T | null> {
  const store = edgeCache();
  if (!store) return null;
  try { const hit = await store.match(edgeKey(kind, query)); return hit ? await hit.json() as T : null; }
  catch { return null; }
}
async function edgeWrite(kind: 'result' | 'paid', query: string, value: unknown, ttlMs: number) {
  const store = edgeCache();
  if (!store) return;
  try {
    await store.put(edgeKey(kind, query), new Response(JSON.stringify(value), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${Math.max(60, Math.round(ttlMs / 1000))}` },
    }));
  } catch { /* Best effort: the isolate cache still applies. */ }
}
async function paidWithinInterval(query: string): Promise<boolean> {
  const local = paidLedger.get(query);
  if (local && Date.now() - local < PAID_INTERVAL_MS) return true;
  const shared = await edgeRead<{ at: number }>('paid', query);
  return Boolean(shared && Date.now() - shared.at < PAID_INTERVAL_MS);
}
function reused(value: MentionCoverage): MentionCoverage {
  const fetched = Date.parse(value.fetchedAt);
  return { ...value, cached: true, paidUsed: false,
    cacheAgeMinutes: Number.isFinite(fetched) ? Math.max(0, Math.round((Date.now() - fetched) / 60_000)) : 0 };
}

async function request(url: string, init: RequestInit = {}): Promise<string> {
  const host = new URL(url).hostname;
  return withHostSlot(host, async () => {
    if ((cooldown.get(host) || 0) > Date.now()) throw new Error('Provider temporarily rate-limited or unavailable; retry after cooldown.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const r = await fetch(url, { ...init, signal: controller.signal, redirect: 'manual' });
      if (!r.ok) {
        if ([429, 503].includes(r.status)) cooldown.set(host, Date.now() + 60_000);
        throw new Error(`Provider HTTP ${r.status}`);
      }
      const text = await r.text();
      if (text.length > 3_000_000) throw new Error('Provider response exceeded the size limit');
      return text;
    } finally { clearTimeout(timer); }
  });
}
function unwrapBing(item: RawItem): RawItem {
  let url = item.url;
  try {
    const u = new URL(url);
    if (u.hostname === 'bing.com' || u.hostname.endsWith('.bing.com')) {
      const target = u.searchParams.get('url');
      if (target && /^https?:\/\//i.test(target)) url = target;
    }
  } catch { /* Retain the attributed result, never invent a target. */ }
  return { ...item, url, source: item.source || hostOf(url), sourceUrl: item.sourceUrl || new URL(url).origin };
}
async function rss(url: string) {
  const xml = await request(url, { headers: {
    Accept: 'application/rss+xml,application/atom+xml,application/xml,text/xml',
    'User-Agent': 'MissionControl/2.0 coverage-monitor',
  } });
  if (!/<(?:rss|feed)\b/i.test(xml)) throw new Error('Provider returned a non-feed response, not a successful empty search.');
  return parseFeed(xml).slice(0, 30).map(unwrapBing);
}
export async function organic(query: string, credentials: { login: string; password: string }): Promise<RawItem[]> {
  const greek = /[\u0370-\u03ff]/u.test(query);
  const body = await request('https://api.dataforseo.com/v3/serp/google/organic/live/advanced', {
    method: 'POST', headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${btoa(`${credentials.login}:${credentials.password}`)}`,
    },
    body: JSON.stringify([{ keyword: query, location_code: greek ? 2300 : 2840, language_code: greek ? 'el' : 'en', depth: 10 }]),
  });
  const result = JSON.parse(body);
  const task = result.tasks?.[0];
  if (result.status_code !== 20000 || task?.status_code !== 20000 || !Array.isArray(task.result)) {
    throw new Error('DataForSEO did not return a successful search task.');
  }
  return (task.result[0]?.items || [])
    .filter((i: any) => i.type === 'organic' && typeof i.title === 'string' && /^https?:\/\//i.test(i.url || ''))
    .map((i: any) => {
      const timestamp = typeof i.timestamp === 'string' ? Date.parse(i.timestamp) : NaN;
      return {
        title: i.title, url: i.url,
        summary: typeof i.description === 'string' ? i.description.slice(0, 600) : undefined,
        publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined,
        source: i.domain || hostOf(i.url), sourceUrl: new URL(i.url).origin,
      };
    });
}
const MAX_ALTERNATE_URLS = 5;
/**
 * Fold a second copy of one article into the first, preferring the publisher URL.
 * Every URL the article was found under is kept, so a later scan that finds it
 * only through another provider is still recognised as the same stored mention.
 */
function mergeArticle(target: MentionSearchItem, other: MentionSearchItem) {
  const urls = [target.url, ...(target.alternateUrls ?? []), other.url, ...(other.alternateUrls ?? [])].map(canonicalWebUrl);
  for (const name of other.retrievalProviders) if (!target.retrievalProviders.includes(name)) target.retrievalProviders.push(name);
  if (isGoogleNewsUrl(target.url) && !isGoogleNewsUrl(other.url)) {
    target.url = other.url;
    target.title = other.title;
    // Google News descriptions only repeat the headline; the web snippet is evidence.
    if (other.summary) target.summary = other.summary;
  }
  if (!target.summary && other.summary) target.summary = other.summary;
  if (!target.publishedAt && other.publishedAt) target.publishedAt = other.publishedAt;
  if (!target.source && other.source) target.source = other.source;
  if (!target.sourceUrl && other.sourceUrl) target.sourceUrl = other.sourceUrl;
  const own = canonicalWebUrl(target.url);
  const alternates = [...new Set(urls)].filter(url => url && url !== own).slice(0, MAX_ALTERNATE_URLS);
  if (alternates.length) target.alternateUrls = alternates;
  else delete target.alternateUrls;
}
export async function searchExternalMentions(query: string, options: { allowPaid?: boolean } = {}): Promise<MentionCoverage> {
  const memo = cache.get(query);
  if (memo && memo.expires > Date.now()) return reused(memo.value);
  if (pending.has(query)) return pending.get(query)!;
  const operation = (async () => {
    const shared = await edgeRead<{ expires: number; value: MentionCoverage }>('result', query);
    if (shared && shared.expires > Date.now()) {
      cache.set(query, shared);
      return reused(shared.value);
    }
    const paidCredentials = (await paidIntelligenceSettings()).dataForSeo;
    const paidConfigured = Boolean(paidCredentials);
    // The client budget (one paid lookup per rule per day) is clamped here too,
    // so a stale client or a second tab cannot repeat a paid call.
    const usePaid = paidConfigured && options.allowPaid === true && /^"[^"\\*\r\n]+"$/.test(query) && !(await paidWithinInterval(query));
    const sources = [
      ...(usePaid ? [{
        name: 'DataForSEO web search',
        run: () => organic(query, paidCredentials!),
      }] : []),
      {
        name: 'Bing web RSS',
        run: () => rss(`https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`),
      },
      {
        name: 'Google News RSS',
        run: () => rss(googleNewsUrl(`${query} when:30d`)),
      },
    ];
    const results = await mapLimited(sources, 2, async source => {
      try {
        const items = await source.run();
        return { items, status: { name: source.name, ok: true, count: items.length, error: undefined as string | undefined } };
      } catch (error) {
        return { items: [] as RawItem[], status: {
          name: source.name, ok: false, count: 0,
          error: error instanceof Error ? error.message : 'Provider unavailable',
        } };
      }
    });
    const dedup = new Map<string, MentionSearchItem>();
    for (const result of results) {
      for (const item of result.items) {
        // Undated web results are discovery evidence, never asserted to be new publications.
        if (item.publishedAt && !isRecentIso(item.publishedAt, 30)) continue;
        const key = canonicalWebUrl(item.url);
        const existing = dedup.get(key);
        if (!existing) {
          dedup.set(key, { ...item, retrievalProviders: [result.status.name] });
          continue;
        }
        mergeArticle(existing, { ...item, retrievalProviders: [result.status.name] });
      }
    }
    // Google News links are opaque article IDs, so the same story from web search
    // has a different URL. Same publisher + same headline + compatible day = one item.
    const items: MentionSearchItem[] = [];
    for (const item of dedup.values()) {
      const twin = items.find(other => isSameArticle(other, item));
      if (!twin) { items.push(item); continue; }
      mergeArticle(twin, item);
    }
    const paidUsed = usePaid && results.some(r => r.status.name === 'DataForSEO web search' && r.status.ok);
    const value: MentionCoverage = {
      items, providers: results.map(r => r.status),
      fetchedAt: new Date(Date.now()).toISOString(), cached: false, cacheAgeMinutes: 0, paidUsed,
    };
    if (paidUsed) {
      paidLedger.set(query, Date.now());
      if (paidLedger.size > 500) paidLedger.delete(paidLedger.keys().next().value!);
      await edgeWrite('paid', query, { at: Date.now() }, PAID_INTERVAL_MS);
    }
    if (value.providers.some(p => p.ok)) {
      if (cache.size >= 100) cache.delete(cache.keys().next().value!);
      // Paid lookups cost credits: reuse a successful paid result for 6 hours.
      const ttl = paidUsed ? 6 * 60 * 60_000 : 5 * 60_000;
      const entry = { expires: Date.now() + ttl, value: { ...value, paidUsed: false } };
      cache.set(query, entry);
      await edgeWrite('result', query, entry, ttl);
    }
    return value;
  })().finally(() => pending.delete(query));
  pending.set(query, operation);
  return operation;
}
