// Tiny scheduler for the Mission Control morning email.
// Every hour it asks the live site whether today's briefing is due; the site
// decides (owner's time zone, send hour, once per day) and sends it.
export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(tick(env));
  },
  async fetch() {
    return new Response("Mission Control morning email scheduler", { status: 200 });
  },
};

async function tick(env) {
  const res = await fetch(`${env.SITE_URL}/api/public/morning-briefing`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-mission-control-cron": env.DIGEST_CRON_SECRET },
    body: JSON.stringify({ action: "cron" }),
  });
  const body = await res.text();
  console.log("morning-briefing tick", res.status, body.slice(0, 300));
}
