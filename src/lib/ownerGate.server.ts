/**
 * Server-boundary guard for raw API routes and paid AI functions.
 *
 * - Identity: the same verification every infrastructure function uses
 *   (Cloudflare Access JWT, or the owner passcode header). Fails closed.
 * - Size: rejects oversized bodies from Content-Length before reading them.
 * - Rate: a per-isolate sliding window. Cloudflare runs many isolates, so this
 *   is a cost brake against runaway clients, not a global quota.
 */
import { CloudflareAccessError, requireCloudflareViewer } from "@/lib/cloudflareAccess.server";

type Env = Record<string, string | undefined>;

export type OwnerGateFailure = {
  status: 401 | 413 | 429 | 503;
  error: string;
  failureKind: "unauthorized" | "access_not_configured" | "too_large" | "rate_limited";
  retryable: boolean;
};

const windows = new Map<string, number[]>();

/** Test hook: forget rate-limit history. */
export function resetOwnerGateRateLimits() {
  windows.clear();
}

export function takeRateLimitSlot(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const recent = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    windows.set(key, recent);
    return false;
  }
  recent.push(now);
  windows.set(key, recent);
  if (windows.size > 500) {
    for (const [k, v] of windows) if (!v.some((t) => now - t < windowMs)) windows.delete(k);
  }
  return true;
}

export async function checkOwnerRequest(
  request: Request | undefined,
  env: Env,
  options: { scope: string; maxBytes?: number; limit?: number; windowMs?: number },
): Promise<OwnerGateFailure | null> {
  try {
    await requireCloudflareViewer(request, env);
  } catch (error) {
    if (error instanceof CloudflareAccessError && error.code === "not_configured") {
      return {
        status: 503,
        error: "Owner sign-in is not configured on the server, so this paid endpoint is switched off.",
        failureKind: "access_not_configured",
        retryable: false,
      };
    }
    return {
      status: 401,
      error: "Unlock Mission Control (owner passcode or Cloudflare Access) to use this.",
      failureKind: "unauthorized",
      retryable: false,
    };
  }
  if (options.maxBytes && request) {
    const declared = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      return {
        status: 413,
        error: `Upload is larger than ${Math.round(options.maxBytes / 1_000_000)} MB.`,
        failureKind: "too_large",
        retryable: false,
      };
    }
  }
  const limit = options.limit ?? 30;
  const windowMs = options.windowMs ?? 60_000;
  if (!takeRateLimitSlot(options.scope, limit, windowMs)) {
    return {
      status: 429,
      error: "Too many requests right now. Try again in a minute.",
      failureKind: "rate_limited",
      retryable: true,
    };
  }
  return null;
}

/** Throwing variant for createServerFn handlers. */
export class OwnerGateError extends Error {
  constructor(public readonly failure: OwnerGateFailure) {
    super(failure.error);
    this.name = "OwnerGateError";
  }
}

export async function requireOwnerRequest(
  request: Request | undefined,
  env: Env,
  options: { scope: string; maxBytes?: number; limit?: number; windowMs?: number },
): Promise<void> {
  const failure = await checkOwnerRequest(request, env, options);
  if (failure) throw new OwnerGateError(failure);
}
