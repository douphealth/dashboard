/** Google Calendar — direct browser → Google API via Google Identity Services.
 * Works on ANY deployment (pages.dev, custom domains, localhost). The user's
 * own OAuth Client ID is configured once (Settings → Google Connection, or
 * VITE_GOOGLE_CLIENT_ID at build time); tokens are issued in-browser. */

import {
  GCAL_SCOPE,
  ensureGoogleToken,
  fetchGoogleEmail,
  getGoogleClientId,
  validGoogleToken,
  type StoredGoogleToken,
} from "@/lib/googleDirectAuth";
import { readOwnerPasscode } from "@/lib/ownerPasscode";

const CONFIG_STORAGE_KEY = "mc_gcal_config";

export interface GoogleCalendarEvent {
  id: string;
  summary: string;
  description?: string;
  location?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  status?: string;
  htmlLink?: string;
  colorId?: string;
  creator?: { email?: string };
  organizer?: { email?: string; displayName?: string };
  attendees?: { email: string; responseStatus?: string }[];
  reminders?: { useDefault: boolean };
  calendarId?: string;
}

export interface GoogleCalendarList {
  id: string;
  summary: string;
  backgroundColor?: string;
  foregroundColor?: string;
  primary?: boolean;
  selected?: boolean;
}

export interface GCalConfig {
  enabledCalendarIds: string[];
  autoSync: boolean;
  syncIntervalMinutes: number;
  lastSync: string | null;
  connectedEmail: string | null;
}

const GCAL_COLORS: Record<string, string> = {
  "1": "#7986CB",
  "2": "#33B679",
  "3": "#8E24AA",
  "4": "#E67C73",
  "5": "#F6BF26",
  "6": "#F4511E",
  "7": "#039BE5",
  "8": "#616161",
  "9": "#3F51B5",
  "10": "#0B8043",
  "11": "#D50000",
};

export function getGCalColor(colorId?: string): string {
  return colorId && GCAL_COLORS[colorId] ? GCAL_COLORS[colorId] : "#039BE5";
}

const DEFAULT_CONFIG: GCalConfig = {
  enabledCalendarIds: [],
  autoSync: true,
  syncIntervalMinutes: 5,
  lastSync: null,
  connectedEmail: null,
};

export function getGCalConfig(): GCalConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function setGCalConfig(partial: Partial<GCalConfig>): GCalConfig {
  const updated = { ...getGCalConfig(), ...partial };
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(updated));
  return updated;
}

export function clearGCalConfig(): void {
  localStorage.removeItem(CONFIG_STORAGE_KEY);
}

// The app ships with a Google Calendar account already authorized on the
// server. When that is available every calendar read and write goes through
// it, and the user never signs in or pastes anything.
//
// The server answers only the owner (Cloudflare Access or the owner passcode), so every answer
// belongs to the passcode it was given with: entering, changing or removing the passcode asks
// again, and a refusal is never kept as "not connected".
let appAccountReady: boolean | null = null;
/** The owner passcode ("" for none) `appAccountReady` was answered with. */
let appAccountOwner = "";
// The answer rarely changes, so it is kept for a day on this device instead of costing a
// server call on every app open. Pressing Connect always asks again.
const APP_ACCOUNT_STATUS_KEY = "mc-gcal-app-account-v1";
const APP_ACCOUNT_STATUS_TTL_MS = 24 * 60 * 60_000;

/** This page's answer, unless the owner passcode changed since (here or in another tab). */
function currentAppAccount(): boolean | null {
  if (appAccountReady !== null && appAccountOwner !== readOwnerPasscode()) appAccountReady = null;
  return appAccountReady;
}

function readCachedAppAccount(): boolean | null {
  try {
    const cached = JSON.parse(localStorage.getItem(APP_ACCOUNT_STATUS_KEY) || "null");
    if (!cached || typeof cached.available !== "boolean" || typeof cached.at !== "number") return null;
    // An answer saved without this mark may be a refusal kept by mistake: ask again.
    if (typeof cached.withPasscode !== "boolean" || cached.withPasscode !== Boolean(readOwnerPasscode())) return null;
    const age = Date.now() - cached.at;
    return age >= 0 && age < APP_ACCOUNT_STATUS_TTL_MS ? cached.available : null;
  } catch {
    return null;
  }
}

