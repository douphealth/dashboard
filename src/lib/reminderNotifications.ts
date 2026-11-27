import { db, type Reminder } from "@/lib/db";

/** Normalize the moment so equivalent timestamp spellings represent one occurrence. */
export function reminderNotificationOccurrence(reminder: Reminder): string | null {
  const time = Date.parse(reminder.remindAt);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function shouldNotifyReminder(reminder: Reminder, now: number): boolean {
  if (reminder.status === "done" || !Number.isFinite(now)) return false;
  const occurrence = reminderNotificationOccurrence(reminder);
  return (
    occurrence !== null && Date.parse(occurrence) <= now && reminder.notifiedFor !== occurrence
  );
}

/**
 * IndexedDB read/write transactions serialize across tabs. Claim the saved occurrence
 * before displaying it, without completing the reminder or advancing its recurrence.
 * `background` is set only by a caller that will show an OS notification (permission
 * already granted); otherwise a hidden page never consumes an occurrence unseen.
 * `present`, when given, shows the reminder synchronously inside the claim; when it shows
 * nothing, nothing is written, so a failed alert never costs a synced write.
 */
export async function claimDueReminder(
  id: string,
  now: number,
  options: { background?: boolean; present?: (claimed: Reminder) => boolean } = {},
): Promise<Reminder | null> {
  return db.transaction("rw", db.reminders, async () => {
    const current = await db.reminders.get(id);
    if (!current || !shouldNotifyReminder(current, now)) return null;
    // A queued transaction may start after the page has moved into the background.
    if (typeof document !== "undefined" && document.hidden && !options.background) return null;
    const notifiedFor = reminderNotificationOccurrence(current)!;
    const claimed = { ...current, notifiedFor };
    if (options.present) {
      let shown = false;
      try {
        shown = options.present(claimed);
      } catch {
        shown = false;
      }
      if (!shown) return null;
    }
    const updated = await db.reminders.update(id, { notifiedFor });
    return updated ? claimed : null;
  });
}
