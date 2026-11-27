// @vitest-environment jsdom
// BG-6 regression: a hidden page whose browser grants notification permission but cannot
// show page notifications (Android Chrome throws "Illegal constructor") must not claim and
// release a reminder on every check. Each claim and release is a synced write, so that loop
// uploaded the whole dataset to Drive on every background check and pushed every other
// device off the unchanged-cloud fast path.
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

type DriveFile = { id: string; name: string; modifiedTime: string; content: string };
const drive = new Map<string, DriveFile>();
const stats = { uploads: 0, downloads: 0 };
let tick = 0;
const nextTime = () => new Date(Date.UTC(2026, 10, 1) + ++tick * 1000).toISOString();

(globalThis as any).fetch = async (input: unknown, init: RequestInit = {}) => {
  const url = String(input);
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  if (url.startsWith("https://openidconnect.googleapis.com"))
    return json({ email: "owner@example.com" });
  if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
    stats.uploads++;
    const body = String(init.body);
    const parts = body.split(/--mc_[^\r\n]+/).filter((part) => part.includes("\r\n\r\n"));
    const meta = JSON.parse(parts[0].split("\r\n\r\n")[1].trim());
    const content = parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "");
    const match = url.match(/files\/([^?]+)\?/);
    const id = match ? decodeURIComponent(match[1]) : `file-${drive.size + 1}`;
    const file = { id, name: meta.name ?? drive.get(id)?.name, modifiedTime: nextTime(), content };
    drive.set(id, file);
    return json({
      id,
      modifiedTime: file.modifiedTime,
      sha256Checksum: createHash("sha256").update(content, "utf8").digest("hex"),
    });
  }
  if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) {
    return json({
      files: [...drive.values()].map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime })),
    });
  }
  const media = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
  if (media) {
    stats.downloads++;
    return new Response(drive.get(decodeURIComponent(media[1]))!.content, { status: 200 });
  }
  throw new Error(`unexpected request ${url}`);
};
Object.defineProperty(navigator, "locks", {
  value: { request: async (_name: string, callback: () => unknown) => callback() },
  configurable: true,
});
localStorage.setItem(
  "mc_google_access_token_v1",
  JSON.stringify({
    access_token: "tok",
    expires_at: Date.now() + 50 * 60_000,
    scope: "https://www.googleapis.com/auth/drive.appdata",
  }),
);

let constructed = 0;
class AndroidPageNotification {
  static permission = "granted";
  static requestPermission = vi.fn(async () => "granted");
  constructor() {
    constructed++;
    throw new TypeError(
      "Failed to construct 'Notification': Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.",
    );
  }
}
let hidden = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => (hidden ? "hidden" : "visible"),
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const NOW = Date.now();
const remindAt = new Date(NOW - 60_000).toISOString();

describe("background reminders on a browser without page notifications (BG-6)", () => {
  let sync: typeof import("@/lib/cloudSync");
  let db: typeof import("@/lib/db").db;
  let notifications: typeof import("@/lib/notifications");

  beforeAll(async () => {
    vi.stubGlobal("Notification", AndroidPageNotification);
    sync = await import("@/lib/cloudSync");
    ({ db } = await import("@/lib/db"));
    notifications = await import("@/lib/notifications");
    await settle();
    await db.reminders.put({
      id: "renew",
      title: "Renew gearuptofit.com",
      remindAt,
      status: "pending",
      recurrence: "none",
      createdAt: new Date(NOW - 86_400_000).toISOString(),
    });
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(sync.getPendingCloudCount()).toBe(0);
  });
  afterAll(() => {
    notifications.stopNotificationLoop();
    vi.unstubAllGlobals();
  });

  it("repeated hidden checks write nothing, queue nothing and upload nothing", async () => {
    hidden = true;
    const readReminders = vi.spyOn(db.reminders, "toArray");
    stats.uploads = 0;
    for (let check = 0; check < 5; check++) {
      expect(await notifications.notifyDueReminders(NOW + check * 30_000)).toBe(0);
      await settle();
      // Nothing was claimed, so nothing waits to be synced.
      expect(sync.getPendingCloudCount()).toBe(0);
    }
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(stats.uploads).toBe(0);
    expect((await db.reminders.get("renew"))?.notifiedFor).toBeUndefined();
    // The page learned once that it cannot show OS notifications and stopped trying.
    expect(constructed).toBe(1);
    expect(readReminders.mock.calls.length).toBeLessThanOrEqual(1);
    expect(notifications.canNotifyInBackground()).toBe(false);
    readReminders.mockRestore();
  });

  it("the hidden timer does not keep polling once notifications proved unshowable", async () => {
    hidden = true;
    const readReminders = vi.spyOn(db.reminders, "toArray");
    const readTasks = vi.spyOn(db.tasks, "toArray");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      notifications.startNotificationLoop();
      await vi.advanceTimersByTimeAsync(5 * 30_000);
      expect(readReminders).not.toHaveBeenCalled();
      expect(readTasks).not.toHaveBeenCalled();
    } finally {
      notifications.stopNotificationLoop();
      vi.useRealTimers();
      readReminders.mockRestore();
      readTasks.mockRestore();
    }
  });

  it("the reminder still shows in the app once the page is visible again", async () => {
    hidden = false;
    toast.info.mockClear();
    expect(await notifications.notifyDueReminders(NOW + 300_000)).toBe(1);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect((await db.reminders.get("renew"))?.notifiedFor).toBe(new Date(remindAt).toISOString());
    await settle();
    stats.uploads = 0;
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    // The one real change (shown once) is synced once.
    expect(stats.uploads).toBe(1);
  });
});