/** An answer for this page and passcode only (a refusal, or the server could not tell). */
function holdForPage(available: boolean, owner: string) {
  appAccountReady = available;
  appAccountOwner = owner;
}

function rememberAppAccount(available: boolean, owner = readOwnerPasscode()) {
  holdForPage(available, owner);
  try {
    // Whether a passcode was given, never the passcode: adding or removing one asks again.
    localStorage.setItem(APP_ACCOUNT_STATUS_KEY, JSON.stringify({ available, at: Date.now(), withPasscode: Boolean(owner) }));
  } catch {
    /* kept for this page only */
  }
}

// A refusal for a device without a passcode is kept while this tab is open, so a locked device
// reloading the app does not ask on every load. Entering a passcode, Connect, or a new tab asks
// again; a refusal is never kept on the device.
const APP_ACCOUNT_REFUSED_KEY = "mc-gcal-app-account-refused";

function tabRefusedWithoutPasscode(): boolean {
  if (readOwnerPasscode()) return false;
  try {
    return sessionStorage.getItem(APP_ACCOUNT_REFUSED_KEY) === "no-passcode";
  } catch {
    return false;
  }
}

function rememberTabRefusal(owner: string) {
  if (owner) return;
  try {
    sessionStorage.setItem(APP_ACCOUNT_REFUSED_KEY, "no-passcode");
  } catch {
    /* asked again on the next load */
  }
}

function forgetTabRefusal() {
  try {
    sessionStorage.removeItem(APP_ACCOUNT_REFUSED_KEY);
  } catch {
    /* nothing kept */
  }
}

function forgetAppAccount() {
  appAccountReady = null;
  try {
    localStorage.removeItem(APP_ACCOUNT_STATUS_KEY);
  } catch {
    /* next check asks the server */
  }
}

// What the server function answers when the connector keys are not set.
const APP_ACCOUNT_REMOVED = /^Google Calendar is not connected to this app\b/;

/** The owner gate refused a connector call (Cloudflare Access or the owner passcode). */
function isOwnerGateRefusal(error: unknown): boolean {
  return error instanceof Error && (error.name === "CloudflareAccessError" || /\bCloudflare Access\b/.test(error.message));
}

let appAccountCheck: Promise<boolean> | null = null;

export async function refreshAppCalendarAccount(options: { force?: boolean } = {}): Promise<boolean> {
  if (!options.force) {
    const known = currentAppAccount();
    if (known !== null) return known;
    const cached = readCachedAppAccount();
    if (cached !== null) {
      holdForPage(cached, readOwnerPasscode());
      return cached;
    }
    if (tabRefusedWithoutPasscode()) {
      holdForPage(false, "");
      return false;
    }
    // Several panels ask at once on open; they share one server call.
    if (appAccountCheck) return appAccountCheck;
  }
  appAccountCheck = askAppCalendarAccount().finally(() => {
    appAccountCheck = null;
  });
  return appAccountCheck;
}

async function askAppCalendarAccount(): Promise<boolean> {
  const owner = readOwnerPasscode();
  try {
    const { gcalGatewayStatus } = await import("@/lib/googleCalendarGateway.functions");
    const status = await gcalGatewayStatus();
    // Refused by the owner gate, or the server could not tell: not a day-long "not connected".
    if (status.reason) holdForPage(status.available, owner);
    else rememberAppAccount(status.available, owner);
    if (status.reason === "owner-required") rememberTabRefusal(owner);
    else if (!status.reason) forgetTabRefusal();
    return status.available;
  } catch {
    // Unreachable is not "not configured": keep it for this page only, ask again next open.
    holdForPage(false, owner);
    return false;
  }
}

export function hasAppCalendarAccount(): boolean {
  return currentAppAccount() === true;
}

export function isGCalConnected(): boolean {
  return currentAppAccount() === true || validGoogleToken() !== null;
}

