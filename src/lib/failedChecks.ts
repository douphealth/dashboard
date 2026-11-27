// ─── Failed checks ───────────────────────────────────────────────────────────
// Pure (also bundled into the morning-email Worker). A failed check means the
// finding was reopened, so the problem is back on Findings; the check itself
// stays on Home and in the email for two weeks, and only until a newer check
// of the same change exists.

export const FAILED_CHECK_DAYS = 14;

type CheckLike = {
  id?: unknown;
  title?: unknown;
  status?: unknown;
  validatedAt?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const day = (value: unknown) =>
  /^\d{4}-\d{2}-\d{2}/.test(text(value)) ? text(value).slice(0, 10) : "";

function daysBefore(isoDay: string, days: number): string {
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(Date.UTC(y!, (m || 1) - 1, d || 1) - days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Whether a failed check is still listed on `today` (YYYY-MM-DD). */
export function failedCheckListed(
  check: CheckLike,
  all: readonly CheckLike[],
  today: string,
): boolean {
  if (check.status !== "failed") return false;
  const failedOn = day(check.validatedAt) || day(check.updatedAt) || day(check.createdAt);
  if (failedOn && failedOn < daysBefore(today, FAILED_CHECK_DAYS)) return false;
  const title = text(check.title);
  const created = text(check.createdAt);
  return !all.some(
    (other) =>
      other !== check &&
      text(other.id) !== text(check.id) &&
      !!title &&
      text(other.title) === title &&
      text(other.createdAt) > created,
  );
}
