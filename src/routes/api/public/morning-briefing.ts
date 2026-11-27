import { createFileRoute } from "@tanstack/react-router";

/**
 * Morning briefing endpoint. Public path, so every action verifies its caller:
 *  - cron: the shared scheduler secret header (the hourly Worker normally sends
 *    by itself; this stays as a manual/backup trigger)
 *  - health, snapshot-local: same-origin + Cloudflare Access or the owner passcode
 *    (the gate of the intelligence functions), so Today can check the sender and a
 *    device can refresh the email's data copy without a Google sign-in
 *  - everything else: same-origin + a Google access token whose verified email
 *    is the briefing owner (MC_ADMIN_EMAILS or the fixed recipient).
 */
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true; // non-browser callers carry no Origin; they still need a Google token
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

function safeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A device's data copy can be large; anything bigger than this is refused unread. */
const MAX_BODY_BYTES = 2_100_000;

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) return null;
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const value = JSON.parse(text || "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch { return {}; }
}

const optBool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const optNum = (v: unknown) => (typeof v === "number" ? v : undefined);
const optStr = (v: unknown) => (typeof v === "string" ? v : undefined);

export const Route = createFileRoute("/api/public/morning-briefing")({
  server: {
    handlers: {
      GET: async () => {
        const m = await import("@/lib/morningBriefing.server");
        const env = await m.readBriefingEnv();
        return json({ ok: true, automaticAvailable: !!env.kv, serverReady: !!env.kv && !!env.cronSecret });
      },
      POST: async ({ request }) => {
        const m = await import("@/lib/morningBriefing.server");
        try {
          const env = await m.readBriefingEnv();
          const body = await readBody(request);
          if (!body) return json({ ok: false, code: "too-large", error: "The request is too large." }, 413);
          const action = String(body.action || "");

          if (action === "cron") {
            if (!env.cronSecret) return json({ ok: false, error: "Scheduler secret is not configured." }, 503);
            if (!safeEqual(request.headers.get("x-mission-control-cron") || "", env.cronSecret)) return json({ ok: false, error: "Unauthorized." }, 401);
            try { return json({ ok: true, ...(await m.deliverAuto(env)) }); }
            catch (e) { return json({ ok: false, sent: false, error: e instanceof Error ? e.message : String(e) }, 200); }
          }

          if (!sameOrigin(request)) return json({ ok: false, error: "Cross-site request refused." }, 403);

          if (action === "health" || action === "snapshot-local") {
            const { CloudflareAccessError, requireCloudflareViewer } = await import("@/lib/cloudflareAccess.server");
            const { readCloudflareRuntimeEnv } = await import("@/lib/cloudflareRuntimeEnv.server");
            try {
              await requireCloudflareViewer(request, await readCloudflareRuntimeEnv());
            } catch (e) {
              // Refused without detail; answered 200 so a locked device or a preview logs no error.
              const notConfigured = e instanceof CloudflareAccessError && e.code === "not_configured";
              return json({ ok: false, code: notConfigured ? "access-not-configured" : "access-required", error: e instanceof Error ? e.message : "Access check failed." });
            }
            if (action === "health") return json(await m.senderHealth(env));
            if (!env.kv || !env.cronSecret)
              return json({ ok: false, code: "not-configured", error: "The email's data copy is only kept on the live site with DIGEST_CRON_SECRET set." });
            return json(await m.storeLocalSnapshot(env, body.records, body.timeZone, { health: body.health, lastPullAt: body.lastPullAt }));
          }

          if (action === "connect") {
            const code = optStr(body.code) || "";
            if (!code || code.length > 2048) return json({ ok: false, error: "Missing Google sign-in code." }, 400);
            return json(await m.connectOwner(env, { code, clientId: optStr(body.clientId), timeZone: optStr(body.timeZone), sendHour: optNum(body.sendHour) }));
          }

          const bearer = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
          if (!bearer) return json({ ok: false, error: "Sign in with Google first." }, 401);
          const email = await m.verifiedGoogleEmail(bearer);
          if (!m.isAllowedOwner(env, email)) return json({ ok: false, error: `${email} isn't allowed to manage the daily email.` }, 403);

          switch (action) {
            case "status":
              return json(await m.briefingStatus(env));
            case "snapshot":
              return json(await m.storeSnapshot(env, bearer, body.timeZone, { health: body.health }));
            case "app-password": {
              const password = optStr(body.password);
              if (!password || password.length > 64) return json({ ok: false, error: "Paste the 16-letter app password." }, 400);
              await m.saveAppPassword(env, email, password);
              await m.saveSchedule(env, { enabled: true, timeZone: optStr(body.timeZone), sendHour: optNum(body.sendHour) });
              await m.storeSnapshot(env, bearer, body.timeZone).catch(() => undefined);
              return json(await m.briefingStatus(env));
            }
            case "settings": {
              const status = await m.briefingStatus(env);
              const changes = { enabled: optBool(body.enabled), sendHour: optNum(body.sendHour), timeZone: optStr(body.timeZone) };
              if (status.mode === "google") return json(await m.updateSettings(env, changes));
              await m.saveSchedule(env, changes);
              return json(await m.briefingStatus(env));
            }
            case "disconnect": {
              const status = await m.briefingStatus(env);
              if (status.mode === "google") await m.disconnectOwner(env);
              else await m.removeAppPassword(env);
              return json(await m.briefingStatus(env));
            }
            case "preview": {
              const tz = m.validTimeZone(body.timeZone) || "Europe/Athens";
              const composed = await m.composeBriefing(bearer, tz);
              return json({ ok: true, subject: composed.subject, html: composed.html, recordCount: composed.recordCount });
            }
            case "send-now": {
              const status = await m.briefingStatus(env);
              if (status.mode === "google" && status.connected && !status.needsReconnect)
                return json({ ok: true, ...(await m.deliverStored(env, { force: true })), via: "saved-connection" });
              if (status.mode === "app-password" && status.connected) {
                await m.storeSnapshot(env, bearer, body.timeZone).catch(() => undefined);
                return json({ ok: true, ...(await m.deliverViaAppPassword(env, { force: true })), via: "app-password" });
              }
              // Not set up yet: send with this browser's own Google sign-in.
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
          if (e && typeof e === "object" && (e as Error).name !== "Error" && "kind" in (e as object))
            return json({ ok: false, error: (e as Error).message }, 502);
          return json({ ok: false, error: "The daily email service hit an unexpected problem." }, 500);
        }
      },
    },
  },
});