export class GCalAuthError extends Error {
  constructor(message?: string) {
    super(
      message ||
        "Google Calendar is not connected. Open Settings → Google Connection and connect your account.",
    );
    this.name = "GCalAuthError";
  }
}

async function ensureToken(interactive = false): Promise<StoredGoogleToken> {
  try {
    return await ensureGoogleToken({ scope: GCAL_SCOPE, interactive });
  } catch (e: any) {
    if (e?.message?.includes("popup")) throw new GCalAuthError(e.message);
    throw new GCalAuthError(e?.message || "Google sign-in failed");
  }
}

// Google rejects bursts with 403 rateLimitExceeded / 429. Keep at most two
// requests in flight, space writes out (Google's per-user write quota is the
// one that trips), and after a rate limit pause every tab/device pass for a
// cool-down instead of hammering the API again.
const GCAL_MAX_IN_FLIGHT = 2;
export const GCAL_WRITE_GAP_MS = 350;
const COOLDOWN_SLOT = "mc-gcal-cooldown-until";
export const GCAL_COOLDOWN_MS = 10 * 60 * 1000;
let gcalInFlight = 0;
const gcalQueue: (() => void)[] = [];
let lastWriteAt = 0;
async function gcalSlot<T>(run: () => Promise<T>, write: boolean): Promise<T> {
  if (gcalInFlight >= GCAL_MAX_IN_FLIGHT) await new Promise<void>((resolve) => gcalQueue.push(resolve));
  gcalInFlight++;
  try {
    if (write) {
      const wait = lastWriteAt + GCAL_WRITE_GAP_MS - Date.now();
      lastWriteAt = Math.max(Date.now(), lastWriteAt + GCAL_WRITE_GAP_MS);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    return await run();
  } finally { gcalInFlight--; gcalQueue.shift()?.(); }
}
export function isGCalRetryable(message: string): boolean {
  const m = /Google Calendar (\d{3})/.exec(message);
  const status = m ? Number(m[1]) : 0;
  return status === 429 || status === 500 || status === 502 || status === 503 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(message) && !/dailyLimitExceeded/i.test(message));
}
export class GCalBusyError extends Error {
  constructor() { super("Google Calendar asked us to slow down. Your data is safe — sync resumes automatically in a few minutes."); this.name = "GCalBusyError"; }
}
export function isGCalBusy(error: unknown): boolean {
  return error instanceof GCalBusyError || (error instanceof Error && error.name === "GCalBusyError");
}
/** Milliseconds left in the shared rate-limit cool-down (0 when Google may be called). */
export function gcalCooldownRemaining(now = Date.now()): number {
  try { return Math.max(0, Number(localStorage.getItem(COOLDOWN_SLOT) || 0) - now); } catch { return 0; }
}
export function startGCalCooldown(ms = GCAL_COOLDOWN_MS) {
  try { localStorage.setItem(COOLDOWN_SLOT, String(Date.now() + ms)); } catch { /* ignore */ }
}
async function gcalApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const write = !!init.method && init.method !== "GET";
  for (let attempt = 0; ; attempt++) {
    if (gcalCooldownRemaining() > 0) throw new GCalBusyError();
    try {
      return await gcalSlot(() => gcalApiOnce<T>(path, init), write);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!isGCalRetryable(message)) throw e;
      const rateLimited = !/Google Calendar 5\d\d/.test(message);
      if (attempt >= 2) {
        if (rateLimited) startGCalCooldown();
        throw new GCalBusyError();
      }
      await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt + Math.random() * 500));
    }
  }
}

/**
 * One request through the app's connector, or null when the owner gate refused it (locked here,
 * or the passcode changed on the server): the cached "connected" is then dropped and the caller
 * uses this device's own Google sign-in. Any other failure, such as a network error, is thrown
 * as it is, without switching to another way of signing in.
 */
async function connectorRequest(path: string, init: RequestInit): Promise<{ status: number; body: string } | null> {
  const { gcalGatewayRequest } = await import("@/lib/googleCalendarGateway.functions");
  const owner = readOwnerPasscode();
  try {
    return await gcalGatewayRequest({
      data: {
        path,
        method: (init.method as any) || "GET",
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      },
    });
  } catch (error) {
    if (!isOwnerGateRefusal(error)) throw error;
    forgetAppAccount();
    holdForPage(false, owner);
    return null;
  }
}

