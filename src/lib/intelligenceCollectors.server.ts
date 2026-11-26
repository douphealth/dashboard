import { containsExactPhrase, matchIdentity } from './intelligenceQuality';
import { isMutedCoverage, isOwnedDomainCoverage, mapLimited, mentionQuery } from './intelligenceRunQuality';
import { searchExternalMentions } from './mentionSearch.server';
import { readAudience } from './audienceProviders.server';
import { readCloudflareRuntimeEnv } from './cloudflareRuntimeEnv.server';
import type { RawItem } from './controlCenter.server';
export interface MentionTerm {
  id: string; term: string; type: 'name' | 'brand' | 'handle' | 'domain'; anchors?: string[]; negatives?: string[];
  aliases?: string[]; mutedHosts?: string[];
  /** Client-side budget: false skips paid providers for this rule on this scan. */
  allowPaid?: boolean;
}
export interface MatchedMention extends RawItem {
  matchedAnchors: string[]; verification: 'exact-domain' | 'exact-handle' | 'anchored-name' | 'exact-brand' | 'search-only';
  verificationReason: string; confidence: 'high' | 'medium' | 'low'; corroborationCount: number;
  retrievalProviders: string[];
  /** Other URLs of the same article (see MentionSearchItem); stored so the copy is recognised later. */
  alternateUrls?: string[];
}
export async function collectMentionCoverage(terms: MentionTerm[], options: { ownedHosts?: string[] } = {}) {
  const ownedHosts = options.ownedHosts || [];
  // Three rules at a time; the per-host limit in mentionSearch protects Bing/Google.
  const results = await mapLimited(terms, 3, async term => {
    const empty = { termId: term.id, term: term.term, items: [] as MatchedMention[], checked: false, candidates: 0,
      excludedOwned: 0, rejected: 0, unverified: 0, muted: 0, rejectedSamples: [] as string[], partial: false,
      providers: [] as Array<{ name: string; ok: boolean; count: number; error?: string }>, fetchedAt: new Date().toISOString(),
      cached: false, cacheAgeMinutes: 0, paidUsed: false, error: null as string | null };
    if (term.type === 'name' && !(term.anchors || []).some(a => a.trim())) return { ...empty, error: 'Add an identity anchor before scanning a personal name.' };
    try {
      const coverage = await searchExternalMentions(mentionQuery(term), { allowPaid: term.allowPaid !== false });
      const checked = coverage.providers.some(p => p.ok);
      const failed = coverage.providers.filter(p => !p.ok);
      const items: MatchedMention[] = [];
      const rejectedSamples: string[] = [];
      let excludedOwned = 0, rejected = 0, unverified = 0, muted = 0;
      for (const item of coverage.items) {
        if (isOwnedDomainCoverage(term, item, ownedHosts)) { excludedOwned++; continue; }
        if (isMutedCoverage(item, term.mutedHosts)) { muted++; continue; }
        const text = `${item.title} ${item.summary || ''}`;
        const identity = matchIdentity({ ...term, text, sourceUrl: item.sourceUrl });
        if (!identity) {
          // Google News RSS exposes only the headline, so a hit for the exact quoted
          // search whose body mentions the identity cannot be verified here. Keep it,
          // clearly marked as unverified, unless an exclusion phrase rules it out.
          const providerNames = item.retrievalProviders || [];
          const googleNewsOnly = providerNames.length > 0 && providerNames.every(name => name === 'Google News RSS');
          const excluded = (term.negatives || []).some(negative => negative.trim() && containsExactPhrase(text, negative));
          if (googleNewsOnly && !excluded && term.type !== 'name') {
            unverified++;
            items.push({
              ...item, matchedAnchors: [], verification: 'search-only', confidence: 'low', corroborationCount: 0,
              verificationReason: 'Google News returned this for the exact quoted search, but its headline does not show the watched identity. Open the article to confirm; this is not a verified match.',
              retrievalProviders: providerNames,
            });
            continue;
          }
          rejected++;
          if (rejectedSamples.length < 3 && item.title) rejectedSamples.push(item.title.slice(0, 200));
          continue;
        }

        // A spaced brand name with no identity anchor is recall only: keep it as an
        // unverified search hit, outside the verified counts.
        if (identity.confidence === 'low') {
          unverified++;
          items.push({
            ...item, matchedAnchors: [], verification: 'search-only', confidence: 'low', corroborationCount: 0,
            verificationReason: identity.reason, retrievalProviders: item.retrievalProviders || [],
          });
          continue;
        }

        // Search-index evidence proves discoverability, not every claim in the source article.
        // Exact domain/handle identities remain high confidence; brand/name matches remain
        // medium until a trusted tracked feed supplies direct publisher evidence.
        const confidence =
          identity.verification === 'exact-domain' || identity.verification === 'exact-handle'
            ? 'high'
            : 'medium';
        const providers = item.retrievalProviders?.length || 1;
        items.push({
          ...item,
          matchedAnchors: identity.matchedAnchors,
          verification: identity.verification,
          confidence,
          verificationReason: [
            identity.reason,
            `Identity matched in retrieved title/snippet from ${providers} retrieval provider${providers === 1 ? '' : 's'}.`,
            'Search-provider agreement confirms discoverability only; it is not independent factual verification of the article.',
          ].join(' '),
          corroborationCount: 0,
          retrievalProviders: item.retrievalProviders || [],
        });
      }
      return { ...empty, checked, items, candidates: coverage.items.length, excludedOwned, rejected, unverified, muted, rejectedSamples,
        partial: failed.length > 0, providers: coverage.providers, fetchedAt: coverage.fetchedAt, cached: coverage.cached,
        cacheAgeMinutes: coverage.cacheAgeMinutes ?? 0, paidUsed: Boolean(coverage.paidUsed),
        error: failed.length ? failed.map(p => `${p.name}: ${p.error || 'unavailable'}`).join(' · ') : null };
    } catch (error) { return { ...empty, error: error instanceof Error ? error.message : 'Coverage lookup failed.' }; }
  });
  return { results };
}
export async function collectAudienceMetrics(accounts: Array<{ id: string; platform: string; url: string }>) {
  // Secrets come from the Cloudflare runtime bindings (with process.env fallback), read once per call.
  const env = await readCloudflareRuntimeEnv();
  const readings = await mapLimited(accounts, 5, async account => ({ accountId: account.id, ...await readAudience(account.platform, account.url, env) }));
  return { readings };
}
