import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Run each createServerFn handler directly: the builder keeps the zod validator
// and the handler so the test calls exactly the code a browser request reaches.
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
// No Access team domain, no audience and no owner passcode: a preview alias or
// local dev deployment. Every intelligence function must fail closed.
vi.mock("../cloudflareRuntimeEnv.server", () => ({
  readCloudflareRuntimeEnv: vi.fn(async () => ({})),
}));
vi.mock("../intelligenceCollectors.server", () => ({
  collectMentionCoverage: vi.fn(async () => ({ results: [] })),
  collectAudienceMetrics: vi.fn(async () => ({ readings: [] })),
}));
vi.mock("../controlCenter.server", () => ({
  hostOf: (url: string) => url,
  readSourceFeed: vi.fn(async () => ({ feedUrl: null, items: [] })),
}));
vi.mock("@/lib/newsProviders.server", () => ({
  searchNewsCoverage: vi.fn(async () => ({
    items: [],
    providers: [],
    allFailed: false,
    degraded: false,
    cached: false,
    fetchedAt: "",
  })),
  summarizeProviderFailures: vi.fn(() => []),
}));
vi.mock("@/lib/anthropicServer", () => ({
  anthropicComplete: vi.fn(async () => '{"ranked":[]}'),
  isAnthropicAvailable: vi.fn(() => true),
}));

import * as fns from "../controlCenter.functions";
import { collectAudienceMetrics, collectMentionCoverage } from "../intelligenceCollectors.server";
import { readSourceFeed } from "../controlCenter.server";
import { searchNewsCoverage } from "@/lib/newsProviders.server";
import { anthropicComplete, isAnthropicAvailable } from "@/lib/anthropicServer";
import { CloudflareAccessError } from "../cloudflareAccess.server";
import { requireIntelligenceViewer } from "../intelligenceConfiguration.server";

type Callable = (opts: { data: unknown }) => Promise<unknown>;
const call = (fn: unknown, data: unknown) => (fn as Callable)({ data });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CLOUDFLARE_ACCESS_TEAM_DOMAIN", "");
  vi.stubEnv("CLOUDFLARE_ACCESS_AUD", "");
  vi.stubEnv("MC_OWNER_PASSCODE", "");
  vi.stubEnv("MC_ALLOW_PAID_INTELLIGENCE", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("intelligence server functions require origin Cloudflare Access", () => {
  it("the shared helper rejects a deployment without Access or an owner passcode", async () => {
    await expect(requireIntelligenceViewer()).rejects.toBeInstanceOf(CloudflareAccessError);
  });

  it.each([
    ["collectIndustry", { sources: [{ id: "s1", name: "Feed", url: "https://example.com/" }] }],
    ["searchIndustryTopic", { query: "houseplant care", days: 7 }],
    ["collectMentions", { terms: [{ id: "t1", term: "GearUpToFit", type: "brand" }] }],
    [
      "collectAudience",
      { accounts: [{ id: "a1", platform: "github", url: "https://github.com/example" }] },
    ],
    ["rankStories", { stories: [{ id: "x1", title: "A story" }] }],
  ])("%s rejects before any provider, fetch or paid call", async (name, data) => {
    await expect(call((fns as Record<string, unknown>)[name], data)).rejects.toThrow(
      /Cloudflare Access/,
    );
    expect(readSourceFeed).not.toHaveBeenCalled();
    expect(searchNewsCoverage).not.toHaveBeenCalled();
    expect(collectMentionCoverage).not.toHaveBeenCalled();
    expect(collectAudienceMetrics).not.toHaveBeenCalled();
    expect(anthropicComplete).not.toHaveBeenCalled();
    // An unauthenticated caller cannot even probe whether paid AI ranking is on.
    expect(isAnthropicAvailable).not.toHaveBeenCalled();
  });

  it("rejects oversized inputs that would otherwise be forwarded to paid providers", async () => {
    const long = (n: number) => "x".repeat(n);
    await expect(
      call(fns.rankStories, { stories: [{ id: "x", title: long(301) }] }),
    ).rejects.toThrow();
    await expect(
      call(fns.rankStories, { stories: [{ id: long(129), title: "ok" }] }),
    ).rejects.toThrow();
    await expect(
      call(fns.rankStories, { stories: [{ id: "x", title: "ok", source: long(201) }] }),
    ).rejects.toThrow();
    await expect(
      call(fns.rankStories, { stories: [{ id: "x", title: "ok", summary: long(601) }] }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectIndustry, {
        sources: [{ id: long(129), name: "n", url: "https://example.com/" }],
      }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectIndustry, {
        sources: [{ id: "s", name: long(201), url: "https://example.com/" }],
      }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectIndustry, {
        sources: [{ id: "s", name: "n", url: "https://example.com/", topics: [long(121)] }],
      }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectMentions, { terms: [{ id: long(129), term: "t", type: "brand" }] }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectMentions, {
        terms: [{ id: "t", term: "t", type: "brand", anchors: [long(121)] }],
      }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectMentions, {
        terms: [{ id: "t", term: "t", type: "brand", negatives: [long(121)] }],
      }),
    ).rejects.toThrow();
    await expect(
      call(fns.collectAudience, {
        accounts: [{ id: long(129), platform: "github", url: "https://github.com/x" }],
      }),
    ).rejects.toThrow();
    // Validation errors are zod errors, not Access errors: limits apply before the gate.
    await expect(
      call(fns.rankStories, { stories: [{ id: "x", title: long(301) }] }),
    ).rejects.not.toThrow(/Cloudflare Access/);
  });
});
