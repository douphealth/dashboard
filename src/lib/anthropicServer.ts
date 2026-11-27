// Server-only helper for the optional direct AI API fallback. The AI gateway is the primary
// path; this one is used only where ANTHROPIC_API_KEY and ANTHROPIC_SMALL_FAST_MODEL are both
// set. Settings are read per request through the runtime env so they reach the live Pages site.
import { readCloudflareRuntimeEnv } from "@/lib/cloudflareRuntimeEnv.server";

export type AnthropicConfig = { base: string; key: string; model: string };

/** The fallback's settings from a runtime env, or null when it is not configured. */
export function anthropicConfigFrom(env: Record<string, string | undefined>): AnthropicConfig | null {
  const key = env.ANTHROPIC_API_KEY?.trim();
  const model = env.ANTHROPIC_SMALL_FAST_MODEL?.trim();
  if (!key || !model) return null;
  const base = (env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com").replace(/\/$/, "");
  return { base, key, model };
}

export async function anthropicConfig(): Promise<AnthropicConfig | null> {
  return anthropicConfigFrom(await readCloudflareRuntimeEnv());
}

export async function isAnthropicAvailable(): Promise<boolean> {
  return Boolean(await anthropicConfig());
}

/**
 * Call the Anthropic Messages API and return the text content.
 * Returns null on any failure (caller decides fallback behavior).
 */
export async function anthropicComplete(
  systemPrompt: string,
  userContent: string,
  options?: { maxTokens?: number; jsonMode?: boolean },
): Promise<string | null> {
  const config = await anthropicConfig();
  if (!config) return null;
  const maxTokens = options?.maxTokens ?? 4096;

  const res = await fetch(`${config.base}/v1/messages`, {
    method: "POST",
    headers: {
      "x-api-key": config.key,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: "user", content: userContent }],
    }),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as { content?: { type: string; text?: string }[] };
  const textBlock = data.content?.find((c) => c.type === "text");
  return textBlock?.text ?? null;
}

/**
 * Call the Anthropic Messages API with a tool-use schema and return the parsed
 * tool input. Returns null on any failure.
 */
export async function anthropicToolUse(
  systemPrompt: string,
  userContent: string,
  tool: { name: string; description: string; input_schema: Record<string, unknown> },
  options?: { maxTokens?: number },
): Promise<Record<string, unknown> | null> {
  const config = await anthropicConfig();
  if (!config) return null;
  const maxTokens = options?.maxTokens ?? 1024;

  const res = await fetch(`${config.base}/v1/messages`, {
    method: "POST",
    headers: {
      "x-api-key": config.key,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: "user", content: userContent }],
      tools: [
        {
          name: tool.name,
          description: tool.description,
          input_schema: tool.input_schema,
        },
      ],
      tool_choice: { type: "tool", name: tool.name },
    }),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    content?: { type: string; name?: string; input?: Record<string, unknown> }[];
  };
  const toolUse = data.content?.find((c) => c.type === "tool_use" && c.name === tool.name);
  return toolUse?.input ?? null;
}
