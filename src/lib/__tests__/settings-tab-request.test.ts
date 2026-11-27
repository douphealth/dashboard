// @vitest-environment jsdom
// BR-3: "Open settings" on Today's morning-email warning lands on the Daily email tab, not Profile.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestSettingsTab } from "@/lib/settingsTabRequest";

beforeEach(() => {
  // Daily email asks the site whether automatic sending is available; nothing is sent here.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  // jsdom has no media queries; Settings reads the colour scheme.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const activeTab = (container: HTMLElement) =>
  container.querySelector('nav[aria-label="Settings sections"] [aria-current="page"] .mc-settings-tab-label')?.textContent;

describe("opening Settings on a given tab (BR-3)", () => {
  it("opens on Profile when nothing asked for a tab", async () => {
    const { default: SettingsPage } = await import("@/pages/SettingsPage");
    expect(activeTab(render(createElement(SettingsPage)).container)).toBe("Profile");
  });

  it("opens on the tab another page asked for, once", async () => {
    const { default: SettingsPage } = await import("@/pages/SettingsPage");
    requestSettingsTab("daily-email");
    const first = render(createElement(SettingsPage));
    expect(activeTab(first.container)).toBe("Daily email");
    first.unmount();
    // The next visit to Settings starts on Profile again.
    expect(activeTab(render(createElement(SettingsPage)).container)).toBe("Profile");
  });

  // R3-3: the warning's toast can be pressed while Settings is already open (no remount).
  it("switches an open Settings page to the tab asked for, and does not keep the request", async () => {
    const { default: SettingsPage } = await import("@/pages/SettingsPage");
    const open = render(createElement(SettingsPage));
    expect(activeTab(open.container)).toBe("Profile");
    act(() => requestSettingsTab("daily-email"));
    expect(activeTab(open.container)).toBe("Daily email");
    open.unmount();
    // The request was used here: the next, unrelated visit starts on Profile.
    expect(activeTab(render(createElement(SettingsPage)).container)).toBe("Profile");
  });

  it("ignores a tab Settings does not have", async () => {
    const { default: SettingsPage } = await import("@/pages/SettingsPage");
    requestSettingsTab("no-such-tab");
    expect(activeTab(render(createElement(SettingsPage)).container)).toBe("Profile");
  });

  it("is what Today's morning-email warning asks for", () => {
    const home = readFileSync(resolve(import.meta.dirname, "../../pages/DashboardHome.tsx"), "utf8");
    const toast = home.slice(home.indexOf('"The morning email needs attention"'), home.indexOf('"The morning email needs attention"') + 400);
    expect(toast).toMatch(/requestSettingsTab\("daily-email"\)[\s\S]*setActiveSection\("settings"\)/);
  });
});
