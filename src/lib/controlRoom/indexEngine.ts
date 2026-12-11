/**
 * Pure normalizers for Index Engine dashboard payloads (evidence_schema 2).
 * Never coerce missing to zero: Index Engine writes an unknown site-table cell as "",
 * a window it could not compute as null, and an absent key in older payloads.
 */
import type { Json, RankedAction, SiteEvidence, UrlRow, WindowMetric } from "./types";

const BLOCKERS = new Set([
  "FETCH_FAILED",
  "BROKEN",
  "SERVER_ERROR",
  "REDIRECTS",
  "NOINDEX",
  "ROBOTS_BLOCKED",
  "CANONICAL_ELSEWHERE",
  "NOT_HTML",
]);

type Obj = Record<string, unknown>;
export const obj = (x: unknown): Obj =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {};
export const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
/** A finite number or null. "" / null / undefined / NaN are missing, never 0. */
export const num = (x: unknown): number | null => {
  if (typeof x === "number" && Number.isFinite(x)) return x;
  if (typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x))) return Number(x);
  return null;
};
export const str = (x: unknown, max = 400): string | null =>
  typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null;
const bool = (x: unknown): boolean | null =>
  x === true || x === 1 || x === "1" ? true : x === false || x === 0 || x === "0" ? false : null;

function pct(now: number | null, prev: number | null): number | null {
  if (now === null || prev === null || prev === 0) return null;
  return ((now - prev) / prev) * 100;
}

function daysIn(range: unknown): number | null {
  const [a, b] = arr(range).map((d) =>
    typeof d === "string" ? Date.parse(d + "T00:00:00Z") : NaN,
  );
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000) + 1;
}

/** One traffic window block (summary.sites[].traffic.google|bing) for clicks or impressions. */
export function windowMetric(block: unknown, metric: "clicks" | "impr"): WindowMetric | null {
  const b = obj(block);
  if (!Object.keys(b).length) return null;
  const now = num(b[metric + "_now"]);
  const prev = num(b[metric + "_prev"]);
  const nowRange = arr(b.now).map(String);
  const prevRange = arr(b.prev).map(String);
  const dn = num(b.days_reported_now);
  const dp = num(b.days_reported_prev);
  const spanNow = daysIn(b.now);
  const spanPrev = daysIn(b.prev);
  const complete =
    dn !== null &&
    dp !== null &&
    spanNow !== null &&
    spanPrev !== null &&
    dn >= spanNow &&
    dp >= spanPrev &&
    b.enough_history !== false;
  const verdictBlock = obj(metric === "clicks" ? b.clicks : b.impressions);
  return {
    now,
    prev,
    pct: pct(now, prev),
    verdict: complete ? str(verdictBlock.verdict) : "incomplete_window",
    window:
      nowRange.length === 2 && prevRange.length === 2
        ? { now: [nowRange[0], nowRange[1]], prev: [prevRange[0], prevRange[1]] }
        : null,
    daysReportedNow: dn,
    daysReportedPrev: dp,
    complete,
  };
}

export function normalizeSite(raw: unknown): SiteEvidence | null {
  const s = obj(raw);
  const site = str(s.site, 120);
  if (!site) return null;
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj(s.counts))) {
    const n = num(v);
    if (n !== null) counts[k] = n;
  }
  const hasCounts = Object.keys(counts).length > 0;
  const urls = num(s.urls);
  const indexed = hasCounts ? (counts.INDEXED ?? 0) : null;
  const blocked = hasCounts
    ? Object.entries(counts).reduce((t, [k, v]) => t + (BLOCKERS.has(k) ? v : 0), 0)
    : null;
  const eligible = urls !== null && blocked !== null ? Math.max(0, urls - blocked) : null;
  const traffic = obj(s.traffic);
  return {
    site,
    disabled: s.disabled === true,
    urls,
    indexed,
    blocked,
    eligible,
    eligibleCoverage: eligible && indexed !== null ? indexed / eligible : null,
    counts,
    googleClicks: windowMetric(traffic.google, "clicks"),
    googleImpressions: windowMetric(traffic.google, "impr"),
    bingClicks: windowMetric(traffic.bing, "clicks"),
    wpLogin: typeof s.wp_login === "boolean" ? s.wp_login : null,
    setupGaps: arr(s.setup)
      .map((g) =>
        typeof g === "string" ? g : (str(obj(g).what) ?? str(obj(g).kind) ?? str(obj(g).message)),
      )
      .filter((g): g is string => Boolean(g))
      .slice(0, 12),
    gscProperty: str(s.gsc_property),
    tableAt: str(s.table_at, 40),
    opportunities: (s.opportunities ?? null) as Json,
    recovery: (s.recovery ?? null) as Json,
    revivalHeadline: str(s.revival_headline, 300),
    diagnosis: arr(s.diagnosis)
      .map((d) => (Array.isArray(d) ? str(d[1], 300) : str(d, 300)))
      .filter((d): d is string => Boolean(d))
      .slice(0, 6),
  };
}

