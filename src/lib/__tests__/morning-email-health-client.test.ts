import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

// BR-2: the hourly check is used up only by a real answer, so a device that could not ask yet
// (no passcode, no Access) shows the problem as soon as the owner passcode is saved.
describe("morning email health on a device that is unlocked later", () => {
  const NEVER = { ok: true, active: true, senderHealthy: false, heartbeat: null, todayOutcome: "pending", lastSentAt: null, lastAttemptAt: null, problem: "The email sender has never checked in." };
  let client: typeof import("@/lib/morningBriefingClient");
  let passcode: typeof import("@/lib/ownerPasscode");
  beforeEach(async () => {
    localStorage.clear();
    vi.stubGlobal("window", { localStorage });
    vi.resetModules();
    client = await import("@/lib/morningBriefingClient");
    passcode = await import("@/lib/ownerPasscode");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  /** The live route: the health answer only with the right passcode, otherwise a 200 refusal. */
  function gatedRoute(owner = "owner-pass") {
    const sent: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const given = (init.headers as Record<string, string>)["x-mc-owner-passcode"] ?? null;
      sent.push(given);
      return new Response(JSON.stringify(given === owner ? NEVER : { ok: false, code: "access-required", error: "Cloudflare Access authentication is required." }));
    });
    return sent;
  }

  it("asks again as soon as the passcode is saved, instead of waiting out the hour", async () => {
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    const sent = gatedRoute();
    expect(await client.morningEmailProblem(t0)).toBeNull();
    expect(sent).toEqual([null]);
    // Still locked: the refusal is remembered, so Today does not ask on every visit.
    expect(await client.morningEmailProblem(t0 + 60_000)).toBeNull();
    expect(sent).toEqual([null]);
    passcode.saveOwnerPasscode("owner-pass");
    expect(await client.morningEmailProblem(t0 + 5 * 60_000)).toMatch(/never checked in/);
    expect(sent).toEqual([null, "owner-pass"]);
    // A real answer starts the hour.
    expect(await client.morningEmailProblem(t0 + 10 * 60_000)).toBeNull();
    expect(sent).toHaveLength(2);
  });

  it("asks again after a wrong passcode is replaced with the right one", async () => {
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    const sent = gatedRoute();
    passcode.saveOwnerPasscode("old-pass");
    expect(await client.morningEmailProblem(t0)).toBeNull();
    expect(await client.morningEmailProblem(t0 + 60_000)).toBeNull();
    expect(sent).toEqual(["old-pass"]);
    passcode.saveOwnerPasscode("owner-pass");
    expect(await client.morningEmailProblem(t0 + 2 * 60_000)).toMatch(/never checked in/);
  });

  it("does not use up the hour when the check could not reach the site", async () => {
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    expect(await client.morningEmailProblem(t0)).toBeNull();
    // Behind Cloudflare Access there is no passcode, and the answer comes once the site is reachable.
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(NEVER)));
    expect(await client.morningEmailProblem(t0 + 60_000)).toMatch(/never checked in/);
  });
});

describe("morning email health when Today mounts twice at once", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  it("asks once and reports the problem once", async () => {
    localStorage.clear();
    vi.stubGlobal("window", { localStorage });
    vi.resetModules();
    const client = await import("@/lib/morningBriefingClient");
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response(JSON.stringify({ ok: true, active: true, senderHealthy: false, heartbeat: null, todayOutcome: "pending", lastSentAt: null, lastAttemptAt: null, problem: "The email sender has never checked in." }));
    });
    const t0 = Date.parse("2026-11-27T08:00:00Z");
    const answers = await Promise.all([client.morningEmailProblem(t0), client.morningEmailProblem(t0)]);
    expect(answers.filter(Boolean)).toHaveLength(1);
    expect(calls).toBe(1);
  });
});
