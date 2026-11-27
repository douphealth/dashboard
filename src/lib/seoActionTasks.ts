// ─── SEO actions as tasks ────────────────────────────────────────────────────
// The SEO action queue keeps its own records and ids; each live action also has
// one linked task (`seo-action-task-<actionId>`), so planned SEO work reaches
// Today and the morning email through the normal task lists. Status is mirrored
// both ways: the SEO page updates the task in the same transaction, and the
// signal sweep settles the other direction (newest change wins).
//
// A task is created once per action: the action remembers it (taskCreatedAt),
// so a task the owner deletes for good is never recreated. Only live actions
// (ready, in progress, blocked) get one; backlog parks it.

import { db, type SEOAction, type SEOActionStatus, type Task, type Website } from "@/lib/db";
import { addDaysLocal, fmtLocal } from "@/lib/overdue";
import { logAudit } from "@/lib/audit";
import { markCloudRecordDirty, queueCloudPush } from "@/lib/cloudSync";
import { domainOf } from "@/lib/portfolioInsights";

export const seoActionTaskId = (actionId: string) => `seo-action-task-${actionId}`;

/**
 * The project a site's tasks are filed under: its address (as the portfolio's own tasks
 * use), so task rows name the site and its card counts them. `fallback` when the site is unknown.
 */
export function siteProject(
  site: Pick<Website, "id" | "url" | "name"> | undefined,
  fallback = "",
): string {
  if (!site) return fallback;
  return domainOf(site.url || "") || site.name || site.id;
}

/** The project label for a website id, read from the saved sites. */
export async function projectForWebsite(websiteId: string | undefined): Promise<string> {
  if (!websiteId) return "";
  return siteProject(await db.websites.get(websiteId), websiteId);
}

/**
 * Tasks the app filed under a website's internal id (SEO actions, acted findings and
 * Mentions captures saved before tasks named the site's address) move to the site's
 * address. Only that field changes, so nothing the owner edited is touched.
 */
export async function fileTasksUnderSiteAddresses(
  tasks: readonly Pick<Task, "id" | "linkedProject">[],
  websites: readonly Website[],
): Promise<number> {
  const sites = new Map(websites.map((site) => [site.id, site]));
  let moved = 0;
  for (const task of tasks) {
    const site = task.linkedProject ? sites.get(task.linkedProject) : undefined;
    const project = siteProject(site);
    if (!site || !project || project === task.linkedProject) continue;
    if (!(await db.tasks.update(task.id, { linkedProject: project }))) continue;
    dirty("tasks", task.id, ["linkedProject"]);
    moved++;
  }
  return moved;
}

const LIVE: ReadonlySet<SEOActionStatus> = new Set(["ready", "in-progress", "blocked"]);
/** Statuses whose task is parked (archived) rather than on Today. */
const PARKED: ReadonlySet<SEOActionStatus> = new Set(["cancelled", "backlog"]);

function taskStatusOf(status: SEOActionStatus): Task["status"] {
  if (status === "in-progress" || status === "blocked" || status === "done") return status;
  return "todo";
}

