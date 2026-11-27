import { describe, expect, it, vi } from "vitest";
import { buildMorningBriefing, capacityLine, sourceFromBackupRecords } from "../model";
import { briefingStatus, deliverViaAppPassword, runSenderTick, saveAppPassword, sealJson, senderHealth, type BriefingEnv, type KVLike } from "@/lib/morningBriefing.server";
import type { SmtpSocket } from "../smtp";

const TZ = "Europe/Athens";
const sevenOhFive = new Date("2026-11-16T05:05:00Z");

function memoryKv(): KVLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, get: async (k) => map.get(k) ?? null, put: async (k, v) => { map.set(k, v); }, delete: async (k) => { map.delete(k); } };
}
function fakeGmail(sent: string[], authOk = true) {
  return (): SmtpSocket => {
    const enc = new TextEncoder();
    let push: (s: string) => void = () => {};
    const readable = new ReadableStream<Uint8Array>({ start(c) { push = (s) => c.enqueue(enc.encode(s)); push("220 ready\r\n"); } });
    const writable = new WritableStream<Uint8Array>({ write(chunk) {
      const line = new TextDecoder().decode(chunk);
      sent.push(line);
      if (line.startsWith("EHLO")) push("250 ok\r\n");
      else if (line.startsWith("AUTH")) push(authOk ? "235 ok\r\n" : "535 no\r\n");
      else if (line.startsWith("MAIL") || line.startsWith("RCPT")) push("250 ok\r\n");
      else if (line.startsWith("DATA")) push("354 go\r\n");
      else if (line.startsWith("QUIT")) push("221 bye\r\n");
      else push("250 queued\r\n");
    } });
    return { readable, writable, close() {} };
  };
}

describe("daily email with a Gmail app password", () => {
  const env = (): BriefingEnv => ({ kv: memoryKv(), cronSecret: "x".repeat(32), clientId: "", clientSecret: "", adminEmails: ["papalexios@gmail.com"] });

  it("refuses something that isn't an app password", async () => {
    await expect(saveAppPassword(env(), "papalexios@gmail.com", "hunter2", fakeGmail([]))).rejects.toMatchObject({ code: "bad_password" });
  });

  it("stores the app password encrypted, never in plain text", async () => {
    const e = env();
    await saveAppPassword(e, "papalexios@gmail.com", "abcd efgh ijkl mnop", fakeGmail([]));
    const stored = [...(e.kv as ReturnType<typeof memoryKv>).map.values()].join(" ");
    expect(stored).not.toContain("abcdefghijklmnop");
  });

  it("sends once at 07:00 to papalexios@gmail.com and not again that day", async () => {
    const e = env();
    await saveAppPassword(e, "papalexios@gmail.com", "abcdefghijklmnop", fakeGmail([]));
    const sent: string[] = [];
    const first = await deliverViaAppPassword(e, { now: sevenOhFive, connect: fakeGmail(sent) });
    expect(first.sent).toBe(true);
    expect(sent).toContain("RCPT TO:<papalexios@gmail.com>\r\n");
    const second = await deliverViaAppPassword(e, { now: new Date("2026-11-16T06:05:00Z"), connect: fakeGmail(sent) });
    expect(second).toEqual({ sent: false, reason: "already-sent" });
  });

  it("does nothing before 07:00", async () => {
    const e = env();
    await saveAppPassword(e, "papalexios@gmail.com", "abcdefghijklmnop", fakeGmail([]));
    expect(await deliverViaAppPassword(e, { now: new Date("2026-11-16T04:30:00Z"), connect: fakeGmail([]) })).toEqual({ sent: false, reason: "too-early" });
  });

});

