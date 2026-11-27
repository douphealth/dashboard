import { readCloudflareRuntimeEnv } from "./cloudflareRuntimeEnv.server";

/**
 * The paid-intelligence switch and the DataForSEO login it unlocks, read per request through
 * the runtime env so the live Pages site sees them. Paid lookups run only where
 * MC_ALLOW_PAID_INTELLIGENCE is "true" and both credentials are set.
 */
export async function paidIntelligenceSettings(env?: Record<string, string | undefined>) {
  const source = env ?? (await readCloudflareRuntimeEnv());
  const paid = source.MC_ALLOW_PAID_INTELLIGENCE === "true";
  const login = source.DATAFORSEO_LOGIN?.trim();
  const password = source.DATAFORSEO_PASSWORD?.trim();
  return { paid, dataForSeo: paid && login && password ? { login, password } : null };
}
