/**
 * Morning briefing — pure, deterministic model.
 *
 * Built from plain records (the private Google Drive backup on the server, or
 * the same rows in a test) plus today's calendar events, always evaluated
 * against the recipient's local day in their time zone — never the day the
 * data was last saved. No browser or server APIs are used here.
 *
 * Secrets never enter the model: only titles, dates, amounts and statuses are
 * copied out of records (website passwords, credentials, notes bodies are not).
 */

export const BRIEFING_RECIPIENT = "papalexios@gmail.com";
export const BRIEFING_DEFAULT_HOUR = 7;
export const BRIEFING_DEFAULT_TIMEZONE = "Europe/Athens";
export const BRIEFING_APP_URL = "https://mission-control-21072026.pages.dev";
/** Retry window: a missed or failed 07:00 send is retried until this many hours later. */
export const BRIEFING_RETRY_HOURS = 5;
export const BRIEFING_MAX_ATTEMPTS_PER_DAY = 6;

import { canonicalWebUrl, isTrustedAudienceReading } from "../intelligenceQuality";
import { comparableAudienceReadings, readingsForCurrentIdentity, roundingUnit } from "../audienceMeasurements";
import type { AudienceReading } from "../db";
import { buildNicheProfiles, compileTopics, effectiveStoryTime, HIGH_PRIORITY, mentionIdentityRelevance, scoreStory } from "../intelligenceScore";
import { externalMentionFilter, hasMentionProof } from "../mentionVisibility";
import { isSecretKey } from "../secrets";
import { failedCheckListed } from "../failedChecks";

type Rec = Record<string, unknown>;

export interface BriefingSource {
  tasks: Rec[];
  payments: Rec[];
  reminders: Rec[];
  habits: Rec[];
  decisions: Rec[];
  validations: Rec[];
  websites: Rec[];
  seoIssues: Rec[];
  streamItems: Rec[];
  /** Trend sources, so the server can score stories against the owner's topics. */
  feedSources?: Rec[];
  /** Watch rules, so publishers muted on Mentions stay out of the email too. */
  watchTerms?: Rec[];
  /** Tracked social profiles and their readings, for the weekly audience line. */
  audienceAccounts?: Rec[];
  audienceReadings?: Rec[];
}

export interface BriefingCalendarEvent {
  id: string;
  title: string;
  /** HH:MM local, absent for all-day events. */
  start?: string;
  end?: string;
  allDay: boolean;
  calendar?: string;
  location?: string;
  link?: string;
}

export interface BriefTask {
  title: string;
  priority: string;
  dueDate?: string;
  dueLabel?: string;
  reason?: string;
  estimateMin?: number;
  time?: string;
  area?: string;
  daysLate?: number;
}

export interface AgendaItem {
  start: string;
  end?: string;
  title: string;
  kind: "event" | "task" | "block" | "reminder";
  detail?: string;
}

export interface BriefBill {
  title: string;
  amount: string;
  dueDate?: string;
  dueLabel: string;
  late: boolean;
  direction: "pay" | "collect";
}

export interface MorningBriefing {
  date: string;
  dateLabel: string;
  shortDateLabel: string;
  timeZone: string;
  greeting: string;
  headline: string;
  stats: { meetings: number; dueToday: number; overdue: number; bills: number; focusMinutes: number; openTotal: number };
  startHere: BriefTask[];
  allDayEvents: string[];
  agenda: AgendaItem[];
  focusWindow?: { start: string; end: string; minutes: number };
  overdue: BriefTask[];
  overdueMore: number;
  dueToday: BriefTask[];
  plannedToday: BriefTask[];
  tomorrow: BriefTask[];
  week: BriefTask[];
  weekMore: number;
  inboxCount: number;
  inboxSample: string[];
  blockedCount: number;
  bills: BriefBill[];
  billTotals: string[];
  reminders: { time: string; title: string; late: boolean }[];
  habits: { name: string; icon: string; streak: number; atRisk: boolean }[];
  decisions: { title: string; severity: string; recommendation?: string }[];
  /** `section` is the app page the line opens (?section=…). */
  watch: { label: string; detail?: string; tone: "red" | "amber" | "blue"; section?: string }[];
  news: { title: string; source: string; url: string }[];
  momentum: { doneYesterday: number; doneWeek: number; donePrevWeek: number; yesterdayTitles: string[] };
  calendarConnected: boolean;
  /** Free time 08:00–20:00 vs. the work you've committed to today. */
  capacity: { freeMinutes: number; bookedMinutes: number; plannedMinutes: number; verdict: "fits" | "tight" | "over" | "unknown"; overBy: number };
  /** 24 half-hour cells from 08:00 to 20:00 for the "day at a glance" bar. */
  dayShape: ("busy" | "free" | "focus" | "past")[];
  /** Small tasks (≤ 15 min) you can clear between meetings. */
  quickWins: BriefTask[];
  /** What to move if today doesn't fit. */
  deferSuggestions: string[];
  /** Tomorrow's first calendar items, "09:30 · Standup". */
  tomorrowEvents: string[];
  /** When the data in this email was last saved, e.g. "Fri 13 Nov, 18:40". */
  dataAsOfLabel?: string;
  /** Set when the data copy could not be read: the email then has no tasks and no calendar. */
  dataProblem?: BriefingDataProblem;
  /** Shown first (banner and first plain-text line) when the data is missing, unreadable or old. */
  dataNotice?: { tone: "red" | "amber"; title: string; text: string };
  /** Day the data copy is from, when it is more than 30 hours old ("Wed 18 Nov"). */
  staleDataFrom?: string;
  /** Why the calendar is missing or may be out of date (replaces the generic line). */
  calendarNote?: string;
}

export type BriefingDataProblem = "missing" | "unreadable" | "not_configured";
/** One collector health row the refreshing device sent with the data copy (sanitized, no secrets). */
export interface BriefingHealthRow {
  id: string;
  label: string;
  status: string;
  lastSuccessAt?: string;
  error?: string;
}
/** A data copy older than this is called out at the top of the email and in its subject. */
export const STALE_DATA_HOURS = 30;
/** Collectors that run by themselves; only these are reported when they stop updating. */
export const BACKGROUND_HEALTH_SOURCES = ["feeds", "mentions", "audience"] as const;
const HEALTH_STALE_MS = 26 * 3_600_000;

