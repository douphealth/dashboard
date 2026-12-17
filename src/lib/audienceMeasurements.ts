import type { AudienceAccount, AudienceReading } from "./db";
import { isRecentIso, isTrustedAudienceReading } from "./intelligenceQuality";

/** The same provider account, or — when neither reading has an account id — the same verified handle. */
export function sameAudienceIdentity(
  left: Pick<AudienceReading, "providerAccountId" | "verifiedHandle">,
  right: Pick<AudienceReading, "providerAccountId" | "verifiedHandle">,
): boolean {
  return left.providerAccountId || right.providerAccountId
    ? Boolean(left.providerAccountId && right.providerAccountId && left.providerAccountId === right.providerAccountId)
    : Boolean(left.verifiedHandle && right.verifiedHandle &&
        left.verifiedHandle.toLowerCase() === right.verifiedHandle.toLowerCase());
}

/** A series cannot join different providers, accounts or metric definitions. */
export function comparableAudienceReadings(left: AudienceReading, right: AudienceReading): boolean {
  return Boolean(
    isTrustedAudienceReading(left) && isTrustedAudienceReading(right) &&
    left.accountId === right.accountId && sameAudienceIdentity(left, right) &&
    left.method === right.method && left.provider === right.provider &&
    left.metricSemantics && left.metricSemantics === right.metricSemantics &&
    Boolean(left.approximate) === Boolean(right.approximate),
  );
}

/**
 * The URL fields to save when a profile's URL is edited. A different URL or handle records
 * `identityChangedAt`: readings of the previous URL are kept, but set aside (see
 * readingsForCurrentIdentity) so the old account's count, change and trend are never shown
 * under the new URL. The previous status is cleared for the same reason.
 */
export function profileUrlChange(
  account: Pick<AudienceAccount, "url" | "handle">,
  next: { url: string; handle: string },
  changedAt = new Date().toISOString(),
): Partial<AudienceAccount> {
  if (next.url === account.url && next.handle === account.handle) return {};
  return {
    url: next.url,
    handle: next.handle,
    identityChangedAt: changedAt,
    lastStatus: undefined,
    lastCheckedAt: undefined,
    lastSuccessAt: undefined,
    lastError: undefined,
    lastAction: undefined,
    lastEvidence: undefined,
  };
}

/**
 * Readings that belong to the profile's current URL. After a URL edit, a reading captured before
 * `identityChangedAt` counts again only once a trusted reading captured after it shows the same
 * provider identity (the new URL was the same account); until then it is set aside.
 */
export function readingsForCurrentIdentity<T extends AudienceReading>(
  readings: T[],
  account: { identityChangedAt?: unknown },
): T[] {
  const boundary = typeof account.identityChangedAt === "string" ? Date.parse(account.identityChangedAt) : NaN;
  if (!Number.isFinite(boundary)) return readings;
  const since = (reading: AudienceReading) => Date.parse(reading.capturedAt) >= boundary;
  const anchors = readings.filter(reading => since(reading) && isTrustedAudienceReading(reading));
  return readings.filter(reading => since(reading) || anchors.some(anchor => sameAudienceIdentity(reading, anchor)));
}

