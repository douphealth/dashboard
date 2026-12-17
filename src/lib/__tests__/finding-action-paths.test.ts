// @vitest-environment jsdom
import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision, type StreamItem, type Task, type WatchTerm } from "../db";
import { actOnDecision, intelFindingInput } from "../decisions";
import { captureStreamItem } from "../controlCenter";
import { runSignalSweep } from "../signalSweep";

vi.mock("@/lib/controlCenter.functions", () => ({
  collectIndustry: vi.fn(),
  collectMentions: vi.fn(),
  collectAudience: vi.fn(),
  rankStories: vi.fn(),
}));

// LOOP-5: one mention is one finding and one task, tied to its website; an
// overdue-task finding points at the task itself instead of a task about it.

const watch: WatchTerm = {
  id: "w-g",
  term: "gearuptofit.com",
  type: "domain",
  enabled: true,
  websiteId: "site-g",
  createdAt: "2026-10-01T00:00:00Z",
};
const item: StreamItem = {
  id: "m1",
  kind: "mention",
  title: "Best running blogs of 2026",
  url: "https://blog.example.org/best-running-blogs",
  source: "Example Blog",
  sourceId: "w-g",
  matchedTerm: "gearuptofit.com",
  articleProof: verifiedBody("gearuptofit.com"),
  verification: "exact-domain",
  publishedAt: "2026-11-02T09:00:00Z",
  dateBasis: "published",
  discoveredAt: "2026-11-02T10:00:00Z",
  score: 60,
  status: "active",
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await Promise.all([
    db.decisions.clear(),
    db.tasks.clear(),
    db.streamItems.clear(),
    db.watchTerms.clear(),
    db.syncMeta.clear(),
  ]);
  await db.watchTerms.put(watch);
  await db.streamItems.put(item);
});
afterEach(() => vi.useRealTimers());

const mentionFinding = async () =>
  (await db.decisions.toArray()).find((d) => d.source === "mention") as Decision;

describe("one mention, one finding, one task", () => {
  it("capturing on Mentions links the finding to the capture task, tied to the website", async () => {
    await runSignalSweep();
    expect(await captureStreamItem("m1")).toBe("created");
    const tasks = await db.tasks.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].linkedProject).toBe("site-g");
    const finding = await mentionFinding();
    expect(finding.status).toBe("acted");
    expect(finding.linkedTaskId).toBe(tasks[0].id);
    // Acting afterwards reuses it.
    expect(await actOnDecision(finding)).toBe(tasks[0].id);
    expect(await db.tasks.count()).toBe(1);
  });

  it("acting on the finding first creates the capture task, so a later capture adds nothing", async () => {
    await runSignalSweep();
    const taskId = await actOnDecision(await mentionFinding());
    const task = (await db.tasks.get(taskId)) as Task;
    expect(task.title).toBe("Review: Best running blogs of 2026");
    expect(task.linkedProject).toBe("site-g");
    expect(task.scheduledAt).toBe("2026-11-04");
    expect(task.dueDate).toBe("");
    expect(await captureStreamItem("m1")).toBe("exists");
    expect(await db.tasks.count()).toBe(1);
  });

  it("Home's 'Create finding' uses the same identity as the automatic review", async () => {
    const input = intelFindingInput(item, { id: "site-g", name: "GearUpToFit" }, watch.websiteId);
    expect(input.groupKey).toBe("mention|https://blog.example.org/best-running-blogs");
    expect(input.source).toBe("mention");
    expect(input.websiteId).toBe("site-g");
    const story = intelFindingInput(
      { ...item, id: "s1", kind: "industry", url: "https://news.example.com/a?utm_source=x" },
      { id: "site-g", name: "GearUpToFit" },
    );
    expect(story.groupKey).toBe("story|https://news.example.com/a");
    expect(story.source).toBe("site");
    expect(story.websiteId).toBe("site-g");
  });

  it("acting on an older overdue-task finding links the task itself", async () => {
    await db.tasks.put({
      id: "t-hosting",
      title: "Renew hosting plan",
      priority: "high",
      status: "todo",
      dueDate: "2026-09-20",
      category: "ops",
      description: "",
      linkedProject: "",
      subtasks: [],
      createdAt: "2026-09-01T00:00:00Z",
    });
    const legacy: Decision = {
      id: "legacy",
      title: "Review overdue task: Renew hosting plan",
      context: "",
      source: "task",
      sourceRef: "t-hosting",
      severity: "high",
      status: "open",
      groupKey: "task-rot|t-hosting",
      occurrences: 1,
      createdAt: "2026-10-01T00:00:00Z",
      updatedAt: "2026-10-01T00:00:00Z",
    };
    await db.decisions.put(legacy);
    expect(await actOnDecision(legacy)).toBe("t-hosting");
    expect(await db.tasks.count()).toBe(1);
    expect((await db.decisions.get("legacy"))?.linkedTaskId).toBe("t-hosting");
  });
});

describe("mention findings never reopen as a failed fix", () => {
  it("keeps a reviewed mention closed while the article is still listed", async () => {
    await runSignalSweep();
    const taskId = await actOnDecision(await mentionFinding());
    await db.tasks.update(taskId, { status: "done", completedAt: "2026-11-03T15:00:00Z" });
    vi.setSystemTime(new Date("2026-11-25T14:00:00Z"));
    await db.streamItems.update("m1", { publishedAt: "2026-11-20T09:00:00Z" });
    await runSignalSweep({ force: true });
    const after = await mentionFinding();
    expect(after.status).toBe("acted");
    expect(after.regressions ?? 0).toBe(0);
  });

  it("an expired mention never revives a dismissed finding", async () => {
    await runSignalSweep();
    const finding = await mentionFinding();
    await db.decisions.update(finding.id, {
      status: "ignored",
      cooldownUntil: "2026-11-10T00:00:00Z",
    });
    vi.setSystemTime(new Date("2026-12-20T14:00:00Z"));
    await runSignalSweep({ force: true });
    expect((await mentionFinding()).status).toBe("ignored");
  });
});
