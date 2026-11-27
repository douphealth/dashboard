/** Browser-safe types + parsers for the server-side WordPress public probe. */
export type WpProbe = {
  url: string;
  ok: boolean;
  status: number | null;
  finalUrl: string | null;
  responseMs: number | null;
  /** http:// address redirects to https:// (null = not checked / not applicable). */
  httpsRedirect: boolean | null;
  wpVersion: string | null;
  /** Where the version came from; null when the site hides it. */
  versionSource: "meta-generator" | "feed-generator" | null;
  restApi: boolean | null;
  server: string | null;
  phpVersion: string | null;
  hsts: boolean;
  cache: string | null;
  title: string | null;
  description: string | null;
  canonical: string | null;
  ogTitle: string | null;
  ogImage: string | null;
  noindex: boolean;
  /** `status`: robots.txt's HTTP status, or null when it could not be fetched (absent on older probes). */
  robots: { found: boolean; blocksAll: boolean | null; sitemapLinks: number; status?: number | null } | null;
  sitemapUrl: string | null;
  error: string | null;
  checkedAt: string;
};

const pick = (html: string, re: RegExp) => {
  const m = html.match(re);
  return m?.[1] ? decode(m[1].trim()) : null;
};
function decode(s: string) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#8211;/g, "–")
    .replace(/&#8217;/g, "’")
    .replace(/\s+/g, " ");
}

/** Read a <meta> content regardless of attribute order. */
export function metaContent(html: string, attr: "name" | "property", key: string): string | null {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    pick(html, new RegExp(`<meta[^>]+${attr}=["']${k}["'][^>]*content=["']([^"']*)["']`, "i")) ??
    pick(html, new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*${attr}=["']${k}["']`, "i"))
  );
}

export function parseHomepage(html: string) {
  const generator = metaContent(html, "name", "generator");
  const wp = generator?.match(/WordPress\s+(\d+(?:\.\d+){0,2})/i)?.[1] ?? null;
  const robots = metaContent(html, "name", "robots") ?? "";
  return {
    wpVersion: wp,
    title: pick(html, /<title[^>]*>([^<]*)<\/title>/i),
    description: metaContent(html, "name", "description"),
    ogTitle: metaContent(html, "property", "og:title"),
    ogImage: metaContent(html, "property", "og:image"),
    canonical:
      pick(html, /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) ??
      pick(html, /<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i),
    noindex: /noindex/i.test(robots),
    restLink: /rel=["']https:\/\/api\.w\.org\/["']/i.test(html) || /\/wp-json\//i.test(html),
  };
}

/** WordPress version from an RSS <generator>https://wordpress.org/?v=6.8.1</generator>. */
export function parseFeedGenerator(xml: string): string | null {
  return xml.match(/<generator>[^<]*wordpress\.org\/\?v=(\d+(?:\.\d+){0,2})/i)?.[1] ?? null;
}

export function parseRobots(txt: string) {
  let inStar = false;
  let blocksAll = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const ua = line.match(/^user-agent:\s*(.+)$/i);
    if (ua) {
      inStar = ua[1].trim() === "*";
      continue;
    }
    if (inStar && /^disallow:\s*\/\s*$/i.test(line)) blocksAll = true;
  }
  return { blocksAll, sitemapLinks: (txt.match(/^\s*sitemap:/gim) || []).length };
}

export function phpFromHeader(poweredBy: string | null): string | null {
  return poweredBy?.match(/PHP\/(\d+(?:\.\d+){0,2})/i)?.[1] ?? null;
}

/** Refuse anything that is not a public http(s) host name (no IPs, localhost, internal names, ports, credentials). */
export function safePublicUrl(input: string): URL | null {
  try {
    const u = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return null;
    if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(h)) return null;
    return u;
  } catch {
    return null;
  }
}
