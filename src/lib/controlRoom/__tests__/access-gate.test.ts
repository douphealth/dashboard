import { beforeEach, describe, expect, it, vi } from "vitest";

// Run each createServerFn handler directly (same harness as infra-intelligence-access-gate.test.ts).
vi.mock("@tanstack/react-start", () => {
  const createServerFn = () => {
    let validate: (input: unknown) => unknown = (input) => input;
    const builder = {
      inputValidator(fn: (input: unknown) => unknown) {
        validate = fn;
        return builder;
      },
      handler(fn: (ctx: { data: unknown }) => unknown) {
        return async (opts: { data?: unknown } = {}) => fn({ data: validate(opts.data) });
      },
    };
    return builder;
  };
  return { createServerFn };
});
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: vi.fn(() => new Request("https://preview.example.pages.dev/_serverFn")),
  setResponseHeader: vi.fn(),
}));
// No Access team domain, no audience and no owner passcode: every function must fail closed.
vi.mock("@/lib/cloudflareRuntimeEnv.server", () => ({
  readCloudflareRuntimeEnv: vi.fn(async () => ({ INDEX_ENGINE_READ_TOKEN: "t".repeat(32) })),
}));
const collectors = vi.hoisted(() => ({
  launchpad: vi.fn(),
  health: vi.fn(),
  evidence: vi.fn(),
  site: vi.fn(),
  coordination: vi.fn(),
  hermes: vi.fn(),
}));
vi.mock("@/lib/controlRoom/github.server", () => ({
  collectLaunchpadStatus: collectors.launchpad,
}));
vi.mock("@/lib/controlRoom/health.server", () => ({ collectDeploymentHealth: collectors.health }));
vi.mock("@/lib/controlRoom/indexEngine.server", () => ({
  collectIndexEngineEvidence: collectors.evidence,
  collectIndexEngineSite: collectors.site,
}));
vi.mock("@/lib/controlRoom/coordination.server", () => ({
  collectCoordination: collectors.coordination,
}));
vi.mock("@/lib/controlRoom/hermes.server", () => ({
  collectHermesWorkspace: collectors.hermes,
}));

import * as fns from "@/lib/controlRoom.functions";
import { readCloudflareRuntimeEnv } from "@/lib/cloudflareRuntimeEnv.server";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { CloudflareAccessError } from "@/lib/cloudflareAccess.server";

type Callable = (opts: { data: unknown }) => Promise<unknown>;
const call = (fn: unknown, data: unknown) => (fn as Callable)({ data });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CLOUDFLARE_ACCESS_TEAM_DOMAIN", "");
  vi.stubEnv("CLOUDFLARE_ACCESS_AUD", "");
  vi.stubEnv("MC_OWNER_PASSCODE", "");
});

describe("Growth Control Room server functions fail closed", () => {
  const cases: [string, unknown][] = [
    ["getLaunchpadStatus", {}],
    ["getDeploymentHealth", {}],
    ["getIndexEngineEvidence", {}],
    ["getIndexEngineSite", { site: "gearuptofit.com" }],
    ["getCoordinationState", {}],
    ["getHermesWorkspace", {}],
  ];

  it("exports exactly the read-only functions under test", () => {
    expect(Object.keys(fns).sort()).toEqual(cases.map(([n]) => n).sort());
  });

  for (const [name, data] of cases) {
    it(`${name} refuses an unauthenticated request before touching any collector`, async () => {
      await expect(call((fns as Record<string, unknown>)[name], data)).rejects.toBeInstanceOf(
        CloudflareAccessError,
      );
      for (const c of Object.values(collectors)) expect(c).not.toHaveBeenCalled();
    });
  }

  it("validates the site before the gate (no path tricks reach Index Engine)", async () => {
    await expect(call(fns.getIndexEngineSite, { site: "../api/engine/state" })).rejects.toThrow();
    expect(collectors.site).not.toHaveBeenCalled();
  });

  it("positive control: the owner passcode opens the gate and the response is marked private", async () => {
    const passcode = "owner-passcode-for-tests";
    vi.mocked(readCloudflareRuntimeEnv).mockResolvedValueOnce({
      MC_OWNER_PASSCODE: passcode,
    } as never);
    vi.mocked(getRequest).mockReturnValueOnce(
      new Request("https://mc.example/_serverFn", {
        headers: { "x-mc-owner-passcode": passcode },
      }) as never,
    );
    collectors.coordination.mockResolvedValueOnce({ ok: true });
    await expect(call(fns.getCoordinationState, {})).resolves.toEqual({ ok: true });
    expect(collectors.coordination).toHaveBeenCalledOnce();
    expect(setResponseHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  });
});
