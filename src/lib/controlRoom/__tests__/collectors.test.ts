import { beforeEach, describe, expect, it } from "vitest";
import {
  collectIndexEngineEvidence,
  collectIndexEngineSite,
  resetIndexEngineCache,
} from "../indexEngine.server";
import { collectLaunchpadStatus, resetLaunchpadCache } from "../github.server";
import { checkUrl, collectDeploymentHealth } from "../health.server";
import { collectCoordination } from "../coordination.server";
import type { RegistryRepo } from "../types";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
type Call = { url: string; init?: RequestInit };
function fakeFetch(route: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return route(url, init);
  }) as typeof fetch;
  return { fn, calls };
}
const TOKEN = "t".repeat(32);

beforeEach(() => {
  resetIndexEngineCache();
  resetLaunchpadCache();
});

describe("Index Engine adapter", () => {
  it("is not_connected without a read token and makes no request", async () => {
    const f = fakeFetch(() => json({}));
    const e = await collectIndexEngineEvidence({}, { fetcher: f.fn });
    expect(e.adapter.state).toBe("not_connected");
    expect(e.adapter.remediation).toMatch(/READ_TOKEN/);
    expect(f.calls).toHaveLength(0);
  });

  it("rejects a non-https INDEX_ENGINE_URL", async () => {
    const f = fakeFetch(() => json({}));
    const e = await collectIndexEngineEvidence(
      { INDEX_ENGINE_URL: "http://evil.example", INDEX_ENGINE_READ_TOKEN: TOKEN },
      { fetcher: f.fn },
    );
    expect(e.adapter.state).toBe("not_connected");
    expect(f.calls).toHaveLength(0);
  });

  it("reads only the GET owner routes, never the heartbeat or status writers", async () => {
    const f = fakeFetch((url) => {
      if (url.endsWith("/api/data/summary"))
        return json({
          generated_at: "2026-12-11T06:00:00Z",
          sites: [{ site: "gearuptofit.com", urls: 10, counts: { INDEXED: 5 } }],
          ranked: { clicks: [] },
        });
      if (url.endsWith("/api/state")) return json({ alerts: [] });
      if (url.includes("/api/activity")) return json({ items: [] });
      return json({ lease: null });
    });
    const e = await collectIndexEngineEvidence(
      { INDEX_ENGINE_READ_TOKEN: TOKEN },
      { fetcher: f.fn },
    );
    expect(e.adapter.state).toBe("live");
    expect(e.sites[0].indexed).toBe(5);
    for (const c of f.calls) {
      expect(c.init?.method).toBe("GET");
      expect(c.init?.redirect).toBe("manual");
      expect(new Headers(c.init?.headers).get("authorization")).toBe("Bearer " + TOKEN);
      expect(c.url).not.toMatch(/\/api\/engine\/state|\/api\/status/);
    }
  });

  it("reports a refused token as an error with the exact fix", async () => {
    const f = fakeFetch(() => json({ error: "unauthorized" }, 401));
    const e = await collectIndexEngineEvidence(
      { INDEX_ENGINE_READ_TOKEN: TOKEN },
      { fetcher: f.fn },
    );
    expect(e.adapter.state).toBe("error");
    expect(e.adapter.remediation).toMatch(
      /INDEX_ENGINE_READ_TOKEN equal the Worker secret READ_TOKEN/,
    );
    expect(e.sites).toEqual([]);
  });

  it("treats a login redirect (HTML) as an error, not as data", async () => {
    const f = fakeFetch(
      () =>
        new Response("<html>login</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const t = await collectIndexEngineSite({ INDEX_ENGINE_READ_TOKEN: TOKEN }, "gearuptofit.com", {
      fetcher: f.fn,
    });
    expect(t.adapter.state).toBe("error");
    expect(t.rows).toEqual([]);
  });

  it("marks partial when a secondary route fails", async () => {
    const f = fakeFetch((url) =>
      url.endsWith("/api/data/summary")
        ? json({ generated_at: "2026-12-11T06:00:00Z", sites: [] })
        : json({}, 500),
    );
    const e = await collectIndexEngineEvidence(
      { INDEX_ENGINE_READ_TOKEN: TOKEN },
      { fetcher: f.fn },
    );
    expect(e.adapter.state).toBe("partial");
    expect(e.alerts).toBeNull();
  });

  it("refuses a site that is not a domain", async () => {
    await expect(
      collectIndexEngineSite({ INDEX_ENGINE_READ_TOKEN: TOKEN }, "../../api/engine/state"),
    ).rejects.toThrow("Invalid site");
  });
});