// ─── Time-zone helpers ───────────────────────────────────────────────────────

export function zonedParts(date: Date, timeZone: string) {
  let tz = timeZone;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); } catch { tz = "UTC"; }
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute), timeZone: tz };
}

export function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y!, (m || 1) - 1, d || 1) + days * 86_400_000);
  return t.toISOString().slice(0, 10);
}

/** UTC instant of local midnight for `isoDate` in `timeZone` (DST-safe). */
export function zonedMidnightUtc(isoDate: string, timeZone: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  const target = Date.UTC(y!, (m || 1) - 1, d || 1);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const [py, pm, pd] = p.date.split("-").map(Number);
    const seen = Date.UTC(py!, (pm || 1) - 1, pd || 1, p.hour, p.minute);
    guess += target - seen;
  }
  return new Date(guess);
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function longDate(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
export function shortDate(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

export function formatMinutes(value?: number) {
  const minutes = Math.max(0, Math.round(value || 0));
  if (!minutes) return "";
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// ─── Schedule decision ───────────────────────────────────────────────────────

export interface BriefingDeliveryState {
  lastSentDate?: string;
  attemptsDate?: string;
  attempts?: number;
}

/**
 * Whether the scheduler should send now. Sends once per local day, from the
 * chosen hour, retrying a missed/failed send for a few hours, never twice.
 */
export function briefingDue(
  now: Date,
  cfg: { enabled: boolean; sendHour: number; timeZone: string },
  state: BriefingDeliveryState,
): { due: boolean; localDate: string; reason: string } {
  const local = zonedParts(now, cfg.timeZone);
  if (!cfg.enabled) return { due: false, localDate: local.date, reason: "disabled" };
  if (state.lastSentDate === local.date) return { due: false, localDate: local.date, reason: "already-sent" };
  if (local.hour < cfg.sendHour) return { due: false, localDate: local.date, reason: "too-early" };
  if (local.hour >= cfg.sendHour + BRIEFING_RETRY_HOURS) return { due: false, localDate: local.date, reason: "window-closed" };
  if (state.attemptsDate === local.date && (state.attempts || 0) >= BRIEFING_MAX_ATTEMPTS_PER_DAY)
    return { due: false, localDate: local.date, reason: "too-many-attempts" };
  return { due: true, localDate: local.date, reason: "due" };
}

// ─── Backup → source ─────────────────────────────────────────────────────────

/** The only tables the email reads. The server's data copy keeps nothing else (no notes, credentials or settings). */
export const BRIEFING_TABLES = [
  "tasks", "payments", "reminders", "habits", "decisions", "validations", "websites", "seoIssues", "streamItems", "feedSources", "watchTerms",
  "audienceAccounts", "audienceReadings",
] as const satisfies readonly (keyof BriefingSource)[];
export type BriefingTable = (typeof BRIEFING_TABLES)[number];
const TABLES: readonly (keyof BriefingSource)[] = BRIEFING_TABLES;

/** Turn merged Drive backup records (`table::id` → record) into briefing rows. */
export function sourceFromBackupRecords(
  records: Record<string, { data: Rec | null; deleted: boolean }>,
): BriefingSource {
  const source = Object.fromEntries(TABLES.map((t) => [t, [] as Rec[]])) as unknown as BriefingSource;
  for (const [key, record] of Object.entries(records)) {
    if (!record || record.deleted || !record.data) continue;
    const table = key.slice(0, key.indexOf("::")) as keyof BriefingSource;
    if (TABLES.includes(table)) source[table]?.push(record.data);
  }
  return source;
}

/**
 * The server-side snapshot keeps only what the email reads: live rows of the briefing tables,
 * without any secret-named field (website passwords, the credentials table). The Worker never
 * needs them, so they never reach the KV copy.
 */
export function briefingSnapshotRecords<R extends { data: Rec | null; deleted: boolean }>(records: Record<string, R>): Record<string, R> {
  const out: Record<string, R> = {};
  for (const [key, record] of Object.entries(records)) {
    if (!record || record.deleted || !record.data) continue;
    if (!TABLES.includes(key.slice(0, key.indexOf("::")) as keyof BriefingSource)) continue;
    const data = Object.fromEntries(Object.entries(record.data).filter(([field]) => !isSecretKey(field))) as Rec;
    out[key] = { ...record, data };
  }
  return out;
}

// ─── Model ───────────────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const PRIORITY_WEIGHT: Record<string, number> = { critical: 40, high: 25, medium: 10, low: 0 };
const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

const isoDay = (v: unknown) => {
  const s = str(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
};
const hhmm = (v: unknown) => {
  const s = str(v);
  return /^\d{1,2}:\d{2}$/.test(s) ? s.padStart(5, "0") : "";
};
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const safeUrl = (v: unknown) => {
  const s = str(v);
  return /^https?:\/\//i.test(s) ? s : "";
};

function formatMoney(amount: number, currency: string) {
  const code = (currency || "EUR").toUpperCase();
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency: code, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${code}`;
  }
}

function relativeDue(due: string, today: string) {
  const d = daysBetween(today, due);
  if (d < -1) return `${-d} days late`;
  if (d === -1) return "1 day late";
  if (d === 0) return "today";
  if (d === 1) return "tomorrow";
  if (d < 7) return shortDate(due).split(" ")[0]!;
  return shortDate(due);
}

const EMAIL_OWN_HEALTH = /^sync\|(?:[^|]+\|)?(?:email-sender|briefing-snapshot)$/;
/** A health finding the email reports another way: its own health, or a collector in the ops line. */
function healthListedElsewhere(groupKey: string, failing: ReadonlySet<string>): boolean {
  if (EMAIL_OWN_HEALTH.test(groupKey)) return true;
  const collector = /^sync\|(?:[^|]+\|)?([^|]+)$/.exec(groupKey);
  return !!collector && failing.has(collector[1]);
}

export function buildMorningBriefing(
  source: BriefingSource,
  opts: {
    now: Date; timeZone: string; calendar?: BriefingCalendarEvent[] | null; calendarTomorrow?: BriefingCalendarEvent[] | null; dataAsOf?: string;
    /** Transient stories read from saved feeds at send time; never written back. */
    extraNews?: Rec[];
    /** Unattended checks (confirmed site failures, search drops) from the email Worker; listed first. */
    alerts?: MorningBriefing["watch"];
    /** The data copy could not be read: say so instead of announcing a clear day. */
    dataProblem?: BriefingDataProblem | null;
    /** Collector health the refreshing device sent with the data copy, and when it sent it. */
    health?: BriefingHealthRow[];
    healthAt?: string;
    /** Why the calendar is missing or old; replaces the generic "wasn't readable" line. */
    calendarNote?: string;
  },
): MorningBriefing {
  const local = zonedParts(opts.now, opts.timeZone);
  const tz = local.timeZone;
  const today = local.date;
  const tomorrow = addDaysISO(today, 1);
  const weekEnd = addDaysISO(today, 7);
  const yesterday = addDaysISO(today, -1);
  const weekAgo = addDaysISO(today, -7);
  const twoWeeksAgo = addDaysISO(today, -14);
  const localDayOf = (iso: unknown) => {
    const s = str(iso);
    if (!s) return "";
    const t = Date.parse(s);
    return Number.isFinite(t) ? zonedParts(new Date(t), tz).date : isoDay(s);
  };

  const tasks = source.tasks.filter((t) => str(t.title) && !t.deletedAt);
  const open = tasks.filter((t) => t.status !== "done" && !t.archived);
  const planned = (t: Rec) =>
    t.committedOn === today || t.scheduledAt === today ||
    (Array.isArray(t.blocks) && t.blocks.some((b: any) => b && b.date === today && !b.done));
  const sortTasks = (a: Rec, b: Rec) =>
    (PRIORITY_RANK[str(a.priority)] ?? 9) - (PRIORITY_RANK[str(b.priority)] ?? 9) ||
    (isoDay(a.dueDate) || "9999").localeCompare(isoDay(b.dueDate) || "9999") ||
    str(a.title).localeCompare(str(b.title));

  const view = (t: Rec, reason?: string): BriefTask => {
    const due = isoDay(t.dueDate);
    const late = due && due < today ? daysBetween(due, today) : undefined;
    return {
      title: str(t.title).slice(0, 160),
      priority: str(t.priority) || "medium",
      dueDate: due || undefined,
      dueLabel: due ? relativeDue(due, today) : undefined,
      reason,
      estimateMin: num(t.estimateMin),
      time: hhmm(t.startTime) || undefined,
      area: str(t.area) || undefined,
      daysLate: late,
    };
  };

  const overdueRaw = open.filter((t) => isoDay(t.dueDate) && isoDay(t.dueDate) < today).sort((a, b) =>
    isoDay(a.dueDate).localeCompare(isoDay(b.dueDate)) || sortTasks(a, b));
  const dueTodayRaw = open.filter((t) => isoDay(t.dueDate) === today).sort(sortTasks);
  const plannedRaw = open.filter((t) => planned(t) && !(isoDay(t.dueDate) && isoDay(t.dueDate) <= today)).sort(sortTasks);
  const tomorrowRaw = open.filter((t) => isoDay(t.dueDate) === tomorrow).sort(sortTasks);
  const weekRaw = open.filter((t) => isoDay(t.dueDate) > tomorrow && isoDay(t.dueDate) <= weekEnd)
    .sort((a, b) => isoDay(a.dueDate).localeCompare(isoDay(b.dueDate)) || sortTasks(a, b));
  const inboxRaw = open.filter((t) => t.inbox === true);
  const blocked = open.filter((t) => t.status === "blocked");

  // Start here: the three things that matter most today, with the reason.
  const startHere = open
    .filter((t) => !(str(t.notBefore) && str(t.notBefore) > today && !(isoDay(t.dueDate) && isoDay(t.dueDate) <= today)))
    .map((t) => {
      const due = isoDay(t.dueDate);
      let score = -1, reason = "";
      if (due && due < today) { const d = daysBetween(due, today); score = 100 + Math.min(d, 14) * 2; reason = d === 1 ? "1 day late" : `${d} days late`; }
      else if (due === today) { score = 85; reason = "due today"; }
      else if (t.committedOn === today) { score = 75; reason = "committed for today"; }
      else if (planned(t)) { score = 65; reason = "planned for today"; }
      else if (due === tomorrow) { score = 45; reason = "due tomorrow"; }
      if (score < 0) return null;
      score += PRIORITY_WEIGHT[str(t.priority)] ?? 0;
      if (t.important === true) score += 15;
      if (t.status === "in-progress") score += 8;
      if (t.status === "blocked") score -= 30;
      return { t, score, reason };
    })
    .filter((x): x is { t: Rec; score: number; reason: string } => !!x)
    .sort((a, b) => b.score - a.score || sortTasks(a.t, b.t))
    .slice(0, 3)
    .map(({ t, reason }) => view(t, reason));

  // Calendar + timed work → one agenda.
  const mirroredIds = new Set(tasks.map((t) => str(t.gcalEventId)).filter(Boolean));
  const events = (opts.calendar || []).filter((e) => !mirroredIds.has(e.id));
  const agenda: AgendaItem[] = [];
  const allDayEvents: string[] = [];
  for (const e of events) {
    if (e.allDay || !e.start) { allDayEvents.push(e.title); continue; }
    agenda.push({ start: e.start, end: e.end, title: e.title, kind: "event", detail: [e.location, e.calendar].filter(Boolean).join(" · ") || undefined });
  }
  for (const t of open) {
    const blocks = Array.isArray(t.blocks) ? (t.blocks as any[]).filter((b) => b && b.date === today && !b.done && hhmm(b.start)) : [];
    for (const b of blocks) agenda.push({ start: hhmm(b.start), end: hhmm(b.end) || undefined, title: str(t.title), kind: "block", detail: "work block" });
    if (!blocks.length && hhmm(t.startTime) && (isoDay(t.dueDate) === today || t.scheduledAt === today))
      agenda.push({ start: hhmm(t.startTime), end: hhmm(t.endTime) || undefined, title: str(t.title), kind: "task", detail: "task" });
  }
  const remindersToday: MorningBriefing["reminders"] = [];
  for (const r of source.reminders) {
    if (!["pending", "snoozed"].includes(str(r.status)) || !str(r.title)) continue;
    const t = Date.parse(str(r.remindAt));
    if (!Number.isFinite(t)) continue;
    const p = zonedParts(new Date(t), tz);
    if (p.date > today) continue;
    const time = fromMin(p.hour * 60 + p.minute);
    const late = p.date < today;
    remindersToday.push({ time: late ? shortDate(p.date) : time, title: str(r.title).slice(0, 140), late });
    if (!late) agenda.push({ start: time, title: str(r.title), kind: "reminder", detail: "reminder" });
  }
  remindersToday.sort((a, b) => Number(b.late) - Number(a.late) || a.time.localeCompare(b.time));
  agenda.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));

  // Longest free stretch between 08:00 and 20:00 (after "now" if later).
  let focusWindow: MorningBriefing["focusWindow"];
  const nowMin = local.hour * 60 + local.minute;
  // Free time is only known with a calendar; without one, no focus window or capacity is claimed.
  const calendarKnown = Array.isArray(opts.calendar);
  const busy = agenda.filter((a) => a.kind !== "reminder").map((a) => {
    const s = toMin(a.start); const e = a.end ? toMin(a.end) : s + 30;
    return [s, Math.max(e, s + 15)] as const;
  }).sort((a, b) => a[0] - b[0]);
  {
    const dayStart = Math.max(8 * 60, nowMin), dayEnd = 20 * 60;
    let cursor = dayStart, best: [number, number] | null = null;
    for (const [s, e] of busy) {
      if (s > cursor && (!best || s - cursor > best[1] - best[0])) best = [cursor, Math.min(s, dayEnd)];
      cursor = Math.max(cursor, e);
      if (cursor >= dayEnd) break;
    }
    if (cursor < dayEnd && (!best || dayEnd - cursor > best[1] - best[0])) best = [cursor, dayEnd];
    if (calendarKnown && best && best[1] - best[0] >= 45) {
      const start = Math.ceil(best[0] / 15) * 15;
      if (best[1] - start >= 45) focusWindow = { start: fromMin(start), end: fromMin(best[1]), minutes: best[1] - start };
    }
  }

  // Money.
  const bills: BriefBill[] = [];
  const totals = new Map<string, number>();
  for (const p of source.payments) {
    const status = str(p.status);
    if (status === "paid" || status === "cancelled" || !str(p.title)) continue;
    const due = isoDay(p.dueDate);
    const late = status === "overdue" || (!!due && due < today);
    if (!late && !(due && due <= weekEnd)) continue;
    const amount = num(p.amount) ?? 0;
    const currency = str(p.currency) || "EUR";
    const direction = ["income", "invoice"].includes(str(p.type)) ? "collect" : "pay";
    bills.push({ title: str(p.title).slice(0, 120), amount: amount ? formatMoney(amount, currency) : "", dueDate: due || undefined,
      dueLabel: due ? relativeDue(due, today) : "overdue", late, direction });
    if (direction === "pay" && amount) totals.set(currency.toUpperCase(), (totals.get(currency.toUpperCase()) || 0) + amount);
  }
  bills.sort((a, b) => Number(b.late) - Number(a.late) || (a.dueDate || "").localeCompare(b.dueDate || ""));
  const billTotals = [...totals.entries()].map(([c, a]) => formatMoney(a, c));

  // Habits: daily habits, streak through yesterday, at risk if yesterday missed.
  const habits = source.habits
    .filter((h) => str(h.name) && (str(h.frequency) || "daily") === "daily")
    .map((h) => {
      const done = new Set((Array.isArray(h.completions) ? h.completions : []).map((c) => isoDay(c)).filter(Boolean));
      let streak = 0, day = done.has(today) ? today : yesterday;
      while (done.has(day) && streak < 3650) { streak++; day = addDaysISO(day, -1); }
      return { name: str(h.name).slice(0, 60), icon: str(h.icon).slice(0, 4), streak, atRisk: !done.has(yesterday) && !done.has(today) };
    })
    .sort((a, b) => b.streak - a.streak)
    .slice(0, 8);

  // One line per finding identity (two devices could each save one before ids were
  // stable; the newest copy wins). Overdue-task findings repeat the Overdue list.
  // Collector health is reported once, in the ops line; the email's own sender and data
  // copy are never listed as findings in the email they produce.
  const failingHealth = new Set((opts.health ?? []).filter((row) => row.status === "error").map((row) => str(row.id)));
  const newestByIdentity = new Map<string, Rec>();
  for (const d of source.decisions) {
    if (!str(d.title) || d.source === "task" || str(d.mergedInto)) continue;
    if (healthListedElsewhere(str(d.groupKey), failingHealth)) continue;
    if (!(d.status === "open" || (d.status === "later" && isoDay(d.deferUntil) && isoDay(d.deferUntil) <= today))) continue;
    const identity = str(d.groupKey) || str(d.id);
    const held = newestByIdentity.get(identity);
    if (!held || str(d.updatedAt) > str(held.updatedAt)) newestByIdentity.set(identity, d);
  }
  // Copies without a group key also collapse by title.
  const seenFindings = new Set<string>();
  const decisions = [...newestByIdentity.values()]
    .sort((a, b) => (SEVERITY_RANK[str(a.severity)] ?? 9) - (SEVERITY_RANK[str(b.severity)] ?? 9))
    .filter((d) => {
      const key = str(d.groupKey) || str(d.title).toLowerCase();
      if (seenFindings.has(key)) return false;
      seenFindings.add(key);
      return true;
    })
    .slice(0, 4)
    .map((d) => ({ title: str(d.title).slice(0, 140), severity: str(d.severity) || "medium", recommendation: str(d.recommendation).slice(0, 220) || undefined }));

  const watch: MorningBriefing["watch"] = [...(opts.alerts ?? [])];
  const ops = opsHealthLine(opts.health ?? [], opts.healthAt, tz);
  if (ops) watch.push(ops);
  for (const w of source.websites) {
    if (w.status === "down") watch.push({ label: `${str(w.name)} is down`, detail: safeUrl(w.url) || undefined, tone: "red", section: "websites" });
    else if (w.status === "maintenance") watch.push({ label: `${str(w.name)} in maintenance`, tone: "amber", section: "websites" });
  }
  // A site check the Worker already reports as a red line above is not counted again here.
  const alertText = (opts.alerts ?? []).map((line) => `${line.label} · ${line.detail ?? ""}`.toLowerCase());
  const siteNames = new Map(source.websites.map((w) => [str(w.id), str(w.name)]));
  const shownAsAlert = (i: Rec) => {
    const name = siteNames.get(str(i.websiteId));
    const line = name ? `${name}: ${str(i.title)}`.toLowerCase() : "";
    return !!line && alertText.some((text) => text.includes(line));
  };
  const seriousSeo = source.seoIssues.filter((i) =>
    ["critical", "high"].includes(str(i.severity)) && !["resolved", "fixed", "ignored", "closed", "done", "wont-fix"].includes(str(i.status)) &&
    !shownAsAlert(i));
  if (seriousSeo.length) watch.push({ label: `${seriousSeo.length} serious SEO issue${seriousSeo.length === 1 ? "" : "s"} open`,
    detail: seriousSeo.slice(0, 2).map((i) => str(i.title)).join(" · ").slice(0, 200), tone: "amber", section: "seo" });
  const validationsDue = source.validations.filter((v) => failedCheckListed(v, source.validations, today) ||
    (isoDay(v.reviewAt) && isoDay(v.reviewAt) <= today && !["passed", "failed"].includes(str(v.status))));
  if (validationsDue.length) watch.push({ label: `${validationsDue.length} change${validationsDue.length === 1 ? "" : "s"} to verify`,
    detail: validationsDue.slice(0, 2).map((v) => str(v.title)).join(" · ").slice(0, 200), tone: "blue" });
  if (blocked.length) watch.push({ label: `${blocked.length} task${blocked.length === 1 ? "" : "s"} blocked`,
    detail: blocked.slice(0, 2).map((t) => str(t.title)).join(" · ").slice(0, 200), tone: "amber", section: "tasks" });

  // Worth reading: only stories the owner has not archived or dismissed, fresh
  // by publication (or discovery when undated), and relevant to tracked topics,
  // website niches or a verified identity. Priority is recomputed now; the score
  // stored at collection time was recency-driven and may predate archiving.
  const nowMs = opts.now.getTime();
  const freshCutoff = nowMs - 36 * 3_600_000;
  const topics = compileTopics((source.feedSources || [])
    .filter((f) => f.enabled === true && Array.isArray(f.topics))
    .flatMap((f) => (f.topics as unknown[]).filter((t): t is string => typeof t === "string")));
  const profiles = buildNicheProfiles(source.websites.filter((w) => str(w.id)) as never);
  const isActive = (n: Rec) => (str(n.status) || "active") === "active";
  const identityRelevance = (n: Rec) => mentionIdentityRelevance({ verification: str(n.verification), confidence: str(n.confidence) });
  // Same rule as the Mentions page: own-site pages and muted publishers are not mentions.
  const externalMention = externalMentionFilter({ websites: source.websites, watchTerms: source.watchTerms });
  const verifiedMention = (n: Rec) => hasMentionProof(n.articleProof) && identityRelevance(n) > 0 && externalMention(n);
  const storedUrls = new Set(source.streamItems.map((n) => canonicalWebUrl(str(n.url))).filter(Boolean));
  const transient = (opts.extraNews || []).filter((n) => !storedUrls.has(canonicalWebUrl(str(n.url))));
  const seenNews = new Set<string>();
  const news = [...source.streamItems, ...transient]
    .filter((n) => {
      if (n.read || !str(n.title) || !safeUrl(n.url) || !isActive(n)) return false;
      if (str(n.kind) === "mention" && !verifiedMention(n)) return false;
      // An undated story placed by discovery time may be an old article seen for
      // the first time (e.g. a newly added source), so it is not a fresh trend.
      // Mentions keep discovery time: a new verified mention is news to the owner.
      if (str(n.kind) !== "mention" && str(n.dateBasis) === "discovered") return false;
      const at = effectiveStoryTime({ publishedAt: str(n.publishedAt), discoveredAt: str(n.discoveredAt), dateBasis: str(n.dateBasis) || undefined });
      return Number.isFinite(at) && at >= freshCutoff && at <= nowMs + 5 * 60_000;
    })
    .map((n) => ({
      n,
      rank: scoreStory(
        { title: str(n.title), summary: str(n.summary) || undefined, aiSummary: str(n.aiSummary) || undefined, publishedAt: str(n.publishedAt), dateBasis: str(n.dateBasis) || undefined },
        { topics, profiles, extraRelevance: str(n.kind) === "mention" ? identityRelevance(n) : 0 },
        nowMs,
      ),
    }))
    .filter(({ rank }) => rank.relevance > 0 && rank.score >= HIGH_PRIORITY)
    .sort((a, b) => b.rank.score - a.rank.score)
    .filter(({ n }) => {
      const key = canonicalWebUrl(str(n.url));
      if (seenNews.has(key)) return false;
      seenNews.add(key);
      return true;
    })
    .slice(0, 3)
    .map(({ n }) => ({ title: str(n.title).slice(0, 160), source: str(n.source).slice(0, 60), url: safeUrl(n.url) }));

  // New verified mentions since yesterday's email, one per article and watch rule.
  const mentionKeys = new Set(source.streamItems
    .filter((n) => str(n.kind) === "mention" && isActive(n) && !n.read && verifiedMention(n) &&
      Date.parse(str(n.discoveredAt)) >= nowMs - 24 * 3_600_000)
    .map((n) => `${str(n.sourceId) || str(n.matchedTerm)}|${canonicalWebUrl(str(n.url))}`));
  const newMentions = source.streamItems.filter((n) => mentionKeys.has(`${str(n.sourceId) || str(n.matchedTerm)}|${canonicalWebUrl(str(n.url))}`));
  if (mentionKeys.size) watch.push({
    label: `${mentionKeys.size} new verified mention${mentionKeys.size === 1 ? "" : "s"}`,
    detail: [...new Set(newMentions.map((n) => str(n.matchedTerm)).filter(Boolean))].slice(0, 3).join(" · ").slice(0, 200) || undefined,
    tone: "blue",
    section: "mentions",
  });

  const audience = audienceWeek(source.audienceAccounts || [], source.audienceReadings || [], nowMs);
  if (audience.length) {
    const total = audience.reduce((sum, move) => sum + move.delta, 0);
    const approx = audience.some((move) => move.approximate) ? "~" : "";
    watch.push({
      label: `Audience: ${approx}${signed(total)} follower${Math.abs(total) === 1 ? "" : "s"} vs a week ago`,
      detail: audience.slice(0, 3).map((move) => `${move.label} ${move.approximate ? "~" : ""}${signed(move.delta)}`).join(" · ").slice(0, 200),
      tone: total < 0 ? "amber" : "blue",
    });
  }

  const doneDays = tasks.filter((t) => t.status === "done" && str(t.completedAt)).map((t) => ({ t, day: localDayOf(t.completedAt) }));
  const doneYesterday = doneDays.filter((x) => x.day === yesterday);
  const momentum = {
    doneYesterday: doneYesterday.length,
    doneWeek: doneDays.filter((x) => x.day >= weekAgo && x.day < today).length,
    donePrevWeek: doneDays.filter((x) => x.day >= twoWeeksAgo && x.day < weekAgo).length,
    yesterdayTitles: doneYesterday.slice(0, 5).map((x) => str(x.t.title).slice(0, 100)),
  };

  const meetings = agenda.filter((a) => a.kind === "event").length + allDayEvents.length;
  const focusMinutes = [...overdueRaw, ...dueTodayRaw, ...plannedRaw].reduce((s, t) => s + (num(t.estimateMin) || 0), 0);

  // Day at a glance + capacity (08:00–20:00, from now if the email is late).
  const DAY_START = 8 * 60, DAY_END = 20 * 60;
  const isBusy = (m: number) => busy.some(([s, e]) => m < e && m + 30 > s);
  const focusRange = focusWindow ? [toMin(focusWindow.start), toMin(focusWindow.end)] as const : null;
  const dayShape: MorningBriefing["dayShape"] = [];
  let freeMinutes = 0, bookedMinutes = 0;
  for (let m = DAY_START; m < DAY_END; m += 30) {
    if (m + 30 <= nowMin) { dayShape.push("past"); continue; }
    if (!calendarKnown) { dayShape.push("free"); continue; }
    if (isBusy(m)) { dayShape.push("busy"); bookedMinutes += 30; continue; }
    freeMinutes += 30;
    dayShape.push(focusRange && m >= focusRange[0] && m + 30 <= focusRange[1] ? "focus" : "free");
  }
  const blockedMin = new Set(open.flatMap((t) => (Array.isArray(t.blocks) ? (t.blocks as any[]) : []).filter((b) => b && b.date === today && hhmm(b.start)).map(() => str(t.id) || str(t.title))));
  const plannedMinutes = [...overdueRaw, ...dueTodayRaw, ...plannedRaw]
    .filter((t) => !blockedMin.has(str(t.id) || str(t.title)))
    .reduce((s, t) => s + (num(t.estimateMin) || 0), 0);
  const usable = Math.round(freeMinutes * 0.75); // leave room for breaks, email and the unexpected
  const verdict: MorningBriefing["capacity"]["verdict"] = !plannedMinutes || !calendarKnown ? "unknown" : plannedMinutes <= usable * 0.8 ? "fits" : plannedMinutes <= usable ? "tight" : "over";
  const overBy = Math.max(0, plannedMinutes - usable);
  const deferSuggestions = verdict === "over"
    ? [...plannedRaw, ...dueTodayRaw].filter((t) => !["critical", "high"].includes(str(t.priority)) && t.important !== true)
      .sort((a, b) => (PRIORITY_RANK[str(b.priority)] ?? 9) - (PRIORITY_RANK[str(a.priority)] ?? 9) || (num(b.estimateMin) || 0) - (num(a.estimateMin) || 0))
      .slice(0, 3).map((t) => str(t.title).slice(0, 100))
    : [];

  const startTitles = new Set(startHere.map((t) => t.title));
  const quickWins = open
    .filter((t) => (num(t.estimateMin) || 99) <= 15 && !startTitles.has(str(t.title).slice(0, 160)) && t.status !== "blocked" && t.inbox !== true &&
      !(str(t.notBefore) && str(t.notBefore) > today))
    .sort(sortTasks).slice(0, 4).map((t) => view(t));

  const tomorrowEvents = (opts.calendarTomorrow || [])
    .filter((e) => !mirroredIds.has(e.id))
    .sort((a, b) => (a.start || "00:00").localeCompare(b.start || "00:00"))
    .slice(0, 4).map((e) => `${e.allDay || !e.start ? "All day" : e.start} · ${e.title}`);

  let dataAsOfLabel: string | undefined;
  let staleDataFrom: string | undefined;
  let dataNotice: MorningBriefing["dataNotice"];
  const asOf = opts.dataAsOf ? Date.parse(opts.dataAsOf) : NaN;
  if (Number.isFinite(asOf)) {
    const p = zonedParts(new Date(asOf), tz);
    dataAsOfLabel = `${shortDate(p.date)}, ${fromMin(p.hour * 60 + p.minute)}`;
    const ageHours = (nowMs - asOf) / 3_600_000;
    if (!opts.dataProblem && ageHours > STALE_DATA_HOURS) {
      const days = Math.max(1, Math.round(ageHours / 24));
      staleDataFrom = shortDate(p.date);
      dataNotice = {
        tone: "amber",
        title: `Built from data ${days} day${days === 1 ? "" : "s"} old`,
        text: `Built from data ${days} day${days === 1 ? "" : "s"} old (${dataAsOfLabel}): anything done or added since is missing. Open Mission Control to refresh it.`,
      };
    }
  }
  if (opts.dataProblem) dataNotice = { tone: "red", title: "Your data is missing from this email", text: DATA_PROBLEM_TEXT[opts.dataProblem] };
  const billsDue = bills.filter((b) => b.direction === "pay" && (b.late || b.dueDate === today || b.dueDate === tomorrow)).length;

  const greeting = local.hour < 12 ? "Good morning" : local.hour < 18 ? "Good afternoon" : "Good evening";
  const parts: string[] = [];
  if (meetings) parts.push(`${meetings} calendar event${meetings === 1 ? "" : "s"}`);
  if (dueTodayRaw.length) parts.push(`${dueTodayRaw.length} deadline${dueTodayRaw.length === 1 ? "" : "s"}`);
  if (overdueRaw.length) parts.push(`${overdueRaw.length} overdue`);
  if (billsDue) parts.push(`${billsDue} bill${billsDue === 1 ? "" : "s"} due`);
  const first = startHere[0]?.title;
  let headline: string;
  if (opts.dataProblem) headline = DATA_PROBLEM_HEADLINE[opts.dataProblem];
  else if (!parts.length && !first) headline = "A clear runway today — nothing is due and nothing is late. Protect the time for deep work.";
  else if (!parts.length) headline = `Nothing is due or late today. Best use of the morning: “${first}”.`;
  else {
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]!;
    headline = `Today: ${list}.${first ? ` Start with “${first}”.` : ""}`;
  }

  return {
    date: today,
    dateLabel: longDate(today),
    shortDateLabel: shortDate(today),
    timeZone: tz,
    greeting,
    headline,
    stats: { meetings, dueToday: dueTodayRaw.length, overdue: overdueRaw.length, bills: billsDue, focusMinutes, openTotal: open.length },
    startHere,
    allDayEvents: allDayEvents.slice(0, 6),
    agenda: agenda.slice(0, 14),
    focusWindow,
    overdue: overdueRaw.slice(0, 8).map((t) => view(t)),
    overdueMore: Math.max(0, overdueRaw.length - 8),
    dueToday: dueTodayRaw.slice(0, 8).map((t) => view(t)),
    plannedToday: plannedRaw.slice(0, 6).map((t) => view(t)),
    tomorrow: tomorrowRaw.slice(0, 6).map((t) => view(t)),
    week: weekRaw.slice(0, 8).map((t) => view(t)),
    weekMore: Math.max(0, weekRaw.length - 8),
    inboxCount: inboxRaw.length,
    inboxSample: inboxRaw.slice(0, 3).map((t) => str(t.title).slice(0, 100)),
    blockedCount: blocked.length,
    bills: bills.slice(0, 8),
    billTotals,
    reminders: remindersToday.slice(0, 8),
    habits,
    decisions,
    watch: watch.slice(0, 6),
    news,
    momentum,
    calendarConnected: Array.isArray(opts.calendar),
    capacity: { freeMinutes, bookedMinutes, plannedMinutes, verdict, overBy },
    dayShape,
    quickWins,
    deferSuggestions,
    tomorrowEvents,
    dataAsOfLabel,
    dataProblem: opts.dataProblem || undefined,
    dataNotice,
    staleDataFrom,
    calendarNote: opts.calendarNote,
  };
}

const DATA_PROBLEM_HEADLINE: Record<BriefingDataProblem, string> = {
  missing: "Your tasks and calendar are missing: no copy of your data has reached the email yet.",
  unreadable: "Your tasks and calendar are missing: the copy of your data could not be read.",
  not_configured: "Your tasks and calendar are missing: the email sender cannot open your data.",
};
const DATA_PROBLEM_TEXT: Record<BriefingDataProblem, string> = {
  missing:
    "No copy of your Mission Control data has reached the email yet, so tasks and calendar are missing. Open Mission Control once to send one.",
  unreadable:
    "Mission Control could not read your data copy (the server key changed), so tasks and calendar are missing. Open the app once to refresh it.",
  not_configured:
    "The email sender has no key to open your data copy, so tasks and calendar are missing. Give it the same DIGEST_CRON_SECRET as the site.",
};

/**
 * One line for collectors that are failing, or background collectors that had stopped updating
 * when the data was copied. Page-driven sources only count when they fail, never for age.
 */
export function opsHealthLine(rows: readonly BriefingHealthRow[], healthAt: string | undefined, timeZone: string): MorningBriefing["watch"][number] | null {
  const at = Date.parse(healthAt || "");
  const day = (iso?: string) => {
    const t = Date.parse(iso || "");
    return Number.isFinite(t) ? shortDate(zonedParts(new Date(t), timeZone).date) : "";
  };
  const failing: string[] = [];
  const stopped: string[] = [];
  const errors: string[] = [];
  for (const row of rows) {
    const label = str(row.label).slice(0, 60) || str(row.id).slice(0, 60);
    if (!label) continue;
    const last = day(row.lastSuccessAt);
    if (row.status === "error") {
      failing.push(`${label} failing${last ? ` (last worked ${last})` : ""}`);
      if (str(row.error)) errors.push(str(row.error).slice(0, 120));
    } else if ((BACKGROUND_HEALTH_SOURCES as readonly string[]).includes(row.id) && row.status === "ok" && Number.isFinite(at)) {
      const t = Date.parse(row.lastSuccessAt || "");
      if (Number.isFinite(t) && at - t > HEALTH_STALE_MS) stopped.push(`${label} not updated since ${last}`);
    }
  }
  const items = [...failing, ...stopped];
  if (!items.length) return null;
  return {
    label: `Needs attention: ${items.slice(0, 3).join(" · ")}${items.length > 3 ? ` · ${items.length - 3} more` : ""}`.slice(0, 220),
    detail: errors.slice(0, 2).join(" · ").slice(0, 200) || undefined,
    tone: failing.length ? "red" : "amber",
    section: "settings",
  };
}

const DAY_MS = 86_400_000;
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "-" : ""}${Math.abs(value).toLocaleString("en-GB")}`;

/**
 * Follower change per tracked profile against a reading about a week older,
 * using the Audience page's rules: identity-verified readings only, compared
 * like for like (same provider, account and metric). A profile with no reading
 * in the last 3 days, no baseline 6.5–10 days before its latest reading, or a
 * change that YouTube's rounding could hide is left out rather than guessed.
 * Two tracked profiles that resolve to one provider account count once.
 */
export function audienceWeek(accounts: Rec[], readings: Rec[], nowMs: number) {
  const byAccount = new Map<string, AudienceReading[]>();
  for (const row of readings) {
    const reading = row as unknown as AudienceReading;
    const at = Date.parse(str(reading.capturedAt));
    if (!str(reading.accountId) || !Number.isFinite(at) || at > nowMs + 5 * 60_000 || !isTrustedAudienceReading(reading)) continue;
    byAccount.set(reading.accountId, [...(byAccount.get(reading.accountId) || []), reading]);
  }
  const seen = new Set<string>();
  const moves: { label: string; delta: number; approximate: boolean }[] = [];
  for (const account of accounts) {
    // After a profile URL edit, the previous account's readings are not this profile's growth.
    const series = readingsForCurrentIdentity(byAccount.get(str(account.id)) || [], account).sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
    const latest = series.at(-1);
    if (!latest) continue;
    const latestAt = Date.parse(latest.capturedAt);
    if (nowMs - latestAt > 3 * DAY_MS) continue;
    const base = series.filter((reading) => {
      const age = latestAt - Date.parse(reading.capturedAt);
      return age >= 6.5 * DAY_MS && age <= 10 * DAY_MS && comparableAudienceReadings(reading, latest);
    }).at(-1);
    if (!base) continue;
    // One audience per platform account: two URLs of the same profile count once, but the same
    // handle on two platforms (the public-page fallback reports one provider name for all of them)
    // is two audiences. The platform is part of the key, as in the Audience page's twin check.
    const identity = JSON.stringify([str(account.platform), latest.provider || "", latest.providerAccountId || latest.verifiedHandle?.toLowerCase() || str(account.id)]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const now = latest.followers as number, before = base.followers as number;
    const value = now - before;
    let approximate = false;
    if (latest.metricSemantics === "rounded") {
      if (value - roundingUnit(before) < 0 && value + roundingUnit(now) > 0) continue;
      approximate = roundingUnit(before) + roundingUnit(now) > 0;
    } else if (latest.metricSemantics !== "exact") continue;
    if (!value) continue;
    const name = str(account.label) || str(account.handle) || "Profile";
    const platform = str(account.platform);
    moves.push({ label: `${name}${platform ? ` (${platform})` : ""}`.slice(0, 80), delta: value, approximate });
  }
  return moves.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.label.localeCompare(b.label));
}

export function briefingSubject(b: MorningBriefing): string {
  // Never "clear day" when the data could not be read: the owner would trust an empty list.
  if (b.dataProblem) return `⚠️ ${b.shortDateLabel} — data unavailable`;
  const bits: string[] = [];
  if (b.stats.overdue) bits.push(`${b.stats.overdue} overdue`);
  if (b.stats.dueToday) bits.push(`${b.stats.dueToday} due`);
  if (b.stats.meetings) bits.push(`${b.stats.meetings} on calendar`);
  if (b.stats.bills) bits.push(`${b.stats.bills} bill${b.stats.bills === 1 ? "" : "s"}`);
  const first = b.startHere[0]?.title;
  const lead = first && first.length <= 48 ? ` · start with ${first}` : "";
  return `☀️ ${b.shortDateLabel} — ${bits.length ? bits.join(" · ") : "clear day"}${lead}${b.staleDataFrom ? ` (data from ${b.staleDataFrom})` : ""}`;
}

export function briefingPlainText(b: MorningBriefing): string {
  const L: string[] = [...(b.dataNotice ? [`⚠️ ${b.dataNotice.text}`, ""] : []), `${b.greeting} — ${b.dateLabel}`, b.headline, ""];
  const list = (title: string, rows: string[]) => { if (rows.length) L.push(title.toUpperCase(), ...rows.map((r) => `• ${r}`), ""); };
  list("Start here", b.startHere.map((t, i) => `${i + 1}. ${t.title}${t.reason ? ` (${t.reason})` : ""}`));
  list("Schedule", [...b.allDayEvents.map((e) => `All day · ${e}`), ...b.agenda.map((a) => `${a.start}${a.end ? `–${a.end}` : ""} · ${a.title}`)]);
  if (b.calendarNote && !b.dataProblem) L.push(b.calendarNote, "");
  if (b.focusWindow) L.push(`Best focus window: ${b.focusWindow.start}–${b.focusWindow.end} (${formatMinutes(b.focusWindow.minutes)})`, "");
  if (b.capacity.verdict !== "unknown") L.push(capacityLine(b), "");
  list("Move to another day", b.deferSuggestions);
  list("Quick wins (15 min or less)", b.quickWins.map((t) => t.title));
  list("Overdue", b.overdue.map((t) => `${t.title} — ${t.dueLabel}`));
  list("Due today", b.dueToday.map((t) => t.title));
  list("Planned today", b.plannedToday.map((t) => t.title));
  list("Money", b.bills.map((x) => `${x.title}${x.amount ? ` · ${x.amount}` : ""} · ${x.dueLabel}`));
  list("Reminders", b.reminders.map((r) => `${r.time} · ${r.title}`));
  list("Habits", b.habits.map((h) => `${h.name} · ${h.streak}-day streak${h.atRisk ? " (restart today)" : ""}`));
  list("Tomorrow", [...b.tomorrowEvents, ...b.tomorrow.map((t) => t.title)]);
  list("This week", b.week.map((t) => `${t.title} — ${t.dueLabel}`));
  list("Findings waiting", b.decisions.map((d) => d.title));
  list("Watch", b.watch.map((w) => w.label));
  list("Worth reading", b.news.map((n) => `${n.title} — ${n.url}`));
  L.push(`Done yesterday: ${b.momentum.doneYesterday} · last 7 days: ${b.momentum.doneWeek}`, "", `Open Mission Control: ${BRIEFING_APP_URL}/`);
  if (b.dataAsOfLabel) L.push(`Data as of ${b.dataAsOfLabel}`);
  return L.join("\n");
}

/** One honest sentence about whether today's committed work fits the free time. */
export function capacityLine(b: MorningBriefing): string {
  const { verdict, plannedMinutes, freeMinutes, overBy } = b.capacity;
  if (!b.calendarConnected) return "Free time unknown: the calendar is not available in this email.";
  const planned = formatMinutes(plannedMinutes), free = formatMinutes(freeMinutes) || "no time";
  if (verdict === "over") return `Today is overbooked: ${planned} of work for ${free} free — about ${formatMinutes(overBy)} too much. Move something before you start.`;
  if (verdict === "tight") return `Tight but doable: ${planned} of work in ${free} free. Protect the focus window.`;
  if (verdict === "fits") return `${planned} of work with ${free} free — room to breathe.`;
  return freeMinutes ? `${free} free between 08:00 and 20:00.` : "Your calendar is full between 08:00 and 20:00.";
}