describe("does today fit?", () => {
  const rec = (id: string, data: Record<string, unknown>) => [`tasks::${id}`, { deleted: false, data: { id, status: "todo", ...data } }] as const;
  const calendarAllDay = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, title: `Meeting ${i}`, allDay: false, start: `${String(8 + i).padStart(2, "0")}:00`, end: `${String(9 + i).padStart(2, "0")}:00` }));

  it("flags an overbooked day and suggests the lowest-priority task to move", () => {
    const records = Object.fromEntries([
      rec("a", { title: "Big report", priority: "high", dueDate: "2026-11-16", estimateMin: 240 }),
      rec("b", { title: "Tidy inbox", priority: "low", dueDate: "2026-11-16", estimateMin: 60 }),
    ]);
    const b = buildMorningBriefing(sourceFromBackupRecords(records as never), { now: sevenOhFive, timeZone: TZ, calendar: calendarAllDay });
    expect(b.capacity.verdict).toBe("over");
    expect(b.deferSuggestions[0]).toBe("Tidy inbox");
  });

  it("says the day fits when there is plenty of free time", () => {
    const records = Object.fromEntries([rec("a", { title: "Write intro", priority: "medium", dueDate: "2026-11-16", estimateMin: 60 })]);
    const b = buildMorningBriefing(sourceFromBackupRecords(records as never), { now: sevenOhFive, timeZone: TZ, calendar: [] });
    expect(b.capacity.verdict).toBe("fits");
    expect(b.dayShape).toHaveLength(24);
  });

  it("lists tasks of 15 minutes or less as quick wins", () => {
    const records = Object.fromEntries([rec("q", { title: "Reply to Anna", priority: "low", estimateMin: 10 })]);
    const b = buildMorningBriefing(sourceFromBackupRecords(records as never), { now: sevenOhFive, timeZone: TZ, calendar: [] });
    expect(b.quickWins.map((t) => t.title)).toContain("Reply to Anna");
  });
});