async function gcalApiOnce<T>(path: string, init: RequestInit = {}): Promise<T> {
  const answer = (await refreshAppCalendarAccount()) ? await connectorRequest(path, init) : null;
  if (answer) {
    const { status, body } = answer;
    if (status === 503 && APP_ACCOUNT_REMOVED.test(body || "")) {
      // The connector was removed after the cached "available" answer. Record the server's
      // answer and fall through to the owner's own Google sign-in, which reports "not
      // connected" when there is none, instead of retrying as if Google were busy.
      rememberAppAccount(false);
    } else {
      if (status === 204 || !body) return undefined as T;
      if (status < 200 || status >= 300) {
        // Revoked or removed connector credentials: stop trusting the day-long cached status.
        if (status === 401 || status === 403) forgetAppAccount();
        throw new Error(`Google Calendar ${status}: ${body.slice(0, 600)}`);
      }
      return JSON.parse(body) as T;
    }
  }
  const token = await ensureToken();
  const res = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token.access_token}`,
      "Content-Type": "application/json",
    },
  });
  if (res.status === 401) {
    localStorage.removeItem("mc_google_access_token_v1");
    throw new GCalAuthError("Google Calendar session expired — please reconnect.");
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Calendar ${res.status}: ${text.slice(0, 600)}`);
  }
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

let calendarListCache: { at: number; value: GoogleCalendarList[] } | null = null;
let calendarListFlight: Promise<GoogleCalendarList[]> | null = null;
/** Calendar list rarely changes: share one request across hooks and reuse it for 10 minutes. */
export async function listCalendars(): Promise<GoogleCalendarList[]> {
  if (calendarListCache && Date.now() - calendarListCache.at < 10 * 60_000) return calendarListCache.value;
  if (calendarListFlight) return calendarListFlight;
  calendarListFlight = readCalendarList()
    .then((value) => { calendarListCache = { at: Date.now(), value }; return value; })
    .finally(() => { calendarListFlight = null; });
  return calendarListFlight;
}
async function readCalendarList(): Promise<GoogleCalendarList[]> {
  const calendars: GoogleCalendarList[] = [];
  let pageToken: string | undefined;
  do {
    const qs = new URLSearchParams({ maxResults: "250", showHidden: "true" });
    if (pageToken) qs.set("pageToken", pageToken);
    const data = await gcalApi<{ items?: any[]; nextPageToken?: string }>(
      `/users/me/calendarList?${qs.toString()}`,
    );
    calendars.push(
      ...(data.items || []).map((cal: any) => ({
        id: cal.id,
        summary: cal.summary || cal.id,
        backgroundColor: cal.backgroundColor,
        foregroundColor: cal.foregroundColor,
        primary: cal.primary || false,
        selected: cal.selected !== false,
      })),
    );
    pageToken = data.nextPageToken;
  } while (pageToken);
  return calendars;
}

