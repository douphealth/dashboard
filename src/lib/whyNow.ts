// ─── Human explanations for the work queue ───────────────────────────────────
// The scoring engine stays internal. The user only ever sees plain reasoning.

import type { WorkItem } from "@/lib/workQueue";
import { todayISO } from "@/lib/overdue";

/** Short, human "why now" reasons — never a raw score. */
export function whyNow(item: WorkItem, today = todayISO()): string[] {
  const out: string[] = [];
  if (item.overdueDays > 0) {
    out.push(
      item.overdueDays === 1 ? "overdue since yesterday" : `${item.overdueDays} days overdue`,
    );
  } else if (item.due === today) {
    out.push("due today");
  } else if (item.due) {
    const days = Math.round(
      (new Date(`${item.due}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) /
        86_400_000,
    );
    if (days === 1) out.push("due tomorrow");
    else if (days > 1 && days <= 7) out.push(`due in ${days} days`);
  }
  // A plan (scheduledAt) is an intention, not a deadline. Only explain the
  // plan when there is no real deadline reason to show instead.
  if (item.scheduled && !item.due) {
    if (item.scheduled === today) out.push("planned for today");
    else if (item.scheduled < today) {
      const plannedDaysAgo = Math.round(
        (new Date(`${today}T00:00:00`).getTime() -
          new Date(`${item.scheduled}T00:00:00`).getTime()) /
          86_400_000,
      );
      out.push(
        plannedDaysAgo === 1 ? "planned for yesterday" : `planned ${plannedDaysAgo} days ago`,
      );
    }
  }
  if (item.priority === "critical") out.push("critical priority");
  else if (item.priority === "high") out.push("high impact");
  if (item.kind === "payment") out.push("money has a hard deadline");
  if (item.kind === "decision") out.push("blocks other work until decided");
  if (item.staleDays >= 14) out.push(`untouched for ${item.staleDays} days`);
  if (out.length === 0) out.push("top of your queue right now");
  return out.slice(0, 3);
}

export type AttentionSeverity = "critical" | "warning" | "info";

export interface AttentionItem {
  id: string;
  title: string;
  detail: string;
  severity: AttentionSeverity;
  /** Where clicking takes the user. */
  section: string;
  actionLabel: string;
  /** Provenance: source · freshness. Never fabricated. */
  provenance?: string;
}
