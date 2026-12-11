import { describe, expect, it } from "vitest";
import {
  normalizeAlerts,
  normalizeRankedBlock,
  normalizeSite,
  normalizeSiteTable,
  windowMetric,
} from "../indexEngine";

const fullWindow = {
  end: "2026-12-08",
  now: ["2026-11-11", "2026-12-08"],
  prev: ["2026-10-14", "2026-11-10"],
  clicks_now: 1200,
  clicks_prev: 1000,
  impr_now: 50000,
  impr_prev: 40000,
  clicks: { verdict: "up", pct: 20, z: 3.1, confidence: "high" },
  impressions: { verdict: "up", pct: 25 },
  history_days: 400,
  days_reported_now: 28,
  days_reported_prev: 28,
  enough_history: true,
};

describe("windowMetric", () => {
  it("passes a complete 28-day comparison through with its verdict", () => {
    const m = windowMetric(fullWindow, "clicks")!;
    expect(m.complete).toBe(true);
    expect(m.verdict).toBe("up");
    expect(m.now).toBe(1200);
    expect(m.pct).toBeCloseTo(20);
    expect(m.window).toEqual({
      now: ["2026-11-11", "2026-12-08"],
      prev: ["2026-10-14", "2026-11-10"],
    });
  });

  it("refuses a verdict when Search Console reported fewer days than the window spans", () => {
    const m = windowMetric({ ...fullWindow, days_reported_now: 21 }, "clicks")!;
    expect(m.complete).toBe(false);
    expect(m.verdict).toBe("incomplete_window");
    // The raw sum stays visible but is never called a trend.
    expect(m.now).toBe(1200);
  });

  it("treats missing day counts as incomplete, not as complete", () => {
    const { days_reported_now: _a, days_reported_prev: _b, ...rest } = fullWindow;
    expect(windowMetric(rest, "impr")!.verdict).toBe("incomplete_window");
  });

  it("does not compute a % change against a zero or missing baseline", () => {
    expect(windowMetric({ ...fullWindow, clicks_prev: 0 }, "clicks")!.pct).toBeNull();
    expect(windowMetric({ ...fullWindow, clicks_prev: "" }, "clicks")!.prev).toBeNull();
  });

  it("returns null when the block is absent", () => {
    expect(windowMetric(undefined, "clicks")).toBeNull();
    expect(windowMetric({}, "clicks")).toBeNull();
  });
});

describe("normalizeSite", () => {
  it("computes coverage over eligible URLs (blockers removed)", () => {
    const s = normalizeSite({
      site: "gearuptofit.com",
      urls: 1000,
      counts: { INDEXED: 600, NOINDEX: 50, REDIRECTS: 150, CRAWLED_NOT_INDEXED: 200 },
      traffic: { google: fullWindow },
      wp_login: false,
    })!;
    expect(s.blocked).toBe(200);
    expect(s.eligible).toBe(800);
    expect(s.eligibleCoverage).toBeCloseTo(0.75);
    expect(s.wpLogin).toBe(false);
    expect(s.googleClicks?.complete).toBe(true);
    expect(s.bingClicks).toBeNull();
  });

  it("keeps counts unknown when the engine sent none, instead of zero", () => {
    const s = normalizeSite({ site: "frenchyfab.com", urls: 120 })!;
    expect(s.indexed).toBeNull();
    expect(s.blocked).toBeNull();
    expect(s.eligibleCoverage).toBeNull();
    expect(s.wpLogin).toBeNull();
  });

  it("drops rows without a site", () => {
    expect(normalizeSite({ urls: 3 })).toBeNull();
  });
});

describe("normalizeSiteTable", () => {
  const cols = [
    "url",
    "bucket",
    "http_status",
    "canonical_state",
    "noindex",
    "in_sitemap",
    "gsc_clicks",
    "gsc_impr",
    "gsc_at",
    "unknown_col",
  ];
  it("maps COLS to typed rows and turns empty cells into null, not zero", () => {
    const { rows, truncated } = normalizeSiteTable({
      cols,
      rows: [
        ["https://gearuptofit.com/a/", "INDEXED", 200, "self", 0, 1, 12, 340, "2026-12-08", "x"],
        [
          "https://gearuptofit.com/b/",
          "CRAWLED_NOT_INDEXED",
          "",
          "missing",
          "",
          "",
          "",
          "",
          "",
          "",
        ],
      ],
    });
    expect(truncated).toBe(false);
    expect(rows[0]).toMatchObject({
      httpStatus: 200,
      canonicalState: "self",
      noindex: false,
      inSitemap: true,
      gscClicks: 12,
      gscImpr: 340,
    });
    expect(rows[1]).toMatchObject({
      httpStatus: null,
      noindex: null,
      inSitemap: null,
      gscClicks: null,
      gscImpr: null,
    });
  });

  it("drops GSC numbers that carry no observation date", () => {
    const { rows } = normalizeSiteTable({
      cols,
      rows: [["https://x.com/", "INDEXED", 200, "self", 0, 1, 0, 0, "", ""]],
    });
    expect(rows[0].gscClicks).toBeNull();
    expect(rows[0].gscImpr).toBeNull();
  });

  it("reports truncation", () => {
    const rows = Array.from({ length: 5 }, (_, i) => [`https://x.com/${i}`]);
    expect(normalizeSiteTable({ cols: ["url"], rows }, 3)).toMatchObject({ truncated: true });
  });
});

describe("normalizeAlerts", () => {
  it("counts only open, unacknowledged alerts", () => {
    const a = normalizeAlerts({
      alerts: [
        {
          kind: "equity_drop",
          site: "gearuptofit.com",
          severity: "high",
          message: "Earning page lost",
          acked: 0,
          resolved_at: null,
          at: "2026-12-10",
        },
        {
          kind: "equity_drop",
          site: "gearuptofit.com",
          severity: "high",
          message: "Old",
          acked: 1,
        },
        {
          kind: "noindex",
          site: "gearuptofit.com",
          severity: "high",
          message: "Fixed",
          acked: 0,
          resolved_at: "2026-12-09",
        },
        { kind: "quota", severity: "warn", message: "Quota low", acked: 0 },
      ],
    });
    expect(a.high).toBe(1);
    expect(a.warn).toBe(1);
    expect(a.items[0].title).toBe("Earning page lost");
  });
});

describe("normalizeRankedBlock", () => {
  it("keeps clicks and money lists, dropping items without id or kind", () => {
    const r = normalizeRankedBlock({
      clicks: [
        {
          id: "1",
          kind: "low_ctr",
          site: "gearuptofit.com",
          clicks_lo: 10,
          clicks_hi: 40,
          pos: 4.2,
        },
        { kind: "x" },
      ],
      money: {
        EUR: [{ id: "2", kind: "close_to_top", money_lo: 5, money_hi: 9, currency: "EUR" }],
      },
      no_estimate: 7,
    });
    expect(r.clicks).toHaveLength(1);
    expect(r.clicks[0]).toMatchObject({ position: 4.2, clicksLo: 10, list: "clicks" });
    expect(r.money.EUR[0].moneyHi).toBe(9);
    expect(r.noEstimate).toBe(7);
  });
});
