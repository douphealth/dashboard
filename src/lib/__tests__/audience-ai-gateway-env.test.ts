import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gatewayStatus, hasGateway, responsesJson, transcribeAudio } from "@/lib/aiGateway.server";

const runtime: Record<string, string | undefined> = {};
vi.mock("@/lib/cloudflareRuntimeEnv.server", () => ({
  readCloudflareRuntimeEnv: async () => ({ ...runtime }),
}));

const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n`).join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });

let requests: { url: string; headers: Record<string, string> }[];
beforeEach(() => {
  requests = [];
  for (const key of Object.keys(runtime)) delete runtime[key];
  // Cloudflare deployments where process.env is not populated.
  vi.stubEnv("LOVABLE_API_KEY", undefined);
  vi.stubEnv("GEMINI_API_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, headers: { ...((init?.headers as Record<string, string>) ?? {}) } });
      if (url.endsWith("/responses"))
        return sse([{ type: "response.output_text.delta", delta: '{"ok":true}' }]);
      if (url.endsWith("/audio/transcriptions"))
        return sse([{ type: "transcript.text.done", text: "hello" }]);
      if (url.includes("generateContent"))
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":"gemini"}' }] } }] }),
          { status: 200 },
        );
      return new Response("{}", { status: 404 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const opts = {
  system: "s",
  parts: [{ type: "input_text" as const, text: "x" }],
  schemaName: "n",
  schema: {},
};

describe("AI gateway reads keys from the Cloudflare runtime env (AU-10)", () => {
  it("is configured from an injected env while process.env is empty", () => {
    expect(hasGateway()).toBe(false);
    const env = { LOVABLE_API_KEY: "lovable-key" };
    expect(hasGateway(env)).toBe(true);
    expect(gatewayStatus(env)).toEqual({ configured: true, lovable: true, gemini: false });
    expect(gatewayStatus({ GEMINI_API_KEY: "g" })).toEqual({
      configured: true,
      lovable: false,
      gemini: true,
    });
  });

  it("sends the injected Lovable key on structured calls", async () => {
    const result = await responsesJson({ ...opts, env: { LOVABLE_API_KEY: "lovable-key" } });
    expect(result).toEqual({ ok: true });
    expect(requests[0].headers["Lovable-API-Key"]).toBe("lovable-key");
  });

  it("falls back to the injected Gemini key", async () => {
    const result = await responsesJson({ ...opts, env: { GEMINI_API_KEY: "gem-key" } });
    expect(result).toEqual({ ok: "gemini" });
    expect(requests[0].url).toContain("key=gem-key");
  });

  it("transcribes with the injected Lovable key", async () => {
    const file = new File([new Uint8Array(4096)], "a.webm", { type: "audio/webm" });
    const result = await transcribeAudio(file, "auto", { LOVABLE_API_KEY: "lovable-key" });
    expect(result).toEqual({ text: "hello", provider: "lovable" });
    expect(requests[0].headers.Authorization).toBe("Bearer lovable-key");
  });

  it("the voice route reports the runtime-env configuration", async () => {
    runtime.LOVABLE_API_KEY = "lovable-key";
    runtime.MC_OWNER_PASSCODE = "owner-passcode-123";
    const { Route } = await import("@/routes/api/voice/transcribe");
    const handlers = (
      Route.options as unknown as {
        server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> } };
      }
    ).server.handlers;
    // Unauthenticated callers learn nothing about provider configuration.
    const denied = await handlers.GET({ request: new Request("https://mc.test/api/voice/transcribe") });
    expect(denied.status).toBe(401);
    const request = new Request("https://mc.test/api/voice/transcribe", {
      headers: { "x-mc-owner-passcode": "owner-passcode-123" },
    });
    const body = (await (await handlers.GET({ request })).json()) as {
      transcriptionConfigured: boolean;
      providers: { lovable: boolean };
    };
    expect(body.transcriptionConfigured).toBe(true);
    expect(body.providers.lovable).toBe(true);
  });

  it("the voice route refuses paid transcription without the owner", async () => {
    runtime.LOVABLE_API_KEY = "lovable-key";
    runtime.MC_OWNER_PASSCODE = "owner-passcode-123";
    const { Route } = await import("@/routes/api/voice/transcribe");
    const handlers = (
      Route.options as unknown as {
        server: { handlers: { POST: (ctx: { request: Request }) => Promise<Response> } };
      }
    ).server.handlers;
    const form = new FormData();
    form.append("browserTranscript", "buy milk tomorrow");
    const res = await handlers.POST({
      request: new Request("https://mc.test/api/voice/transcribe", { method: "POST", body: form }),
    });
    expect(res.status).toBe(401);
    expect(requests).toHaveLength(0);
  });
});
