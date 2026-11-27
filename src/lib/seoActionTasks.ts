// ─── SEO actions as tasks ────────────────────────────────────────────────────
// The SEO action queue keeps its own records and ids; each live action also has
// one linked task (`seo-action-task-<actionId>`), so planned SEO work reaches
// Today and the morning email through the normal task lists. Status is mirrored
// both ways: the SEO page updates the task in the same transaction, and a live
// mirror (installSeoActionMirror, from the app shell) follows the task the moment
// Tasks, Today or any other page changes it. The action remembers the task status
// it last wrote or followed (taskStatusSeen), so a task that differs changed since
// and wins; the signal sweep runs the same mirror as a backstop.
//
// A task is created once per action: the action remembers it (taskCreatedAt),
// so a task the owner deletes for good is never recreated. Only live actions
// (ready, in progress, blocked) get one; backlog parks it.

import { liveQuery } from "dexie";
import { db, type SEOAction, type SEOActionStatus, type Task, type Website } from "@/lib/db";
import { addDaysLocal, fmtLocal } from "@/lib/overdue";
import { logAudit } from "@/lib/audit";
import { markCloudRecordDirty, queueCloudPush } from "@/lib/cloudSync";
import { domainOf } from "@/lib/portfolioInsights";

const TASK_PREFIX = "seo-action-task-";
export const seoActionTaskId = (actionId: string) => `${TASK_PREFIX}${actionId}`;

/** An action with the linked task's status as the action last wrote or followed it. */
type MirroredAction = SEOAction & { taskStatusSeen?: Task["status"] };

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

/**
 * The action status a changed task means. A parked action (backlog) follows only a
 * completed task, and a cancelled one never follows: its task is archived.
 */
