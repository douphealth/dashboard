import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPROVALS_LIMIT,
  collectHermesWorkspace,
  hermesConfig,
  resetHermesCache,
} from "../hermes.server";

const TOKEN = "hermes-read-token-0123456789abcdef";
const BASE = "https://hermes.example.com";
const ENV = { HERMES_API_URL: BASE + "/", HERMES_READ_TOKEN: TOKEN };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
type Call = { url: string; init?: RequestInit };
function fakeFetch(route: (url: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return route(url);
  }) as typeof fetch;
  return { fn, calls };
}

/** Shapes copied from Hermes api/main.py and services/*.py (fixture values). */
const SUMMARY = {
  generated_at: "2026-12-14T06:00:00+00:00",
  blockers: [
    { code: "KILL_SWITCH_ON", severity: "CRITICAL", detail: "All writes paused: drill" },
    { code: "INTEGRATION_DEGRADED", severity: "WARNING", detail: "wordpress (b.example): x" },
  ],
  top_missions: [
    {
      opportunity_id: "o-1",
      title: "Fix the sitemap",
      site_id: "a.example",
      state: "PRIORITIZED",
      priority: 9,
      target: "https://a.example/sitemap.xml",
    },
    {
      opportunity_id: "o-2",
      title: "Rewrite the title",
      site_id: "b.example",
      state: "AUTHORIZED",
      priority: 7,
    },
  ],
  approvals: [{ opportunity_id: "o-1", state: "PRIORITIZED" }],
  opportunities: [],
  model_spend: {
    usd: "0.500000",
    tokens: 2000,
    calls: 1,
    avoided: 0,
    refused: 0,
    failed: 0,
    unpriced_calls: 0,
    limit_usd: "5.0",
    limit_tokens: null,
  },
  integration_health: [
    { integration: "gsc", scope: "*", status: "FAILED", detail: "from summary" },
  ],
};
const HEALTH = {
  integrations: [
    {
      integration: "gsc",
      scope: "*",
      status: "FAILED",
      detail: "HTTP 403",
      checked_at: "2026-12-14T05:30:00",
    },
    { integration: "postgres", scope: "*", status: "VERIFIED", detail: "SELECT 1 answered" },
    { integration: "models", scope: "*", status: "UNVERIFIED", detail: "no model calls in 24 h" },
  ],
};
const STATUS = {
  running_analyses: [{ run_id: "r-1" }],
  model_calls_in_flight: [],
  writes_in_flight: [{ mutation_id: "m-1" }],
  kill_switch: true,
};
const PRIORITIZED = { opportunities: [{ state: "PRIORITIZED" }, { state: "PRIORITIZED" }] };

function hermes(overrides: Record<string, () => Response | Promise<Response>> = {}) {
  return fakeFetch((url) => {
    const path = url.slice(BASE.length);
    for (const [prefix, respond] of Object.entries(overrides))
      if (path.startsWith(prefix)) return respond();
    if (path === "/v1/console/summary") return json(SUMMARY);
    if (path === "/v1/integrations/health") return json(HEALTH);
    if (path.startsWith("/v1/opportunities")) return json(PRIORITIZED);
    if (path === "/v1/system/status") return json(STATUS);
    return json({ detail: "Not Found" }, 404);
  });
}

beforeEach(() => resetHermesCache());
afterEach(() => vi.unstubAllGlobals());

describe("Hermes configuration", () => {
  it("accepts only an https URL without credentials, query or fragment", () => {
    expect(hermesConfig(ENV)).toEqual({ base: BASE, token: TOKEN, error: null });
    expect(hermesConfig({ ...ENV, HERMES_API_URL: BASE + "/api/" }).base).toBe(BASE + "/api");
    for (const bad of [
      "http://hermes.example.com",
      "https://user:pw@hermes.example.com",
      "https://hermes.example.com/?x=1",
      "javascript:alert(1)",
    ])
      expect(hermesConfig({ ...ENV, HERMES_API_URL: bad }).error).toMatch(/https URL/);
    expect(hermesConfig({ ...ENV, HERMES_READ_TOKEN: "short" }).error).toMatch(/HERMES_READ_TOKEN/);
  });
});

