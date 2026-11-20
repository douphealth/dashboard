import { describe, expect, it } from "vitest";
import { overageUsd, projectToPeriodEnd } from "@/lib/cloudflareUsage";
import { periodFrom } from "@/lib/cloudflareUsage.server";

describe("Cloudflare usage", () => {
  it("uses the Workers Paid billing period when Cloudflare reports one", () => {
    const p = periodFrom([
      { rate_plan: { id: "free" } },
      { rate_plan: { id: "workers_paid" }, current_period_start: "2026-11-08T00:00:00Z", current_period_end: "2026-12-08T00:00:00Z" },
    ]);
    expect(p).toEqual({ plan: "paid", start: "2026-11-08T00:00:00Z", end: "2026-12-08T00:00:00Z", source: "billing" });
  });

  it("falls back to the calendar month when subscriptions cannot be read", () => {
    const p = periodFrom(null, new Date("2026-11-20T10:00:00Z"));
    expect(p).toMatchObject({ plan: "unknown", start: "2026-11-01T00:00:00.000Z", source: "calendar" });
  });

  it("charges nothing inside the included 10M requests and 30M CPU ms", () => {
    expect(overageUsd({ plan: "paid", requests: 2_240_000, cpuMs: 17_440_000 })).toBe(0);
  });

  it("charges $0.30 per extra million requests and $0.02 per extra million CPU ms", () => {
    expect(overageUsd({ plan: "paid", requests: 12_000_000, cpuMs: 40_000_000 })).toBe(0.8);
  });

  it("projects usage linearly to the end of the period", () => {
    const start = "2026-11-01T00:00:00Z", end = "2026-11-11T00:00:00Z";
    expect(projectToPeriodEnd(100, start, end, Date.parse("2026-11-06T00:00:00Z"))).toBe(200);
  });
});
