// Mission Control morning email — self-contained hourly sender.
// Runs entirely on Cloudflare from this repo: reads the encrypted settings and
// data snapshot in the MC_BRIEFING_KV namespace (shared with the Pages site),
// decides whether today's email is due (owner's time zone, once per day) and
// sends it from the owner's Gmail. It never calls the website, so Cloudflare
// Access in front of the site can't block it.
import { deliverAuto, type BriefingEnv, type KVLike } from "../../../src/lib/morningBriefing.server";

interface Env {
  MC_BRIEFING_KV: KVLike;
  DIGEST_CRON_SECRET: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
}

const toBriefingEnv = (env: Env): BriefingEnv => ({
  kv: env.MC_BRIEFING_KV,
  cronSecret: (env.DIGEST_CRON_SECRET || "").trim(),
  clientId: (env.GOOGLE_OAUTH_CLIENT_ID || "").trim(),
  clientSecret: (env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim(),
  adminEmails: ["papalexios@gmail.com"],
});

async function tick(env: Env, force = false) {
  try {
    const result = await deliverAuto(toBriefingEnv(env), { force });
    console.log("morning-briefing", JSON.stringify(result));
    return { ok: true, ...result };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("morning-briefing failed", error);
    return { ok: false, sent: false, error };
  }
}

function safeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(tick(env));
  },
  // Manual trigger for checks: POST with the scheduler secret. {"force":true} sends now.
  async fetch(request: Request, env: Env) {
    if (request.method !== "POST") return new Response("Mission Control morning email", { status: 200 });
    if (!safeEqual(request.headers.get("x-mission-control-cron") || "", (env.DIGEST_CRON_SECRET || "").trim()))
      return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
    const body = (await request.json().catch(() => ({}))) as { force?: boolean };
    return Response.json(await tick(env, body.force === true));
  },
};
