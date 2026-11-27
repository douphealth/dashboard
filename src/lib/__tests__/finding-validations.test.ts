// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type SEOIssue, type Validation } from "../db";
import { actOnDecision, upsertDecision } from "../decisions";
import { runSignalSweep } from "../signalSweep";
import { pendingValidations } from "../validations";
import { buildMorningBriefing } from "../morningBriefing/model";

// LOOP-7: a completed fix is checked automatically; nothing sits unverified.

const issue: SEOIssue = {
  id: "i1",
  websiteId: "site-a",
  category: "indexing",
  severity: "critical",
  title: "Homepage noindex",
  status: "open",
  observedAt: "2026-11-01T09:00:00Z",
  source: "manual",
  createdAt: "2026-11-01T09:00:00Z",
  updatedAt: "2026-11-01T09:00:00Z",
} as SEOIssue;

async function actAndFinish(day: string) {
  const [finding] = await db.decisions.toArray();
  const taskId = await actOnDecision(finding);
  await db.tasks.update(taskId, { status: "done", completedAt: `${day}T10:00:00Z` });
  return { finding, taskId };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await Promise.all([
    db.decisions.clear(),
    db.tasks.clear(),
    db.seoIssues.clear(),
    db.validations.clear(),
    db.syncMeta.clear(),
  ]);
});
afterEach(() => vi.useRealTimers());

describe("fixes are verified automatically", () => {
  it("opens one validation per completed fix, with the same id on every device", async () => {
    await db.seoIssues.put(issue);
    await runSignalSweep();
    const { taskId } = await actAndFinish("2026-11-03");
    await runSignalSweep({ force: true });
    await runSignalSweep({ force: true });
    const [v, ...rest] = await db.validations.toArray();
    expect(rest).toHaveLength(0);
    expect(v.id).toMatch(/^validation-v1-[0-9a-f]{64}$/);
    expect(v).toMatchObject({
      status: "validating",
      actionId: taskId,
      entityId: "site-a",
      reviewAt: "2026-11-17",
      successCriteria: "SEO no longer reports: Homepage noindex",
    });
    const firstId = v.id;
    await db.validations.clear();
    await runSignalSweep({ force: true });
    expect((await db.validations.toArray())[0].id).toBe(firstId);
  });

  it("passes when the source stopped reporting the problem by the review date", async () => {
    await db.seoIssues.put(issue);
    await runSignalSweep();
    await actAndFinish("2026-11-03");
    await runSignalSweep({ force: true });
    await db.seoIssues.update("i1", { status: "resolved" });
    vi.setSystemTime(new Date("2026-11-17T14:00:00Z"));
    await runSignalSweep({ force: true });
    const [v] = await db.validations.toArray();
    expect(v.status).toBe("passed");
    expect(v.result).toMatch(/SEO no longer reports this/);
  });

  it("fails and reopens the finding when the problem is still reported", async () => {
    await db.seoIssues.put(issue);
    await runSignalSweep();
    const { finding } = await actAndFinish("2026-11-03");
    await runSignalSweep({ force: true });
    vi.setSystemTime(new Date("2026-11-17T14:00:00Z"));
    await runSignalSweep({ force: true });
    const [v] = await db.validations.toArray();
    expect(v.status).toBe("failed");
    const reopened = await db.decisions.get(finding.id);
    expect(reopened?.status).toBe("open");
    expect(reopened?.resolutionNote).toMatch(/^Fix did not work/);
  });

  it("asks the owner when no source can check the fix automatically", async () => {
    await upsertDecision({
      title: "Ask the host about uptime",
      context: "Manual note",
      source: "manual",
      severity: "medium",
    });
    await actAndFinish("2026-11-03");
    await runSignalSweep();
    const [v] = await db.validations.toArray();
    expect(v.status).toBe("monitoring");
    expect(v.reviewAt).toBe("2026-11-10");
  });

  it("ignores fixes completed more than 30 days ago", async () => {
    await db.seoIssues.put(issue);
    await runSignalSweep();
    await actAndFinish("2026-09-20");
    await runSignalSweep({ force: true });
    expect(await db.validations.count()).toBe(0);
  });
});

describe("bookkeeping findings are not 'fixes' to verify", () => {
  it("opens no validation for overdue payments or overdue tasks", async () => {
    await upsertDecision({
      title: "Review overdue payment: Hosting",
      context: "Ledger",
      source: "payment",
      groupKey: "payment-overdue|p1",
      severity: "medium",
    });
    await actAndFinish("2026-11-03");
    await runSignalSweep();
    expect(await db.validations.count()).toBe(0);
  });
});

describe("reviews are not fixes either", () => {
  it("opens no validation for a reviewed mention or story", async () => {
    await upsertDecision({
      title: "Respond to mention: Review of the best shoes",
      context: "Example — https://news.example/shoes",
      source: "mention",
      groupKey: "mention|https://news.example/shoes",
      severity: "medium",
    });
    await actAndFinish("2026-11-03");
    await db.decisions.clear();
    await upsertDecision({
      title: "A story about running",
      context: "Source: Web",
      source: "site",
      groupKey: "story|https://news.example/running",
      severity: "medium",
    });
    await actAndFinish("2026-11-03");
    await runSignalSweep({ force: true });
    expect(await db.validations.count()).toBe(0);
  });
});

describe("failed checks do not stay on Home and in the email forever", () => {
  const check = (patch: Partial<Validation>): Validation =>
    ({
      id: "v1",
      title: "Check the fix: Homepage noindex",
      status: "failed",
      startedAt: "2026-11-01T10:00:00Z",
      reviewAt: "2026-11-01",
      validatedAt: "2026-11-01T10:00:00Z",
      source: "findings",
      createdAt: "2026-11-01T10:00:00Z",
      updatedAt: "2026-11-01T10:00:00Z",
      ...patch,
    }) as Validation;
  const emailCount = (validations: Validation[], day: string) =>
    buildMorningBriefing(
      {
        tasks: [],
        payments: [],
        reminders: [],
        habits: [],
        decisions: [],
        validations: validations as never[],
        websites: [],
        seoIssues: [],
        streamItems: [],
      },
      { now: new Date(`${day}T07:00:00Z`), timeZone: "UTC" },
    ).watch.filter((line) => /to verify/.test(line.label)).length;

  it("lists a failed check for 14 days", () => {
    expect(pendingValidations([check({})], "2026-11-10")).toHaveLength(1);
    expect(pendingValidations([check({})], "2026-11-16")).toHaveLength(0);
    expect(emailCount([check({})], "2026-11-10")).toBe(1);
    expect(emailCount([check({})], "2026-11-16")).toBe(0);
  });

  it("drops a failed check once a newer check of the same fix exists", () => {
    const newer = check({
      id: "v2",
      status: "validating",
      reviewAt: "2026-11-20",
      validatedAt: undefined,
      createdAt: "2026-11-05T10:00:00Z",
    });
    expect(pendingValidations([check({}), newer], "2026-11-10").map((v) => v.id)).toEqual(["v2"]);
  });
});
