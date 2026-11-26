/** Google News RSS search URL. Client-safe, so it lives outside the .server module. */
export function googleNewsUrl(
  query: string,
  locale?: { hl: string; gl: string; ceid: string },
): string {
  const resolved =
    locale ??
    (/[Ͱ-Ͽἀ-῿]/i.test(query)
      ? { hl: "el", gl: "GR", ceid: "GR:el" }
      : { hl: "en-US", gl: "US", ceid: "US:en" });
  return `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${encodeURIComponent(resolved.hl)}&gl=${encodeURIComponent(resolved.gl)}&ceid=${encodeURIComponent(resolved.ceid)}`;
}
