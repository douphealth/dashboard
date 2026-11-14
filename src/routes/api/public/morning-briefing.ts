import { createFileRoute } from "@tanstack/react-router";

/**
 * Morning briefing endpoint. Public path (the scheduler and the browser both
 * call it), so every action verifies its caller:
 *  - cron: the shared scheduler secret header
 *  - everything else: same-origin + a Google access token whose verified email
 *    is the briefing owner (MC_ADMIN_EMAILS or the fixed recipient).
 */
// The Cloudflare copy of the app calls this endpoint on the Lovable-hosted copy.
const TRUSTED_ORIGINS = ["https://mission-control-21072026.pages.dev", "https://mission-control-001.lovable.app"];
let corsOrigin = "";
const cors = (): Record<string, string> => corsOrigin ? {
  "Access-Control-Allow-Origin": corsOrigin, "Vary": "Origin",
  "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
} : {};
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...cors() } });

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true; // non-browser callers carry no Origin; they still need a Google token
  try { return new URL(origin).host === new URL(request.url).host || TRUSTED_ORIGINS.includes(origin); } catch { return false; }
}
function setCors(request: Request) {
  const o = request.headers.get("origin") || "";
  corsOrigin = TRUSTED_ORIGINS.includes(o) ? o : "";
}

function safeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const Route = createFileRoute("/api/public/morning-briefing")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => { setCors(request); return new Response(null, { status: 204, headers: cors() }); },
      GET: async ({ request }) => {
        setCors(request);
        const m = await import("@/lib/morningBriefing.server");
        const env = await m.readBriefingEnv();
        return json({ ok: true, automaticAvailable: !!env.kv, serverReady: m.connectorReady(env) || (!!env.kv && !!env.cronSecret && !!env.clientId && !!env.clientSecret) });
      },
      POST: async ({ request }) => {
        setCors(request);
        const m = await import("@/lib/morningBriefing.server");
        try {
          const env = await m.readBriefingEnv();
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const action = String(body.action || "");

          if (action === "cron") {
            if (!env.cronSecret) return json({ ok: false, error: "Scheduler secret is not configured." }, 503);
            if (!safeEqual(request.headers.get("x-mission-control-cron") || "", env.cronSecret)) return json({ ok: false, error: "Unauthorized." }, 401);
            try {
              return json({ ok: true, ...(await m.deliverAuto(env)) });
            } catch (e) {
              return json({ ok: false, sent: false, error: e instanceof Error ? e.message : String(e) }, 200);
            }
          }

          if (!sameOrigin(request)) return json({ ok: false, error: "Cross-site request refused." }, 403);

          if (action === "connect") {
            const code = typeof body.code === "string" ? body.code : "";
            if (!code || code.length > 2048) return json({ ok: false, error: "Missing Google sign-in code." }, 400);
            const status = await m.connectOwner(env, {
              code,
              clientId: typeof body.clientId === "string" ? body.clientId : undefined,
              timeZone: typeof body.timeZone === "string" ? body.timeZone : undefined,
              sendHour: typeof body.sendHour === "number" ? body.sendHour : undefined,
            });
            return json(status);
          }

          const bearer = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
          if (!bearer) return json({ ok: false, error: "Sign in with Google first." }, 401);
          const email = await m.verifiedGoogleEmail(bearer);
          if (!m.isAllowedOwner(env, email)) return json({ ok: false, error: `${email} isn't allowed to manage the daily email.` }, 403);

          switch (action) {
            case "status": {
              const own = await m.ownerStatus(env);
              return json(own.connected || !m.connectorReady(env) ? own : await m.connectorStatus(env));
            }
            case "snapshot":
              return json(await m.storeSnapshot(env, bearer));
            case "settings":
              if (!(await m.ownerStatus(env)).connected && m.connectorReady(env)) {
                await m.saveSchedule(env, {
                  enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
                  sendHour: typeof body.sendHour === "number" ? body.sendHour : undefined,
                  timeZone: typeof body.timeZone === "string" ? body.timeZone : undefined,
                });
                return json(await m.connectorStatus(env));
              }
              return json(await m.updateSettings(env, {
                enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
                sendHour: typeof body.sendHour === "number" ? body.sendHour : undefined,
                timeZone: typeof body.timeZone === "string" ? body.timeZone : undefined,
              }));
            case "disconnect":
              return json(await m.disconnectOwner(env));
            case "preview": {
              const tz = m.validTimeZone(body.timeZone) || "Europe/Athens";
              const composed = await m.composeBriefing(bearer, tz);
              return json({ ok: true, subject: composed.subject, html: composed.html, recordCount: composed.recordCount });
            }
            case "send-now": {
              const status = await m.ownerStatus(env);
              if (status.connected && !status.needsReconnect) {
                const result = await m.deliverStored(env, { force: true });
                return json({ ok: true, ...result, via: "saved-connection" });
              }
              if (m.connectorReady(env)) {
                await m.storeSnapshot(env, bearer).catch(() => undefined);
                const result = await m.deliverViaConnector(env, { force: true });
                return json({ ok: true, ...result, via: "connected-gmail" });
              }
              // Not connected yet: send with this browser's own Google sign-in.
              const tz = m.validTimeZone(body.timeZone) || "Europe/Athens";
              const composed = await m.composeBriefing(bearer, tz);
              await m.sendBriefing(bearer, email, composed);
              return json({ ok: true, sent: true, subject: composed.subject, via: "this-browser" });
            }
            default:
              return json({ ok: false, error: "Unknown action." }, 400);
          }
        } catch (e) {
          if (e instanceof m.BriefingError) return json({ ok: false, code: e.code, error: e.message }, e.status);
          return json({ ok: false, error: "The daily email service hit an unexpected problem." }, 500);
        }
      },
    },
  },
});
