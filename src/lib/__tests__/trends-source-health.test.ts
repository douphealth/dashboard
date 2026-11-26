import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverFeed, knownPublisherFeed, readSourceFeed } from "../controlCenter.server";
import { fetchPublicFeed } from "../publicFeedFetch.server";

afterEach(() => vi.unstubAllGlobals());

const networkFailure = () =>
  vi.fn(async () => {
    throw new TypeError("fetch failed");
  });

describe("source health names the real failure (TR-9)", () => {
  it("explains a network failure instead of a raw 'fetch failed'", async () => {
    vi.stubGlobal("fetch", networkFailure());
    await expect(fetchPublicFeed("https://unreachable-a.example/feed")).rejects.toThrow(
      /Network error reaching unreachable-a\.example/,
    );
  });

  it("reports an unreachable publisher instead of a missing feed", async () => {
    vi.stubGlobal("fetch", networkFailure());
    await expect(readSourceFeed("https://unreachable-b.example/")).rejects.toThrow(
      /Publisher unreachable/,
    );
  });

  it("reports a publisher that blocks every request as unreachable, not as feedless", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("denied", { status: 403 })),
    );
    await expect(discoverFeed("https://blocked-c.example/")).rejects.toThrow(
      /Publisher unreachable/,
    );
  });

  it("still says 'no feed found' when the site answers but advertises no feed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        new URL(url).pathname === "/"
          ? new Response("<html><body>Hello</body></html>", { status: 200 })
          : new Response("missing", { status: 404 }),
      ),
    );
    expect(await discoverFeed("https://feedless-d.example/")).toBeNull();
    await expect(readSourceFeed("https://feedless-d.example/")).rejects.toThrow(
      /No readable RSS\/Atom feed found/,
    );
  });

  it("knows the Cloudflare Blog feed so the starter source never needs discovery", () => {
    expect(knownPublisherFeed("https://blog.cloudflare.com/")).toBe(
      "https://blog.cloudflare.com/rss/",
    );
  });
});
