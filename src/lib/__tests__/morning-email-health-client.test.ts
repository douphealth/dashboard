import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSenderHealth, morningEmailProblem } from "@/lib/morningBriefingClient";

// OPS-1: Today asks the owner-gated health action (Access or passcode), never with a Google token.
describe("morning email health on Today", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function stubFetch(body: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    });
    return calls;
  }

  it("sends the owner passcode and no Google token", async () => {
    vi.stubGlobal("window", { localStorage });
    localStorage.setItem("mc-owner-passcode", "owner-passcode-1");
    const calls = stubFetch({ ok: true, active: true, senderHealthy: true, heartbeat: null, todayOutcome: "pending", lastSentAt: null, lastAttemptAt: null, problem: null });
    await fetchSenderHealth();
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(calls[0]!.url).toBe("/api/public/morning-briefing");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ action: "health" });
    expect(headers["x-mc-owner-passcode"]).toBe("owner-passcode-1");
    expect(headers.Authorization).toBeUndefined();
  });

  it("returns the problem once an hour, and nothing when the email is off or the gate refuses", async () => {
    vi.stubGlobal("window", { localStorage });
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    stubFetch({ ok: true, active: true, senderHealthy: false, heartbeat: null, todayOutcome: "pending", lastSentAt: null, lastAttemptAt: null, problem: "The email sender has never checked in." });
    expect(await morningEmailProblem(t0)).toMatch(/never checked in/);
    expect(await morningEmailProblem(t0 + 10 * 60_000)).toBeNull();
    localStorage.clear();
    stubFetch({ ok: true, active: false, senderHealthy: false, heartbeat: null, todayOutcome: "off", lastSentAt: null, lastAttemptAt: null, problem: null });
    expect(await morningEmailProblem(t0 + 2 * 3_600_000)).toBeNull();
    localStorage.clear();
    stubFetch({ ok: false, error: "Cloudflare Access authentication is required." }, 401);
    expect(await morningEmailProblem(t0 + 4 * 3_600_000)).toBeNull();
    localStorage.clear();
    // The route answers a refusal with 200 and ok:false, so a locked device logs no error.
    stubFetch({ ok: false, code: "access-not-configured", error: "Cloudflare Access is not configured for this deployment." });
    expect(await morningEmailProblem(t0 + 6 * 3_600_000)).toBeNull();
  });
});
