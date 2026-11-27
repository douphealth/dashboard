/**
 * Morning briefing delivery (server only).
 *
 * One owner connects once with Google (offline access). The long-lived Google
 * grant is encrypted with a server-only key and kept in the Cloudflare KV
 * binding MC_BRIEFING_KV. Every scheduled tick reads the owner's private Drive
 * backup (all Mission Control data) and today's Google Calendar, builds the
 * briefing for the owner's local day and sends it from their own Gmail.
 * Nothing here is ever returned to the browser except non-secret status.
 */
import * as React from "react";
import { render } from "@react-email/render";
import { mergeRemoteRecords, parseBackup, type RemoteRecords } from "@/lib/cloudSyncProtocol";
import {
  BRIEFING_DEFAULT_HOUR, BRIEFING_DEFAULT_TIMEZONE, BRIEFING_RECIPIENT, BRIEFING_RETRY_HOURS, addDaysISO, briefingDue,
  briefingPlainText, briefingSubject, buildMorningBriefing, sourceFromBackupRecords, zonedMidnightUtc,
  zonedParts, type BriefingCalendarEvent, type MorningBriefing,
} from "@/lib/morningBriefing/model";
import { trendTopUpCandidates } from "@/lib/briefingTrendsTopUp.server";
import { MorningBriefingEmail } from "@/lib/email-templates/morning-briefing";
import { cloudflareSmtpConnect, normalizeAppPassword, smtpSend, SmtpError, type SmtpConnect } from "@/lib/morningBriefing/smtp";
import { buildCollectConfig } from "@/lib/backgroundJobs/config";
import { collectedAlerts, collectedNews, mergeCollectedIntoSource } from "@/lib/backgroundJobs/briefingMerge";
import { COLLECT_CONFIG_KEY, JOB_NAMES, collectedKey, type CollectedBundle } from "@/lib/backgroundJobs/results";

export const BRIEFING_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/drive.appdata",
  "https://www.googleapis.com/auth/calendar.readonly",
];
const REQUIRED_SCOPES = BRIEFING_SCOPES.slice(2, 4);
const CONFIG_KEY = "owner-config:v1";
const STATE_KEY = "delivery-state:v1";

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface BriefingEnv {
  kv: KVLike | null;
  cronSecret: string;
  clientId: string;
  clientSecret: string;
  adminEmails: string[];
}

export interface OwnerConfig {
  email: string;
  refreshToken: string;
  scopes: string[];
  timeZone: string;
  sendHour: number;
  enabled: boolean;
  connectedAt: string;
}

export interface DeliveryState {
  lastSentDate?: string;
  lastSentAt?: string;
  lastSubject?: string;
  lastAttemptAt?: string;
  lastError?: string;
  /** Machine-readable cause of lastError, e.g. "secret_mismatch". */
  lastErrorCode?: string;
  needsReconnect?: boolean;
  attemptsDate?: string;
  attempts?: number;
}

/**
 * Proof of life from the scheduled sender. Plain JSON (never secrets), written on
 * every run, so the site can tell a quiet morning from a sender that never runs.
 */
export interface SenderHeartbeat {
  at: string;
  /** Commit the Worker was deployed from (BUILD_SHA), when known. */
  build: string | null;
  /** "sent", "too-early", "already-sent", ... or the error code of a failed run. */
  reason: string;
  sent: boolean;
  error: string | null;
}
const HEARTBEAT_KEY = "sender-heartbeat:v1";
/** The Worker runs at least hourly; two hours without a heartbeat means it is not running. */
export const SENDER_HEALTHY_MS = 2 * 3_600_000;
/** Runs that end without sending for an ordinary reason. Anything else is a failure. */
const QUIET_REASONS = new Set(["sent", "too-early", "already-sent", "disabled", "window-closed", "not-set-up", "not-connected", "too-many-attempts"]);
const SECRET_CODES = new Set(["secret_mismatch", "worker-missing-secret"]);
const MISSING_SECRET_MESSAGE =
  "The email sender has no DIGEST_CRON_SECRET, so it cannot open the saved Gmail password. Set it on the Worker to the same value as on the site.";
const SECRET_MISMATCH_MESSAGE =
  "The email sender cannot open the saved Gmail password: its DIGEST_CRON_SECRET differs from the site's. Set the Worker's secret to the site's value.";

export class BriefingError extends Error {
  constructor(message: string, public code: string, public status = 400) { super(message); }
}

// ─── Environment ─────────────────────────────────────────────────────────────