export function audienceMeasurementSummary(
  readings: AudienceReading[],
  account: Pick<AudienceAccount, "lastStatus" | "identityChangedAt">,
  now = Date.now(),
) {
  const ownReadings = readingsForCurrentIdentity(readings, account);
  // Trusted readings of a previous URL's account, kept in history but not shown for this URL.
  const setAside = readings.filter(isTrustedAudienceReading).length - ownReadings.filter(isTrustedAudienceReading).length;
  const valid = ownReadings
    .filter(reading => isTrustedAudienceReading(reading) && reading.method === "official-api" &&
      Number.isFinite(Date.parse(reading.capturedAt)) && Date.parse(reading.capturedAt) <= now + 5 * 60_000)
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  const latest = valid.at(-1);
  const series = latest ? valid.filter(reading => comparableAudienceReadings(reading, latest)) : [];
  // Growth compares with the latest comparable reading at least 20 hours older, so two
  // refreshes minutes apart (or on two devices) never collapse the change to +0.
  const previous = latest
    ? series.filter(reading => Date.parse(latest.capturedAt) - Date.parse(reading.capturedAt) >= MIN_GROWTH_WINDOW_MS).at(-1)
    : undefined;
  const windowDays = latest && previous
    ? (Date.parse(latest.capturedAt) - Date.parse(previous.capturedAt)) / 86_400_000
    : null;
  const current = Boolean(latest && account.lastStatus === "ok" && isRecentIso(latest.capturedAt, 1, now));
  const delta = latest && previous && latest.metricSemantics === "exact"
    ? (latest.followers as number) - (previous.followers as number)
    : null;
  const period = (days:number) => {
    if (!latest || latest.metricSemantics === "approximate") return null;
    const day = Date.parse(latest.capturedAt.slice(0,10)) - days * 86_400_000;
    const base = series.filter(r => Date.parse(r.capturedAt.slice(0,10)) === day).at(-1);
    if (!base) return null;
    const value = latest.followers! - base.followers!;
    const rounded = roundedAudienceDelta(latest,base);
    const percent = base.followers! > 0 && !rounded ? value / base.followers! * 100 : null;
    return { value, percent, rounded, date: base.capturedAt };
  };
  const week = period(7), month = period(30);
  const suddenDrop = current && previous && delta !== null && previous.followers! > 0 && windowDays! < 2 &&
    delta <= -Math.max(5, previous.followers! * .05);
  return { latest, series, previous, current, delta, windowDays, roundedDelta: roundedAudienceDelta(latest, previous), setAside, week, month, suddenDrop };
}

const MIN_GROWTH_WINDOW_MS = 20 * 3_600_000;

/**
 * YouTube rounds subscriber counts down to three significant figures from 1,000 upwards;
 * smaller counts are exact. The true count lies in [value, value + unit).
 */
export function roundingUnit(value: number): number {
  return value >= 1000 ? 10 ** (Math.floor(Math.log10(value)) - 2) : 0;
}

/** The change between two rounded counts, with the range the true change must lie in. */
function roundedAudienceDelta(latest?: AudienceReading, previous?: AudienceReading) {
  if (!latest || !previous || latest.metricSemantics !== "rounded") return null;
  const now = latest.followers as number, before = previous.followers as number;
  const value = now - before;
  const low = value - roundingUnit(before), high = value + roundingUnit(now);
  return { value, low, high, withinRounding: low < 0 && high > 0 };
}

/** Identity of one profile's measurement series; readings with the same key and UTC day are one reading. */
export function audienceReadingIdentity(reading: Pick<AudienceReading, "accountId" | "provider" | "providerAccountId" | "verifiedHandle" | "metricSemantics">) {
  return [reading.accountId, reading.provider || "", reading.providerAccountId || reading.verifiedHandle?.toLowerCase() || "", reading.metricSemantics || ""];
}

/** Legacy rows that share a profile identity and UTC day with a newer trusted reading. */
export function duplicateAudienceReadingIds(readings: AudienceReading[]): string[] {
  const newest = new Map<string, AudienceReading>();
  const duplicates: string[] = [];
  const ordered = readings
    .filter(reading => isTrustedAudienceReading(reading) && Number.isFinite(Date.parse(reading.capturedAt)))
    .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  for (const reading of ordered) {
    const key = JSON.stringify([...audienceReadingIdentity(reading), reading.capturedAt.slice(0, 10)]);
    if (newest.has(key)) duplicates.push(reading.id);
    else newest.set(key, reading);
  }
  return duplicates;
}

/** Tracked profiles whose latest readings resolved to the same provider account (for example @handle and /channel/UC… URLs). */
export function sameProviderAccounts(
  accounts: Pick<AudienceAccount, "id" | "platform">[],
  latestById: Map<string, AudienceReading | undefined>,
): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const account of accounts) {
    const latest = latestById.get(account.id);
    if (!latest?.providerAccountId) continue;
    const key = JSON.stringify([account.platform, latest.provider, latest.providerAccountId]);
    groups.set(key, [...(groups.get(key) || []), account.id]);
  }
  const out = new Map<string, string[]>();
  for (const ids of groups.values()) {
    if (ids.length > 1) ids.forEach(id => out.set(id, ids.filter(other => other !== id)));
  }
  return out;
}
