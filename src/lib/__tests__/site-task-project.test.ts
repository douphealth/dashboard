// @vitest-environment jsdom
// BR-4: tasks the app files under a website (SEO actions, acted findings, Mentions captures)
// name the site's address, as the portfolio's own tasks do, so task rows read "gearuptofit.com"
// instead of an internal id and the site's card counts them.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision, type SEOAction, type Task, type Website } from "../db";
import { ensureSeoActionTask, seoActionTaskId, setSeoActionStatus } from "../seoActionTasks";
import { actOnDecision } from "../decisions";
import { runSignalSweep } from "../signalSweep";
import { tasksForSite } from "../portfolioInsights";

const site = {
  id: "3b8bba98-4a23-433b-a491-0ed6155cb2ac",
  name: "GearUpToFit",
  url: "https://www.gearuptofit.com/",
  status: "active",
} as Website;
const action = (patch: Partial<SEOAction> = {}): SEOAction => ({
  id: "a1",
  websiteId: site.id,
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
const task = (id: string, linkedProject: string): Task => ({
  id,
  title: id,
  priority: "medium",
  status: "todo",
  dueDate: "",
  category: "seo",
  description: "",
  linkedProject,
  subtasks: [],
  createdAt: "2026-11-01T09:00:00Z",
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await Promise.all([
    db.seoActions.clear(),
    db.tasks.clear(),
    db.decisions.clear(),
    db.websites.clear(),
    db.syncMeta.clear(),
    db.validations.clear(),
    db.streamItems.clear(),
    db.watchTerms.clear(),
  ]);
  await db.websites.put(site);
});
afterEach(() => vi.useRealTimers());

describe("tasks filed under a website name its address (BR-4)", () => {
  it("an SEO action's task, whether added or picked up on the SEO page", async () => {
    await db.seoActions.bulkPut([action(), action({ id: "a2", status: "backlog" })]);
    await ensureSeoActionTask("a1");
    await setSeoActionStatus("a2", "in-progress");
    const tasks = await db.tasks.toArray();
    expect(tasks.map((t) => t.linkedProject)).toEqual(["gearuptofit.com", "gearuptofit.com"]);
    expect(
      tasksForSite(site, tasks)
        .map((t) => t.id)
        .sort(),
    ).toEqual([seoActionTaskId("a1"), seoActionTaskId("a2")]);
  });

  it("the task made by acting on a finding", async () => {
    const finding: Decision = {
      id: "f1",
      groupKey: "wp|site|noindex",
      title: "Homepage tells search engines not to index it",
      context: "x",
      source: "site",
      severity: "critical",
      status: "open",
      websiteId: site.id,
      occurrences: 1,
      createdAt: "2026-11-02T09:00:00Z",
      updatedAt: "2026-11-02T09:00:00Z",
    };
    await db.decisions.put(finding);
    const taskId = await actOnDecision(finding);
    expect((await db.tasks.get(taskId))?.linkedProject).toBe("gearuptofit.com");
  });

  it("older tasks filed under the website's id move to its address on the next review, changing nothing else", async () => {
    await db.tasks.bulkPut([
      task("t-id", site.id),
      task("t-name", "Client work"),
      task("t-host", "gearuptofit.com"),
    ]);
    await runSignalSweep({ force: true });
    expect((await db.tasks.toArray()).map((t) => [t.id, t.linkedProject])).toEqual([
      ["t-host", "gearuptofit.com"],
      ["t-id", "gearuptofit.com"],
      ["t-name", "Client work"],
    ]);
    expect(await db.tasks.get("t-id")).toMatchObject({
      title: "t-id",
      status: "todo",
      category: "seo",
      createdAt: "2026-11-01T09:00:00Z",
    });
  });
});