export function normalizeRanked(raw: unknown): RankedAction | null {
  const x = obj(raw);
  const id = str(x.id, 200);
  const kind = str(x.kind, 80);
  if (!id || !kind) return null;
  return {
    id,
    site: str(x.site, 120),
    kind,
    src: str(x.src, 20),
    url: str(x.url, 2000),
    title: str(x.title, 300),
    query: str(x.query, 300),
    position: num(x.pos),
    gain: num(x.gain),
    clicksLo: num(x.clicks_lo),
    clicksHi: num(x.clicks_hi),
    effortMin: num(x.effort_min),
    risk: str(x.risk, 20),
    calibrated: x.calibrated === true,
    strict: x.strict === true,
    list: str(x.list, 20) ?? "clicks",
    rank: num(x.rank),
    moneyLo: num(x.money_lo),
    moneyHi: num(x.money_hi),
    currency: str(x.currency, 8),
  };
}

export function normalizeRankedBlock(raw: unknown) {
  const r = obj(raw);
  const money: Record<string, RankedAction[]> = {};
  for (const [cur, list] of Object.entries(obj(r.money))) {
    money[cur] = arr(list)
      .map(normalizeRanked)
      .filter((a): a is RankedAction => a !== null);
  }
  return {
    clicks: arr(r.clicks)
      .map(normalizeRanked)
      .filter((a): a is RankedAction => a !== null),
    money,
    noEstimate: num(r.no_estimate),
    method: (r.method ?? null) as Json,
  };
}

const URL_COLS = {
  url: "url",
  bucket: "bucket",
  reason: "reason",
  action: "action",
  http_status: "httpStatus",
  canonical_state: "canonicalState",
  canonical: "canonical",
  noindex: "noindex",
  in_sitemap: "inSitemap",
  google_verdict: "googleVerdict",
  google_coverage: "googleCoverage",
  inspected_at: "inspectedAt",
  last_crawl: "lastCrawl",
  gsc_clicks: "gscClicks",
  gsc_impr: "gscImpr",
  gsc_at: "gscAt",
  bing_clicks: "bingClicks",
  words: "words",
  title: "title",
  linked_at: "linkedAt",
  cause: "cause",
  confidence: "confidence",
  cause_action: "causeAction",
} as const;
const NUMERIC = new Set(["httpStatus", "gscClicks", "gscImpr", "bingClicks", "words"]);
const BOOLEAN = new Set(["noindex", "inSitemap"]);

/** Site table (cols + rows) -> typed rows. "" cells become null; unknown columns are ignored. */
export function normalizeSiteTable(
  raw: unknown,
  limit = 20_000,
): { rows: UrlRow[]; truncated: boolean } {
  const t = obj(raw);
  const cols = arr(t.cols).map(String);
  const index = new Map(cols.map((c, i) => [c, i] as const));
  const rows = arr(t.rows);
  const out: UrlRow[] = [];
  for (const r of rows.slice(0, limit)) {
    if (!Array.isArray(r)) continue;
    const row: Record<string, unknown> = {};
    for (const [col, key] of Object.entries(URL_COLS)) {
      const i = index.get(col);
      const v = i === undefined ? undefined : r[i];
      row[key] = NUMERIC.has(key)
        ? num(v)
        : BOOLEAN.has(key)
          ? bool(v)
          : str(v, key === "url" || key === "canonical" ? 2000 : 400);
    }
    // A GSC cell without its observation date is not a measurement.
    if (row.gscAt === null) {
      row.gscClicks = null;
      row.gscImpr = null;
    }
    if (typeof row.url === "string") out.push(row as unknown as UrlRow);
  }
  return { rows: out, truncated: rows.length > limit };
}

/** Open alerts by severity from /api/state, newest first. */
export function normalizeAlerts(state: unknown) {
  const alerts = arr(obj(state).alerts);
  const open = alerts
    .map(obj)
    // D1 alerts: acked INTEGER 0/1 and resolved_at (migrations 0003, 0006); /api/state also returns
    // recently closed rows, which are not open.
    .filter((a) => !str(a.resolved_at) && a.acked !== 1 && a.acked !== true)
    .map((a) => ({
      kind: str(a.kind, 80) ?? "alert",
      site: str(a.site, 120),
      title: str(a.message, 300) ?? str(a.kind, 80) ?? "Alert",
      severity: str(a.severity, 10) ?? "info",
      at: str(a.at, 40) ?? str(a.created_at, 40),
    }));
  return {
    high: open.filter((a) => a.severity === "high").length,
    warn: open.filter((a) => a.severity === "warn").length,
    items: open.filter((a) => a.severity === "high" || a.severity === "warn").slice(0, 50),
  };
}
