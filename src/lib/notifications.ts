// ─── Notification Engine ─────────────────────────────────────────────────────
// Notification checks for tasks and standalone reminders while the app is open. A page in
// the background (another tab or app) keeps checking only when OS notifications are already
// allowed and can actually be shown, and then alerts with the OS notification alone; otherwise
// it waits for the foreground so nothing is consumed unseen. No background push service.

import { db } from "@/lib/db";
import type { Task, Reminder } from "@/lib/db";
import { toast } from "sonner";
import { markCloudRecordDirty, queueCloudPush } from "@/lib/cloudSync";
import { claimDueReminder, shouldNotifyReminder } from "@/lib/reminderNotifications";
import { useNavigationStore } from "@/stores/navigationStore";

const REMINDER_OFFSETS: Record<string, number> = {
  "at-time": 0,
  "5min": 5 * 60_000,
  "15min": 15 * 60_000,
  "30min": 30 * 60_000,
  "1hr": 60 * 60_000,
  "2hr": 2 * 60 * 60_000,
  "1day": 24 * 60 * 60_000,
};

const REMINDER_LABELS: Record<string, string> = {
  none: "No reminder",
  "at-time": "At due time",
  "5min": "5 minutes before",
  "15min": "15 minutes before",
  "30min": "30 minutes before",
  "1hr": "1 hour before",
  "2hr": "2 hours before",
  "1day": "1 day before",
};

export { REMINDER_LABELS };

/** Get a human-readable label for any reminder key (including custom) */
export function getReminderLabel(key: string): string {
  if (REMINDER_LABELS[key]) return REMINDER_LABELS[key];
  if (key.startsWith("custom:")) {
    const mins = parseInt(key.split(":")[1], 10);
    if (isNaN(mins)) return key;
    if (mins < 60) return `${mins} minutes before`;
    if (mins === 60) return "1 hour before";
    if (mins < 1440) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m ? `${h}h ${m}m before` : `${h} hours before`;
    }
    const d = Math.floor(mins / 1440);
    const rem = mins % 1440;
    if (rem === 0) return `${d} day${d > 1 ? "s" : ""} before`;
    return `${d}d ${Math.floor(rem / 60)}h before`;
  }
  return key;
}

/** Get offset in ms for a reminder key */
function getOffsetMs(key: string): number {
  if (REMINDER_OFFSETS[key] !== undefined) return REMINDER_OFFSETS[key];
  if (key.startsWith("custom:")) {
    const mins = parseInt(key.split(":")[1], 10);
    if (!isNaN(mins)) return mins * 60_000;
  }
  return 0;
}

/** Request browser notification permission (call once on user action) */
export async function requestNotificationPermission(): Promise<boolean> {
  if (!("Notification" in window)) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  const result = await Notification.requestPermission();
  return result === "granted";
}

/** Get the due datetime in ms */
function getDueMs(task: Task): number | null {
  if (!task.dueDate) return null;
  const dateStr = task.dueDate;
  const timeStr = task.allDay === false && task.startTime ? task.startTime : "09:00";
  const dueMs = new Date(`${dateStr}T${timeStr}`).getTime();
  return isNaN(dueMs) ? null : dueMs;
}

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

// Some browsers grant permission but refuse page notifications (Android Chrome throws
// "Illegal constructor" and only allows them from a service worker). Once that happens the
// page stops trying for the rest of its session, so a hidden page neither polls nor claims.
let pageNotificationsRefused = false;

/** OS notifications are allowed and showable: the only way a hidden page may alert. */
export function canNotifyInBackground(): boolean {
  return (
    !pageNotificationsRefused &&
    typeof window !== "undefined" &&
    "Notification" in window &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted"
  );
}

/** Show an OS notification when allowed; null when it is not allowed or the browser refuses. */
function showOsNotification(title: string, options: NotificationOptions): Notification | null {
  if (!canNotifyInBackground()) return null;
  try {
    return new Notification(title, options);
  } catch {
    pageNotificationsRefused = true;
    return null;
  }
}

/**
 * Fire a task reminder: in-app toast while visible plus the OS notification when allowed.
 * The tag is stable per task and reminder, so two tabs alerting at once show one notice.
 * Returns whether the owner was actually shown something.
 */
function fireNotification(task: Task, label: string, key: string, background: boolean): boolean {
  const body = `${label} — ${task.title}`;
  let shown = false;
  if (!background) {
    toast.info(`🔔 Reminder: ${task.title}`, {
      description: label,
      duration: 10_000,
    });
    shown = true;
  }

  const notice = showOsNotification("Mission Control Reminder", {
    body,
    icon: "/favicon.ico",
    tag: `task-${task.id}-${key}`,
  });
  return shown || notice !== null;
}

function openReminders() {
  useNavigationStore.getState().setActiveSection("reminders");
}

function fireStandaloneReminder(reminder: Reminder, background = false): boolean {
  const due = new Date(reminder.remindAt).toLocaleString();
  let shown = false;
  if (!background) {
    toast.info(`Reminder due: ${reminder.title}`, {
      id: `reminder-${reminder.id}-${reminder.notifiedFor}`,
      description: [due, reminder.notes?.slice(0, 240)].filter(Boolean).join(" · "),
      duration: 15_000,
      action: { label: "Open reminders", onClick: openReminders },
    });
    shown = true;
  }
  // Reuse permission only. The checker must never trigger a permission dialog.
  const notice = showOsNotification("Mission Control reminder", {
    body: `${reminder.title} · ${due}`,
    icon: "/favicon.ico",
    tag: `reminder-${reminder.id}-${reminder.notifiedFor}`,
  });
  if (notice) {
    notice.onclick = () => {
      window.focus();
      openReminders();
      notice.close();
    };
  }
  return shown || notice !== null;
}

