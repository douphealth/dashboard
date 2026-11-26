// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { SocialPerformance } from "@/lib/socialPerformance";

/** AUD-1 / E2E-4 / AUD-5: the rendered headline tiles never show a failure as 0. */
let respond: () => Promise<SocialPerformance>;
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => () => respond() }));
vi.mock("@/lib/growthData.functions", () => ({ getSocialPerformance: {} }));
vi.mock("@/lib/ownerPasscode", () => ({ readOwnerPasscode: () => "pass" }));
vi.mock("@/components/OwnerUnlock", () => ({ default: () => null }));
vi.mock("recharts", () => {
  const Stub = ({ children }: { children?: unknown }) => createElement("div", null, children as never);
  return { Area: Stub, AreaChart: Stub, CartesianGrid: Stub, ResponsiveContainer: Stub, Tooltip: Stub, XAxis: Stub, YAxis: Stub };
});

const { default: SocialPerformanceDashboard } = await import("./SocialPerformanceDashboard");

afterEach(cleanup);

const tile = (label: string) => {
  const heading = screen.getByText(label);
  return heading.parentElement!.textContent!.replace(label, "");
};
const base: SocialPerformance = {
  generatedAt: "2026-11-26T05:00:00Z",
  days: 28,
  brands: [],
  publerAccounts: [],
  publerInsights: [],
  topPosts: [],
  errors: [],
};

async function show(payload: () => Promise<SocialPerformance>) {
  respond = payload;
  render(createElement(SocialPerformanceDashboard));
  await waitFor(() => expect(screen.getByText("Posts queued")).toBeTruthy());
  await waitFor(() => expect(screen.queryByText(/Loading/)).toBeNull());
}

describe("social dashboard headline tiles", () => {
  it("shows every tile as unknown when the request fails", async () => {
    await show(() => Promise.reject(new Error("Service Unavailable")));
    expect(screen.getByText("Service Unavailable")).toBeTruthy();
    for (const label of ["Total followers", "Instagram reach", "Posts queued", "Accounts with empty queue"])
      expect(tile(label)).toMatch(/^—/);
  });

  it("shows the queue as unknown when Publer's workspaces could not be read", async () => {
    await show(async () => ({
      ...base,
      errors: ["Metricool is not connected", "Publer workspaces could not be read (HTTP 503)."],
      providers: { metricool: "not-connected", publer: "failed" },
    }));
    expect(tile("Posts queued")).toBe("—Publer unavailable");
    expect(tile("Accounts with empty queue")).toBe("—Publer unavailable");
    expect(tile("Total followers")).toMatch(/^—.*Metricool not connected$/);
  });

  it("marks a total with a failed channel as a lower bound and shows the banner", async () => {
    await show(async () => ({
      ...base,
      errors: ["Metricool partly unavailable (1) — GearUpToFit/youtube: Metricool 503"],
      providers: { metricool: "ok", publer: "ok" },
      brands: [
        {
          id: "1",
          label: "GearUpToFit",
          url: null,
          picture: null,
          channels: [
            { network: "instagram", handle: "g", followers: [{ date: "2026-11-01", value: 5000 }, { date: "2026-11-25", value: 5100 }], reach: [], error: null },
            { network: "youtube", handle: null, followers: [], reach: [], error: "Metricool 503" },
          ],
        },
      ],
    }));
    expect(screen.getByText(/Metricool partly unavailable/)).toBeTruthy();
    expect(tile("Total followers")).toBe("5.1K++1001 of 2 channels measured · 1 unavailable");
  });
});
