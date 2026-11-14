import { describe, expect, it } from "vitest";
import { render } from "@react-email/render";
import * as React from "react";
import {
  BRIEFING_RECIPIENT, briefingDue, briefingPlainText, buildMorningBriefing, sourceFromBackupRecords,
} from "../model";
import { MorningBriefingEmail } from "@/lib/email-templates/morning-briefing";
import { buildMime, openConfig, sealConfig, type OwnerConfig } from "@/lib/morningBriefing.server";

const TZ = "Europe/Athens";
const cfg = { enabled: true, sendHour: 7, timeZone: TZ };
// 2026-11-16 07:05 in Athens (UTC+2 in November) = 05:05 UTC
const sevenOhFive = new Date("2026-11-16T05:05:00Z");

describe("morning email schedule", () => {
  it("goes to papalexios@gmail.com", () => {
    expect(BRIEFING_RECIPIENT).toBe("papalexios@gmail.com");
  });
  it("is not sent before 07:00 local time", () => {
    expect(briefingDue(new Date("2026-11-16T04:55:00Z"), cfg, {}).reason).toBe("too-early");
  });
  it("is sent at 07:00 local time", () => {
    expect(briefingDue(sevenOhFive, cfg, {})).toEqual({ due: true, localDate: "2026-11-16", reason: "due" });
  });
  it("is sent at most once per day", () => {
    expect(briefingDue(sevenOhFive, cfg, { lastSentDate: "2026-11-16" }).due).toBe(false);
    expect(briefingDue(new Date("2026-11-17T05:05:00Z"), cfg, { lastSentDate: "2026-11-16" }).due).toBe(true);
  });
  it("follows summer time (07:00 Athens = 04:00 UTC in July)", () => {
    expect(briefingDue(new Date("2026-07-10T04:02:00Z"), cfg, {}).due).toBe(true);
    expect(briefingDue(new Date("2026-07-10T03:58:00Z"), cfg, {}).due).toBe(false);
  });
  it("does not send when paused", () => {
    expect(briefingDue(sevenOhFive, { ...cfg, enabled: false }, {}).due).toBe(false);
  });
});

const records = {
  "tasks::a": { deleted: false, data: { id: "a", title: "Pay VAT return", status: "todo", priority: "high", dueDate: "2026-11-14" } },
  "tasks::b": { deleted: false, data: { id: "b", title: "Ship landing page", status: "todo", priority: "medium", dueDate: "2026-11-16" } },
  "tasks::c": { deleted: false, data: { id: "c", title: "Someday idea", status: "todo", priority: "low" } },
  "tasks::d": { deleted: true, data: { id: "d", title: "Deleted task", status: "todo", dueDate: "2026-11-16" } },
  "tasks::e": { deleted: false, data: { id: "e", title: "Done yesterday", status: "done", completedAt: "2026-11-15T10:00:00Z" } },
  "websites::w": { deleted: false, data: { id: "w", name: "Shop", url: "https://shop.example", status: "down", wpAdminPassword: "hunter2-secret", hostingPassword: "pw-secret" } },
};

describe("morning email content", () => {
  const b = buildMorningBriefing(sourceFromBackupRecords(records as never), { now: sevenOhFive, timeZone: TZ, calendar: [
    { id: "x", title: "Client call", allDay: false, start: "10:00", end: "10:30" },
  ] });

  it("starts with the overdue task, then today's deadline", () => {
    expect(b.startHere.map((t) => t.title)).toEqual(["Pay VAT return", "Ship landing page"]);
  });
  it("counts overdue and due-today, ignoring deleted tasks", () => {
    expect(b.stats.overdue).toBe(1);
    expect(b.stats.dueToday).toBe(1);
  });
  it("includes yesterday's wins and the calendar", () => {
    expect(b.momentum.doneYesterday).toBe(1);
    expect(b.agenda.some((a) => a.title === "Client call")).toBe(true);
  });
  it("never leaks saved passwords into the email", async () => {
    const html = await render(React.createElement(MorningBriefingEmail, { briefing: b }));
    const text = briefingPlainText(b);
    for (const out of [html, text]) {
      expect(out).not.toContain("hunter2-secret");
      expect(out).not.toContain("pw-secret");
    }
    expect(html).toContain("Shop is down");
  });
});

describe("stored Google connection", () => {
  const owner: OwnerConfig = { email: "papalexios@gmail.com", refreshToken: "1//refresh-token", scopes: [], timeZone: TZ, sendHour: 7, enabled: true, connectedAt: "2026-11-16T00:00:00Z" };
  it("is encrypted at rest and opens with the same server key", async () => {
    const sealed = await sealConfig(owner, "a-long-scheduler-secret-value");
    expect(sealed).not.toContain("refresh-token");
    expect(await openConfig(sealed, "a-long-scheduler-secret-value")).toEqual(owner);
  });
  it("cannot be opened with a different key", async () => {
    const sealed = await sealConfig(owner, "a-long-scheduler-secret-value");
    await expect(openConfig(sealed, "another-scheduler-secret-xx")).rejects.toThrow(/reconnect/i);
  });
});

describe("email message", () => {
  it("addresses papalexios@gmail.com and blocks header injection", () => {
    const mime = buildMime("me@gmail.com", BRIEFING_RECIPIENT, "Hi\r\nBcc: evil@x.com", "text", "<p>html</p>", "b1");
    expect(mime).toContain("To: papalexios@gmail.com\r\n");
    expect(mime).not.toMatch(/\r\nBcc:/);
  });
});