export async function readBriefingEnv(): Promise<BriefingEnv> {
  const { readCloudflareRuntimeEnv } = await import("@/lib/cloudflareRuntimeEnv.server");
  const env = await readCloudflareRuntimeEnv();
  let kv: KVLike | null = null;
  try {
    const moduleName = "cloudflare:workers";
    const native: any = await import(/* @vite-ignore */ moduleName);
    const binding = native?.env?.MC_BRIEFING_KV;
    if (binding && typeof binding.get === "function" && typeof binding.put === "function") kv = binding as KVLike;
  } catch { /* not on Cloudflare (local dev / tests) */ }
  const admins = (env.MC_ADMIN_EMAILS || "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return {
    kv,
    cronSecret: (env.DIGEST_CRON_SECRET || "").trim(),
    clientId: (env.GOOGLE_OAUTH_CLIENT_ID || env.VITE_GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID || "").trim(),
    clientSecret: (env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim(),
    adminEmails: [...new Set([BRIEFING_RECIPIENT, ...admins])],
  };
}

export function isAllowedOwner(env: Pick<BriefingEnv, "adminEmails">, email: string) {
  return env.adminEmails.includes(email.trim().toLowerCase());
}

// ─── Encryption of the stored Google grant ───────────────────────────────────

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function vaultKey(secret: string) {
  if (secret.length < 16) throw new BriefingError("The server's scheduler secret is missing.", "not_configured", 503);
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`mission-control/morning-briefing/v1/${secret}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function sealConfig(cfg: OwnerConfig, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await vaultKey(secret), enc.encode(JSON.stringify(cfg))));
  return `v1.${b64(iv)}.${b64(data)}`;
}
export async function openConfig(sealed: string, secret: string): Promise<OwnerConfig> {
  const [v, iv, data] = sealed.split(".");
  if (v !== "v1" || !iv || !data) throw new BriefingError("Stored connection is unreadable — reconnect.", "reconnect", 409);
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await vaultKey(secret), unb64(data));
    return JSON.parse(dec.decode(plain)) as OwnerConfig;
  } catch {
    throw new BriefingError("Stored connection can't be opened (the server key changed) — reconnect.", "reconnect", 409);
  }
}

async function loadConfig(env: BriefingEnv): Promise<OwnerConfig | null> {
  if (!env.kv) return null;
  const raw = await env.kv.get(CONFIG_KEY);
  return raw ? openConfig(raw, env.cronSecret) : null;
}
async function saveConfig(env: BriefingEnv, cfg: OwnerConfig) {
  if (!env.kv) throw new BriefingError("Automatic sending is only available on the live site.", "no_storage", 503);
  await env.kv.put(CONFIG_KEY, await sealConfig(cfg, env.cronSecret));
}
async function loadState(env: BriefingEnv): Promise<DeliveryState> {
  if (!env.kv) return {};
  try { return JSON.parse((await env.kv.get(STATE_KEY)) || "{}") as DeliveryState; } catch { return {}; }
}
async function saveState(env: BriefingEnv, state: DeliveryState) {
  if (env.kv) await env.kv.put(STATE_KEY, JSON.stringify(state));
}
/** Record why the sender could not run, where the site's status shows it. Plain JSON only. */
async function recordSenderError(env: BriefingEnv, now: Date, error: unknown) {
  if (!env.kv) return;
  const state = await loadState(env);
  await saveState(env, {
    ...state, lastAttemptAt: now.toISOString(),
    lastError: error instanceof Error ? error.message : String(error),
    lastErrorCode: error instanceof BriefingError ? error.code : undefined,
  });
}
export async function loadHeartbeat(env: BriefingEnv): Promise<SenderHeartbeat | null> {
  if (!env.kv) return null;
  try {
    const value = JSON.parse((await env.kv.get(HEARTBEAT_KEY)) || "null") as SenderHeartbeat | null;
    return value && typeof value.at === "string" ? value : null;
  } catch { return null; }
}

// ─── Google ──────────────────────────────────────────────────────────────────

async function googleJson<T>(url: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 600);
    const lower = body.toLowerCase();
    if (res.status === 403 && /accessnotconfigured|service_disabled|has not been used|is disabled/.test(lower)) {
      const api = url.includes("gmail") ? "Gmail API" : url.includes("calendar") ? "Google Calendar API" : "Google Drive API";
      throw new BriefingError(`The ${api} is switched off in your Google Cloud project. Turn it on, then try again.`, "api_disabled", 502);
    }
    if (res.status === 401) throw new BriefingError("Google rejected the sign-in. Reconnect the daily email.", "reconnect", 401);
    if (res.status === 403 && /insufficient|scope/.test(lower)) throw new BriefingError("Google didn't grant every permission the email needs. Reconnect and tick all boxes.", "scope_missing", 403);
    throw new BriefingError(`Google request failed (${res.status}).`, "google_error", 502);
  }
  return res.json() as Promise<T>;
}

export async function verifiedGoogleEmail(accessToken: string): Promise<string> {
  const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new BriefingError("Google sign-in could not be verified.", "unauthorized", 401);
  const p = (await res.json()) as { email?: string; email_verified?: boolean };
  const email = p.email?.trim().toLowerCase();
  if (!email || p.email_verified === false) throw new BriefingError("Your Google account has no verified email.", "unauthorized", 401);
  return email;
}

export async function exchangeCode(env: BriefingEnv, code: string) {
  if (!env.clientId || !env.clientSecret) throw new BriefingError("The server is missing the Google app secret.", "not_configured", 503);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env.clientId, client_secret: env.clientSecret, redirect_uri: "postmessage", grant_type: "authorization_code" }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; error?: string };
  if (!res.ok || !body.access_token) {
    if (body.error === "invalid_client") throw new BriefingError("The Google app secret on the server doesn't match the Google app this site uses.", "invalid_client", 503);
    throw new BriefingError("Google didn't accept the sign-in. Please try again.", "exchange_failed", 400);
  }
  return { accessToken: body.access_token, refreshToken: body.refresh_token || "", scopes: (body.scope || "").split(/\s+/).filter(Boolean) };
}

export async function refreshAccessToken(env: BriefingEnv, refreshToken: string): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: env.clientId, client_secret: env.clientSecret, grant_type: "refresh_token" }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!res.ok || !body.access_token) {
    if (body.error === "invalid_grant") throw new BriefingError("Google access for the daily email expired or was removed. Reconnect it in Settings.", "reconnect", 401);
    if (body.error === "invalid_client") throw new BriefingError("The Google app secret on the server doesn't match the Google app.", "invalid_client", 503);
    throw new BriefingError("Google sign-in refresh failed.", "google_error", 502);
  }
  return body.access_token;
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";
export async function readDriveRecords(accessToken: string): Promise<RemoteRecords> {
  const files: { id: string }[] = [];
  let pageToken: string | undefined;
  do {
    const q = new URLSearchParams({ spaces: "appDataFolder", pageSize: "100", fields: "nextPageToken,files(id,name)",
      q: "trashed=false and (name='mission-control-sync-v1.json' or name contains 'mission-control-sync-v2-')" });
    if (pageToken) q.set("pageToken", pageToken);
    const page = await googleJson<{ files?: { id: string }[]; nextPageToken?: string }>(`${DRIVE}?${q}`, accessToken);
    files.push(...(page.files || []));
    pageToken = page.nextPageToken;
  } while (pageToken && files.length < 200);
  const snapshots: RemoteRecords[] = [];
  for (let i = 0; i < files.length; i += 4) {
    const group = await Promise.all(files.slice(i, i + 4).map(async (f) => {
      try { return parseBackup(await googleJson<unknown>(`${DRIVE}/${encodeURIComponent(f.id)}?alt=media`, accessToken)).records; }
      catch (e) { if (e instanceof BriefingError) throw e; return {} as RemoteRecords; }
    }));
    snapshots.push(...group);
  }
  return mergeRemoteRecords(...snapshots);
}

export async function readTodayCalendar(accessToken: string, timeZone: string, now: Date): Promise<BriefingCalendarEvent[] | null> {
  try {
    const today = zonedParts(now, timeZone).date;
    const timeMin = zonedMidnightUtc(today, timeZone).toISOString();
    const timeMax = zonedMidnightUtc(addDaysISO(today, 1), timeZone).toISOString();
    const list = await googleJson<{ items?: { id: string; summary?: string; summaryOverride?: string; selected?: boolean; hidden?: boolean; primary?: boolean }[] }>(
      "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader&maxResults=50", accessToken);
    const calendars = (list.items || []).filter((c) => !c.hidden && (c.selected || c.primary)).slice(0, 25);
    const out: BriefingCalendarEvent[] = [];
    for (let i = 0; i < calendars.length; i += 6) {
      const group = await Promise.all(calendars.slice(i, i + 6).map(async (c) => {
        const q = new URLSearchParams({ timeMin, timeMax, singleEvents: "true", orderBy: "startTime", maxResults: "50", timeZone });
        try {
          const r = await googleJson<{ items?: any[] }>(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(c.id)}/events?${q}`, accessToken);
          return (r.items || []).filter((e) => e && e.status !== "cancelled").map((e): BriefingCalendarEvent => {
            const s = e.start?.dateTime ? zonedParts(new Date(e.start.dateTime), timeZone) : null;
            const en = e.end?.dateTime ? zonedParts(new Date(e.end.dateTime), timeZone) : null;
            const fmt = (p: { hour: number; minute: number }) => `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
            const startsToday = !s || s.date === today;
            return {
              id: String(e.id || ""),
              title: String(e.summary || "(no title)").slice(0, 140),
              allDay: !s || !startsToday,
              start: s && startsToday ? fmt(s) : undefined,
              end: en && en.date === today ? fmt(en) : undefined,
              calendar: c.primary ? undefined : String(c.summaryOverride || c.summary || "").slice(0, 40) || undefined,
              location: typeof e.location === "string" ? e.location.slice(0, 80) : undefined,
            };
          });
        } catch { return []; }
      }));
      out.push(...group.flat());
    }
    const seen = new Set<string>();
    return out.filter((e) => { const k = `${e.title}|${e.start || "all"}`; if (seen.has(k)) return false; seen.add(k); return true; });
  } catch {
    return null;
  }
}

function base64Url(value: string) {
  const bytes = enc.encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
const mimeWord = (s: string) => `=?UTF-8?B?${b64(enc.encode(s))}?=`;

export function buildMime(from: string, to: string, subject: string, text: string, html: string, boundary: string) {
  const safe = (s: string) => s.replace(/[\r\n]+/g, " ");
  return [
    `From: ${mimeWord("Mission Control")} <${safe(from)}>`,
    `To: ${safe(to)}`,
    `Subject: ${mimeWord(safe(subject))}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${boundary}@mission-control>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(enc.encode(text)).replace(/(.{76})/g, "$1\r\n"),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(enc.encode(html)).replace(/(.{76})/g, "$1\r\n"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

// ─── Briefing pipeline ───────────────────────────────────────────────────────

export async function composeBriefing(accessToken: string, timeZone: string, now = new Date()) {
  const [records, calendar, calendarTomorrow] = await Promise.all([
    readDriveRecords(accessToken), readTodayCalendar(accessToken, timeZone, now), readTodayCalendar(accessToken, timeZone, new Date(now.getTime() + 86_400_000)),
  ]);
  const source = sourceFromBackupRecords(records);
  const extraNews = await trendTopUpCandidates(source.feedSources ?? [], { now }).catch(() => []);
  const briefing = buildMorningBriefing(source, { now, timeZone, calendar, calendarTomorrow, dataAsOf: now.toISOString(), extraNews });
  const html = await render(React.createElement(MorningBriefingEmail, { briefing }));
  return { briefing, html, text: briefingPlainText(briefing), subject: briefingSubject(briefing), recordCount: Object.keys(records).length };
}

export async function sendBriefing(accessToken: string, fromEmail: string, composed: { subject: string; text: string; html: string }) {
  const boundary = `mc_${crypto.randomUUID().replace(/-/g, "")}`;
  const raw = buildMime(fromEmail, BRIEFING_RECIPIENT, composed.subject, composed.text, composed.html, boundary);
  await googleJson("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", accessToken, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw: base64Url(raw) }),
  });
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export async function connectOwner(env: BriefingEnv, input: { code: string; clientId?: string; timeZone?: string; sendHour?: number }) {
  if (!env.kv) throw new BriefingError("Automatic sending is only available on the live site.", "no_storage", 503);
  if (!env.cronSecret) throw new BriefingError("The server's scheduler secret is missing.", "not_configured", 503);
  if (input.clientId && env.clientId && input.clientId !== env.clientId)
    throw new BriefingError("This browser uses a different Google app than the server. Clear the custom Google Client ID in Settings and try again.", "client_mismatch", 409);
  const grant = await exchangeCode(env, input.code);
  const email = await verifiedGoogleEmail(grant.accessToken);
  if (!isAllowedOwner(env, email)) throw new BriefingError(`${email} isn't allowed to set up the daily email.`, "forbidden", 403);
  const missing = REQUIRED_SCOPES.filter((s) => !grant.scopes.includes(s));
  if (missing.length) throw new BriefingError("Google didn't grant Gmail sending and Mission Control data access. Try again and tick every box.", "scope_missing", 403);
  const previous = await loadConfig(env).catch(() => null);
  const refreshToken = grant.refreshToken || (previous?.email === email ? previous.refreshToken : "");
  if (!refreshToken) throw new BriefingError("Google didn't give long-term access. Open myaccount.google.com/permissions, remove Mission Control, then connect again.", "no_refresh_token", 409);
  const cfg: OwnerConfig = {
    email, refreshToken, scopes: grant.scopes,
    timeZone: validTimeZone(input.timeZone) || previous?.timeZone || BRIEFING_DEFAULT_TIMEZONE,
    sendHour: validHour(input.sendHour) ?? previous?.sendHour ?? BRIEFING_DEFAULT_HOUR,
    enabled: true,
    connectedAt: new Date().toISOString(),
  };
  await saveConfig(env, cfg);
  const state = await loadState(env);
  await saveState(env, { ...state, needsReconnect: false, lastError: undefined });
  return publicStatus(env, cfg, { ...state, needsReconnect: false, lastError: undefined }, new Date(), await loadHeartbeat(env));
}

export function validTimeZone(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz || tz.length > 64) return null;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return null; }
}
export function validHour(h: unknown): number | null {
  const n = Number(h);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
}

