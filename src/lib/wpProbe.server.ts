/** Public, read-only WordPress probe run from the server so browser CORS never hides evidence. */
import { parseFeedGenerator, parseHomepage, parseRobots, phpFromHeader, safePublicUrl, type WpProbe } from "@/lib/wpProbe";

const CACHE_MS = 15 * 60_000;
const cache = new Map<string, { at: number; value: WpProbe }>();
const UA = "MissionControl-SiteCheck/1.0 (+owner dashboard)";

async function get(url: string, ms = 9000, redirect: RequestRedirect = "follow") {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}
async function text(res: Response, max = 400_000) {
  const body = await res.text();
  return body.length > max ? body.slice(0, max) : body;
}

export async function probeSite(input: string): Promise<WpProbe> {
  const u = safePublicUrl(input);
  const base: WpProbe = {
    url: input, ok: false, status: null, finalUrl: null, responseMs: null, httpsRedirect: null,
    wpVersion: null, versionSource: null, restApi: null, server: null, phpVersion: null, hsts: false,
    cache: null, title: null, description: null, canonical: null, ogTitle: null, ogImage: null,
    noindex: false, robots: null, sitemapUrl: null, error: null, checkedAt: new Date().toISOString(),
  };
  if (!u) return { ...base, error: "Not a public web address" };
  const origin = `https://${u.hostname}`;
  const key = origin;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const started = Date.now();
  let home: Response;
  try {
    home = await get(origin + "/");
  } catch (e) {
    const value = { ...base, error: (e as Error).name === "AbortError" ? "No response within 9 s" : "Could not connect" };
    cache.set(key, { at: Date.now(), value });
    return value;
  }
  const responseMs = Date.now() - started;
  const html = home.headers.get("content-type")?.includes("html") ? await text(home) : "";
  const meta = parseHomepage(html);
  const h = home.headers;

  const [rest, robots, feed, plain] = await Promise.allSettled([
    get(origin + "/wp-json/", 7000).then(async (r) => r.ok && /"namespaces"/.test(await text(r, 200_000))),
    get(origin + "/robots.txt", 6000).then(async (r) => ({ status: r.status, body: r.ok ? await text(r, 100_000) : null })),
    meta.wpVersion ? Promise.resolve(null) : get(origin + "/feed/", 7000).then(async (r) => (r.ok ? text(r, 60_000) : null)),
    get(`http://${u.hostname}/`, 6000, "manual"),
  ]);

  let sitemapUrl: string | null = null;
  for (const p of ["/wp-sitemap.xml", "/sitemap_index.xml", "/sitemap.xml"]) {
    try {
      const r = await get(origin + p, 6000);
      if (r.ok && /xml/i.test(r.headers.get("content-type") || "")) {
        sitemapUrl = origin + p;
        break;
      }
    } catch {
      /* try next */
    }
  }

  const feedVersion = feed.status === "fulfilled" && feed.value ? parseFeedGenerator(feed.value) : null;
  // A robots.txt that could not be fetched has no status; a missing one answers 404.
  const robotsRes = robots.status === "fulfilled" ? robots.value : { status: null, body: null };
  const redirect =
    plain.status === "fulfilled"
      ? plain.value.status >= 300 && plain.value.status < 400
        ? /^https:\/\//i.test(plain.value.headers.get("location") || "")
        : false
      : null;

  const value: WpProbe = {
    ...base,
    ok: home.ok,
    status: home.status,
    finalUrl: home.url || origin,
    responseMs,
    httpsRedirect: redirect,
    wpVersion: meta.wpVersion ?? feedVersion,
    versionSource: meta.wpVersion ? "meta-generator" : feedVersion ? "feed-generator" : null,
    restApi: rest.status === "fulfilled" ? rest.value || meta.restLink : meta.restLink || null,
    server: h.get("server"),
    phpVersion: phpFromHeader(h.get("x-powered-by")),
    hsts: Boolean(h.get("strict-transport-security")),
    cache: h.get("cf-cache-status") || h.get("x-cache") || h.get("x-litespeed-cache") || h.get("x-proxy-cache") || null,
    title: meta.title,
    description: meta.description,
    canonical: meta.canonical,
    ogTitle: meta.ogTitle,
    ogImage: meta.ogImage,
    noindex: meta.noindex || /noindex/i.test(h.get("x-robots-tag") || ""),
    robots: robotsRes.body === null
      ? { found: false, blocksAll: null, sitemapLinks: 0, status: robotsRes.status }
      : { found: true, ...parseRobots(robotsRes.body), status: robotsRes.status },
    sitemapUrl,
    error: home.ok ? null : `Homepage returned HTTP ${home.status}`,
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function probeSites(urls: string[]): Promise<WpProbe[]> {
  const out: WpProbe[] = new Array(urls.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++;
        out[i] = await probeSite(urls[i]);
      }
    }),
  );
  return out;
}
