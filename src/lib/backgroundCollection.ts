/** Collectors run in the background only when their saved data is older than this. */
export const BACKGROUND_STALE_MS = 6 * 3_600_000;

type Checked = { lastCheckedAt?: string };
const stale = (row: Checked, now: number, maxAgeMs: number) => {
  const checked = Date.parse(row.lastCheckedAt || "");
  return !Number.isFinite(checked) || now - checked > maxAgeMs;
};

export function staleCollectors(input: {
  now: number;
  feedSources: ReadonlyArray<Checked & { enabled?: boolean }>;
  watchTerms: ReadonlyArray<Checked & { enabled?: boolean }>;
  audienceAccounts: ReadonlyArray<Checked>;
  maxAgeMs?: number;
}): { industry: boolean; mentions: boolean; audience: boolean } {
  const maxAge = input.maxAgeMs ?? BACKGROUND_STALE_MS;
  return {
    industry: input.feedSources.some((row) => row.enabled && stale(row, input.now, maxAge)),
    mentions: input.watchTerms.some((row) => row.enabled && stale(row, input.now, maxAge)),
    audience: input.audienceAccounts.some((row) => stale(row, input.now, maxAge)),
  };
}

/**
 * Audience profiles to refresh in the background: only the stale or
 * never-checked ones, as the Audience page's own auto-refresh does, so one
 * stale profile does not refresh every profile.
 */
export function staleAudienceIds(input: {
  now: number;
  audienceAccounts: ReadonlyArray<Checked & { id: string }>;
  maxAgeMs?: number;
}): string[] {
  const maxAge = input.maxAgeMs ?? BACKGROUND_STALE_MS;
  return input.audienceAccounts.filter((row) => stale(row, input.now, maxAge)).map((row) => row.id);
}
