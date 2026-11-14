import { describe, expect, it, vi } from "vitest";

// Simulate a Cloudflare Pages runtime where settings arrive only as native bindings.
vi.mock("cloudflare:workers", () => ({
  env: {
    MC_ADMIN_EMAILS: "owner@example.com",
    GITHUB_DELETE_TOKENS_JSON: '{"douphealth":"test-delete-key-0000000000"}',
    CLOUDFLARE_DELETE_TOKENS_JSON: '{"0123456789abcdef0123456789abcdef":"test-cf-key-000000000"}',
    UNRELATED_SECRET: "must-not-be-read",
  },
}));

describe("Cloudflare runtime settings for permanent deletes", () => {
  it("reads the admin allowlist from the Cloudflare binding", async () => {
    const { readCloudflareRuntimeEnv } = await import("@/lib/cloudflareRuntimeEnv.server");
    expect((await readCloudflareRuntimeEnv())["MC_ADMIN_EMAILS"]).toBe("owner@example.com");
  });
  it("reads both delete-key settings from the Cloudflare binding", async () => {
    const { readCloudflareRuntimeEnv } = await import("@/lib/cloudflareRuntimeEnv.server");
    const env = await readCloudflareRuntimeEnv();
    expect(env["GITHUB_DELETE_TOKENS_JSON"]).toContain("douphealth");
    expect(env["CLOUDFLARE_DELETE_TOKENS_JSON"]).toContain("0123456789abcdef0123456789abcdef");
  });
  it("turns deletes on once the binding allowlist is read", async () => {
    const { readCloudflareRuntimeEnv } = await import("@/lib/cloudflareRuntimeEnv.server");
    const { adminSetup } = await import("@/lib/providerDeleteGate.server");
    const setup = adminSetup(await readCloudflareRuntimeEnv());
    expect(setup.ok).toBe(true);
  });
  it("never reads unrelated bindings", async () => {
    const { readCloudflareRuntimeEnv } = await import("@/lib/cloudflareRuntimeEnv.server");
    expect((await readCloudflareRuntimeEnv())["UNRELATED_SECRET"]).toBeUndefined();
  });
});
