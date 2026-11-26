export function coverageOutcome(checked: number, failed: number, matches: number): 'not-configured' | 'unavailable' | 'partial' | 'complete' {
  if (!checked) return 'not-configured';
  if (failed >= checked) return matches ? 'partial' : 'unavailable';
  return failed > 0 ? 'partial' : 'complete';
}
export function isOwnedDomainCoverage(term: { type: string; term: string }, item: { sourceUrl?: string; url: string }): boolean {
  if (term.type !== 'domain') return false;
  const domain = term.term.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  return [item.sourceUrl, item.url].some(raw => {
    if (!raw) return false;
    try { const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, ''); return host === domain || host.endsWith(`.${domain}`); }
    catch { return false; }
  });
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