/** The linked task for an action. A deadline is copied only when the action has one. */
export function buildSeoActionTask(
  action: SEOAction,
  now: Date = new Date(),
  project: string = action.websiteId,
): Task {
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
    linkedProject: project,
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

function dirty(collection: "tasks" | "seoActions", id: string, fields?: readonly string[]) {
  try {
    markCloudRecordDirty(collection, id, "put", fields);
    queueCloudPush();
  } catch {
    /* offline-safe */
  }
}

/**
 * Create a live action's linked task, once. Returns the task id, or null when
 * the action is not live or its task was deleted after it was created.
 */
export async function ensureSeoActionTask(
  actionId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const id = seoActionTaskId(actionId);
  const outcome = await db.transaction("rw", db.seoActions, db.tasks, db.websites, async () => {
    const action = await db.seoActions.get(actionId);
    if (!action) return { created: false, marked: false };
    const task = await db.tasks.get(id);
    if (task) {
      // Tasks made before the marker existed: remember them so a purge sticks.
      if (action.taskCreatedAt) return { created: false, marked: false };
      await db.seoActions.put({ ...action, taskCreatedAt: task.createdAt || now.toISOString() });
      return { created: false, marked: true };
    }
    if (action.taskCreatedAt || !LIVE.has(action.status)) return { created: false, marked: false };
    await db.tasks.put(buildSeoActionTask(action, now, await projectForWebsite(action.websiteId)));
    await db.seoActions.put({ ...action, taskCreatedAt: now.toISOString() });
    return { created: true, marked: true };
  });
  if (outcome.created) dirty("tasks", id);
  if (outcome.marked) dirty("seoActions", actionId, ["taskCreatedAt"]);
  const task = await db.tasks.get(id);
  return task && !task.deletedAt ? id : null;
}

/** SEO page status change: the action and its task change together. */
export async function setSeoActionStatus(actionId: string, status: SEOActionStatus): Promise<void> {
  const now = new Date();
  const stamp = now.toISOString();
  const taskId = seoActionTaskId(actionId);
  const before = await db.transaction("rw", db.seoActions, db.tasks, db.websites, async () => {
    const action = await db.seoActions.get(actionId);
    if (!action) throw new Error("This SEO action no longer exists.");
    const task = await db.tasks.get(taskId);
    // Picked up for the first time: the action gets its task now (never a deleted one again).
    const createTask =
      !task && !action.taskCreatedAt && action.source !== "system" && LIVE.has(status);
    const next: SEOAction = {
      ...action,
      status,
      updatedAt: stamp,
      completedAt: status === "done" ? stamp : undefined,
      ...(createTask || (task && !action.taskCreatedAt)
        ? { taskCreatedAt: task?.createdAt || stamp }
        : {}),
    };
    await db.seoActions.put(next);
    if (task && !task.deletedAt) {
      const parked = PARKED.has(status);
      await db.tasks.put({
        ...task,
        status: taskStatusOf(status),
        completedAt: status === "done" ? stamp : undefined,
        // Cancelled and backlog park the task; a live status brings it back; done keeps it as is.
        archived: parked ? true : LIVE.has(status) ? false : task.archived,
        archivedAt: parked
          ? task.archivedAt || stamp
          : LIVE.has(status)
            ? undefined
            : task.archivedAt,
        updatedAt: stamp,
        touchedAt: fmtLocal(now),
      });
    } else if (createTask) {
      await db.tasks.put(buildSeoActionTask(next, now, await projectForWebsite(next.websiteId)));
    }
    return { before: action, taskWritten: (!!task && !task.deletedAt) || createTask };
  });
  dirty("seoActions", actionId);
  if (before.taskWritten) dirty("tasks", taskId);
  await logAudit({
    action: "update",
    collection: "seoActions",
    recordId: actionId,
    label: `${before.before.title} (seoActions)`,
    detail: "status",
    before: before.before,
  });
}

/**
 * Sweep step: settle status the SEO page did not mirror (another device or an
 * older app version), and backfill linked tasks once for live manual or
 * issue actions. Seeded system actions, done, cancelled and backlog actions
 * never get a task, and an action whose task was deleted keeps it deleted.
 */
export async function reconcileSeoActionTasks(
  now: Date = new Date(),
): Promise<{ backfilled: number; mirrored: number }> {
  const stamp = now.toISOString();
  const counts = { backfilled: 0, mirrored: 0 };
  const actions = await db.seoActions.toArray();
  for (const listed of actions) {
    let action = listed;
    const id = seoActionTaskId(action.id);
    const task = await db.tasks.get(id);
    if (!task) {
      if (action.taskCreatedAt) continue;
      if (!LIVE.has(action.status) || (action.source !== "manual" && action.source !== "issue"))
        continue;
      if (await ensureSeoActionTask(action.id, now)) counts.backfilled++;
      continue;
    }
    if (!action.taskCreatedAt) {
      // A task made before the marker existed: remember it, so deleting it later sticks.
      await ensureSeoActionTask(action.id, now);
      action = (await db.seoActions.get(action.id)) ?? action;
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
    } else if (!taskNewer && PARKED.has(action.status) && !task.archived) {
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
