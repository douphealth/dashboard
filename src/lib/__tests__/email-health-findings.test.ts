// @vitest-environment jsdom
// MERGE-2 / BR-1: the morning email's own health (its sender and its data copy) as findings.
// The sender is shared by every device: one finding, with sender wording, cleared by any
// device's newer reading. Neither row is listed in the email it describes, and collector
// health the email already reports in its ops line is not listed twice.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision } from "../db";
import { findingsToDecide } from "../decisions";
import { runSignalSweep } from "../signalSweep";
import { buildMorningBriefing, sourceFromBackupRecords } from "../morningBriefing/model";

const T0 = new Date("2026-11-03T14:00:00Z");
const NEVER =
  "The email sender (the Cloudflare Worker) has never checked in, so no email is sent automatically. Deploy it and give it the same DIGEST_CRON_SECRET as the site.";
const hours = (n: number) => new Date(T0.getTime() + n * 3_600_000);

function onDevice(id: string) {
  localStorage.setItem("mc-cloud-device-v2", id);
}
/** This device's sender row, as morningEmailProblem records it at `at`. */
async function senderRow(
  status: "ok" | "error" | "stale" | "not-configured",
  at: Date,
  error?: string,
) {
  await db.syncHealth.put({
    id: "email-sender",
    label: "Morning email",
    status,
    lastAttemptAt: at.toISOString(),
    ...(error ? { error } : {}),
  });
}
async function sweepAt(at: Date) {
  vi.setSystemTime(at);
  return runSignalSweep({ force: true, now: at });
}
const live = (rows: Decision[]) => rows.filter((d) => !d.mergedInto);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  localStorage.clear();
  await Promise.all([
    db.decisions.clear(),
    db.syncHealth.clear(),
    db.syncMeta.clear(),
    db.tasks.clear(),
    db.validations.clear(),
  ]);
});
afterEach(() => vi.useRealTimers());

describe("the morning email's sender as a finding (BR-1)", () => {
  it("is one finding for every device, worded for the sender", async () => {
    onDevice("device-a");
    await senderRow("error", T0, NEVER);
    await sweepAt(T0);
    onDevice("device-b");
    await senderRow("error", hours(1), NEVER);
    await sweepAt(hours(1));
    const rows = live(await db.decisions.toArray());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      groupKey: "sync|email-sender",
      status: "open",
      title: "Morning email is not being sent",
    });
    expect(rows[0].recommendation).not.toMatch(/^Reconnect/);
    expect(rows[0].recommendation).toMatch(/Worker/);
    expect(findingsToDecide(rows, "2026-11-03")).toBe(1);
  });

  it("clears on any device's reading newer than the last failure, never on an older one", async () => {
    onDevice("device-a");
    await senderRow("error", T0, NEVER);
    await sweepAt(T0);
    onDevice("device-b");
    await senderRow("error", hours(2), NEVER);
    await sweepAt(hours(2));
    // Device C last asked an hour before B saw the failure: its "ok" is old news.
    onDevice("device-c");
    await senderRow("ok", hours(1));
    await sweepAt(hours(3));
    expect(live(await db.decisions.toArray())[0].status).toBe("open");
    // The Worker is deployed; device C asks again and the sender is healthy.
    await senderRow("ok", hours(4));
    await sweepAt(hours(4));
    expect(live(await db.decisions.toArray())[0].status).toBe("cleared");
    // Device A still holds its failure from before: it does not reopen the finding.
    onDevice("device-a");
    await senderRow("error", T0, NEVER);
    await sweepAt(hours(5));
    expect(live(await db.decisions.toArray())[0].status).toBe("cleared");
  });

  it("folds copies saved per device earlier into the one finding", async () => {
    const legacy = (device: string, createdAt: string): Decision => ({
      id: `legacy-${device}`,
      groupKey: `sync|${device}|email-sender`,
      title: "Morning email is failing to sync",
      context: "x",
      source: "sync",
      severity: "high",
      status: "open",
      occurrences: 1,
      createdAt,
      updatedAt: createdAt,
    });
    await db.decisions.bulkPut([
      legacy("device-a", "2026-11-01T09:00:00.000Z"),
      legacy("device-b", "2026-11-02T09:00:00.000Z"),
    ]);
    onDevice("device-c");
    await senderRow("error", T0, NEVER);
    await sweepAt(T0);
    expect(findingsToDecide(await db.decisions.toArray(), "2026-11-03")).toBe(1);
    await senderRow("ok", hours(1));
    await sweepAt(hours(1));
    expect(findingsToDecide(await db.decisions.toArray(), "2026-11-03")).toBe(0);
  });

  it("an old-data warning or a paused email clears the sender finding and raises nothing new", async () => {
    onDevice("device-a");
    await senderRow("error", T0, NEVER);
    await sweepAt(T0);
    await senderRow("stale", hours(2), "The last morning email was built from data 2 days old.");
    await sweepAt(hours(2));
    expect((await db.decisions.toArray()).map((d) => d.status)).toEqual(["cleared"]);
    await senderRow("error", hours(3), NEVER);
    await sweepAt(hours(3));
    expect((await db.decisions.toArray()).map((d) => d.status)).toEqual(["open"]);
    await senderRow("not-configured", hours(4));
    await sweepAt(hours(4));
    expect((await db.decisions.toArray()).map((d) => d.status)).toEqual(["cleared"]);
  });
});

