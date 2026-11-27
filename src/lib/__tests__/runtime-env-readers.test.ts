import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ current: new Request("https://site.example/_serverFn") }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate: (input: unknown) => unknown = (input) => input;
    const builder = {
      inputValidator(fn: (input: unknown) => unknown) { validate = fn; return builder; },
      handler(fn: (ctx: { data: unknown }) => unknown) { return async (opts: { data?: unknown } = {}) => fn({ data: validate(opts.data) }); },
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: vi.fn(() => request.current),
  setResponseHeader: vi.fn(),
}));

import { anthropicConfigFrom, isAnthropicAvailable } from "../anthropicServer";
import { gcalGatewayRequest, gcalGatewayStatus } from "../googleCalendarGateway.functions";
import { paidIntelligenceSettings } from "../paidIntelligence.server";

type Callable = (opts?: { data: unknown }) => Promise<unknown>;
const call = (fn: unknown, data?: unknown) => (fn as Callable)({ data });
const OWNER = "owner-passcode-123";

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_ACCESS_TEAM_DOMAIN", "");
  vi.stubEnv("CLOUDFLARE_ACCESS_AUD", "");
  vi.stubEnv("MC_OWNER_PASSCODE", OWNER);
  vi.stubEnv("LOVABLE_API_KEY", "gateway-key");
  vi.stubEnv("GOOGLE_CALENDAR_API_KEY", "calendar-key");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("optional direct AI fallback settings", () => {
  it("is configured only with both a key and a model, read per request", async () => {
    expect(anthropicConfigFrom({ ANTHROPIC_API_KEY: "k" })).toBeNull();
    expect(anthropicConfigFrom({ ANTHROPIC_SMALL_FAST_MODEL: "m" })).toBeNull();
    expect(anthropicConfigFrom({ ANTHROPIC_API_KEY: "k", ANTHROPIC_SMALL_FAST_MODEL: "m", ANTHROPIC_BASE_URL: "https://proxy.example/" }))
      .toEqual({ key: "k", model: "m", base: "https://proxy.example" });
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await isAnthropicAvailable()).toBe(false);
    // Set after the module loaded: still seen, because nothing is captured at import time.
    vi.stubEnv("ANTHROPIC_API_KEY", "late-key");
    vi.stubEnv("ANTHROPIC_SMALL_FAST_MODEL", "late-model");
    expect(await isAnthropicAvailable()).toBe(true);
  });
});

describe("paid intelligence switch", () => {
  it("unlocks DataForSEO only when the switch and both credentials are set", async () => {
    expect(await paidIntelligenceSettings({ DATAFORSEO_LOGIN: "l", DATAFORSEO_PASSWORD: "p" })).toEqual({ paid: false, dataForSeo: null });
    expect(await paidIntelligenceSettings({ MC_ALLOW_PAID_INTELLIGENCE: "true", DATAFORSEO_LOGIN: "l" })).toEqual({ paid: true, dataForSeo: null });
    expect(await paidIntelligenceSettings({ MC_ALLOW_PAID_INTELLIGENCE: "true", DATAFORSEO_LOGIN: "l", DATAFORSEO_PASSWORD: "p" }))
      .toEqual({ paid: true, dataForSeo: { login: "l", password: "p" } });
  });
});

describe("calendar connector (reaches the owner's private calendar)", () => {
  it("is available only to the owner", async () => {
    request.current = new Request("https://site.example/_serverFn");
    // The answer depends on who asked, so the browser keeps it for that page only (MERGE-4).
    expect(await call(gcalGatewayStatus)).toEqual({ available: false, reason: "owner-required" });
    request.current = new Request("https://site.example/_serverFn", { headers: { "x-mc-owner-passcode": OWNER } });
    expect(await call(gcalGatewayStatus)).toEqual({ available: true });
  });

  it("refuses to proxy a calendar request for anyone else", async () => {
    request.current = new Request("https://site.example/_serverFn");
    await expect(call(gcalGatewayRequest, { path: "/users/me/calendarList", method: "GET" })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    request.current = new Request("https://site.example/_serverFn", { headers: { "x-mc-owner-passcode": OWNER } });
    expect(await call(gcalGatewayRequest, { path: "/users/me/calendarList", method: "GET" })).toMatchObject({ status: 200 });
  });
});