export async function fetchCalendarEvents(
  calendarId: string,
  timeMin: string,
  timeMax: string,
  maxResults = 250,
): Promise<GoogleCalendarEvent[]> {
  const events: any[] = [];
  let pageToken: string | undefined;
  do {
    const qs = new URLSearchParams({
      timeMin,
      timeMax,
      maxResults: String(maxResults),
      singleEvents: "true",
      orderBy: "startTime",
    });
    if (pageToken) qs.set("pageToken", pageToken);
    const data = await gcalApi<{ items?: any[]; nextPageToken?: string }>(
      `/calendars/${encodeURIComponent(calendarId)}/events?${qs.toString()}`,
    );
    events.push(...(data.items || []).map((event) => ({ ...event, calendarId })));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return events;
}

export async function fetchAllEvents(
  timeMin: string,
  timeMax: string,
): Promise<GoogleCalendarEvent[]> {
  const cfg = getGCalConfig();
  let calendarIds = cfg.enabledCalendarIds;

  if (!calendarIds || calendarIds.length === 0) {
    // Only calendars shown in Google Calendar; hidden/holiday lists waste quota.
    const all = await listCalendars();
    const shown = all.filter((c) => c.selected || c.primary);
    calendarIds = (shown.length ? shown : all).map((c) => c.id);
  }

  const results = await Promise.allSettled(
    calendarIds.map((id) => fetchCalendarEvents(id, timeMin, timeMax)),
  );

  const events: GoogleCalendarEvent[] = [];
  const failures: string[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") events.push(...result.value);
    else failures.push(result.reason?.message || "Calendar read failed");
  }

  if (events.length === 0 && failures.length > 0) {
    throw new Error(failures[0]);
  }

  setGCalConfig({ lastSync: new Date().toISOString() });
  return events;
}

export function taskIdToGCalId(taskId: string): string {
  const hex = taskId.replace(/[^a-fA-F0-9]/g, "").toLowerCase();
  return `mc${hex}`.slice(0, 1024);
}

export async function createGCalEvent(
  calendarId: string,
  event: {
    summary: string;
    description?: string;
    colorId?: string;
    start: { dateTime?: string; date?: string; timeZone?: string };
    end: { dateTime?: string; date?: string; timeZone?: string };
    recurrence?: string[];
  },
  deterministicId?: string,
  exists = false,
): Promise<GoogleCalendarEvent> {
  const cal = encodeURIComponent(calendarId);
  if (deterministicId && exists) {
    // Known event: one PUT instead of a doomed POST (409) + PUT — halves write quota.
    try {
      return await gcalApi<GoogleCalendarEvent>(
        `/calendars/${cal}/events/${encodeURIComponent(deterministicId)}`,
        { method: "PUT", body: JSON.stringify(event) },
      );
    } catch (e: any) {
      if (!/\b(?:404|410)\b/.test(e?.message || "")) throw e;
    }
  }
  if (deterministicId) {
    // Upsert semantics, same as the old server gateway: try POST-with-id
    // (201), fall back to PUT (409 when the event already exists).
    try {
      return await gcalApi<GoogleCalendarEvent>(`/calendars/${cal}/events`, {
        method: "POST",
        body: JSON.stringify({ ...event, id: deterministicId }),
      });
    } catch (e: any) {
      // Errors read "Google Calendar 409: ...". The old pattern looked for "(409)", never matched,
      // and so an event that already existed could never be updated after its first push.
      if (!/\b409\b/.test(e?.message || "")) throw e;
      return gcalApi<GoogleCalendarEvent>(
        `/calendars/${cal}/events/${encodeURIComponent(deterministicId)}`,
        { method: "PUT", body: JSON.stringify(event) },
      );
    }
  }
  return gcalApi<GoogleCalendarEvent>(`/calendars/${cal}/events`, {
    method: "POST",
    body: JSON.stringify(event),
  });
}

export async function deleteGCalEvent(eventId: string, calendarId = "primary"): Promise<boolean> {
  if (!eventId) return false;
  try {
    await gcalApi<void>(
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: "DELETE" },
    );
    return true;
  } catch (e: any) {
    if (/\b(?:404|410)\b/.test(e?.message || "")) return true;
    return false;
  }
}

export async function connectGCal(): Promise<{ email?: string; redirected?: boolean }> {
  // Preferred path: the Google account already authorized for this app (asked afresh on Connect).
  if (await refreshAppCalendarAccount({ force: true })) {
    const calendars = await listCalendars();
    const primary = calendars.find((cal) => cal.primary && /@/.test(cal.id));
    if (primary) setGCalConfig({ connectedEmail: primary.id });
    return { email: primary?.id, redirected: false };
  }
  const { ensureGoogleClientId } = await import("@/lib/googleDirectAuth");
  if (!(await ensureGoogleClientId())) {
    throw new GCalAuthError(
      "Google setup is required once. Press Connect Google and follow the three steps.",
    );
  }
  const token = await ensureToken(true);
  const calendars = await listCalendars();
  const primary = calendars.find((cal) => cal.primary && /@/.test(cal.id));
  const writable = calendars.find((cal) => cal.id === "primary" || /@/.test(cal.id));
  const email = primary?.id || writable?.id;
  const profileEmail = await fetchGoogleEmail(token.access_token);
  if (profileEmail || email) {
    setGCalConfig({ connectedEmail: profileEmail || email || null });
  }
  const { startCloudSync } = await import("@/lib/cloudSync");
  await startCloudSync(true);
  try {
    const { requestGoogleSync } = await import("@/lib/googleSync");
    await requestGoogleSync({ reason: "connect" });
  } catch {
    /* non-fatal — retried on the next sync pass */
  }
  return { email: profileEmail || email, redirected: false };
}

