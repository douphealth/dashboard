// ─── Which saved mentions count as external coverage ─────────────────────────
// One rule for every surface that shows or acts on mentions: the Mentions page,
// Home "For you today", Findings and the morning email. A page on one of the
// owner's own sites, or from a publisher the owner muted for that rule, is not
// external coverage. The rule only filters what is shown; saved rows are never
// changed, so unmuting a publisher brings its rows back everywhere.
// Pure: the morning email Worker uses it too.

import { bareHost, isMutedCoverage, isOwnedDomainCoverage } from "./intelligenceRunQuality";

export interface MentionRule {
  type: string;
  term: string;
  mutedHosts?: readonly string[];
}

type MentionRow = { kind?: unknown; sourceId?: unknown; url?: unknown; sourceUrl?: unknown };

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Hosts of the owner's websites, normalised as the collector does. */
export function portfolioHosts(websites: ReadonlyArray<{ url?: unknown }>): string[] {
  return [...new Set(websites.map((site) => bareHost(text(site?.url))).filter(Boolean))];
}

/**
 * True when a mention row is external coverage the owner has not muted.
 * `rule` is the watch rule the row was found for (its `sourceId`); without it,
 * only the portfolio hosts are excluded, as on the Mentions page.
 */
export function isExternalMention(
  item: { url: string; sourceUrl?: string },
  rule: MentionRule | undefined,
  ownedHosts: readonly string[],
): boolean {
  return (
    !isOwnedDomainCoverage(rule || { type: "", term: "" }, item, ownedHosts) &&
    !isMutedCoverage(item, rule?.mutedHosts)
  );
}

/**
 * A row filter for mixed stream rows: mentions must be external coverage,
 * every other kind passes unchanged.
 */
export function externalMentionFilter(input: {
  websites: ReadonlyArray<{ url?: unknown }>;
  watchTerms?: ReadonlyArray<{ id?: unknown; type?: unknown; term?: unknown; mutedHosts?: unknown }>;
}): (item: MentionRow) => boolean {
  const ownedHosts = portfolioHosts(input.websites);
  const rules = new Map<string, MentionRule>();
  for (const watch of input.watchTerms ?? []) {
    const id = text(watch?.id);
    if (!id) continue;
    rules.set(id, {
      type: text(watch.type),
      term: text(watch.term),
      mutedHosts: Array.isArray(watch.mutedHosts)
        ? watch.mutedHosts.filter((host): host is string => typeof host === "string")
        : undefined,
    });
  }
  return (item) =>
    item.kind !== "mention" ||
    isExternalMention(
      { url: text(item.url), sourceUrl: text(item.sourceUrl) || undefined },
      rules.get(text(item.sourceId)),
      ownedHosts,
    );
}

/** Legacy headline-only confidence is retrieval evidence, not a verified body match. */
export function hasMentionProof(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const proof = value as { outcome?: unknown; sentence?: unknown };
  return proof.outcome === "body" && typeof proof.sentence === "string" && !!proof.sentence.trim();
}
