// BG-6: reminders must reach the owner while the app is in the background, as an
// OS notification, when notifications are already allowed. Without permission the
// hidden page keeps waiting for the foreground (nothing is consumed unseen).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reminder, Task } from "../db";

const state = vi.hoisted(() => ({
  reminders: new Map<string, Reminder>(),
  tasks: new Map<string, Task>(),
  queue: Promise.resolve() as Promise<unknown>,
  toast: vi.fn(),
  warning: vi.fn(),
  markDirty: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@/lib/db", () => {
  const table = <T extends { id: string }>(rows: Map<string, T>) => ({
    toArray: async () => [...rows.values()].map((row) => structuredClone(row)),
    get: async (id: string) => (rows.has(id) ? structuredClone(rows.get(id)) : undefined),
    update: async (id: string, patch: Partial<T>) => {
      const row = rows.get(id);
      if (!row) return 0;
      rows.set(id, { ...row, ...patch });
      return 1;
    },
  });
  return {
    db: {
      tasks: table(state.tasks),
      reminders: table(state.reminders),
      transaction: (...args: unknown[]) => {
        const action = args.at(-1) as () => Promise<unknown>;
        const current = state.queue.then(action);
        state.queue = current.catch(() => undefined);
        return current;
      },
    },
  };
});
vi.mock("sonner", () => ({ toast: { info: state.toast, warning: state.warning } }));
vi.mock("@/lib/cloudSync", () => ({
  markCloudRecordDirty: state.markDirty,
  queueCloudPush: state.push,
}));
vi.mock("@/stores/navigationStore", () => ({
  useNavigationStore: { getState: () => ({ setActiveSection: vi.fn() }) },
}));

import { notifyDueReminders, startNotificationLoop, stopNotificationLoop } from "../notifications";

const NOW = Date.parse("2026-11-03T16:30:00Z");
const reminder = (patch: Partial<Reminder> = {}): Reminder => ({
  id: "r",
  title: "Renew gearuptofit.com",
  remindAt: new Date(NOW - 60_000).toISOString(),
  status: "pending",
  recurrence: "none",
  createdAt: "2026-11-01T12:00:00Z",
  ...patch,
});
let created: Array<{ title: string; options: { tag?: string; body?: string } }> = [];
let failConstructor = false;
function allowNotifications(permission: "granted" | "default") {
  class TestNotification {
    static permission = permission;
    static requestPermission = vi.fn();
    onclick: (() => void) | null = null;
    close() {}
    constructor(title: string, options: { tag?: string; body?: string }) {
      if (failConstructor) throw new TypeError("Illegal constructor");
      created.push({ title, options });
    }
  }
  vi.stubGlobal("Notification", TestNotification);
  vi.stubGlobal("window", { Notification: TestNotification, focus: vi.fn() });
}
function hiddenPage() {
  const page = Object.assign(new EventTarget(), { hidden: true });
  vi.stubGlobal("document", page);
  return page;
}

beforeEach(() => {
  state.reminders.clear();
  state.tasks.clear();
  state.queue = Promise.resolve();
  state.toast.mockClear();
  state.warning.mockClear();
  state.markDirty.mockClear();
  created = [];
  failConstructor = false;
});
afterEach(() => {
  stopNotificationLoop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("background reminder delivery (BG-6)", () => {
  it("shows a due reminder as an OS notification while hidden, once, without a toast", async () => {
    hiddenPage();
    allowNotifications("granted");
    state.reminders.set("r", reminder());
    expect(await notifyDueReminders(NOW)).toBe(1);
    expect(created).toHaveLength(1);
    expect(created[0].options.body).toContain("Renew gearuptofit.com");
    expect(state.toast).not.toHaveBeenCalled();
    expect(state.reminders.get("r")?.notifiedFor).toBe(reminder().remindAt);
    expect(state.markDirty).toHaveBeenCalledWith("reminders", "r");
    // Another hidden tab (or the next tick) does not alert again.
    expect(await notifyDueReminders(NOW + 30_000)).toBe(0);
    expect(created).toHaveLength(1);
  });

  it("keeps checking while hidden when notifications are allowed, and alerts task reminders too", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    hiddenPage();
    allowNotifications("granted");
    const due = new Date(NOW + 10 * 60_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    state.tasks.set("t", {
      id: "t",
      title: "Sponsor call",
      status: "todo",
      priority: "high",
      category: "work",
      createdAt: "2026-11-01",
      subtasks: [],
      dueDate: `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}`,
      startTime: `${pad(due.getHours())}:${pad(due.getMinutes())}`,
      allDay: false,
      reminders: ["15min"],
    } as unknown as Task);
    startNotificationLoop();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    expect(created.map((n) => n.options.tag)).toEqual(["task-t-15min"]);
    expect(state.toast).not.toHaveBeenCalled();
    expect(state.warning).not.toHaveBeenCalled();
    expect(state.tasks.get("t")?.remindersFired).toEqual(["15min"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(created).toHaveLength(1);
  });

  it("does not consume a reminder it could not show while hidden", async () => {
    const page = hiddenPage();
    allowNotifications("granted");
    failConstructor = true;
    state.reminders.set("r", reminder());
    expect(await notifyDueReminders(NOW)).toBe(0);
    expect(state.reminders.get("r")?.notifiedFor).toBeUndefined();
    // Back in the foreground it is shown in the app.
    page.hidden = false;
    expect(await notifyDueReminders(NOW)).toBe(1);
    expect(state.toast).toHaveBeenCalledTimes(1);
  });

  it("without notification permission a hidden page claims nothing and stops polling", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    hiddenPage();
    allowNotifications("default");
    state.reminders.set("r", reminder());
    startNotificationLoop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await notifyDueReminders(NOW)).toBe(0);
    expect(state.reminders.get("r")?.notifiedFor).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("phone calendar reminders for task events (BG-6)", () => {
  it("adds a popup at the task's real reminder time when the event starts at or after it", async () => {
    const { buildTaskEventBody } = await import("../googleCalendar");
    const body = buildTaskEventBody(
      {
        id: "t",
        title: "Sponsor call",
        status: "todo",
        dueDate: "2026-12-05",
        startTime: "14:00",
        allDay: false,
        reminders: ["15min", "1day", "custom:90"],
      },
      "2026-12-01",
      null,
      "UTC",
    );
    expect(body.reminders).toEqual({
      useDefault: false,
      overrides: [
        { method: "popup", minutes: 15 },
        { method: "popup", minutes: 90 },
        { method: "popup", minutes: 1440 },
      ],
    });
  });

  it("never fires on the wrong day: no popup when the event starts before the reminder time", async () => {
    const { buildTaskEventBody } = await import("../googleCalendar");
    // An all-day span from the start date: the 1-day reminder (Dec 4, 09:00) is after Dec 1.
    const spanning = buildTaskEventBody(
      {
        id: "t",
        title: "Write guide",
        status: "todo",
        startDate: "2026-12-01",
        dueDate: "2026-12-05",
        reminders: ["1day"],
      },
      "2026-11-28",
    );
    expect(spanning.reminders).toBeUndefined();
    // All-day on the due date: a 1-day reminder (Dec 4, 09:00) is 15 hours before midnight.
    const allDay = buildTaskEventBody(
      {
        id: "t",
        title: "Renew domain",
        status: "todo",
        dueDate: "2026-12-05",
        reminders: ["1day"],
      },
      "2026-11-28",
    );
    expect(allDay.reminders).toEqual({
      useDefault: false,
      overrides: [{ method: "popup", minutes: 900 }],
    });
  });

  it("leaves events of tasks without reminders byte-for-byte unchanged", async () => {
    const { buildTaskEventBody } = await import("../googleCalendar");
    const body = buildTaskEventBody(
      { id: "t", title: "Plain", status: "todo", dueDate: "2026-12-05" },
      "2026-11-28",
    );
    expect(Object.keys(body).sort()).toEqual(["colorId", "description", "end", "start", "summary"]);
  });
});
