export type Bindings = Record<string, string | undefined>;
export class SourceError extends Error {
  constructor(
    message: string,
    public readonly retryAt?: string,
  ) {
    super(message);
  }
}
export function problem(error: unknown) {
  // Never emit provider response bodies, signed URLs, OAuth credentials or raw exception messages.
  if (error instanceof SourceError) return error.message;
  if (error instanceof Error && /timeout|abort/i.test(error.name)) return "Request timed out";
  return "Provider unavailable or invalid response";
}
export async function boundedText(response: Response, maxBytes = 2_500_000) {
  if (!response.body) throw new SourceError("Empty provider response");
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new SourceError("Response too large");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}
export async function request(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    credentials: "omit",
    redirect: "manual",
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 429) {
      const raw = res.headers.get("retry-after");
      const time =
        raw && /^\d+$/.test(raw) ? Date.now() + Number(raw) * 1000 : Date.parse(raw ?? "");
      const retryAt = new Date(
        Number.isFinite(time) && time > Date.now() && time < Date.now() + 7 * 86400000
          ? time
          : Date.now() + 15 * 60_000,
      ).toISOString();
      throw new SourceError("Rate limited (HTTP 429)", retryAt);
    }
    throw new SourceError(
      `HTTP ${res.status}${res.status === 401 || res.status === 403 ? " · check access" : ""}`,
    );
  }
  return res;
}
export async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await request(url, init);
  return JSON.parse(await boundedText(res)) as T;
}
export const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
export function safeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    if (
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      u.port ||
      !u.hostname.includes(".") ||
      u.href.length > 2000
    )
      return;
    return u.href;
  } catch {
    return;
  }
}
