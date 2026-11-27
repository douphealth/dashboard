// Mission Control morning email — self-contained scheduled sender.
// Runs entirely on Cloudflare from this repo: reads the encrypted settings and
// data snapshot in the MC_BRIEFING_KV namespace (shared with the Pages site),
// decides whether today's email is due (owner's time zone, once per day) and
// sends it from the owner's Gmail. It never calls the website, so Cloudflare
// Access in front of the site can't block it.
//
// Every run leaves a heartbeat (sender-heartbeat:v1) the site reads, and a run
// that fails for a real reason rejects, so Cloudflare's cron history shows it.
import { runSenderTick, type BriefingEnv, type KVLike } from "../../../src/lib/morningBriefing.server";

interface Env {
  MC_BRIEFING_KV: KVLike;
  DIGEST_CRON_SECRET?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  /** Commit this Worker was deployed from (wrangler deploy --var BUILD_SHA:<sha>). */
  BUILD_SHA?: string;
}
interface ScheduledEvent {
  scheduledTime: number;
  cron?: string;
}
interface Context {
  waitUntil(p: Promise<unknown>): void;
}

const toBriefingEnv = (env: Env): BriefingEnv => ({
  kv: env.MC_BRIEFING_KV,
  cronSecret: (env.DIGEST_CRON_SECRET || "").trim(),
  clientId: (env.GOOGLE_OAUTH_CLIENT_ID || "").trim(),
  clientSecret: (env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim(),
  adminEmails: ["papalexios@gmail.com"],
});

async function tick(env: Env, now: Date, force = false) {
  const result = await runSenderTick(toBriefingEnv(env), { build: env.BUILD_SHA, now, force });
  if (result.ok) console.log("morning-briefing", JSON.stringify(result));
  else console.error("morning-briefing failed", JSON.stringify(result));
  return result;
}

function safeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: Context) {
    const now = new Date(Number.isFinite(event?.scheduledTime) ? event.scheduledTime : Date.now());
    const run = (async () => {
      const email = await tick(env, now);
      // Reject on a real failure so the cron run is marked failed, not quietly "success".
      if (!email.ok) throw new Error(`Morning email run failed (${email.reason}): ${email.error || "unknown error"}`);
      return email;
    })();
    ctx.waitUntil(run);
    await run;
  },
  // Manual trigger for checks: POST with the scheduler secret. {"force":true} sends now.
  async fetch(request: Request, env: Env) {
    if (request.method !== "POST") return new Response("Mission Control morning email", { status: 200 });
    if (!safeEqual(request.headers.get("x-mission-control-cron") || "", (env.DIGEST_CRON_SECRET || "").trim()))
      return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
    const body = (await request.json().catch(() => ({}))) as { force?: boolean };
    return Response.json(await tick(env, new Date(), body.force === true));
  },
};
