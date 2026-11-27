// BG-9: the email's data copy holds only what the email reads (no credentials, vault keyrings,
// notes, audit log or website passwords). BG-3: one refresh reads 14 days of calendar with one
// query per calendar (13 Google calls for 3 devices and 8 calendars, not 31).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFromSnapshot, openJson, storeSnapshot, type BriefingSnapshot } from "@/lib/morningBriefing.server";
import { BRIEFING_TABLES } from "../model";
import { briefingEnv, driveBackup, fakeGoogle, memoryKv, SITE_SECRET, type FakeCalendarEvent } from "./kvTestKit";

const NOW = new Date("2026-11-16T08:00:00Z"); // 10:00 in Athens
const T = "2026-11-15T09:00:00.000Z";

const files = {
  dev1: driveBackup("dev1", {
    "tasks::a": { data: { id: "a", title: "Pay VAT return", status: "todo", priority: "high", dueDate: "2026-11-14" }, updatedAt: T },
    "credentials::c1": { data: { id: "c1", label: "Bank", password: "enc:v2:bank-ciphertext" }, updatedAt: T },
    "settings::private-vault-dev1": { data: { id: "private-vault-dev1", value: { keyring: "wrapped-keyring-ciphertext" } }, updatedAt: T },
    "notes::n1": { data: { id: "n1", title: "Diary", content: "private diary text" }, updatedAt: T },
  }),
  dev2: driveBackup("dev2", {
    "settings::vault-recovery": { data: { id: "vault-recovery", value: { wrapped: "recovery-wrapped-ciphertext" } }, updatedAt: T },
    "auditLog::x1": { data: { id: "x1", label: "Edited Bank", before: { password: "old" } }, updatedAt: T },
    "websites::w": {
      data: { id: "w", name: "Shop", url: "https://shop.example", status: "active", niche: "running shoes",
        wpUsername: "shop-admin-login", wpPassword: "hunter2-secret", hostingPassword: "pw-secret", hostingLoginUrl: "https://host.example/login", notes: "host pin 4321" },
      updatedAt: T,
    },
    "tasks::d": { data: { id: "d", gtaskId: "g-1" }, deleted: true, updatedAt: T },
  }),
  dev3: driveBackup("dev3", {
    "tasks::b": { data: { id: "b", title: "Ship landing page", status: "todo", priority: "medium", dueDate: "2026-11-16", description: "private task description" }, updatedAt: T },
  }),
};

const ev = (id: string, summary: string, start: FakeCalendarEvent["start"], end: FakeCalendarEvent["end"]): FakeCalendarEvent => ({ id, summary, start, end });
const primaryEvents = [
  ev("conf", "Conference", { date: "2026-11-16" }, { date: "2026-11-19" }),
  ev("late", "Late call", { dateTime: "2026-11-16T23:00:00+02:00" }, { dateTime: "2026-11-17T00:00:00+02:00" }),
  ev("flight", "Red-eye flight", { dateTime: "2026-11-17T21:00:00+02:00" }, { dateTime: "2026-11-18T06:00:00+02:00" }),
  ev("dentist", "Dentist", { dateTime: "2026-11-25T10:30:00+02:00" }, { dateTime: "2026-11-25T11:00:00+02:00" }),
  { ...ev("gone", "Cancelled sync", { dateTime: "2026-11-16T12:00:00+02:00" }, { dateTime: "2026-11-16T13:00:00+02:00" }), status: "cancelled" },
];
const calendars = [{ id: "me@example.com", primary: true, events: primaryEvents }, ...Array.from({ length: 7 }, (_, i) => ({ id: `cal-${i}`, events: [] }))];

