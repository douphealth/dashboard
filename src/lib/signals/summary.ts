import type { CollectedBundle } from "../backgroundJobs/results";
import type { Check, Desk } from "./model";

export type Summary = { desk?: Desk; checks: Check[]; warning?: string };
export function signalSummary(bundle: CollectedBundle): Summary {
  const desk = bundle.signals;
  const checks = Object.values(desk?.checks ?? {});
  for (const [id, row] of Object.entries(bundle.feeds?.sources ?? {})) {
    checks.push({
      provider: "Publisher feed",
      scope: "trends",
      subject: row.feedUrl || id,
      attempted: row.checkedAt,
      success: row.success || (!row.error ? row.checkedAt : undefined),
      count: row.count,
      error: row.error || undefined,
    });
  }
  for (const row of Object.values(bundle.mentions?.terms ?? {})) {
    if (row.providers?.length) {
      for (const source of row.providers)
        checks.push({
          scope: "mentions",
          provider: source.name,
          subject: row.term,
          attempted: row.checkedAt,
          success: source.success || (source.ok ? row.checkedAt : undefined),
          count: source.ok || source.success ? source.count : undefined,
          error: source.ok ? undefined : source.error || "Unavailable",
        });
    } else
      checks.push({
        scope: "mentions",
        provider: "Watch rule",
        subject: row.term,
        attempted: row.checkedAt,
        success: row.success || (row.checked ? row.checkedAt : undefined),
        count: row.count,
        error: row.error || undefined,
      });
  }
  for (const [id, row] of Object.entries(bundle.audience?.accounts ?? {})) {
    const reading = bundle.audience?.readings.find(
      (r) => r.accountId === id && r.capturedAt === row.checkedAt,
    );
    checks.push({
      provider: reading?.provider || "Profile API",
      scope: "audience",
      subject: row.sourceUrl || id,
      attempted: row.checkedAt,
      success: row.success || (row.trusted ? row.checkedAt : undefined),
      count: row.trusted ? 1 : undefined,
      error: row.trusted
        ? reading?.engagementError
        : row.errorCode === "api-not-configured"
          ? "Not connected"
          : row.action || row.errorCode || row.status,
    });
  }
  return { checks, desk: desk ? { ...desk, checks: {}, stories: [] } : undefined };
}
