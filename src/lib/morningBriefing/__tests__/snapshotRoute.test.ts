// LOOP-4: the device copy action is owner-gated (Cloudflare Access or the owner passcode, no
// Google token), refuses cross-site calls and caps its body.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Route } from "@/routes/api/public/morning-briefing";

type Handler = (ctx: { request: Request }) => Promise<Response>;
const POST = (Route as unknown as { options: { server: { handlers: { POST: Handler } } } }).options.server.handlers.POST;
const URL_ = "https://mission-control.example/api/public/morning-briefing";
const call = (body: unknown, headers: Record<string, string> = {}) =>
  POST({ request: new Request(URL_, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }) });

describe("snapshot-local action (LOOP-4)", () => {
  const saved = process.env.MC_OWNER_PASSCODE;
  beforeEach(() => { process.env.MC_OWNER_PASSCODE = "owner-passcode-1"; });
  afterEach(() => { if (saved === undefined) delete process.env.MC_OWNER_PASSCODE; else process.env.MC_OWNER_PASSCODE = saved; });

  const upload = { action: "snapshot-local", timeZone: "Europe/Athens", records: { "tasks::a": { data: { id: "a", title: "x" }, deleted: false, updatedAt: "2026-11-16T10:00:00Z" } } };

  it("refuses without the owner passcode or Access, quietly (200, ok:false)", async () => {
    const res = await call(upload);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, code: "access-required" });
    const wrong = await call(upload, { "x-mc-owner-passcode": "not-the-passcode" });
    expect(await wrong.json()).toMatchObject({ ok: false, code: "access-required" });
  });

  it("passes the gate with the passcode and says honestly when this server keeps no copy", async () => {
    const res = await call(upload, { "x-mc-owner-passcode": "owner-passcode-1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, code: "not-configured" });
  });

  it("refuses cross-site calls and bodies over the size limit", async () => {
    const cross = await call(upload, { origin: "https://evil.example", "x-mc-owner-passcode": "owner-passcode-1" });
    expect(cross.status).toBe(403);
    const big = await call({ ...upload, records: { pad: "x".repeat(2_200_000) } }, { "x-mc-owner-passcode": "owner-passcode-1" });
    expect(big.status).toBe(413);
  });
});
