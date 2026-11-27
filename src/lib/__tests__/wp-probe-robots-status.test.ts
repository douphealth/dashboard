// BG-5 review: the site probe says why robots.txt is missing, so site health can tell a real
// "no robots.txt" (404) from one that could not be read (an error or a 5xx).
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function probeWith(robots: () => Promise<Response>) {
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/robots.txt") return robots();
    if (url.pathname === "/") return new Response("<html><head><title>Shop</title></head></html>", { status: 200, headers: { "content-type": "text/html" } });
    return new Response("", { status: 404 });
  });
  // A fresh module each time: the probe caches each site for 15 minutes.
  vi.resetModules();
  const { probeSite } = await import("@/lib/wpProbe.server");
  return probeSite("https://shop.example");
}

describe("robots.txt status in the site probe", () => {
  it("records 404 as missing, a 503 and a failed fetch as unreadable, and 200 as found", async () => {
    expect((await probeWith(async () => new Response("nope", { status: 404 }))).robots).toEqual({ found: false, blocksAll: null, sitemapLinks: 0, status: 404 });
    expect((await probeWith(async () => new Response("busy", { status: 503 }))).robots).toMatchObject({ found: false, status: 503 });
    expect((await probeWith(async () => { throw new TypeError("network"); })).robots).toMatchObject({ found: false, status: null });
    expect((await probeWith(async () => new Response("User-agent: *\nDisallow: /\n", { status: 200 }))).robots).toMatchObject({ found: true, blocksAll: true, status: 200 });
  });
});
