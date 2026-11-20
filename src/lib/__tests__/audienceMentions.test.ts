import { describe, expect, it } from "vitest";
import { pctChange, postMetrics, seriesTotal, sumPeriod } from "@/lib/socialPerformance";
import { isNewSince } from "@/lib/mentionsVisit";

describe("Publer audience numbers", () => {
  it("engagement = reactions + comments + shares + post clicks", () => {
    const m = postMetrics({ likes: { value: 4 }, comments: { value: 2 }, shares: { value: 1 }, post_clicks: { value: 3 }, reach: { value: 100 } });
    expect(m.engagement).toBe(10);
    expect(m.reach).toBe(100);
  });
  it("missing metrics stay unknown, not zero", () => {
    expect(postMetrics({}).engagement).toBeNull();
    expect(seriesTotal([])).toBeNull();
  });
  it("followers use the last reading; reach sums the period", () => {
    expect(seriesTotal([{ last_value: 10 }, { last_value: 12 }], true)).toBe(12);
    expect(seriesTotal([{ value: 5 }, { value: 7 }])).toBe(12);
  });
  it("change vs previous needs a previous value", () => {
    expect(pctChange({ current: 110, previous: 100 })).toBeCloseTo(10);
    expect(pctChange({ current: 110, previous: null })).toBeNull();
  });
  it("total previous is only comparable when every measured workspace reported one", () => {
    expect(sumPeriod([{ current: 10, previous: 5 }, { current: null, previous: null }])).toEqual({ current: 10, previous: 5 });
    expect(sumPeriod([{ current: 10, previous: 5 }, { current: 3, previous: null }]).previous).toBeNull();
  });
});

describe("mentions new since last visit", () => {
  it("only items found after the previous visit are new; first visit marks nothing", () => {
    const since = Date.parse("2026-11-20T10:00:00Z");
    expect(isNewSince("2026-11-20T11:00:00Z", since)).toBe(true);
    expect(isNewSince("2026-11-20T09:00:00Z", since)).toBe(false);
    expect(isNewSince("2026-11-20T11:00:00Z", null)).toBe(false);
  });
});