describe("Hermes adapter", () => {
  it("is not configured without a URL or token and makes no request", async () => {
    for (const env of [{}, { HERMES_API_URL: BASE }, { HERMES_READ_TOKEN: TOKEN }]) {
      const f = hermes();
      const h = await collectHermesWorkspace(env, { fetcher: f.fn });
      expect(h.problem).toBe("not_configured");
      expect(h.adapter.state).toBe("not_connected");
      expect(h.adapter.remediation).toMatch(/runs:read and controls:read/);
      expect([h.blockers, h.topMissions, h.approvals, h.integrations, h.spend, h.running]).toEqual([
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(f.calls).toHaveLength(0);
    }
  });

  it("reads only the four GET routes with the bearer token and maps Hermes' fields as given", async () => {
    const f = hermes();
    const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
    expect(f.calls.map((c) => c.url.slice(BASE.length)).sort()).toEqual([
      "/v1/console/summary",
      "/v1/integrations/health",
      `/v1/opportunities?state=PRIORITIZED&limit=${APPROVALS_LIMIT}`,
      "/v1/system/status",
    ]);
    for (const c of f.calls) {
      expect(c.init?.method).toBe("GET");
      expect(c.init?.redirect).toBe("manual");
      expect(c.init?.cache).toBe("no-store");
      expect(c.init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(c.init?.headers).get("authorization")).toBe("Bearer " + TOKEN);
    }
    expect(h.adapter.state).toBe("live");
    expect(h.problem).toBeNull();
    expect(h.consoleUrl).toBe(BASE + "/console");
    expect(h.generatedAt).toBe("2026-12-14T06:00:00+00:00");
    expect(h.blockers?.map((b) => b.code)).toEqual(["KILL_SWITCH_ON", "INTEGRATION_DEGRADED"]);
    expect(h.topMissions?.map((m) => [m.title, m.siteId, m.state, m.priority])).toEqual([
      ["Fix the sitemap", "a.example", "PRIORITIZED", 9],
      ["Rewrite the title", "b.example", "AUTHORIZED", 7],
    ]);
    expect(h.approvals).toEqual({ count: 2, capped: false });
    // The dedicated health route wins; statuses are copied, never upgraded.
    expect(h.integrations?.map((i) => `${i.integration}:${i.status}`)).toEqual([
      "gsc:FAILED",
      "postgres:VERIFIED",
      "models:UNVERIFIED",
    ]);
    expect(h.spend).toEqual({
      usd: "0.500000",
      tokens: 2000,
      calls: 1,
      unpricedCalls: 0,
      limitUsd: "5.0",
      limitTokens: null,
    });
    expect(h.running).toEqual({ analyses: 1, modelCalls: 0, writes: 1, killSwitch: true });
    expect(JSON.stringify(h)).not.toContain(TOKEN);
  });

  it.each([
    [
      "a connection failure",
      () => Promise.reject(new TypeError("fetch failed")),
      "unreachable",
      /connection failed/,
    ],
    [
      "a timeout",
      () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
      "unreachable",
      /no answer within 8 s/,
    ],
    [
      "HTTP 503",
      () => json({ detail: "API tokens are not configured" }, 503),
      "unreachable",
      /HTTP 503/,
    ],
    ["a refused token", () => json({ detail: "Invalid token" }, 401), "refused", /HTTP 401/],
    [
      "a login page",
      () => new Response("<html>sign in</html>", { headers: { "content-type": "text/html" } }),
      "bad_response",
      /not JSON/,
    ],
    [
      "a redirect",
      () => new Response(null, { status: 302, headers: { location: "/login" } }),
      "bad_response",
      /redirected/,
    ],
  ] as const)(
    "reports %s as an explicit problem with no data",
    async (_, respond, problem, message) => {
      const f = hermes({ "/v1/console/summary": respond });
      const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
      expect(h.problem).toBe(problem);
      expect(h.adapter.state).toBe("error");
      expect(h.adapter.errors.join(" ")).toMatch(message);
      expect(h.adapter.remediation).toBeTruthy();
      expect([h.blockers, h.topMissions, h.approvals, h.integrations, h.spend, h.running]).toEqual([
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(h.consoleUrl).toBe(BASE + "/console");
      expect(JSON.stringify(h)).not.toContain(TOKEN);
    },
  );

  it("marks a failed secondary read partial and leaves only that section unavailable", async () => {
    const f = hermes({
      "/v1/system/status": () => json({ detail: "Internal error" }, 500),
      "/v1/integrations/health": () => Promise.reject(new TypeError("fetch failed")),
    });
    const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
    expect(h.adapter.state).toBe("partial");
    expect(h.adapter.errors.join(" · ")).toMatch(/System status: HTTP 500/);
    expect(h.running).toBeNull();
    // Falls back to the summary's copy of the same probe results.
    expect(h.integrations?.map((i) => i.detail)).toEqual(["from summary"]);
    expect(h.blockers).toHaveLength(2);
  });

  it("never turns a malformed section into zeros", async () => {
    const f = hermes({
      "/v1/console/summary": () => json({ ...SUMMARY, blockers: "n/a", model_spend: null }),
    });
    const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
    expect(h.adapter.state).toBe("partial");
    expect(h.blockers).toBeNull();
    expect(h.spend).toBeNull();
    expect(h.adapter.errors.join(" ")).toMatch(/Blockers: missing/);
  });

  it("does not count held-out opportunities as waiting for approval", async () => {
    const listing = {
      opportunities: [
        { state: "PRIORITIZED", holdout: false },
        { state: "PRIORITIZED", holdout: true },
        { state: "PRIORITIZED" },
      ],
    };
    const f = hermes({ "/v1/opportunities": () => json(listing) });
    const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
    expect(h.approvals).toEqual({ count: 2, capped: false });
  });

  it("says the listing was capped even when holdouts lower the count", async () => {
    const many = {
      opportunities: Array.from({ length: APPROVALS_LIMIT }, (_, i) => ({
        state: "PRIORITIZED",
        holdout: i === 0,
      })),
    };
    const f = hermes({ "/v1/opportunities": () => json(many) });
    const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
    expect(h.approvals).toEqual({ count: APPROVALS_LIMIT - 1, capped: true });
  });

  it("says when the approvals listing hit its limit", async () => {
    const many = {
      opportunities: Array.from({ length: APPROVALS_LIMIT }, () => ({ state: "PRIORITIZED" })),
    };
    const f = hermes({ "/v1/opportunities": () => json(many) });
    const h = await collectHermesWorkspace(ENV, { fetcher: f.fn });
    expect(h.approvals).toEqual({ count: APPROVALS_LIMIT, capped: true });
  });

  it("caches only a complete read, never an error", async () => {
    let up = false;
    const f = hermes({
      "/v1/console/summary": () => (up ? json(SUMMARY) : Promise.reject(new TypeError("down"))),
    });
    vi.stubGlobal("fetch", f.fn);
    expect((await collectHermesWorkspace(ENV)).problem).toBe("unreachable");
    up = true;
    const live = await collectHermesWorkspace(ENV);
    expect(live.adapter.state).toBe("live"); // the error was not served from a cache
    const before = f.calls.length;
    expect(await collectHermesWorkspace(ENV)).toBe(live);
    expect(f.calls).toHaveLength(before);
    await collectHermesWorkspace(ENV, { force: true });
    expect(f.calls.length).toBeGreaterThan(before);
  });
});
