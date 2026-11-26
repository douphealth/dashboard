export function coverageOutcome(checked: number, failed: number, matches: number): 'not-configured' | 'unavailable' | 'partial' | 'complete' {
  if (!checked) return 'not-configured';
  if (failed >= checked) return matches ? 'partial' : 'unavailable';
  return failed > 0 ? 'partial' : 'complete';
}
/** Host of a site URL, with or without a scheme; www and a trailing dot removed. */
export function bareHost(raw: string | undefined): string {
  if (!raw) return '';
  const value = raw.trim().toLowerCase();
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, '').replace(/\.$/, '');
  } catch { return ''; }
}
function hostWithin(host: string, roots: string[]): boolean {
  return Boolean(host) && roots.some(root => root && (host === root || host.endsWith(`.${root}`)));
}
/**
 * Owned coverage: the rule's own domain, or any portfolio host (or a subdomain
 * of one) for every rule type. Sister-site pages are not external mentions.
 */
export function isOwnedDomainCoverage(term: { type: string; term: string }, item: { sourceUrl?: string; url: string }, ownedHosts: readonly string[] = []): boolean {
  const roots = ownedHosts.map(bareHost).filter(Boolean);
  if (term.type === 'domain') roots.push(term.term.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]);
  if (!roots.length) return false;
  return [item.sourceUrl, item.url].some(raw => {
    if (!raw) return false;
    try { return hostWithin(new URL(raw).hostname.toLowerCase().replace(/^www\./, ''), roots); }
    catch { return false; }
  });
}
/** Publisher hosts the owner muted for a rule (compared on the publisher and article hosts). */
export function isMutedCoverage(item: { sourceUrl?: string; url: string }, mutedHosts: readonly string[] = []): boolean {
  const roots = mutedHosts.map(bareHost).filter(Boolean);
  if (!roots.length) return false;
  return [item.sourceUrl, item.url].some(raw => {
    const host = bareHost(raw);
    return host !== 'news.google.com' && host !== 'bing.com' && hostWithin(host, roots);
  });
}
const PROVIDER_EVIDENCE: Record<string, 'google-news' | 'bing-web' | 'dataforseo'> = {
  'Google News RSS': 'google-news',
  'Bing web RSS': 'bing-web',
  'DataForSEO web search': 'dataforseo',
};
/** Evidence label for a mention row from the providers that returned it. */
export function mentionEvidenceType(providers: readonly string[] = []): 'google-news' | 'bing-web' | 'dataforseo' | 'multi-provider' | undefined {
  const known = [...new Set(providers)];
  if (known.length > 1) return 'multi-provider';
  return known.length ? PROVIDER_EVIDENCE[known[0]] : undefined;
}
export async function mapLimited<T, R>(items: readonly T[], concurrency: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, concurrency)) }, async () => {
    while (index < items.length) { const current = index++; output[current] = await run(items[current], current); }
  }));
  return output;
}
export function mentionQuery(term: { term: string; type: string; anchors?: string[]; aliases?: string[] }): string {
  const quote = (value: string) => `"${value.replace(/["\\]/g, ' ').trim()}"`;
  const clean = term.term.trim();
  const identity = term.type === 'handle' ? '@' + clean.replace(/^@/, '') : clean;
  const anchors = (term.anchors || []).map(a => a.trim()).filter(Boolean).slice(0, 5);
  // Bing RSS degrades on long OR queries: at most three quoted alternatives.
  const alternatives = (values: string[]) => {
    const seen = new Set<string>(), out: string[] = [];
    for (const value of values.map(v => v.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean)) {
      const key = value.toLowerCase();
      if (seen.has(key) || out.length >= 3) continue;
      seen.add(key); out.push(value);
    }
    return out.length > 1 ? `(${out.map(quote).join(' OR ')})` : quote(out[0] || '');
  };
  if (term.type === 'domain') {
    // Search engines split "site.com" into words; the brand stem finds real references.
    const domain = clean.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
    const stem = domainStem(domain);
    const spoken = stem?.includes('-') ? [stem.replace(/-/g, ' ')] : [];
    return alternatives([stem || domain, ...spoken, ...(term.aliases || [])]) + ` -site:${domain}`;
  }
  if (term.type === 'brand' && term.aliases?.length) return alternatives([identity, ...term.aliases]);
  return quote(identity) + (term.type === 'name' && anchors.length ? ` (${anchors.map(quote).join(' OR ')})` : '');
}

/** Brand stem of a domain ("gearuptofit.com" → "gearuptofit"); null when too generic to search alone. */
export function domainStem(domain: string): string | null {
  const stem = domain.toLowerCase().split('.')[0] || '';
  return /^[a-z0-9-]{7,}$/.test(stem) ? stem : null;
}
