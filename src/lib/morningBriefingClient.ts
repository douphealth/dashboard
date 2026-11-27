import {
  GDRIVE_APPDATA_SCOPE, GMAIL_SEND_SCOPE, GOOGLE_EMAIL_SEND_SCOPES, GOOGLE_SCOPES,
  googleTokenHasScopes, readGoogleToken, requestGoogleOfflineCode, requestGoogleToken,
} from "@/lib/googleDirectAuth";
import { OWNER_PASSCODE_HEADER, readOwnerPasscode } from "@/lib/ownerPasscode";

/** Non-secret proof of life from the scheduled email sender (the Cloudflare Worker). */
export interface SenderHeartbeat {
  at: string;
  build: string | null;
  reason: string;
  sent: boolean;
  error: string | null;
}
export type TodayOutcome = "sent" | "failed" | "skipped" | "pending" | "off";

export interface MorningBriefingStatus {
  ok: boolean;
  automaticAvailable: boolean;
  serverReady: boolean;
  missing: string[];
  connected: boolean;
  connectedEmail: string | null;
  recipient: string;
  enabled: boolean;
  sendHour: number;
  timeZone: string;
  nextSend: string | null;
  lastSentAt: string | null;
  lastSubject: string | null;
  lastError: string | null;
  lastAttemptAt?: string | null;
  needsReconnect: boolean;
  mode?: "google" | "app-password";
  snapshotAt?: string | null;
  /** The sender checked in within the last two hours. */
  senderHealthy?: boolean;
  heartbeat?: SenderHeartbeat | null;
  todayOutcome?: TodayOutcome;
  /** Why no email will arrive although it is switched on (never checked in, silent, failing). */
  senderProblem?: string | null;
}

export interface SenderHealth {
  ok: boolean;
  active: boolean;
  senderHealthy: boolean;
  heartbeat: SenderHeartbeat | null;
  todayOutcome: TodayOutcome;
  lastSentAt: string | null;
  lastAttemptAt: string | null;
  problem: string | null;
}

const ENDPOINT = "/api/public/morning-briefing";
const OFFLINE_SCOPES = [
  "openid", "email",
  GMAIL_SEND_SCOPE, GDRIVE_APPDATA_SCOPE, "https://www.googleapis.com/auth/calendar.readonly",
].join(" ");

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Athens";

async function googleToken(withGmail = false) {
  const needed = withGmail ? [GDRIVE_APPDATA_SCOPE, GMAIL_SEND_SCOPE] : [GDRIVE_APPDATA_SCOPE];
  const existing = readGoogleToken();
  if (existing && googleTokenHasScopes(existing, needed)) return existing.access_token;
  const fresh = await requestGoogleToken({ scope: withGmail ? GOOGLE_EMAIL_SEND_SCOPES : GOOGLE_SCOPES });
  return fresh.access_token;
}

async function call<T>(body: Record<string, unknown>, opts: { withGmail?: boolean; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.auth !== false) headers.Authorization = `Bearer ${await googleToken(opts.withGmail)}`;
  const res = await fetch(ENDPOINT, { method: "POST", cache: "no-store", headers, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!res.ok || data.ok === false) throw new Error(data.error || `Daily email request failed (${res.status}).`);
  return data;
}

export async function getServerReadiness(): Promise<{ automaticAvailable: boolean; serverReady: boolean }> {
  const res = await fetch(ENDPOINT, { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  return { automaticAvailable: data.automaticAvailable === true, serverReady: data.serverReady === true };
}

/** Status needs a Google sign-in; only call when one already exists or on a click. */
export function hasBrowserGoogleSession() {
  const t = readGoogleToken();
  return !!t && googleTokenHasScopes(t, [GDRIVE_APPDATA_SCOPE]);
}

export const fetchMorningBriefingStatus = () => call<MorningBriefingStatus>({ action: "status" });

export async function connectMorningBriefing(sendHour: number): Promise<MorningBriefingStatus> {
  const { code, clientId } = await requestGoogleOfflineCode({ scope: OFFLINE_SCOPES });
  return call<MorningBriefingStatus>({ action: "connect", code, clientId, timeZone: browserTimeZone(), sendHour }, { auth: false });
}

export const updateMorningBriefing = (changes: { enabled?: boolean; sendHour?: number; timeZone?: string }) =>
  call<MorningBriefingStatus>({ action: "settings", ...changes });

export const disconnectMorningBriefing = () => call<MorningBriefingStatus>({ action: "disconnect" });

export const previewMorningBriefing = () =>
  call<{ subject: string; html: string; recordCount: number }>({ action: "preview", timeZone: browserTimeZone() });

/** Sends today's briefing now — through the saved connection, or this browser's Google sign-in. */
export async function sendMorningBriefingNow(): Promise<{ sent: boolean; subject?: string; via?: string; reason?: string }> {
  try {
    return await call({ action: "send-now", timeZone: browserTimeZone() });
  } catch (error) {
    // Without a saved connection the browser's own sign-in must include Gmail sending.
    if (/insufficient|permission|scope/i.test(String((error as Error)?.message))) {
      return call({ action: "send-now", timeZone: browserTimeZone() }, { withGmail: true });
    }
    throw error;
  }
}

/** Keeps the server's encrypted copy of your data fresh for the 07:00 email (at most every 20 min). */
export async function refreshBriefingSnapshot(): Promise<void> {
  if (typeof window === "undefined" || !hasBrowserGoogleSession()) return;
  const KEY = "mc-briefing-snapshot-at";
  const last = Number(localStorage.getItem(KEY) || 0);
  if (Date.now() - last < 20 * 60_000) return;
  localStorage.setItem(KEY, String(Date.now()));
  try { await call({ action: "snapshot", timeZone: browserTimeZone() }); } catch { localStorage.removeItem(KEY); }
}

/**
 * Sender health for Today. Needs Cloudflare Access or the owner passcode, never a Google
 * sign-in. Returns null when this device cannot ask (locked, offline, local preview).
 */
export async function fetchSenderHealth(): Promise<SenderHealth | null> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const passcode = readOwnerPasscode();
    if (passcode) headers[OWNER_PASSCODE_HEADER] = passcode;
    const res = await fetch(ENDPOINT, { method: "POST", cache: "no-store", headers, body: JSON.stringify({ action: "health" }) });
    const data = (await res.json().catch(() => null)) as SenderHealth | null;
    return res.ok && data?.ok ? data : null;
  } catch {
    return null;
  }
}

/** At most once an hour per device: the morning email's problem, if it has one. */
export async function morningEmailProblem(now = Date.now()): Promise<string | null> {
  if (typeof window === "undefined") return null;
  const KEY = "mc-briefing-health-at";
  try {
    if (now - Number(localStorage.getItem(KEY) || 0) < 60 * 60_000) return null;
    localStorage.setItem(KEY, String(now));
  } catch { /* storage unavailable: ask anyway */ }
  const health = await fetchSenderHealth();
  return health?.active ? health.problem : null;
}

/** Saves a Gmail app password (checked with Gmail first) and turns the daily email on. */
export const saveGmailAppPassword = (password: string, sendHour: number) =>
  call<MorningBriefingStatus>({ action: "app-password", password, sendHour, timeZone: browserTimeZone() });
