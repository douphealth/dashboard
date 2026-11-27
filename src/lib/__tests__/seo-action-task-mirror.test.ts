// @vitest-environment jsdom
// BR-5: an SEO action and its task stay in step as soon as either changes. Completing,
// reopening, starting or blocking the task on Tasks or Today updates the SEO queue at once
// (not at the next 30-minute review), a reopened task is never completed again by the review,
// and a status the owner then picks on the SEO page wins.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type SEOAction, type Task } from "../db";
import {
  ensureSeoActionTask,
  installSeoActionMirror,
  seoActionTaskId,
  setSeoActionStatus,
} from "../seoActionTasks";
import { runSignalSweep } from "../signalSweep";
import { useDataStore } from "@/stores/dataStore";

const action = (patch: Partial<SEOAction> = {}): SEOAction => ({
  id: "a1",
  websiteId: "site-a",
  title: "Remove noindex from the homepage",
  priority: "high",
  status: "ready",
  rationale: "r",
  expectedMechanism: "m",
  rollback: "b",
  validation: "v",
  source: "manual",
  createdAt: "2026-11-01T09:00:00Z",
  updatedAt: "2026-11-01T09:00:00Z",
  ...patch,
});
const taskId = seoActionTaskId("a1");
/** What Tasks' checkbox and Today's Done do: no updatedAt, a day-only completedAt on Tasks. */
const setTask = (changes: Partial<Task>) =>
  useDataStore.getState().updateItem<Task>("tasks", taskId, changes);
const actionNow = async () => (await db.seoActions.get("a1"))!;
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for the mirror");
}

let stop: (() => void) | null = null;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await Promise.all([
    db.seoActions.clear(),
    db.tasks.clear(),
    db.decisions.clear(),
    db.syncMeta.clear(),
    db.validations.clear(),
    db.websites.clear(),
  ]);
  await db.seoActions.put(action());
  await ensureSeoActionTask("a1");
});
afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
});

describe("the review follows the task either way (BR-5)", () => {
  it("a reopened task reopens its SEO entry and is not completed again", async () => {
    await setTask({ status: "done", completedAt: "2026-11-03" });
    await runSignalSweep({ force: true });
    expect((await actionNow()).status).toBe("done");
    vi.setSystemTime(new Date("2026-11-03T15:00:00Z"));
    await setTask({ status: "todo", completedAt: undefined });
    await runSignalSweep({ force: true });
    expect((await db.tasks.get(taskId))?.status).toBe("todo");
    expect(await actionNow()).toMatchObject({ status: "ready", completedAt: undefined });
  });
});

describe("the SEO queue follows the task at once (BR-5)", () => {
  it("a parked action's task the owner restores from the archive stays restored", async () => {
    await setSeoActionStatus("a1", "backlog");
    vi.setSystemTime(new Date("2026-11-03T15:00:00Z"));
    stop = installSeoActionMirror();
    await setTask({ archived: false, archivedAt: undefined });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runSignalSweep({ force: true });
    expect((await db.tasks.get(taskId))?.archived).toBe(false);
  });

  it("completing, reopening, starting and blocking the task update the SEO entry without a review", async () => {
    stop = installSeoActionMirror();
    await setTask({ status: "done", completedAt: "2026-11-03" });
    await until(async () => (await actionNow()).status === "done");
    expect((await actionNow()).completedAt).toBeTruthy();
    await setTask({ status: "todo", completedAt: undefined });
    await until(async () => (await actionNow()).status === "ready");
    expect((await actionNow()).completedAt).toBeUndefined();
    await setTask({ status: "in-progress" });
    await until(async () => (await actionNow()).status === "in-progress");
    await setTask({ status: "blocked" });
    await until(async () => (await actionNow()).status === "blocked");
    expect((await db.tasks.get(taskId))?.status).toBe("blocked");
  });

  it("a status the owner then picks on the SEO page wins and stays", async () => {
    stop = installSeoActionMirror();
    await setTask({ status: "done", completedAt: "2026-11-03" });
    await until(async () => (await actionNow()).status === "done");
    await setSeoActionStatus("a1", "in-progress");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runSignalSweep({ force: true });
    expect(await actionNow()).toMatchObject({ status: "in-progress", completedAt: undefined });
    expect(await db.tasks.get(taskId)).toMatchObject({
      status: "in-progress",
      completedAt: undefined,
    });
  });
});