async function refresh(pageSize?: number) {
  const google = fakeGoogle({ files, calendars, pageSize });
  vi.stubGlobal("fetch", google.fetch);
  const kv = memoryKv();
  const env = briefingEnv(kv);
  const result = await storeSnapshot(env, "token", "Europe/Athens");
  const snap = await openJson<BriefingSnapshot>(kv.map.get("records-snapshot:v2")!, SITE_SECRET);
  return { google, kv, env, result, snap };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the email's data copy keeps only what the email reads (BG-9)", () => {
  it("leaves out credentials, vault keyrings, notes, the audit log and website logins", async () => {
    const { snap } = await refresh();
    const tables = new Set(Object.keys(snap.records).map((key) => key.split("::")[0]));
    for (const table of tables) expect(BRIEFING_TABLES as readonly string[]).toContain(table);
    expect(Object.keys(snap.records).sort()).toEqual(["tasks::a", "tasks::b", "tasks::d", "websites::w"]);
    const sealed = JSON.stringify(snap);
    for (const secret of ["bank-ciphertext", "wrapped-keyring", "private-vault-", "vault-recovery", "recovery-wrapped", "private diary",
      "hunter2-secret", "pw-secret", "shop-admin-login", "host.example/login", "host pin", "private task description", "g-1"]) {
      expect(sealed).not.toContain(secret);
    }
    // A deleted task stays as a data-less marker, so an older copy cannot bring it back.
    expect(snap.records["tasks::d"]).toEqual({ data: null, deleted: true, updatedAt: T });
    // What the email and the Worker need is still there.
    expect(snap.records["websites::w"]?.data).toMatchObject({ name: "Shop", url: "https://shop.example", status: "active", niche: "running shoes" });
    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", new Date("2026-11-17T05:05:00Z"));
    expect(briefing.overdue.map((t) => t.title)).toEqual(["Pay VAT return", "Ship landing page"]);
  });
});

describe("one refresh reads two weeks of calendar cheaply (BG-3)", () => {
  it("makes 13 Google calls for 3 device files and 8 calendars", async () => {
    const { google, result } = await refresh();
    const kinds = google.calls.map((url) => (url.includes("calendarList") ? "calendarList" : url.includes("/events") ? "events" : url.includes("alt=media") ? "download" : "list"));
    expect(kinds.filter((k) => k === "list")).toHaveLength(1);
    expect(kinds.filter((k) => k === "download")).toHaveLength(3);
    expect(kinds.filter((k) => k === "calendarList")).toHaveLength(1);
    expect(kinds.filter((k) => k === "events")).toHaveLength(8);
    expect(google.calls).toHaveLength(13);
    expect(result.calendarDays).toBe(14);
  });

  it("covers 14 local days and lists multi-day events on every day they overlap", async () => {
    const { snap } = await refresh();
    const days = Object.keys(snap.calendar).sort();
    expect(days[0]).toBe("2026-11-16");
    expect(days.at(-1)).toBe("2026-11-29");
    const titles = (d: string) => snap.calendar[d]!.map((e) => e.title);
    expect(titles("2026-11-16")).toEqual(expect.arrayContaining(["Conference", "Late call"]));
    expect(titles("2026-11-17")).toContain("Conference");
    expect(titles("2026-11-18")).toContain("Conference");
    expect(titles("2026-11-19")).not.toContain("Conference");
    // An event ending exactly at midnight does not spill into the next day.
    expect(titles("2026-11-17")).not.toContain("Late call");
    expect(snap.calendar["2026-11-17"]!.find((e) => e.title === "Red-eye flight")).toMatchObject({ allDay: false, start: "21:00" });
    expect(snap.calendar["2026-11-18"]!.find((e) => e.title === "Red-eye flight")).toMatchObject({ allDay: true, end: "06:00" });
    expect(snap.calendar["2026-11-16"]!.find((e) => e.title === "Conference")).toMatchObject({ allDay: true });
    expect(titles("2026-11-25")).toEqual(["Dentist"]);
    expect(JSON.stringify(snap.calendar)).not.toContain("Cancelled sync");
    // Day 10 still has its calendar in the email.
    const { briefing } = await composeFromSnapshot(snap, "Europe/Athens", new Date("2026-11-25T05:05:00Z"));
    expect(briefing.calendarConnected).toBe(true);
    expect(briefing.agenda.map((a) => a.title)).toContain("Dentist");
  });

  it("follows every page of a busy calendar", async () => {
    const { snap, google } = await refresh(2);
    expect(google.calls.filter((url) => url.includes("/events"))).toHaveLength(10);
    expect(snap.calendar["2026-11-25"]!.map((e) => e.title)).toEqual(["Dentist"]);
  });
});