/**
 * What the scheduled sender did (or failed to do), for Settings and Today. `active` means an
 * email is expected (connected and switched on); only then is a silent sender a problem.
 */
export function senderView(
  schedule: { enabled: boolean; sendHour: number; timeZone: string },
  state: DeliveryState,
  heartbeat: SenderHeartbeat | null,
  now: Date,
  active: boolean,
) {
  const age = heartbeat ? now.getTime() - Date.parse(heartbeat.at) : NaN;
  const senderHealthy = Number.isFinite(age) && age > -5 * 60_000 && age < SENDER_HEALTHY_MS;
  const local = zonedParts(now, schedule.timeZone);
  const attemptedToday = !!state.lastAttemptAt && zonedParts(new Date(state.lastAttemptAt), schedule.timeZone).date === local.date;
  const todayOutcome: "sent" | "failed" | "skipped" | "pending" | "off" =
    state.lastSentDate === local.date ? "sent"
      : !schedule.enabled ? "off"
        : attemptedToday && !!state.lastError && local.hour >= schedule.sendHour ? "failed"
          : local.hour >= schedule.sendHour + BRIEFING_RETRY_HOURS ? "skipped"
            : "pending";
  let problem: string | null = null;
  if (active && !heartbeat)
    problem = "The email sender (the Cloudflare Worker) has never checked in, so no email is sent automatically. Deploy it and give it the same DIGEST_CRON_SECRET as the site.";
  else if (active && heartbeat && !senderHealthy) {
    const hours = Math.max(1, Math.round(age / 3_600_000));
    problem = `The email sender has not checked in since ${heartbeat.at.slice(0, 16).replace("T", " ")} UTC (${hours} h ago), so no email is sent automatically.`;
  } else if (active && heartbeat?.error && !QUIET_REASONS.has(heartbeat.reason)) problem = heartbeat.error;
  return {
    senderHealthy,
    heartbeat: heartbeat ? { at: heartbeat.at, build: heartbeat.build, reason: heartbeat.reason, sent: heartbeat.sent, error: heartbeat.error } : null,
    todayOutcome,
    senderProblem: problem,
  };
}

