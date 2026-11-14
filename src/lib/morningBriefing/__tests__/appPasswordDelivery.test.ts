import { describe, expect, it } from "vitest";
import { buildMorningBriefing, sourceFromBackupRecords } from "../model";
import { deliverViaAppPassword, saveAppPassword, type BriefingEnv, type KVLike } from "@/lib/morningBriefing.server";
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
