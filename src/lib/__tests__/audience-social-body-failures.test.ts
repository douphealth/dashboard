import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectSocialPerformance } from "../socialPerformance.server";

/**
 * AUD-2: a Publer response whose headers arrive but whose body cannot be read (a timeout
 * mid-body, or a non-JSON 200 such as a challenge page) must degrade only that workspace.
 */
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const timedOutBody = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      },
    }),
    { status: 200 },
  );
const challengePage = () =>
  new Response("<html>Just a moment...</html>", { status: 200, headers: { "content-type": "text/html" } });

type Call = "accounts" | "scheduled" | "chart";
let broken: { call: Call; body: () => Response } | null;

beforeEach(() => {
  broken = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const ws = (init?.headers as Record<string, string> | undefined)?.["Publer-Workspace-Id"];
      const call: Call | null = url.endsWith("/accounts")
        ? "accounts"
        : url.includes("state=scheduled")
          ? "scheduled"
          : url.includes("chart_data")
            ? "chart"
            : null;
      if (ws === "w2" && broken && call === broken.call) return broken.body();
      if (url.endsWith("/workspaces"))
        return json([
          { id: "w1", name: "GearUpToFit" },
          { id: "w2", name: "Plantastic Haven" },
        ]);
      if (call === "accounts")
        return json([{ id: `acc-${ws}`, provider: "instagram", name: `IG ${ws}`, locked: false }]);
      if (call === "scheduled") return json({ posts: [{ account_id: `acc-${ws}` }] });
      if (call === "chart") return json({ current: {}, previous: {} });
      if (url.includes("post_insights")) return json({ posts: [], total: 0 });
      return json({}, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

let days = 500;
const run = () => collectSocialPerformance({ PUBLER_API_KEY: "p" }, ++days, { force: true });

describe("a Publer body that cannot be read degrades only its workspace (AUD-2)", () => {
  for (const [name, body] of [
    ["a timeout while reading the body", timedOutBody],
    ["a non-JSON 200 page", challengePage],
  ] as const) {
    it(`keeps the other workspace's accounts after ${name} on the accounts call`, async () => {
      broken = { call: "accounts", body };
      const result = await run();
      expect(result.publerAccounts.map((a) => a.workspace)).toEqual(["GearUpToFit"]);
      expect(result.errors.join(" ")).toContain("Plantastic Haven: accounts");
    });

    it(`keeps both workspaces' accounts after ${name} on the scheduled-posts call`, async () => {
      broken = { call: "scheduled", body };
      const result = await run();
      const byWs = Object.fromEntries(result.publerAccounts.map((a) => [a.workspace, a.scheduled]));
      expect(byWs).toEqual({ GearUpToFit: 1, "Plantastic Haven": null });
      expect(result.errors.join(" ")).toContain("Plantastic Haven: scheduled posts");
    });

    it(`keeps both workspaces' accounts after ${name} on the analytics call`, async () => {
      broken = { call: "chart", body };
      const result = await run();
      expect(result.publerAccounts.map((a) => a.workspace).sort()).toEqual(["GearUpToFit", "Plantastic Haven"]);
      expect((result.publerInsights ?? []).map((i) => i.workspace)).toEqual(["GearUpToFit"]);
      expect(result.errors.join(" ")).toContain("Plantastic Haven: analytics");
    });
  }
});