function actionStatusFor(task: Task["status"], current: SEOActionStatus): SEOActionStatus | null {
  if (current === "cancelled") return null;
  if (task === "done") return "done";
  if (current === "backlog") return null;
  if (task === "in-progress" || task === "blocked") return task;
  return current === "ready" ? null : "ready";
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
    const created = buildSeoActionTask(action, now, await projectForWebsite(action.websiteId));
    await db.tasks.put(created);
    await db.seoActions.put({
      ...action,
      taskCreatedAt: now.toISOString(),
      taskStatusSeen: created.status,
    } as MirroredAction);
    return { created: true, marked: true };
  });
  if (outcome.created) dirty("tasks", id);
  if (outcome.marked) dirty("seoActions", actionId, ["taskCreatedAt", "taskStatusSeen"]);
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
    const taskWritten = (!!task && !task.deletedAt) || createTask;
    const next: MirroredAction = {
      ...action,
      status,
      updatedAt: stamp,
      completedAt: status === "done" ? stamp : undefined,
      ...(createTask || (task && !action.taskCreatedAt)
        ? { taskCreatedAt: task?.createdAt || stamp }
        : {}),
      // The owner's newest choice: the task is written to match, and later task changes are seen as changes.
      ...(taskWritten ? { taskStatusSeen: taskStatusOf(status) } : {}),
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
    return { before: action, taskWritten };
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
 * Sweep step: backfill linked tasks once for live manual or issue actions, then
 * settle status both ways (mirrorSeoActionStatuses). Seeded system actions, done,
 * cancelled and backlog actions never get a task, and an action whose task was
 * deleted keeps it deleted.
 */
export async function reconcileSeoActionTasks(
  now: Date = new Date(),
): Promise<{ backfilled: number; mirrored: number }> {
  let backfilled = 0;
  for (const action of await db.seoActions.toArray()) {
    const task = await db.tasks.get(seoActionTaskId(action.id));
    if (!task) {
      if (action.taskCreatedAt) continue;
      if (!LIVE.has(action.status) || (action.source !== "manual" && action.source !== "issue"))
        continue;
      if (await ensureSeoActionTask(action.id, now)) backfilled++;
    } else if (!action.taskCreatedAt) {
      // A task made before the marker existed: remember it, so deleting it later sticks.
      await ensureSeoActionTask(action.id, now);
    }
  }
  const mirrored = await mirrorSeoActionStatuses(now, { settleOlder: true });
  return { backfilled, mirrored };
}

/**
 * Settle each action and its task. When the task's status differs from the one the
 * action last wrote or followed, the task changed since (completed, reopened, started
 * or blocked on any page) and the action follows it. Otherwise a change made only to
 * the action reaches the task. Actions saved before the action remembered its task's
 * status are settled once by time (`settleOlder`, the sweep), newest change winning.
 */
export async function mirrorSeoActionStatuses(
  now: Date = new Date(),
  opts: { settleOlder?: boolean } = {},
): Promise<number> {
  const stamp = now.toISOString();
  let mirrored = 0;
  for (const listed of (await db.seoActions.toArray()) as MirroredAction[]) {
    const id = seoActionTaskId(listed.id);
    const task = await db.tasks.get(id);
    if (!task || task.deletedAt) continue;
    const action = listed;
    const seen = action.taskStatusSeen;
    // Saved before actions remembered their task's status: the sweep settles these by time once.
    if (seen === undefined) {
      if (!opts.settleOlder) continue;
      mirrored += await settleByTime(action, task, stamp);
      continue;
    }
    if (task.status !== seen) {
      const status = actionStatusFor(task.status, action.status);
      if (status && status !== action.status) {
        const completedAt = status === "done" ? doneAt(task, stamp) : undefined;
        await db.seoActions.put({
          ...action,
          status,
          completedAt,
          updatedAt: stamp,
          taskStatusSeen: task.status,
        } as MirroredAction);
        dirty("seoActions", action.id, ["status", "completedAt", "updatedAt", "taskStatusSeen"]);
        mirrored++;
      } else {
        await db.seoActions.update(action.id, {
          taskStatusSeen: task.status,
        } as Partial<MirroredAction>);
        dirty("seoActions", action.id, ["taskStatusSeen"]);
      }
      continue;
    }
    // The task is as the action left it: a status set only on the action (an older app
    // version, another device) reaches the task. Parking stays with the SEO page, so a
    // task the owner restores from the archive stays restored.
    const wanted = taskStatusOf(action.status);
    if (PARKED.has(action.status) || task.status === wanted) continue;
    await db.tasks.put({
      ...task,
      status: wanted,
      completedAt: wanted === "done" ? action.completedAt || stamp : undefined,
      updatedAt: stamp,
    });
    await db.seoActions.update(action.id, { taskStatusSeen: wanted } as Partial<MirroredAction>);
    dirty("tasks", id);
    dirty("seoActions", action.id, ["taskStatusSeen"]);
    mirrored++;
  }
  return mirrored;
}

/** A task's completion time as an ISO time (Tasks saves a day only). */
function doneAt(task: Task, stamp: string): string {
  const at = Date.parse(task.completedAt || "");
  return Number.isFinite(at) && task.completedAt!.length > 10 ? new Date(at).toISOString() : stamp;
}

/** The time-based settle used before actions remembered their task's status; it records it after. */
async function settleByTime(action: MirroredAction, task: Task, stamp: string): Promise<number> {
  const id = seoActionTaskId(action.id);
  const taskStamp = task.updatedAt || task.completedAt || task.createdAt;
  const taskNewer = taskStamp >= action.updatedAt;
  let taskStatus = task.status;
  let mirrored = 0;
  if (
    task.status === "done" &&
    action.status !== "done" &&
    action.status !== "cancelled" &&
    taskNewer
  ) {
    const completedAt = task.completedAt || stamp;
    const next: MirroredAction = {
      ...action,
      status: "done",
      completedAt,
      updatedAt: stamp,
      taskStatusSeen: taskStatus,
    };
    await db.seoActions.put(next);
    dirty("seoActions", action.id);
    return 1;
  } else if (!taskNewer && action.status === "done" && task.status !== "done") {
    await db.tasks.put({
      ...task,
      status: "done",
      completedAt: action.completedAt || stamp,
      updatedAt: stamp,
    });
    dirty("tasks", id);
    taskStatus = "done";
    mirrored = 1;
  } else if (!taskNewer && PARKED.has(action.status) && !task.archived) {
    await db.tasks.put({ ...task, archived: true, archivedAt: stamp, updatedAt: stamp });
    dirty("tasks", id);
    mirrored = 1;
  }
  await db.seoActions.update(action.id, { taskStatusSeen: taskStatus } as Partial<MirroredAction>);
  dirty("seoActions", action.id, ["taskStatusSeen"]);
  return mirrored;
}

/**
 * Keep the SEO queue in step with its tasks the moment one changes, whichever page
 * changed it: a live query on the linked tasks runs the mirror. Returns a stop function.
 */
export function installSeoActionMirror(): () => void {
  let last: string | null = null;
  let running = false;
  let again = false;
  const run = () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    void mirrorSeoActionStatuses()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          run();
        }
      });
  };
  const subscription = liveQuery(() =>
    db.tasks.where("id").startsWith(TASK_PREFIX).toArray(),
  ).subscribe({
    next: (tasks) => {
      const signature = tasks
        .map((t) => `${t.id}:${t.status}:${t.archived ? 1 : 0}:${t.deletedAt ? 1 : 0}`)
        .join("|");
      if (signature === last) return;
      last = signature;
      run();
    },
    error: () => undefined,
  });
  return () => subscription.unsubscribe();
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
