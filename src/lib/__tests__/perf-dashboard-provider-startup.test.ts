// @vitest-environment jsdom
// BG-7: the provider must start Google Tasks/Calendar auto-sync (dead code since
// the mobile-startup fix removed its only caller), once, after the cloud start.
// PERF-2: the catalog bootstrap goes through the guard and is no longer part of
// the startup bundle.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  startGoogleAutoSync: vi.fn(() => () => undefined),
  runCatalogBootstrapIfNeeded: vi.fn(async () => "skipped"),
  startCloudSync: vi.fn(async () => ({ signedIn: false, restored: 0 })),
}));
vi.mock("@/lib/db", () => ({
  db: { settings: { get: async () => ({ id: "default" }), put: async () => undefined } },
  migrateFromLocalStorage: async () => undefined,
}));
vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: (select: (s: unknown) => unknown) =>
    select({ loadSettings: async () => undefined }),
}));
vi.mock("@/stores/dataStore", () => ({
  useDataStore: (select: (s: unknown) => unknown) =>
    select({ setIsLoading: () => undefined, setDashboardLayout: () => undefined }),
}));
vi.mock("@/lib/cloudSync", () => ({ startCloudSync: state.startCloudSync }));
vi.mock("@/lib/googleDirectAuth", () => ({ ensureGoogleClientId: async () => undefined }));
vi.mock("@/lib/privateVault", () => ({ publishVaultEnvelope: async () => undefined }));
vi.mock("@/lib/googleSync", () => ({ startGoogleAutoSync: state.startGoogleAutoSync }));
vi.mock("@/lib/bootstrapGuard", () => ({
  runCatalogBootstrapIfNeeded: state.runCatalogBootstrapIfNeeded,
}));
vi.mock("@/lib/portfolioBootstrap", () => ({
  ensurePortfolioBootstrap: vi.fn(async () => undefined),
}));
vi.mock("@/lib/workspaceBootstrap", () => ({
  ensureWorkspaceBootstrap: vi.fn(async () => undefined),
}));

import { DashboardProvider } from "@/contexts/DashboardContext";

afterEach(() => cleanup());

describe("DashboardProvider background start", () => {
  it("starts Google auto-sync once after the cloud start, and the guarded catalog bootstrap", async () => {
    const view = render(createElement(DashboardProvider, null, createElement("div")));
    await waitFor(() => expect(state.startGoogleAutoSync).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    expect(state.startCloudSync).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(state.runCatalogBootstrapIfNeeded).toHaveBeenCalledTimes(1), {
      timeout: 4000,
    });
    view.rerender(createElement(DashboardProvider, null, createElement("span")));
    await new Promise((r) => setTimeout(r, 200));
    expect(state.startGoogleAutoSync).toHaveBeenCalledTimes(1);
  });

  it("keeps the bootstrap modules out of the startup import graph", () => {
    const src = readFileSync(
      resolve(import.meta.dirname, "../../contexts/DashboardContext.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/from\s+["']@\/lib\/(portfolioBootstrap|workspaceBootstrap)["']/);
  });
});
