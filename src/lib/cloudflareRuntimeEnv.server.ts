/**
 * Read ONLY the Cloudflare connector's named bindings, per request.
 * process.env can be empty on older Workers/Pages compatibility settings;
 * the native Cloudflare runtime binding is used as a fallback.
 * Never serialize, log, cache or ship the resolved values to the browser.
 */
const KEYS = [
  "CLOUDFLARE_ACCESS_TEAM_DOMAIN",
  "CLOUDFLARE_ACCESS_AUD",
  "CLOUDFLARE_ACCESS_ALLOWED_EMAILS",
  "CLOUDFLARE_ACCOUNT_IDS",
  "CLOUDFLARE_ACCOUNT_LABELS_JSON",
  "CLOUDFLARE_ACCOUNT_TOKENS_JSON",
  "CLOUDFLARE_ACCOUNT_TOKEN_OVERRIDES_JSON",
  "CLOUDFLARE_API_TOKEN",
  "GITHUB_PORTFOLIO_TOKENS_JSON",
  "GITHUB_TOKEN",
  "MC_OWNER_PASSCODE",
  "GOOGLE_OAUTH_CLIENT_ID",
  "VITE_GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_ID",
  "DATAFORSEO_LOGIN",
  "DATAFORSEO_PASSWORD",
  "MC_ALLOW_PAID_INTELLIGENCE",
  "MC_SIGNAL_MAX_PAID_TASKS_DAY",
  "MC_SIGNAL_MARKET",
  "MC_YOUTUBE_SEARCH_LIMIT",
  "MC_WORKER_PLAN",
  "MC_WORKER_BUDGET",
  "MC_X_POST_METRICS",
  "GA4_ACCOUNT_ATTRIBUTION_JSON",
  "GA4_SERVICE_ACCOUNT_JSON",
  "REDDIT_CLIENT_ID",
  "REDDIT_CLIENT_SECRET",
  "REDDIT_USER_AGENT",
  "BLUESKY_IDENTIFIER",
  "BLUESKY_APP_PASSWORD",
  "BING_WEBMASTER_API_KEY",
  "METRICOOL_API_TOKEN",
  "GSC_SERVICE_ACCOUNT_JSON",
  "PUBLER_API_KEY",
  // Permanent deletes: admin allowlist, optional second factor, delete-only keys.
  "MC_ADMIN_EMAILS",
  "MC_ADMIN_PASSCODE",
  "GITHUB_DELETE_TOKENS_JSON",
  "GITHUB_DELETE_TOKEN_DOUPHEALTH",
  "GITHUB_DELETE_TOKEN_PAPALEXIOS",
  "GITHUB_DELETE_TOKEN_PAPALEXIOS001_WQ",
  "GITHUB_DELETE_TOKEN_PAPALEXIOS01",
  "CLOUDFLARE_DELETE_TOKENS_JSON",
  "CLOUDFLARE_BUILDS_API_TOKEN",
  // Morning briefing email: scheduler secret and the Google app secret for offline access.
  "DIGEST_CRON_SECRET",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  // Search data from the owner's signed-in Google/Bing accounts and a second Bing account key.
  "LOVABLE_API_KEY",
  "GOOGLE_SEARCH_CONSOLE_API_KEY",
  "BING_WEBMASTER_TOOLS_API_KEY",
  "BING_WEBMASTER_API_KEY_2",
  // Audience provider credentials (read per request by audienceProviders.server.ts).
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
  // AI gateway fallback key (aiGateway.server.ts).
  "GEMINI_API_KEY",
  // Optional direct AI API fallback (anthropicServer.ts): key, endpoint and the model to use.
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  // Calendar connector key (googleCalendarGateway.functions.ts) and Vercel projects (integrations.functions.ts).
  "GOOGLE_CALENDAR_API_KEY",
  "VERCEL_API_TOKEN",
  // Growth Control Room: Index Engine dashboard origin and its GET-only read token (controlRoom/indexEngine.server.ts).
  "INDEX_ENGINE_URL",
  "INDEX_ENGINE_READ_TOKEN",
  // Growth Control Room: Hermes API origin and its read-only token (controlRoom/hermes.server.ts).
  "HERMES_API_URL",
  "HERMES_READ_TOKEN",
] as const;
type CloudflareRuntimeEnv = Record<string, string | undefined>;

export const CLOUDFLARE_RUNTIME_KEYS: readonly string[] = KEYS;

export async function readCloudflareRuntimeEnv(): Promise<CloudflareRuntimeEnv> {
  const result: CloudflareRuntimeEnv = {};
  // The module is only imported on the server while processing a request.
  try {
    const moduleName = "cloudflare:workers";
    const native: unknown = await import(/* @vite-ignore */ moduleName);
    const binding =
      native && typeof native === "object" && "env" in native
        ? (native as { env?: Record<string, unknown> }).env
        : undefined;
    if (binding && typeof binding === "object") {
      for (const key of KEYS) {
        const value = binding[key];
        if (typeof value === "string") result[key] = value;
      }
    }
  } catch {
    // Local Node tests and non-Cloudflare deployments do not provide this module.
  }
  if (typeof process !== "undefined" && process.env) {
    for (const key of KEYS) {
      if (result[key] === undefined) result[key] = process.env[key];
    }
  }
  return result;
}
