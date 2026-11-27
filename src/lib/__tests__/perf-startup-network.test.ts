// @vitest-environment jsdom
// PERF-8: network calls on every app open that the open does not need.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  gatewayStatus: vi.fn(async () => ({ available: false })),
  prepareGoogleSignIn: vi.fn(async () => undefined),
}));
vi.mock("@/lib/googleCalendarGateway.functions", () => ({
  gcalGatewayStatus: state.gatewayStatus,
  gcalGatewayRequest: vi.fn(),
}));
vi.mock("@/lib/googleDirectAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/googleDirectAuth")>()),
  prepareGoogleSignIn: state.prepareGoogleSignIn,
}));

const root = resolve(import.meta.dirname, "../../..");

beforeEach(() => {
  localStorage.clear();
  state.gatewayStatus.mockClear();
  state.prepareGoogleSignIn.mockClear();
  vi.resetModules();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("calendar connector status (PERF-8)", () => {
  it("asks the server once a day, not on every app open", async () => {
    const first = await import("@/lib/googleCalendar");
    expect(await first.refreshAppCalendarAccount()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(1);
    vi.resetModules();
    const reopened = await import("@/lib/googleCalendar");
    expect(await reopened.refreshAppCalendarAccount()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(1);
    // A day later the answer is checked again.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    vi.resetModules();
    const nextDay = await import("@/lib/googleCalendar");
    await nextDay.refreshAppCalendarAccount();
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
  });

  it("shares one server call between panels that ask at the same time", async () => {
    const calendar = await import("@/lib/googleCalendar");
    await Promise.all([calendar.refreshAppCalendarAccount(), calendar.refreshAppCalendarAccount()]);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(1);
  });

  it("re-checks when the owner presses Connect", async () => {
    const calendar = await import("@/lib/googleCalendar");
    await calendar.refreshAppCalendarAccount();
    await calendar.refreshAppCalendarAccount({ force: true });
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
  });
});

describe("Google sign-in script preload (PERF-8)", () => {
  it("is not loaded by cloud sync on a device that never connected Google", async () => {
    const sync = await import("@/lib/cloudSync");
    await sync.startCloudSync();
    expect(state.prepareGoogleSignIn).not.toHaveBeenCalled();
  });

  it("is still preloaded for a remembered account, so a tap can reconnect", async () => {
    localStorage.setItem("mc-cloud-user-email", "owner@example.com");
    const sync = await import("@/lib/cloudSync");
    await sync.startCloudSync();
    expect(state.prepareGoogleSignIn).toHaveBeenCalled();
  });
});

describe("voice engine check (PERF-8)", () => {
  it("runs when voice capture opens, not on every app open", async () => {
    vi.doMock("@/hooks/useTableData", () => ({ useAddItem: () => async () => undefined }));
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ transcriptionConfigured: false }), { status: 200 });
    }) as typeof fetch;
    try {
      const { default: VoiceCapture } = await import("@/components/VoiceCapture");
      const { VOICE_CAPTURE_OPEN_EVENT } = await import("@/lib/captureEvents");
      render(createElement(VoiceCapture));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(calls.filter((url) => url.includes("/api/voice/transcribe"))).toHaveLength(0);
      await act(async () => {
        window.dispatchEvent(new Event(VOICE_CAPTURE_OPEN_EVENT));
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(calls.filter((url) => url.includes("/api/voice/transcribe")).length).toBeGreaterThan(
        0,
      );
    } finally {
      globalThis.fetch = originalFetch;
      vi.doUnmock("@/hooks/useTableData");
    }
  });
});

describe("web fonts (PERF-8)", () => {
  it("are not a render-blocking third-party stylesheet", () => {
    const src = readFileSync(resolve(root, "src/routes/__root.tsx"), "utf8");
    const linksBlock = src.slice(src.indexOf("links: ["), src.indexOf("shellComponent"));
    expect(linksBlock).not.toMatch(
      /rel:\s*"stylesheet",\s*href:\s*"https:\/\/fonts\.googleapis\.com/,
    );
    expect(src).toMatch(/fonts\.googleapis\.com\/css2/);
  });
});
