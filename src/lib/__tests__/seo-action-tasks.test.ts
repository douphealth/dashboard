// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type SEOAction, type SEOIssue } from "../db";
import { ensureSeoActionTask, seoActionTaskId, setSeoActionStatus } from "../seoActionTasks";
import { runSignalSweep } from "../signalSweep";
import { actOnDecision } from "../decisions";
import { buildMorningBriefing } from "../morningBriefing/model";

// LOOP-6: an SEO action is also a task, so it reaches Today and the email,
// and the two stay in step.

const action = (patch: Partial<SEOAction> = {}): SEOAction => ({
  id: "a1",
  websiteId: "site-a",
  title: "Add sitemap to robots.txt",
  priority: "high",
  status: "ready",
  rationale: "Bing reports no sitemap",
  expectedMechanism: "Faster discovery of new posts",
  rollback: "Remove the Sitemap line",
  validation: "Bing shows the sitemap as read within 14 days",
  source: "manual",
  createdAt: "2026-11-01T09:00:00Z",
  updatedAt: "2026-11-01T09:00:00Z",
  ...patch,
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await Promise.all([
    db.seoActions.clear(),
    db.tasks.clear(),
    db.decisions.clear(),
    db.seoIssues.clear(),
    db.syncMeta.clear(),
    db.validations.clear(),
  ]);
});
afterEach(() => vi.useRealTimers());

