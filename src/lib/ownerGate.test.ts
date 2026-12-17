import { beforeEach, describe, expect, it } from "vitest";
import { checkOwnerRequest, resetOwnerGateRateLimits, takeRateLimitSlot } from "@/lib/ownerGate.server";

const PASS = "correct-horse-battery";
const env = { MC_OWNER_PASSCODE: PASS };

function req(headers: Record<string, string> = {}) {
  return new Request("https://mc.example/api/voice/transcribe", { method: "POST", headers });
}

describe("owner gate for paid endpoints", () => {
  beforeEach(() => resetOwnerGateRateLimits());

  it("refuses a caller with no credential", async () => {
    const r = await checkOwnerRequest(req(), env, { scope: "t" });
    expect(r?.status).toBe(401);
  });

  it("refuses a wrong passcode", async () => {
    const r = await checkOwnerRequest(req({ "x-mc-owner-passcode": "nope-nope-nope" }), env, { scope: "t" });
    expect(r?.status).toBe(401);
  });

  it("fails closed when nothing is configured", async () => {
    const r = await checkOwnerRequest(req({ "x-mc-owner-passcode": PASS }), {}, { scope: "t" });
    expect(r?.status).toBe(503);
    expect(r?.failureKind).toBe("access_not_configured");
  });

  it("accepts the owner passcode", async () => {
    const r = await checkOwnerRequest(req({ "x-mc-owner-passcode": PASS }), env, { scope: "t" });
    expect(r).toBeNull();
  });

  it("rejects declared bodies over the size cap before reading them", async () => {
    const r = await checkOwnerRequest(
      req({ "x-mc-owner-passcode": PASS, "content-length": "30000000" }),
      env,
      { scope: "t", maxBytes: 25_000_000 },
    );
    expect(r?.status).toBe(413);
  });

  it("rate-limits after the window fills, then recovers", () => {
    expect(takeRateLimitSlot("k", 2, 1000, 0)).toBe(true);
    expect(takeRateLimitSlot("k", 2, 1000, 10)).toBe(true);
    expect(takeRateLimitSlot("k", 2, 1000, 20)).toBe(false);
    expect(takeRateLimitSlot("k", 2, 1000, 1500)).toBe(true);
  });

  it("does not spend a rate slot on unauthorized callers", async () => {
    for (let i = 0; i < 5; i++) await checkOwnerRequest(req(), env, { scope: "u", limit: 1 });
    const r = await checkOwnerRequest(req({ "x-mc-owner-passcode": PASS }), env, { scope: "u", limit: 1 });
    expect(r).toBeNull();
  });
});