describe("GitHub launchpad adapter", () => {
  const registry: RegistryRepo[] = [
    {
      repo: "index-engine",
      group: "Indexation",
      role: "engine",
      sites: [],
      visibility: "public",
      archived: false,
      fork: false,
      inspected: "code",
      workflows: ["ci.yml"],
      links: [],
      capabilities: [],
    },
    {
      repo: "gone",
      group: "Operations",
      role: "tool",
      sites: [],
      visibility: "public",
      archived: false,
      fork: false,
      inspected: "metadata",
      workflows: [],
      links: [],
      capabilities: [],
    },
  ];
  const repo = (name: string) => ({
    name,
    owner: { login: "douphealth" },
    private: false,
    archived: false,
    fork: false,
    pushed_at: "2026-12-10T00:00:00Z",
    default_branch: "main",
  });

  it("is not_connected without a douphealth token", async () => {
    const f = fakeFetch(() => json({}));
    const s = await collectLaunchpadStatus({}, { fetcher: f.fn, registry });
    expect(s.adapter.state).toBe("not_connected");
    expect(f.calls).toHaveLength(0);
  });

  it("discovers unregistered repos and reports Actions denial as partial + Unknown", async () => {
    const f = fakeFetch((url) => {
      if (url.endsWith("/user")) return json({ login: "douphealth" });
      if (url.includes("/user/repos")) return json([repo("index-engine"), repo("brand-new")]);
      if (url.includes("/actions/runs")) return json({ message: "Resource not accessible" }, 403);
      return json({}, 404);
    });
    const s = await collectLaunchpadStatus(
      { GITHUB_PORTFOLIO_TOKENS_JSON: JSON.stringify({ douphealth: "ghp_" + "x".repeat(36) }) },
      { fetcher: f.fn, registry },
    );
    expect(s.unclassified).toEqual(["brand-new"]);
    expect(s.missingFromGitHub).toEqual(["gone"]);
    expect(s.repos["index-engine"].runState).toBe("unavailable");
    expect(s.adapter.state).toBe("partial");
    expect(s.adapter.remediation).toMatch(/Actions: read/);
  });

  it("refuses a token that belongs to another account", async () => {
    const f = fakeFetch((url) =>
      url.endsWith("/user") ? json({ login: "someone-else" }) : json([]),
    );
    const s = await collectLaunchpadStatus(
      { GITHUB_PORTFOLIO_TOKENS_JSON: JSON.stringify({ douphealth: "ghp_" + "x".repeat(36) }) },
      { fetcher: f.fn, registry },
    );
    expect(s.adapter.state).toBe("error");
    expect(s.unclassified).toEqual([]);
  });
});

describe("deployment checks", () => {
  it("only checks URLs from the registry", async () => {
    const reg: RegistryRepo[] = [
      {
        repo: "a",
        group: "Website Apps",
        role: "site",
        sites: [],
        visibility: "public",
        archived: false,
        fork: false,
        inspected: "code",
        workflows: [],
        links: [{ url: "https://a.example/", kind: "site", evidence: "", auditStatus: 200 }],
        capabilities: [],
      },
    ];
    const f = fakeFetch(() => new Response("ok", { status: 200 }));
    const h = await collectDeploymentHealth({ fetcher: f.fn, registry: reg });
    expect(f.calls.map((c) => c.url)).toEqual(["https://a.example/"]);
    expect(h.checks["https://a.example/"].status).toBe(200);
  });

  it("recognises a Cloudflare Access wall as gated, and a network error as no status", async () => {
    const gated = fakeFetch(() => {
      const r = new Response("", { status: 200 });
      Object.defineProperty(r, "url", {
        value: "https://douphealth.cloudflareaccess.com/cdn-cgi/access/login",
      });
      return r;
    });
    expect((await checkUrl("https://app.example/", gated.fn)).gated).toBe(true);
    const down = fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    const c = await checkUrl("https://down.example/", down.fn);
    expect(c.status).toBeNull();
    expect(c.error).toMatch(/ECONNREFUSED/);
  });
});

describe("coordination adapter", () => {
  it("treats a missing coord file (404) as 'none', not as coordinated", async () => {
    const f = fakeFetch(() => new Response("404: Not Found", { status: 404 }));
    const s = await collectCoordination({ fetcher: f.fn, domains: ["gearuptofit.com"] });
    const d = s.domains[0];
    expect(d.publishers.every((p) => p.state === "none")).toBe(true);
    expect(d.verdict).toBe("uncoordinated");
    expect(
      f.calls.every((c) => c.url.startsWith("https://raw.githubusercontent.com/douphealth/")),
    ).toBe(true);
  });
});