export async function notifyDueReminders(now = Date.now()): Promise<number> {
  const background = pageHidden();
  if (background && !canNotifyInBackground()) return 0;
  const reminders = await db.reminders.toArray();
  let notified = 0;
  for (const candidate of reminders) {
    if (!shouldNotifyReminder(candidate, now)) continue;
    if (pageHidden() && !canNotifyInBackground()) break;
    // The alert is shown inside the claim: a reminder that cannot be shown (for example a
    // hidden page whose browser refuses page notifications) is never written or synced.
    // A page that went to the background meanwhile alerts with the OS notification only.
    const claimed = await claimDueReminder(candidate.id, now, {
      background,
      present: (reminder) => fireStandaloneReminder(reminder, pageHidden()),
    });
    if (!claimed) continue;
    notified += 1;
    try {
      markCloudRecordDirty("reminders", claimed.id);
      queueCloudPush();
    } catch (error) {
      console.error("Reminder notification marker sync needs attention:", error);
    }
  }
  return notified;
}

let intervalId: ReturnType<typeof setInterval> | null = null;
let visibilityHandler: (() => void) | null = null;

const DIGEST_KEY = "mc:lastOverdueDigest";

/** Fires a once-per-day summary of everything overdue / due today. */
async function overdueDigestCheck(tasks: Task[]) {
  if (typeof localStorage === "undefined") return;
  const { buildBriefing, todayISO } = await import("@/lib/overdue");
  const today = todayISO();
  if (localStorage.getItem(DIGEST_KEY) === today) return;

  const briefing = buildBriefing(tasks, today);
  if (briefing.overdue.length === 0 && briefing.dueToday.length === 0) return;

  localStorage.setItem(DIGEST_KEY, today);

  const summary = briefing.overdue.length
    ? `${briefing.overdue.length} overdue · ${briefing.dueToday.length} due today`
    : `${briefing.dueToday.length} due today`;
  const preview = [...briefing.overdue, ...briefing.dueToday]
    .slice(0, 3)
    .map((t) => `• ${t.title}`)
    .join("\n");

  toast.warning(`📋 Daily briefing — ${summary}`, {
    description: preview,
    duration: 15_000,
  });

  showOsNotification(`Mission Control — ${summary}`, {
    body: preview,
    icon: "/favicon.ico",
    tag: `digest-${today}`,
  });
}

let checking = false;
const check = async () => {
  const background = pageHidden();
  if (background && !canNotifyInBackground()) {
    // Hidden and unable to alert: stop polling until the page is visible again.
    stopTimer();
    return;
  }
  if (checking) return;
  checking = true;
  try {
    const now = Date.now();
    await notifyDueReminders(now);
    const tasks = await db.tasks.toArray();

    // The daily briefing is an in-app summary: only for a visible page.
    if (!background) await overdueDigestCheck(tasks);

    for (const task of tasks) {
      // A hidden page that just learned it cannot show OS notifications stops here.
      if (background && !canNotifyInBackground()) break;
      if (task.status === "done" || task.archived || task.deletedAt) continue;

      // ── New multi-reminder system ──
      const reminders = task.reminders;
      if (reminders && reminders.length > 0) {
        const dueMs = getDueMs(task);
        if (!dueMs) continue;

        const fired = new Set(task.remindersFired || []);
        let newFired = false;

        for (const key of reminders) {
          if (key === "none" || fired.has(key)) continue;
          const offset = getOffsetMs(key);
          const triggerAt = dueMs - offset;

          if (now >= triggerAt) {
            // While hidden, a reminder counts as fired only once its OS notification showed.
            if (!fireNotification(task, getReminderLabel(key), key, background)) continue;
            fired.add(key);
            newFired = true;
          }
        }

        if (newFired) {
          await db.tasks.update(task.id, { remindersFired: Array.from(fired) });
          markCloudRecordDirty("tasks", task.id);
          queueCloudPush();
        }
        continue;
      }

      // ── Legacy single-reminder fallback ──
      if (!task.reminder || task.reminder === "none") continue;
      if (task.reminderFired) continue;

      const dueMs = getDueMs(task);
      if (!dueMs) continue;
      const offset = REMINDER_OFFSETS[task.reminder] ?? 0;
      const triggerAt = dueMs - offset;

      if (now >= triggerAt) {
        const label = REMINDER_LABELS[task.reminder] || task.reminder;
        if (!fireNotification(task, label, task.reminder, background)) continue;
        await db.tasks.update(task.id, { reminderFired: true });
        markCloudRecordDirty("tasks", task.id);
        queueCloudPush();
      }
    }
  } catch (e) {
    console.error("Notification check error:", e);
  } finally {
    checking = false;
  }
};

function startTimer() {
  if (intervalId) return;
  intervalId = setInterval(check, 30_000);
}

function stopTimer() {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

/** Start the notification checker loop (call once from a top-level component) */
export function startNotificationLoop() {
  // A hidden page polls only when it can alert with an OS notification (browsers slow
  // background timers to about once a minute); otherwise it waits for the foreground.
  if (!pageHidden() || canNotifyInBackground()) {
    check();
    startTimer();
  }
  if (!visibilityHandler && typeof document !== "undefined") {
    visibilityHandler = () => {
      if (document.hidden) {
        if (!canNotifyInBackground()) stopTimer();
      } else {
        check();
        startTimer();
      }
    };
    document.addEventListener("visibilitychange", visibilityHandler);
  }
}

/** Stop the notification loop */
export function stopNotificationLoop() {
  stopTimer();
  if (visibilityHandler && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", visibilityHandler);
    visibilityHandler = null;
  }
}
