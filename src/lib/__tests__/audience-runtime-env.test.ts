import { afterEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }));
vi.mock("../cloudflareRuntimeEnv.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cloudflareRuntimeEnv.server")>()),
  readCloudflareRuntimeEnv: async () => runtime.env,
}));

import { CLOUDFLARE_RUNTIME_KEYS } from "../cloudflareRuntimeEnv.server";
import { audienceCapabilities, readAudience } from "../audienceProviders.server";
import { collectAudienceMetrics } from "../intelligenceCollectors.server";

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, ...init });
const youtube = () =>
  json({
    items: [
      {
        id: "UC1234567890123456789012",
        snippet: { customUrl: "@target" },
        statistics: { subscriberCount: "12300" },
      },
    ],
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  runtime.env = {};
});

describe("audience secrets come from the Cloudflare runtime env (AU-10)", () => {
  it("lists every audience provider secret among the runtime binding keys", () => {
    for (const key of [
      "YOUTUBE_API_KEY",
      "X_BEARER_TOKEN",
      "META_ACCESS_TOKEN",
      "INSTAGRAM_BUSINESS_ACCOUNT_ID",
      "FACEBOOK_PAGE_ACCESS_TOKEN",
      "THREADS_ACCESS_TOKEN",
      "TIKTOK_ACCESS_TOKEN",
      "LINKEDIN_ACCESS_TOKEN",
      "META_GRAPH_VERSION",
      "LINKEDIN_VERSION",
    ])
      expect(CLOUDFLARE_RUNTIME_KEYS).toContain(key);
  });

  it("reads provider credentials from an injected runtime env when process.env is empty", async () => {
    vi.stubEnv("YOUTUBE_API_KEY", "");
    const fetchMock = vi.fn(async () => youtube());
    vi.stubGlobal("fetch", fetchMock);
    const result = await readAudience("youtube", "https://youtube.com/@target", {
      YOUTUBE_API_KEY: "runtime-key",
    });
    expect(result.status).toBe("ok");
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("key=runtime-key");
    expect(audienceCapabilities({ YOUTUBE_API_KEY: "runtime-key" }).youtube).toBe(true);
  });

  it("collects audience metrics with the runtime env, not process.env alone", async () => {
    vi.stubEnv("YOUTUBE_API_KEY", "");
    runtime.env = { YOUTUBE_API_KEY: "bound-key" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => youtube()),
    );
    const { readings } = await collectAudienceMetrics([
      { id: "a", platform: "youtube", url: "https://youtube.com/@target" },
    ]);
    expect(readings[0].status).toBe("ok");
  });
});

describe("GitHub audience calls (IN-6)", () => {
  it("authenticates with GITHUB_TOKEN when it is configured", async () => {
    const fetchMock = vi.fn(async () => json({ login: "target", id: 1, followers: 5 }));
    vi.stubGlobal("fetch", fetchMock);
    await readAudience("github", "https://github.com/target", { GITHUB_TOKEN: "gh-token" });
    const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer gh-token");
  });

  it("reports a GitHub 403 rate limit as rate-limited, not a profile problem", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(
          { message: "API rate limit exceeded" },
          { status: 403, headers: { "x-ratelimit-remaining": "0" } },
        ),
      ),
    );
    const result = await readAudience("github", "https://github.com/target", {});
    expect(result.errorCode).toBe("rate-limited");
    expect(result.followers).toBeNull();
  });

  it("recognizes a rate-limit 403 by its body when the header is absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("You have exceeded a secondary rate limit.", { status: 403 })),
    );
    const result = await readAudience("github", "https://github.com/target", {});
    expect(result.errorCode).toBe("rate-limited");
  });

  it("keeps an ordinary 403 as a provider error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ message: "Forbidden" }, { status: 403 })),
    );
    const result = await readAudience("github", "https://github.com/target", {});
    expect(result.errorCode).toBe("provider-error");
  });
});