export function publicStatus(env: BriefingEnv, cfg: OwnerConfig | null, state: DeliveryState, now = new Date(), heartbeat: SenderHeartbeat | null = null) {
  const tz = cfg?.timeZone || BRIEFING_DEFAULT_TIMEZONE;
  const hour = cfg?.sendHour ?? BRIEFING_DEFAULT_HOUR;
  const local = zonedParts(now, tz);
  const nextDate = state.lastSentDate === local.date || local.hour >= hour ? addDaysISO(local.date, 1) : local.date;
  const sender = senderView({ enabled: cfg?.enabled ?? false, sendHour: hour, timeZone: tz }, state, heartbeat, now, !!cfg?.enabled);
  return {
    ok: true,
    automaticAvailable: !!env.kv,
    serverReady: !!env.kv && !!env.cronSecret && !!env.clientId && !!env.clientSecret,
    missing: [
      !env.kv && "storage",
      !env.cronSecret && "scheduler secret",
      !env.clientSecret && "Google app secret",
      !env.clientId && "Google app ID",
    ].filter(Boolean) as string[],
    connected: !!cfg,
    connectedEmail: cfg?.email || null,
    recipient: BRIEFING_RECIPIENT,
    enabled: cfg?.enabled ?? false,
    sendHour: hour,
    timeZone: tz,
    nextSend: cfg?.enabled ? `${nextDate} ${String(hour).padStart(2, "0")}:00` : null,
    lastSentAt: state.lastSentAt || null,
    lastSubject: state.lastSubject || null,
    lastAttemptAt: state.lastAttemptAt || null,
    lastError: state.lastError || sender.senderProblem || null,
    needsReconnect: !!state.needsReconnect,
    ...sender,
  };
}