describe("the email's data copy as a finding (MERGE-2)", () => {
  it("has its own wording and clears once this device's row is no longer an error", async () => {
    onDevice("device-a");
    await db.syncHealth.put({
      id: "briefing-snapshot",
      label: "Email snapshot",
      status: "error",
      lastAttemptAt: T0.toISOString(),
      error:
        "The owner passcode on this device was refused: enter the current one in Settings, or sign in to Google.",
    });
    await sweepAt(T0);
    const [finding] = await db.decisions.toArray();
    expect(finding).toMatchObject({
      groupKey: "sync|device-a|briefing-snapshot",
      title: "Email data copy could not be refreshed",
      status: "open",
    });
    expect(finding.recommendation).not.toMatch(/^Reconnect/);
    await db.syncHealth.put({
      id: "briefing-snapshot",
      label: "Email snapshot",
      status: "not-configured",
      lastAttemptAt: hours(1).toISOString(),
      error:
        "Refreshing the email's data copy needs a Google sign-in or the owner passcode on this device.",
    });
    await sweepAt(hours(1));
    expect((await db.decisions.toArray())[0].status).toBe("cleared");
  });
});

describe("findings in the email (MERGE-2)", () => {
  const finding = (groupKey: string, title: string): Decision => ({
    id: groupKey,
    groupKey,
    title,
    context: "x",
    source: "sync",
    severity: "high",
    status: "open",
    occurrences: 1,
    createdAt: "2026-11-03T09:00:00.000Z",
    updatedAt: "2026-11-03T09:00:00.000Z",
  });
  const records = (rows: Decision[]) =>
    Object.fromEntries(
      rows.map((row) => [`decisions::${row.id}`, { data: row as never, deleted: false }]),
    );

  it("never lists the email's own sender or data copy, nor collector failures its ops line already names", () => {
    const source = sourceFromBackupRecords(
      records([
        finding("sync|email-sender", "Morning email is not being sent"),
        finding("sync|device-a|briefing-snapshot", "Email data copy could not be refreshed"),
        finding("sync|device-a|email-sender", "Morning email is failing to sync"),
        finding("sync|device-a|mentions", "Mentions is failing to sync"),
        finding("sync|device-a|feeds", "Industry feeds is failing to sync"),
      ]),
    );
    const health = [
      { id: "mentions", label: "Mentions", status: "error", error: "Provider refused the request" },
    ];
    const b = buildMorningBriefing(source, {
      now: hours(15),
      timeZone: "Europe/Athens",
      calendar: [],
      health,
      healthAt: T0.toISOString(),
    });
    expect(b.decisions.map((d) => d.title)).toEqual(["Industry feeds is failing to sync"]);
    expect(b.watch.map((w) => w.label)).toContainEqual(
      expect.stringMatching(/^Needs attention: Mentions failing/),
    );
  });
});
