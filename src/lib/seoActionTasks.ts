// ─── SEO actions as tasks ────────────────────────────────────────────────────
// The SEO action queue keeps its own records and ids; each live action also has
// one linked task (`seo-action-task-<actionId>`), so planned SEO work reaches
// Today and the morning email through the normal task lists. Status is mirrored
// both ways: the SEO page updates the task in the same transaction, and the
// signal sweep settles the other direction (newest change wins).

import { db, type SEOAction, type SEOActionStatus, type Task } from "@/lib/db";
import { addDaysLocal, fmtLocal } from "@/lib/overdue";
import { logAudit } from "@/lib/audit";
import { markCloudRecordDirty, queueCloudPush } from "@/lib/cloudSync";

export const seoActionTaskId = (actionId: string) => `seo-action-task-${actionId}`;

const LIVE: ReadonlySet<SEOActionStatus> = new Set(["ready", "in-progress", "blocked"]);

function taskStatusOf(status: SEOActionStatus): Task["status"] {
  if (status === "in-progress" || status === "blocked" || status === "done") return status;
  return "todo";
}

/** The linked task for an action. A deadline is copied only when the action has one. */
export function buildSeoActionTask(action: SEOAction, now: Date = new Date()): Task {
  const today = fmtLocal(now);
  const planned = addDaysLocal(today, 1);
  return {
    id: seoActionTaskId(action.id),
    title: action.title.slice(0, 240),
    priority: action.priority,
    status: taskStatusOf(action.status),
    dueDate: action.dueDate || "",
    ...(action.dueDate ? {} : { scheduledAt: planned, reviewAt: planned }),
    category: "seo",
    description: [
      `Why: ${action.rationale}`,
      `Expected mechanism: ${action.expectedMechanism}`,
      `Rollback: ${action.rollback}`,
      `Validation: ${action.validation}`,
      "From the SEO action queue. Status changes here and on the SEO page stay in step.",
    ].join("\n\n"),
    linkedProject: action.websiteId,
    subtasks: [],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    touchedAt: today,
    area: "work",
    tags: ["seo"],
    ...(action.status === "done" ? { completedAt: action.completedAt || now.toISOString() } : {}),
    ...(action.status === "cancelled" ? { archived: true, archivedAt: now.toISOString() } : {}),
  };
}

function dirty(collection: "tasks" | "seoActions", id: string) {
  try {
    markCloudRecordDirty(collection, id);
    queueCloudPush();
  } catch {
    /* offline-safe */
  }
}

/** Create the action's linked task if it does not exist yet (idempotent on every device). */
export async function ensureSeoActionTask(
  actionId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const id = seoActionTaskId(actionId);
  const created = await db.transaction("rw", db.seoActions, db.tasks, async () => {
    const action = await db.seoActions.get(actionId);
    if (!action || (await db.tasks.get(id))) return false;
    await db.tasks.put(buildSeoActionTask(action, now));
    return true;
  });
  if (created) dirty("tasks", id);
  return created || (await db.tasks.get(id)) ? id : null;
}

/** SEO page status change: the action and its task change together. */
export async function setSeoActionStatus(actionId: string, status: SEOActionStatus): Promise<void> {
  const now = new Date();
  const stamp = now.toISOString();
  const taskId = seoActionTaskId(actionId);
  const before = await db.transaction("rw", db.seoActions, db.tasks, async () => {
    const action = await db.seoActions.get(actionId);
    if (!action) throw new Error("This SEO action no longer exists.");
    const next: SEOAction = {
      ...action,
      status,
      updatedAt: stamp,
      completedAt: status === "done" ? stamp : undefined,
    };
    await db.seoActions.put(next);
    const task = await db.tasks.get(taskId);
    if (task && !task.deletedAt) {
      await db.tasks.put({
        ...task,
        status: taskStatusOf(status),
        completedAt: status === "done" ? stamp : undefined,
        // Cancelled parks the task; a live status brings it back; done keeps it as is.
        archived: status === "cancelled" ? true : LIVE.has(status) ? false : task.archived,
        archivedAt: status === "cancelled" ? stamp : task.archivedAt,
        updatedAt: stamp,
        touchedAt: fmtLocal(now),
      });
    } else if (!task && action.source !== "system" && LIVE.has(status)) {
      await db.tasks.put(buildSeoActionTask(next, now));
    }
    return action;
  });
  dirty("seoActions", actionId);
  dirty("tasks", taskId);
  await logAudit({
    action: "update",
    collection: "seoActions",
    recordId: actionId,
    label: `${before.title} (seoActions)`,
    detail: "status",
    before,
  });
}

/**
 * Sweep step: settle status the SEO page did not mirror (another device or an
 * older app version), and backfill linked tasks once for live manual or
 * issue actions. Seeded system actions, done, cancelled and backlog actions
 * never get a task.
 */
export async function reconcileSeoActionTasks(
  now: Date = new Date(),
): Promise<{ backfilled: number; mirrored: number }> {
  const stamp = now.toISOString();
  const counts = { backfilled: 0, mirrored: 0 };
  const actions = await db.seoActions.toArray();
  for (const action of actions) {
    const id = seoActionTaskId(action.id);
    const task = await db.tasks.get(id);
    if (!task) {
      if (!LIVE.has(action.status) || (action.source !== "manual" && action.source !== "issue"))
        continue;
      if (await ensureSeoActionTask(action.id, now)) counts.backfilled++;
      continue;
    }
    if (task.deletedAt) continue;
    const taskStamp = task.updatedAt || task.completedAt || task.createdAt;
    const taskNewer = taskStamp >= action.updatedAt;
    if (
      task.status === "done" &&
      action.status !== "done" &&
      action.status !== "cancelled" &&
      taskNewer
    ) {
      const completedAt = task.completedAt || stamp;
      await db.seoActions.put({ ...action, status: "done", completedAt, updatedAt: stamp });
      dirty("seoActions", action.id);
      counts.mirrored++;
    } else if (!taskNewer && action.status === "done" && task.status !== "done") {
      await db.tasks.put({
        ...task,
        status: "done",
        completedAt: action.completedAt || stamp,
        updatedAt: stamp,
      });
      dirty("tasks", id);
      counts.mirrored++;
    } else if (!taskNewer && action.status === "cancelled" && !task.archived) {
      await db.tasks.put({ ...task, archived: true, archivedAt: stamp, updatedAt: stamp });
      dirty("tasks", id);
      counts.mirrored++;
    }
  }
  return counts;
}

/** The linked task of an SEO action planned for this issue, if one exists. */
export async function seoActionTaskForIssue(websiteId: string | undefined, issueId: string) {
  const actions = websiteId
    ? await db.seoActions.where("websiteId").equals(websiteId).toArray()
    : await db.seoActions.toArray();
  for (const action of actions.filter((a) => a.issueId === issueId && a.status !== "cancelled")) {
    const task = await db.tasks.get(seoActionTaskId(action.id));
    if (task && !task.deletedAt) return task.id;
  }
  return null;
}