export async function ownerStatus(env: BriefingEnv, now = new Date()) {
  let cfg: OwnerConfig | null = null;
  const state = await loadState(env);
  const heartbeat = await loadHeartbeat(env);
  try { cfg = await loadConfig(env); } catch (e) { return { ...publicStatus(env, null, state, now, heartbeat), needsReconnect: true, lastError: (e as Error).message }; }
  return publicStatus(env, cfg, state, now, heartbeat);
}

export async function updateSettings(env: BriefingEnv, changes: { enabled?: boolean; sendHour?: number; timeZone?: string }) {
  const cfg = await loadConfig(env);
  if (!cfg) throw new BriefingError("Connect the daily email first.", "not_connected", 409);
  const next: OwnerConfig = {
    ...cfg,
    enabled: typeof changes.enabled === "boolean" ? changes.enabled : cfg.enabled,
    sendHour: validHour(changes.sendHour) ?? cfg.sendHour,
    timeZone: validTimeZone(changes.timeZone) || cfg.timeZone,
  };
  await saveConfig(env, next);
  return publicStatus(env, next, await loadState(env), new Date(), await loadHeartbeat(env));
}

export async function disconnectOwner(env: BriefingEnv) {
  const cfg = await loadConfig(env).catch(() => null);
  if (cfg?.refreshToken) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(cfg.refreshToken)}`, { method: "POST" }).catch(() => undefined);
  if (env.kv) await env.kv.delete(CONFIG_KEY);
  return publicStatus(env, null, await loadState(env), new Date(), await loadHeartbeat(env));
}

/** Deliver for the stored owner. `force` ignores the clock (Send now). */
export async function deliverStored(env: BriefingEnv, opts: { force?: boolean; now?: Date } = {}) {
  const now = opts.now || new Date();
  const cfg = await loadConfig(env);
  if (!cfg) return { sent: false, reason: "not-connected" };
  const state = await loadState(env);
  const due = briefingDue(now, cfg, state);
  if (!opts.force && !due.due) return { sent: false, reason: due.reason };
  const attempts = state.attemptsDate === due.localDate ? (state.attempts || 0) + 1 : 1;
  const base: DeliveryState = { ...state, lastAttemptAt: now.toISOString(), attemptsDate: due.localDate, attempts };
  await saveState(env, base);
  try {
    const token = await refreshAccessToken(env, cfg.refreshToken);
    const composed = await composeBriefing(token, cfg.timeZone, now);
    await sendBriefing(token, cfg.email, composed);
    await saveState(env, { ...base, lastSentDate: due.localDate, lastSentAt: new Date().toISOString(), lastSubject: composed.subject, lastError: undefined, needsReconnect: false });
    return { sent: true, reason: "sent", subject: composed.subject };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await saveState(env, { ...base, lastError: message, needsReconnect: e instanceof BriefingError && (e.code === "reconnect" || e.code === "scope_missing") });
    throw e;
  }
}

// ─── Gmail app-password mode ─────────────────────────────────────────────────
// Needs no Google Cloud app and no outside service: the owner pastes a Gmail
// "app password" once; it is encrypted with the server-only scheduler secret.
// The hourly Worker (workers/morning-briefing-cron) runs this itself, reading
// the same KV namespace, so Cloudflare Access in front of the site can't block it.
// Mission Control data and the next days' calendar come from an encrypted
// snapshot the owner's browser refreshes whenever the app is open.

const SNAPSHOT_KEY = "records-snapshot:v2";
const SCHEDULE_KEY = "schedule:v1";
const MAIL_KEY = "gmail-app-password:v1";
export interface Schedule { enabled: boolean; sendHour: number; timeZone: string }
interface MailConfig { email: string; appPassword: string; savedAt: string }
export interface BriefingSnapshot { at: string; timeZone: string; records: RemoteRecords; calendar: Record<string, BriefingCalendarEvent[]> }

/** Seal any value with the scheduler secret (AES-GCM), as the snapshot and collected results are. */
export async function sealJson(value: unknown, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await vaultKey(secret), enc.encode(JSON.stringify(value))));
  return `v1.${b64(iv)}.${b64(data)}`;
}
export async function openJson<T>(sealed: string, secret: string): Promise<T> {
  const [, iv, data] = sealed.split(".");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv || "") }, await vaultKey(secret), unb64(data || ""));
  return JSON.parse(dec.decode(plain)) as T;
}
function needKv(env: BriefingEnv): KVLike {
  if (!env.kv) throw new BriefingError("Automatic sending is only available on the live site.", "no_storage", 503);
  return env.kv;
}

export async function loadSchedule(env: BriefingEnv): Promise<Schedule> {
  const fallback = { enabled: true, sendHour: BRIEFING_DEFAULT_HOUR, timeZone: BRIEFING_DEFAULT_TIMEZONE };
  if (!env.kv) return fallback;
  try { return { ...fallback, ...(JSON.parse((await env.kv.get(SCHEDULE_KEY)) || "{}") as Partial<Schedule>) }; } catch { return fallback; }
}
export async function saveSchedule(env: BriefingEnv, changes: Partial<Schedule>) {
  const cur = await loadSchedule(env);
  const next: Schedule = {
    enabled: typeof changes.enabled === "boolean" ? changes.enabled : cur.enabled,
    sendHour: validHour(changes.sendHour) ?? cur.sendHour,
    timeZone: validTimeZone(changes.timeZone) || cur.timeZone,
  };
  await needKv(env).put(SCHEDULE_KEY, JSON.stringify(next));
  return next;
}

/**
 * No saved password → null ("not set up"). A saved one this server cannot open is
 * a configuration fault, not "not set up": a missing or different scheduler secret.
 */
async function loadMail(env: BriefingEnv): Promise<MailConfig | null> {
  const raw = env.kv ? await env.kv.get(MAIL_KEY) : null;
  if (!raw) return null;
  return openSealed<MailConfig>(raw, env.cronSecret);
}
async function openSealed<T>(raw: string, secret: string): Promise<T> {
  if (secret.length < 16) throw new BriefingError(MISSING_SECRET_MESSAGE, "worker-missing-secret", 503);
  try { return await openJson<T>(raw, secret); }
  catch { throw new BriefingError(SECRET_MISMATCH_MESSAGE, "secret_mismatch", 503); }
}

/** Verify the app password with Gmail (sign-in only, nothing sent), then store it encrypted. */
export async function saveAppPassword(env: BriefingEnv, email: string, password: unknown, connect?: SmtpConnect) {
  const kv = needKv(env);
  if (!env.cronSecret) throw new BriefingError("The server's scheduler secret is missing.", "not_configured", 503);
  const appPassword = normalizeAppPassword(password);
  if (!appPassword) throw new BriefingError("That isn't a Google app password — it's 16 letters, like “abcd efgh ijkl mnop”.", "bad_password", 400);
  try {
    await smtpSend(connect || (await cloudflareSmtpConnect()), { user: email, pass: appPassword }, { verifyOnly: true });
  } catch (e) {
    if (e instanceof SmtpError) throw new BriefingError(e.message, e.kind === "auth" ? "bad_password" : "smtp", e.kind === "auth" ? 400 : 502);
    throw e;
  }
  await kv.put(MAIL_KEY, await sealJson({ email, appPassword, savedAt: new Date().toISOString() } satisfies MailConfig, env.cronSecret));
  const state = await loadState(env);
  await saveState(env, { ...state, lastError: undefined, needsReconnect: false });
}
export async function removeAppPassword(env: BriefingEnv) { await needKv(env).delete(MAIL_KEY); }

/** Owner's browser token → private Drive backup + calendar for today and the next two days → encrypted copy. */
export async function storeSnapshot(env: BriefingEnv, accessToken: string, timeZone?: unknown) {
  const kv = needKv(env);
  const tz = validTimeZone(timeZone) || (await loadSchedule(env)).timeZone;
  const now = new Date();
  const [records, ...days] = await Promise.all([
    readDriveRecords(accessToken),
    ...[0, 1, 2].map((d) => readTodayCalendar(accessToken, tz, new Date(now.getTime() + d * 86_400_000))),
  ]);
  const calendar: Record<string, BriefingCalendarEvent[]> = {};
  days.forEach((events, d) => { if (events) calendar[addDaysISO(zonedParts(now, tz).date, d)] = events as BriefingCalendarEvent[]; });
  const snap: BriefingSnapshot = { at: now.toISOString(), timeZone: tz, records: records as RemoteRecords, calendar };
  await kv.put(SNAPSHOT_KEY, await sealJson(snap, env.cronSecret));
  // What the Worker may collect while the app is closed (names, URLs and rule settings only).
  await kv.put(COLLECT_CONFIG_KEY, await sealJson(buildCollectConfig(records as RemoteRecords, now), env.cronSecret));
  return { ok: true, recordCount: Object.keys(records as RemoteRecords).length, calendarDays: Object.keys(calendar).length };
}
async function loadSnapshot(env: BriefingEnv): Promise<BriefingSnapshot | null> {
  const raw = env.kv ? await env.kv.get(SNAPSHOT_KEY) : null;
  if (!raw) return null;
  return openSealed<BriefingSnapshot>(raw, env.cronSecret);
}

/** What the Worker collected while the app was closed; a payload that cannot be opened is skipped. */
export async function loadCollected(env: BriefingEnv): Promise<CollectedBundle> {
  const bundle: CollectedBundle = {};
  if (!env.kv || env.cronSecret.length < 16) return bundle;
  for (const job of JOB_NAMES) {
    const raw = await env.kv.get(collectedKey(job));
    (bundle as Record<string, unknown>)[job] = raw ? await openJson(raw, env.cronSecret).catch(() => null) : null;
  }
  return bundle;
}

export async function composeFromSnapshot(snap: BriefingSnapshot | null, timeZone: string, now = new Date(), collected: CollectedBundle | null = null) {
  const today = zonedParts(now, timeZone).date;
  const cal = snap?.calendar || {};
  const source = mergeCollectedIntoSource(sourceFromBackupRecords(snap?.records || {}), collected);
  // Stories the Worker read in the last 12 hours stand in for reading feeds now.
  const extraNews = collectedNews(collected, now) ?? await trendTopUpCandidates(source.feedSources ?? [], { now }).catch(() => []);
  const briefing = buildMorningBriefing(source, {
    now, timeZone, extraNews, alerts: collectedAlerts(collected, source, now),
    calendar: cal[today] ?? null,
    calendarTomorrow: cal[addDaysISO(today, 1)] ?? null,
    dataAsOf: snap?.at,
  });
  const html = await render(React.createElement(MorningBriefingEmail, { briefing }));
  return { briefing, html, text: briefingPlainText(briefing), subject: briefingSubject(briefing) };
}

/** Unified status for Settings (app password mode, or a saved Google grant if one exists). */
export async function briefingStatus(env: BriefingEnv, now = new Date()) {
  const cfg = await loadConfig(env).catch(() => null);
  if (cfg?.refreshToken && env.clientSecret) return { ...(await ownerStatus(env, now)), mode: "google" as const, snapshotAt: null as string | null, missing: [] as string[] };
  const sched = await loadSchedule(env);
  const state = await loadState(env);
  const heartbeat = await loadHeartbeat(env);
  // A password this server cannot open reads as "not connected": saving it again fixes it.
  const mail = await loadMail(env).catch(() => null);
  const snap = await loadSnapshot(env).catch(() => null);
  const local = zonedParts(now, sched.timeZone);
  const nextDate = state.lastSentDate === local.date || local.hour >= sched.sendHour ? addDaysISO(local.date, 1) : local.date;
  const ready = !!env.kv && !!env.cronSecret;
  const sender = senderView(sched, state, heartbeat, now, !!mail && sched.enabled);
  return {
    ok: true, mode: "app-password" as const,
    automaticAvailable: !!env.kv, serverReady: ready,
    missing: [!env.kv && "storage", !env.cronSecret && "scheduler secret"].filter(Boolean) as string[],
    connected: !!mail, connectedEmail: mail?.email || null, recipient: BRIEFING_RECIPIENT,
    enabled: sched.enabled, sendHour: sched.sendHour, timeZone: sched.timeZone,
    nextSend: mail && sched.enabled ? `${nextDate} ${String(sched.sendHour).padStart(2, "0")}:00` : null,
    lastSentAt: state.lastSentAt || null, lastSubject: state.lastSubject || null,
    lastAttemptAt: state.lastAttemptAt || null,
    lastError: state.lastError || sender.senderProblem || null, needsReconnect: !!state.needsReconnect,
    snapshotAt: snap?.at || null,
    ...sender,
  };
}

/** Sender health for Today (owner-gated route action): no Google token needed. */
export async function senderHealth(env: BriefingEnv, now = new Date()) {
  const status = await briefingStatus(env, now);
  const active = status.connected && status.enabled;
  return {
    ok: true,
    active,
    senderHealthy: status.senderHealthy,
    heartbeat: status.heartbeat,
    todayOutcome: status.todayOutcome,
    lastSentAt: status.lastSentAt,
    lastAttemptAt: status.lastAttemptAt,
    // Only something the owner must act on; a paused or unset email is not a problem.
    problem: active ? status.senderProblem || (status.todayOutcome === "failed" ? status.lastError : null) : null,
  };
}

export async function deliverViaAppPassword(env: BriefingEnv, opts: { force?: boolean; now?: Date; connect?: SmtpConnect } = {}) {
  const now = opts.now || new Date();
  let mail: MailConfig | null;
  try { mail = await loadMail(env); }
  catch (e) {
    // Record it where Settings shows it: otherwise this reads as "not set up" for weeks.
    await recordSenderError(env, now, e);
    throw e;
  }
  if (!mail) return { sent: false, reason: "not-set-up" };
  const sched = await loadSchedule(env);
  let state = await loadState(env);
  if (state.lastErrorCode && SECRET_CODES.has(state.lastErrorCode)) {
    // The secret works again: drop the stale configuration error.
    state = { ...state, lastError: undefined, lastErrorCode: undefined };
    await saveState(env, state);
  }
  const due = briefingDue(now, sched, state);
  if (!opts.force && !due.due) return { sent: false, reason: due.reason };
  const attempts = state.attemptsDate === due.localDate ? (state.attempts || 0) + 1 : 1;
  const base: DeliveryState = { ...state, lastAttemptAt: now.toISOString(), attemptsDate: due.localDate, attempts };
  await saveState(env, base);
  try {
    const snap = await loadSnapshot(env);
    const collected = await loadCollected(env).catch(() => null);
    const composed = await composeFromSnapshot(snap, sched.timeZone, now, collected);
    const boundary = `mc_${crypto.randomUUID().replace(/-/g, "")}`;
    const data = buildMime(mail.email, BRIEFING_RECIPIENT, composed.subject, composed.text, composed.html, boundary);
    await smtpSend(opts.connect || (await cloudflareSmtpConnect()), { user: mail.email, pass: mail.appPassword, from: mail.email, to: [BRIEFING_RECIPIENT], data });
    await saveState(env, { ...base, lastSentDate: due.localDate, lastSentAt: new Date().toISOString(), lastSubject: composed.subject, lastError: undefined, lastErrorCode: undefined, needsReconnect: false });
    return { sent: true, reason: "sent", subject: composed.subject, dataAsOf: snap?.at || null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await saveState(env, { ...base, lastError: message, lastErrorCode: e instanceof BriefingError ? e.code : e instanceof SmtpError ? `smtp-${e.kind}` : undefined, needsReconnect: e instanceof SmtpError && e.kind === "auth" });
    throw e;
  }
}

/** A saved Google grant wins when the server has its secret; otherwise the Gmail app password. */
export async function deliverAuto(env: BriefingEnv, opts: { force?: boolean; now?: Date; connect?: SmtpConnect } = {}) {
  const now = opts.now || new Date();
  if (env.cronSecret.length < 16) {
    // Without the secret nothing saved can be opened. Say so, where Settings shows it.
    const error = new BriefingError(MISSING_SECRET_MESSAGE, "worker-missing-secret", 503);
    if (env.kv && ((await env.kv.get(MAIL_KEY)) || (await env.kv.get(CONFIG_KEY)))) await recordSenderError(env, now, error);
    throw error;
  }
  let cfgError: unknown = null;
  const cfg = await loadConfig(env).catch((e) => { cfgError = e; return null; });
  if (cfg?.refreshToken && env.clientSecret) return deliverStored(env, { ...opts, now });
  const result = await deliverViaAppPassword(env, { ...opts, now });
  if (result.reason === "not-set-up" && cfgError) {
    // A saved Google grant exists but cannot be opened with this secret.
    const error = new BriefingError(SECRET_MISMATCH_MESSAGE, "secret_mismatch", 503);
    await recordSenderError(env, now, error);
    throw error;
  }
  return result;
}

/**
 * One scheduled run of the sender, as the Worker does it: deliver if due, then always leave a
 * heartbeat. Never throws; `ok: false` marks a real failure (not "too early" or "already sent").
 */
export async function runSenderTick(
  env: BriefingEnv,
  opts: { build?: string | null; force?: boolean; now?: Date; connect?: SmtpConnect } = {},
): Promise<{ ok: boolean; sent: boolean; reason: string; error?: string; subject?: string }> {
  const now = opts.now || new Date();
  let result: { ok: boolean; sent: boolean; reason: string; error?: string; subject?: string };
  try {
    const delivered = await deliverAuto(env, { force: opts.force, now, connect: opts.connect });
    result = { ok: QUIET_REASONS.has(delivered.reason), sent: delivered.sent, reason: delivered.reason, subject: "subject" in delivered ? delivered.subject : undefined };
  } catch (e) {
    const reason = e instanceof BriefingError ? e.code : e instanceof SmtpError ? `smtp-${e.kind}` : "error";
    result = { ok: false, sent: false, reason, error: e instanceof Error ? e.message : String(e) };
  }
  const heartbeat: SenderHeartbeat = {
    at: now.toISOString(), build: (opts.build || "").trim().slice(0, 64) || null,
    reason: result.reason, sent: result.sent, error: result.error ? result.error.slice(0, 300) : null,
  };
  if (env.kv) await env.kv.put(HEARTBEAT_KEY, JSON.stringify(heartbeat)).catch(() => undefined);
  return result;
}

export type { MorningBriefing };