describe("SEO actions are tasks too", () => {
  it("writes a linked task with the action's contract, site and real deadline only", async () => {
    await db.seoActions.bulkPut([action({ dueDate: "2026-11-03" }), action({ id: "a2" })]);
    await ensureSeoActionTask("a1");
    await ensureSeoActionTask("a2");
    const dated = await db.tasks.get(seoActionTaskId("a1"));
    expect(dated).toMatchObject({
      title: "Add sitemap to robots.txt",
      priority: "high",
      status: "todo",
      dueDate: "2026-11-03",
      category: "seo",
      linkedProject: "site-a",
    });
    expect(dated?.description).toContain("Rollback: Remove the Sitemap line");
    expect(dated?.description).toContain("Validation: Bing shows the sitemap");
    const undated = await db.tasks.get(seoActionTaskId("a2"));
    expect(undated?.dueDate).toBe("");
    expect(undated?.scheduledAt).toBe("2026-11-04");
    // The morning email now lists the action due today.
    const email = buildMorningBriefing(
      {
        tasks: (await db.tasks.toArray()) as never[],
        payments: [],
        reminders: [],
        habits: [],
        decisions: [],
        validations: [],
        websites: [],
        seoIssues: [],
        streamItems: [],
      },
      { now: new Date("2026-11-03T07:00:00Z"), timeZone: "UTC" },
    );
    expect(email.dueToday.map((t) => t.title)).toContain("Add sitemap to robots.txt");
  });

  it("changes the task when the action's status changes on the SEO page", async () => {
    await db.seoActions.bulkPut([action(), action({ id: "a2" })]);
    await ensureSeoActionTask("a1");
    await ensureSeoActionTask("a2");
    await setSeoActionStatus("a1", "done");
    await setSeoActionStatus("a2", "cancelled");
    expect((await db.tasks.get(seoActionTaskId("a1")))?.status).toBe("done");
    expect((await db.seoActions.get("a1"))?.completedAt).toBeTruthy();
    expect((await db.tasks.get(seoActionTaskId("a2")))?.archived).toBe(true);
  });

  it("marks the action done when its task is completed", async () => {
    await db.seoActions.put(action());
    await ensureSeoActionTask("a1");
    vi.setSystemTime(new Date("2026-11-04T10:00:00Z"));
    await db.tasks.update(seoActionTaskId("a1"), {
      status: "done",
      completedAt: "2026-11-04T10:00:00.000Z",
      updatedAt: "2026-11-04T10:00:00.000Z",
    });
    await runSignalSweep({ force: true });
    const after = await db.seoActions.get("a1");
    expect(after?.status).toBe("done");
    expect(after?.completedAt).toBe("2026-11-04T10:00:00.000Z");
  });

  it("backfills tasks once for live manual and issue actions only", async () => {
    await db.seoActions.bulkPut([
      action({ id: "ready" }),
      action({ id: "doing", status: "in-progress", source: "issue" }),
      action({ id: "stuck", status: "blocked" }),
      action({ id: "seeded", source: "system" }),
      action({ id: "finished", status: "done" }),
      action({ id: "dropped", status: "cancelled" }),
      action({ id: "someday", status: "backlog" }),
    ]);
    await runSignalSweep();
    await runSignalSweep({ force: true });
    const ids = (await db.tasks.toArray()).map((t) => t.id).sort();
    expect(ids).toEqual(["doing", "ready", "stuck"].map(seoActionTaskId));
    expect((await db.tasks.get(seoActionTaskId("doing")))?.status).toBe("in-progress");
    expect((await db.tasks.get(seoActionTaskId("stuck")))?.status).toBe("blocked");
  });

  it("never recreates a task the owner deleted for good", async () => {
    await db.seoActions.put(action());
    await ensureSeoActionTask("a1");
    // Trash › Delete forever, or the 30-day Trash purge.
    await db.tasks.delete(seoActionTaskId("a1"));
    const pass = await runSignalSweep({ force: true });
    expect(pass.seoTasksBackfilled).toBe(0);
    expect(await db.tasks.get(seoActionTaskId("a1"))).toBeUndefined();
    await setSeoActionStatus("a1", "in-progress");
    expect(await db.tasks.get(seoActionTaskId("a1"))).toBeUndefined();
    expect((await db.seoActions.get("a1"))?.status).toBe("in-progress");
  });

  it("backfills an older action's task once, and not again after it is purged", async () => {
    await db.seoActions.put(action());
    expect((await runSignalSweep({ force: true })).seoTasksBackfilled).toBe(1);
    await db.tasks.delete(seoActionTaskId("a1"));
    expect((await runSignalSweep({ force: true })).seoTasksBackfilled).toBe(0);
    expect(await db.tasks.count()).toBe(0);
  });

  it("a backlog action gets no task, and moving an action to backlog parks its task", async () => {
    await db.seoActions.bulkPut([action({ id: "someday", status: "backlog" }), action()]);
    expect(await ensureSeoActionTask("someday")).toBeNull();
    expect(await db.tasks.get(seoActionTaskId("someday"))).toBeUndefined();
    await ensureSeoActionTask("a1");
    await setSeoActionStatus("a1", "backlog");
    expect(await db.tasks.get(seoActionTaskId("a1"))).toMatchObject({
      archived: true,
      status: "todo",
    });
    await setSeoActionStatus("a1", "ready");
    expect((await db.tasks.get(seoActionTaskId("a1")))?.archived).toBe(false);
    // A backlog action that is picked up gets its task then.
    await setSeoActionStatus("someday", "ready");
    expect((await db.tasks.get(seoActionTaskId("someday")))?.status).toBe("todo");
  });

  it("acting on the SEO finding links the action's task instead of a second task", async () => {
    const issue = {
      id: "i1",
      websiteId: "site-a",
      category: "indexing",
      severity: "high",
      title: "Sitemap missing",
      status: "open",
      observedAt: "2026-11-01T09:00:00Z",
      source: "manual",
      createdAt: "2026-11-01T09:00:00Z",
      updatedAt: "2026-11-01T09:00:00Z",
    } as SEOIssue;
    await db.seoIssues.put(issue);
    await db.seoActions.put(action({ issueId: "i1", source: "issue" }));
    await ensureSeoActionTask("a1");
    await runSignalSweep();
    const finding = (await db.decisions.toArray()).find((d) => d.source === "seo")!;
    expect(await actOnDecision(finding)).toBe(seoActionTaskId("a1"));
    expect(await db.tasks.count()).toBe(1);
  });
});