export function disconnectGCal(): void {
  clearGCalConfig();
}

export async function pushTaskToGCal(task: {
  title: string;
  description?: string;
  dueDate: string;
}): Promise<GoogleCalendarEvent | null> {
  try {
    return await createGCalEvent("primary", {
      summary: `📋 ${task.title}`,
      description: task.description || "",
      start: { date: task.dueDate },
      end: { date: nextDateISO(task.dueDate) },
    });
  } catch (e) {
    console.error("Failed to push task to Google Calendar:", e);
    return null;
  }
}

function localTodayISO(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * The calendar day after `date` (YYYY-MM-DD). Calendar dates carry no time zone, so the arithmetic is
 * done in UTC. The old version built local midnight and then read it back as UTC, which in any zone
 * ahead of UTC returned the SAME day. An all-day event then ended the day it started, which Google
 * rejects as an empty range, so no task event was ever written.
 */
export function nextDateISO(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

/** Builds the calendar title for a task, flagging overdue / completed state. */
export function gcalTaskSummary(
  task: {
    title: string;
    dueDate?: string;
    status?: string;
  },
  today = localTodayISO(),
): string {
  if (task.status === "done") return `✅ ${task.title}`;
  if (task.dueDate && task.dueDate < today) {
    // No day counter in the title: it changed daily and forced a rewrite of every
    // overdue event each day, which is what exhausted the Calendar write quota.
    return `⚠️ OVERDUE · ${task.title}`;
  }
  return `📋 ${task.title}`;
}
/** Personal items can be mirrored as an opaque "Busy" slot: availability
 *  without exposing the title or notes. Off = mirrored like any other task. */
export function shouldProjectAsBusy(task: { area?: string }): boolean {
  if ((task.area ?? "work") !== "personal") return false;
  try {
    const raw = localStorage.getItem("mc-plan-v1");
    return raw ? JSON.parse(raw)?.state?.personalAsBusy !== false : true;
  } catch {
    return true;
  }
}

export interface PushableTask {
  id: string;
  title: string;
  description?: string;
  dueDate?: string;
  status?: string;
  startDate?: string;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
  gcalEventId?: string;
  recurring?: boolean;
  recurringInterval?: string;
  recurringEndType?: string;
  recurringEndDate?: string;
  recurringEndCount?: number;
  recurringCustomDays?: number;
  area?: string;
  blocks?: { date: string; start: string; end: string; done?: boolean }[];
  deletedAt?: string;
  /** Reminder keys ("15min", "1day", "custom:90", …) measured back from the due time. */
  reminders?: string[];
  reminder?: string;
}

export type TaskEventBody = {
  summary: string;
  description: string;
  colorId?: string;
  transparency?: string;
  visibility?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  recurrence?: string[];
  reminders?: { useDefault: false; overrides: Array<{ method: "popup"; minutes: number }> };
};

const REMINDER_PRESET_MINUTES: Record<string, number> = {
  "at-time": 0,
  "5min": 5,
  "15min": 15,
  "30min": 30,
  "1hr": 60,
  "2hr": 120,
  "1day": 1440,
};
// Google Calendar accepts popups up to four weeks before an event, and five of them.
const MAX_POPUP_MINUTES = 40_320;

function reminderMinutes(key: string): number | null {
  if (key in REMINDER_PRESET_MINUTES) return REMINDER_PRESET_MINUTES[key];
  const custom = /^custom:(\d+)$/.exec(key);
  return custom ? Number(custom[1]) : null;
}

/**
 * Phone popups for a task's reminders. The app reminds relative to the due date (at its start
 * time, or 09:00), but the event may sit on a work block or start date, so each popup is
 * placed at the same absolute moment, measured back from the event's own start. A reminder
 * that falls after the event start cannot be expressed and is left out rather than fired on
 * the wrong day.
 */
function taskReminderOverrides(task: PushableTask, eventStartMs: number) {
  const keys = task.reminders?.length ? task.reminders : task.reminder ? [task.reminder] : [];
  if (!keys.length || !task.dueDate || !Number.isFinite(eventStartMs)) return undefined;
  const dueTime = task.allDay === false && task.startTime ? task.startTime : "09:00";
  const dueMs = new Date(`${task.dueDate}T${dueTime}`).getTime();
  if (!Number.isFinite(dueMs)) return undefined;
  const minutes = new Set<number>();
  for (const key of keys) {
    const offset = reminderMinutes(key);
    if (offset === null) continue;
    const before = Math.round((eventStartMs - (dueMs - offset * 60_000)) / 60_000);
    if (before >= 0 && before <= MAX_POPUP_MINUTES) minutes.add(before);
  }
  if (!minutes.size) return undefined;
  return {
    useDefault: false as const,
    overrides: [...minutes]
      .sort((a, b) => a - b)
      .slice(0, 5)
      .map((value) => ({ method: "popup" as const, minutes: value })),
  };
}

/**
 * The calendar event that represents a task. Pure apart from reading the "personal as busy"
 * preference, so the mirror can compare it with what it last wrote and skip unchanged events.
 *
 * A task with a start and an end date becomes a multi-day event over that range; a task with one
 * date is a single-day event; a planned work block becomes a timed event.
 */
export function buildTaskEventBody(
  task: PushableTask,
  today: string,
  rrule?: string | null,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): TaskEventBody {
  // Time allocation comes from the next open work block when one exists;
  // the deadline is shown in the title, never used to place a block.
  const nextBlock = [...(task.blocks ?? [])]
    .filter((b) => !b.done)
    .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`))[0];
  const eventDate = nextBlock?.date || task.startDate || task.dueDate || today;
  const startTime = nextBlock?.start ?? task.startTime;
  const endTime = nextBlock?.end ?? task.endTime;
  const isAllDay = !nextBlock && task.allDay !== false && !task.startTime;
  const isOverdue = task.status !== "done" && !!task.dueDate && task.dueDate < today;
  const busy = shouldProjectAsBusy(task);
  const body: TaskEventBody = busy
    ? {
        summary: "Busy",
        description: "",
        transparency: "opaque",
        visibility: "private",
        colorId: "8",
        start: {},
        end: {},
      }
    : {
        summary: gcalTaskSummary(task, today),
        description: task.description || "",
        // 11 = tomato (overdue), 10 = basil (done), 9 = blueberry (normal)
        colorId: isOverdue ? "11" : task.status === "done" ? "10" : "9",
        start: {},
        end: {},
      };
  if (isAllDay) {
    // The last day shown is the due date; Google's all-day end is exclusive, hence the extra day.
    const lastDay =
      !nextBlock && task.dueDate && task.dueDate > eventDate ? task.dueDate : eventDate;
    body.start = { date: eventDate };
    body.end = { date: nextDateISO(lastDay) };
  } else {
    body.start = { dateTime: `${eventDate}T${startTime || "09:00"}:00`, timeZone };
    body.end = { dateTime: `${eventDate}T${endTime || "10:00"}:00`, timeZone };
  }
  if (task.recurring && task.recurringInterval && rrule) body.recurrence = [rrule];
  // Only tasks with reminders get the key, so every other event keeps an identical body
  // (and hash) and is not rewritten. A "Busy" projection carries no reminder.
  if (!busy && task.status !== "done") {
    const startMs = new Date(
      isAllDay ? `${eventDate}T00:00` : `${eventDate}T${startTime || "09:00"}`,
    ).getTime();
    const reminders = taskReminderOverrides(task, startMs);
    if (reminders) body.reminders = reminders;
  }
  return body;
}

export async function pushTasksToGCal(tasks: PushableTask[]): Promise<Map<string, string>> {
  const { toRRule } = await import("@/lib/recurrence");
  const results = new Map<string, string>();
  const today = localTodayISO();

  for (const task of tasks) {
    if (task.gcalEventId && !task.gcalEventId.startsWith("mc")) continue;
    if (task.deletedAt) continue;

    try {
      const rrule = task.recurring && task.recurringInterval ? toRRule(task as any) : null;
      const eventBody = buildTaskEventBody(task, today, rrule);
      const deterministicId = taskIdToGCalId(task.id);
      const created = await createGCalEvent("primary", eventBody, deterministicId);
      if (created?.id) results.set(task.id, created.id);
    } catch (e) {
      console.error(`Failed to push task "${task.title}" to Google Calendar:`, e);
    }
  }

  return results;
}

let cachedEvents: GoogleCalendarEvent[] = [];
let cacheTimestamp = 0;
const CACHE_TTL = 60 * 1000;

export function getCachedGCalEvents(): GoogleCalendarEvent[] {
  return cachedEvents;
}

export async function syncGCalEvents(
  timeMin: string,
  timeMax: string,
  forceRefresh = false,
): Promise<GoogleCalendarEvent[]> {
  if (!forceRefresh && cachedEvents.length > 0 && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cachedEvents;
  }
  // During a rate-limit cool-down show the last good events instead of failing.
  if (gcalCooldownRemaining() > 0 && cachedEvents.length) return cachedEvents;
  // Several screens poll at once; share one read instead of multiplying requests.
  const key = `${timeMin}|${timeMax}`;
  if (eventsFlight?.key === key) return eventsFlight.promise;
  const promise = fetchAllEvents(timeMin, timeMax)
    .then((events) => { cachedEvents = events; cacheTimestamp = Date.now(); return events; })
    .catch((error) => { if (isGCalBusy(error) && cachedEvents.length) return cachedEvents; throw error; })
    .finally(() => { if (eventsFlight?.promise === promise) eventsFlight = null; });
  eventsFlight = { key, promise };
  return promise;
}
let eventsFlight: { key: string; promise: Promise<GoogleCalendarEvent[]> } | null = null;

export function gCalEventToCalEvent(
  gev: GoogleCalendarEvent,
  calColor?: string,
): {
  id: string;
  title: string;
  date: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  color: string;
  category: string;
  description?: string;
  isTask: false;
  isGoogleEvent: true;
  allDay: boolean;
  htmlLink?: string;
  googleEventId: string;
} {
  const isAllDay = !!gev.start.date;
  let date: string;
  let endDate: string | undefined;
  let startTime: string | undefined;
  let endTime: string | undefined;

  if (isAllDay) {
    const startDate = gev.start.date;
    if (!startDate) throw new Error("Google Calendar event is missing a start date");
    date = startDate;
    if (gev.end.date && gev.end.date !== gev.start.date) {
      const endD = new Date(gev.end.date);
      endD.setDate(endD.getDate() - 1);
      const ed = endD.toISOString().split("T")[0];
      endDate = ed !== date ? ed : undefined;
    }
  } else {
    const startDateTime = gev.start.dateTime;
    const endDateTime = gev.end.dateTime;
    if (!startDateTime || !endDateTime)
      throw new Error("Google Calendar event is missing start or end time");
    const startDt = new Date(startDateTime);
    const endDt = new Date(endDateTime);
    date = startDt.toISOString().split("T")[0];
    startTime = startDt.toTimeString().slice(0, 5);
    endTime = endDt.toTimeString().slice(0, 5);
    const endDateStr = endDt.toISOString().split("T")[0];
    endDate = endDateStr !== date ? endDateStr : undefined;
  }

  return {
    id: `gcal-${gev.id}`,
    title: gev.summary || "(No title)",
    date,
    endDate,
    startTime,
    endTime,
    color: calColor || getGCalColor(gev.colorId),
    category: "Google Calendar",
    description: gev.description,
    isTask: false,
    isGoogleEvent: true,
    allDay: isAllDay,
    htmlLink: gev.htmlLink,
    googleEventId: gev.id,
  };
}