// OPS-2 / BG-10: a missing, unreadable or old data copy is said first, never read as a clear day.
describe("the email says when its data is missing, unreadable or old", () => {
  const SECRET = "x".repeat(32);
  const env = (): BriefingEnv => ({ kv: memoryKv(), cronSecret: SECRET, clientId: "", clientSecret: "", adminEmails: ["papalexios@gmail.com"] });
  const vat = { "tasks::a": { deleted: false, updatedAt: "2026-11-07T08:00:00.000Z", data: { id: "a", title: "Pay VAT return", status: "todo", priority: "high", dueDate: "2026-11-14" } } };

  function decodeMail(lines: string[]) {
    const mime = lines.join("");
    const subjectB64 = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(mime)?.[1] ?? "";
    const part = (type: string) => {
      const body = new RegExp(`Content-Type: text/${type}; charset="UTF-8"\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`).exec(mime)?.[1] ?? "";
      return new TextDecoder().decode(Uint8Array.from(atob(body.replace(/\s+/g, "")), (c) => c.charCodeAt(0)));
    };
    const subject = new TextDecoder().decode(Uint8Array.from(atob(subjectB64), (c) => c.charCodeAt(0)));
    return { subject, text: part("plain"), html: part("html") };
  }

  async function send(e: BriefingEnv, now = sevenOhFive) {
    vi.stubGlobal("fetch", async () => { throw new Error("no network in this test"); });
    try {
      await saveAppPassword(e, "papalexios@gmail.com", "abcdefghijklmnop", fakeGmail([]));
      const sent: string[] = [];
      // As the Worker runs it: deliver, then leave a heartbeat.
      const result = await runSenderTick(e, { now, connect: fakeGmail(sent), build: "test" });
      expect(result.sent).toBe(true);
      return { result, mail: decodeMail(sent), status: await briefingStatus(e, now), health: await senderHealth(e, now) };
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("A: no copy at all — says the data is missing instead of 'clear day'", async () => {
    const { mail, status, health } = await send(env());
    expect(mail.subject).not.toContain("clear day");
    expect(mail.subject).toContain("data unavailable");
    expect(mail.text.split("\n")[0]).toMatch(/^⚠️ No copy of your Mission Control data has reached the email yet/);
    expect(mail.text).not.toContain("clear runway");
    expect(mail.text).not.toContain("Best focus window");
    expect(mail.html).toContain("Your data is missing from this email");
    expect(status.dataWarning).toMatchObject({ problem: "missing" });
    expect(status.snapshotProblem).toBe("missing");
    expect(health.problem).toMatch(/no tasks or calendar/i);
  });

  it("B: a copy sealed with another key — says it could not be read, not a clear day", async () => {
    const e = env();
    await e.kv!.put("records-snapshot:v2", await sealJson({ at: "2026-11-16T04:00:00.000Z", timeZone: TZ, records: vat, calendar: {} }, "y".repeat(32)));
    const { mail, status } = await send(e);
    expect(mail.subject).toContain("data unavailable");
    expect(mail.subject).not.toContain("clear day");
    expect(mail.text.split("\n")[0]).toMatch(/could not read your data copy/);
    expect(mail.text).not.toContain("Pay VAT return");
    expect(status.snapshotProblem).toBe("unreadable");
    expect(status.dataWarning).toMatchObject({ problem: "unreadable" });
  });

  it("C: a 9-day-old copy — the age is the first line and in the subject, and the calendar says why it is missing", async () => {
    const e = env();
    const calendar = { "2026-11-07": [], "2026-11-08": [], "2026-11-09": [] };
    await e.kv!.put("records-snapshot:v2", await sealJson({ at: "2026-11-07T08:00:00.000Z", timeZone: TZ, records: vat, calendar }, SECRET));
    const { mail, status } = await send(e);
    expect(mail.subject).toContain("1 overdue");
    expect(mail.subject).toContain("(data from Sat 7 Nov)");
    expect(mail.text.split("\n")[0]).toBe("⚠️ Built from data 9 days old (Sat 7 Nov, 10:00): anything done or added since is missing. Open Mission Control to refresh it.");
    expect(mail.text).toContain("Pay VAT return");
    expect(mail.text).not.toContain("Best focus window");
    expect(mail.text).toContain("Calendar not refreshed since Sat 7 Nov, 10:00");
    expect(mail.html).not.toContain("Calendar wasn't readable");
    expect(status.dataWarning).toMatchObject({ problem: "stale" });
    expect(status.dataWarning?.ageHours).toBeGreaterThan(200);
  });

  it("a fresh copy sends no warning and clears an earlier one", async () => {
    const e = env();
    await send(e);
    await e.kv!.put("records-snapshot:v2", await sealJson({ at: "2026-11-17T04:00:00.000Z", timeZone: TZ, records: vat, calendar: { "2026-11-17": [] } }, SECRET));
    const { mail, status } = await send(e, new Date("2026-11-17T05:05:00Z"));
    expect(mail.text.split("\n")[0]).toMatch(/^Good morning/);
    expect(mail.subject).not.toContain("data from");
    expect(status.dataWarning).toBeNull();
  });

  it("an old-data warning is a warning, not a sender failure, and stops once the copy is refreshed", async () => {
    const e = env();
    await e.kv!.put("records-snapshot:v2", await sealJson({ at: "2026-11-14T05:00:00.000Z", timeZone: TZ, records: vat, calendar: {} }, SECRET));
    const { health } = await send(e);
    expect(health.problem).toMatch(/built from data 2 days old/i);
    expect(health.problemKind).toBe("data");
    // A device refreshes the copy at 11:00 Athens; the sender keeps checking in.
    await e.kv!.put("records-snapshot:v2", await sealJson({ at: "2026-11-16T09:00:00.000Z", timeZone: TZ, records: vat, calendar: {} }, SECRET));
    const later = new Date("2026-11-16T09:02:00Z");
    await runSenderTick(e, { now: later, connect: fakeGmail([]), build: "test" });
    const refreshed = await senderHealth(e, later);
    expect(refreshed.problem).toBeNull();
    expect(refreshed.problemKind).toBeNull();
    // What the last email was built from is still on record for Settings.
    expect((await briefingStatus(e, later)).dataWarning).toMatchObject({ problem: "stale" });
  });

  it("a missing copy stays a data warning until one arrives", async () => {
    const { health } = await send(env());
    expect(health.problemKind).toBe("data");
  });

  it("claims no free time or focus window without a calendar", () => {
    const records = Object.fromEntries([["tasks::a", { deleted: false, data: { id: "a", title: "Write intro", status: "todo", priority: "medium", dueDate: "2026-11-16", estimateMin: 60 } }]]);
    const b = buildMorningBriefing(sourceFromBackupRecords(records as never), { now: sevenOhFive, timeZone: TZ, calendar: null });
    expect(b.focusWindow).toBeUndefined();
    expect(b.capacity.verdict).toBe("unknown");
    expect(b.capacity.freeMinutes).toBe(0);
    expect(capacityLine(b)).toMatch(/free time unknown/i);
  });
});
