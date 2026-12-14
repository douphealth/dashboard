// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { AdapterStatus, HermesWorkspace as HermesData } from "@/lib/controlRoom/types";
import { HermesWorkspace } from "./HermesWorkspace";

afterEach(cleanup);

const CONSOLE = "https://hermes.example.com/console";
const adapter = (state: AdapterStatus["state"], errors: string[] = []): AdapterStatus => ({
  id: "hermes",
  label: "Hermes control plane (read-only)",
  state,
  fetchedAt: "2026-12-14T06:00:05.000Z",
  errors,
  remediation: state === "live" ? null : "Fix the Hermes settings.",
  settings: ["HERMES_API_URL", "HERMES_READ_TOKEN"],
});
const empty = (state: AdapterStatus["state"], problem: HermesData["problem"]): HermesData => ({
  adapter: adapter(state, ["Summary: connection failed"]),
  problem,
  consoleUrl: problem === "not_configured" ? null : CONSOLE,
  generatedAt: null,
  blockers: null,
  topMissions: null,
  approvals: null,
  integrations: null,
  spend: null,
  running: null,
});
const LIVE: HermesData = {
  adapter: adapter("live"),
  problem: null,
  consoleUrl: CONSOLE,
  generatedAt: "2026-12-14T06:00:00+00:00",
  blockers: [
    { code: "KILL_SWITCH_ON", severity: "CRITICAL", detail: "All writes paused: drill" },
    { code: "INTEGRATION_DEGRADED", severity: "WARNING", detail: "wordpress (b.example)" },
  ],
  topMissions: [
    {
      opportunityId: "o-1",
      title: "Fix the sitemap",
      siteId: "a.example",
      state: "PRIORITIZED",
      priority: 9,
      target: null,
    },
    {
      opportunityId: "o-2",
      title: "Rewrite the title",
      siteId: "b.example",
      state: "AUTHORIZED",
      priority: 7,
      target: null,
    },
  ],
  approvals: { count: 2, capped: false },
  integrations: [
    {
      integration: "postgres",
      scope: "*",
      status: "VERIFIED",
      detail: "SELECT 1 answered",
      checkedAt: null,
      lastVerifiedAt: null,
    },
    {
      integration: "models",
      scope: "*",
      status: "UNVERIFIED",
      detail: "no model calls in 24 h",
      checkedAt: null,
      lastVerifiedAt: null,
    },
    {
      integration: "wordpress",
      scope: "b.example",
      status: "DEGRADED",
      detail: null,
      checkedAt: null,
      lastVerifiedAt: null,
    },
  ],
  spend: {
    usd: "0.500000",
    tokens: 2000,
    calls: 1,
    unpricedCalls: 0,
    limitUsd: "5.0",
    limitTokens: null,
  },
  running: { analyses: 1, modelCalls: 0, writes: 1, killSwitch: true },
};

function show(hermes: HermesData | null, extra: { error?: string | null; loading?: boolean } = {}) {
  return render(
    createElement(HermesWorkspace, {
      hermes,
      savedAt: null,
      error: extra.error ?? null,
      loading: extra.loading ?? false,
    }),
  );
}
const card = (title: string) => screen.getByRole("region", { name: title });

describe("Hermes workspace states", () => {
  it("says Hermes is not configured and shows no numbers", () => {
    const { container } = show(empty("not_connected", "not_configured"));
    expect(screen.getByText("Hermes not configured")).toBeTruthy();
    expect(screen.getByText(/Fix the Hermes settings/)).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
    expect(container.textContent).not.toMatch(/\d/);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says Hermes is unreachable, keeps the console link, and shows no numbers", () => {
    show(empty("error", "unreachable"));
    expect(screen.getByText("Hermes unreachable")).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.getByRole("link").getAttribute("href")).toBe(CONSOLE);
  });

  it("treats a failed server call with nothing loaded as unreachable", () => {
    show(null, { error: "Failed to fetch" });
    expect(screen.getByText("Hermes unreachable")).toBeTruthy();
    expect(screen.getByText("Failed to fetch")).toBeTruthy();
  });

  it("shows a loading line, not placeholder values, before the first read", () => {
    const { container } = show(null, { loading: true });
    expect(container.textContent).toBe("Reading Hermes…");
  });

  it("shows blockers, approvals with the console deep link, missions, spend and health as reported", () => {
    show(LIVE);
    const blockers = card("Blockers");
    expect(within(blockers).getByText("2 blockers")).toBeTruthy();
    expect(within(blockers).getByText("KILL_SWITCH_ON")).toBeTruthy();

    const approvals = card("Approvals waiting");
    expect(within(approvals).getByText("2")).toBeTruthy();
    const link = within(approvals).getByRole("link");
    expect(link.getAttribute("href")).toBe(CONSOLE);
    expect(link.getAttribute("rel")).toContain("noopener");

    const missions = card("Top missions");
    expect(within(missions).getAllByRole("listitem")).toHaveLength(2);
    expect(within(missions).getByText("1. Fix the sitemap")).toBeTruthy();

    const spend = card("Model spend today (UTC)");
    expect(spend.textContent).toContain("0.50 USD");
    expect(spend.textContent).toContain("of 5.00 USD daily limit");
    expect(spend.textContent).toContain("(no daily token limit set)");

    const health = card("Integration health");
    // VERIFIED appears only for the integration Hermes verified.
    expect(within(health).getAllByText("VERIFIED")).toHaveLength(1);
    expect(within(health).getByText("UNVERIFIED")).toBeTruthy();
    expect(within(health).getByText("DEGRADED")).toBeTruthy();

    expect(card("Running now").textContent).toContain("Kill switch on");
  });

  it("says when the last refresh failed while an earlier read is shown", () => {
    show(LIVE, { error: "Failed to fetch" });
    expect(screen.getByText(/The last refresh failed \(Failed to fetch\)/)).toBeTruthy();
  });

  it("marks a section Hermes did not answer as unavailable instead of zero", () => {
    show({
      ...LIVE,
      adapter: adapter("partial", ["System status: HTTP 500", "Approvals: HTTP 503"]),
      approvals: null,
      running: null,
      spend: null,
    });
    expect(screen.getByText(/Partly read: System status: HTTP 500/)).toBeTruthy();
    for (const title of ["Approvals waiting", "Running now", "Model spend today (UTC)"]) {
      expect(within(card(title)).getByText(/Unavailable: Hermes did not answer/)).toBeTruthy();
      expect(card(title).textContent).not.toMatch(/\d/);
    }
  });

  it("says when no integration probe has run, rather than showing an empty healthy list", () => {
    show({ ...LIVE, integrations: [] });
    expect(
      within(card("Integration health")).getByText(/has not run an integration probe/),
    ).toBeTruthy();
    expect(screen.queryByText("VERIFIED")).toBeNull();
  });
});
