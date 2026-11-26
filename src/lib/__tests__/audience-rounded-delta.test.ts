import { describe, expect, it } from "vitest";
import type { AudienceReading } from "../db";
import { audienceMeasurementSummary, roundingUnit } from "../audienceMeasurements";

const now = Date.parse("2026-11-03T12:00:00Z");
const yt = (id: string, capturedAt: string, followers: number): AudienceReading => ({
  id,
  accountId: "channel",
  capturedAt,
  followers,
  status: "ok",
  method: "official-api",
  provider: "YouTube Data API",
  providerAccountId: "UC123",
  identityVerified: true,
  approximate: true,
  metricSemantics: "rounded",
});

describe("rounded YouTube growth (AU-6)", () => {
  it("uses YouTube's three-significant-figure rounding only from 1,000 subscribers", () => {
    expect(roundingUnit(999)).toBe(0);
    expect(roundingUnit(1000)).toBe(10);
    expect(roundingUnit(12_300)).toBe(100);
    expect(roundingUnit(15_800)).toBe(100);
    expect(roundingUnit(1_230_000)).toBe(10_000);
  });

  it("shows a change far larger than the rounding with its possible range", () => {
    const summary = audienceMeasurementSummary(
      [yt("prior", "2026-10-27T11:00:00Z", 12_300), yt("latest", "2026-11-03T11:00:00Z", 15_800)],
      { lastStatus: "ok" },
      now,
    );
    // Exact growth is still never claimed for a rounded count.
    expect(summary.delta).toBeNull();
    expect(summary.roundedDelta).toEqual({
      value: 3_500,
      low: 3_400,
      high: 3_600,
      withinRounding: false,
    });
  });

  it("says 'within rounding' when the possible range includes no change", () => {
    const summary = audienceMeasurementSummary(
      [yt("prior", "2026-10-27T11:00:00Z", 12_300), yt("latest", "2026-11-03T11:00:00Z", 12_300)],
      { lastStatus: "ok" },
      now,
    );
    expect(summary.roundedDelta?.withinRounding).toBe(true);
  });

  it("treats counts under 1,000 as exact inside the rounded series", () => {
    const summary = audienceMeasurementSummary(
      [yt("prior", "2026-10-27T11:00:00Z", 640), yt("latest", "2026-11-03T11:00:00Z", 655)],
      { lastStatus: "ok" },
      now,
    );
    expect(summary.roundedDelta).toEqual({ value: 15, low: 15, high: 15, withinRounding: false });
  });

  it("leaves exact series on the exact path", () => {
    const exact = (id: string, capturedAt: string, followers: number): AudienceReading => ({
      ...yt(id, capturedAt, followers),
      provider: "GitHub REST API",
      approximate: false,
      metricSemantics: "exact",
    });
    const summary = audienceMeasurementSummary(
      [exact("prior", "2026-10-27T11:00:00Z", 10), exact("latest", "2026-11-03T11:00:00Z", 12)],
      { lastStatus: "ok" },
      now,
    );
    expect(summary.delta).toBe(2);
    expect(summary.roundedDelta).toBeNull();
  });
});
