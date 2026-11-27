// @vitest-environment jsdom
// MERGE-1: background work (the signal sweep, the Worker merge) on a browser whose copy may be
// old must never replace what the owner decided on another device. Real cloud sync, Dexie, the
// sweep and the Worker merge; only Google Drive is faked.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

type DriveFile = { id: string; name: string; modifiedTime: string; content: string };
const drive = new Map<string, DriveFile>();
let tick = 0;
const nextTime = () => new Date(Date.UTC(2026, 10, 20) + ++tick * 1000).toISOString();
(globalThis as { fetch: unknown }).fetch = async (input: unknown, init: RequestInit = {}) => {
  const url = String(input);
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://openidconnect.googleapis.com")) return json({ email: "owner@example.com" });
  if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
    const parts = String(init.body)
      .split(/--mc_[^\r\n]+/)
      .filter((part) => part.includes("\r\n\r\n"));
    const meta = JSON.parse(parts[0].split("\r\n\r\n")[1].trim());
    const content = parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "");
    const match = url.match(/files\/([^?]+)\?/);
    const id = match ? decodeURIComponent(match[1]) : `file-${drive.size + 1}`;
    drive.set(id, { id, name: meta.name ?? drive.get(id)?.name, modifiedTime: nextTime(), content });
    return json({ id, modifiedTime: drive.get(id)!.modifiedTime });
  }
  if (url.startsWith("https://www.googleapis.com/drive/v3/files?"))
    return json({ files: [...drive.values()].map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime })) });
  const media = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
  if (media) return new Response(drive.get(decodeURIComponent(media[1]))!.content, { status: 200 });
  throw new Error(`unexpected request ${url}`);
};
Object.defineProperty(navigator, "locks", {
  value: {
    request: async (_name: string, options: unknown, callback?: (lock: unknown) => unknown) =>
      typeof options === "function" ? (options as (lock: unknown) => unknown)({}) : callback!({}),
  },
  configurable: true,
});
vi.mock("@/lib/growthData.functions", () => ({ getSearchPerformance: vi.fn(async () => { throw new Error("offline"); }) }));
vi.mock("@/lib/wpProbe.functions", () => ({ probeWordPressSites: vi.fn(async () => { throw new Error("offline"); }) }));
vi.mock("@/lib/cloudflareControl.functions", () => ({
  getCloudflareManifest: vi.fn(async () => { throw new Error("offline"); }),
  getCloudflareInventoryPart: vi.fn(),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const signIn = () =>
  localStorage.setItem(
    "mc_google_access_token_v1",
    JSON.stringify({ access_token: "tok", expires_at: Date.now() + 50 * 60_000, scope: "https://www.googleapis.com/auth/drive.appdata" }),
  );
const otherDevice = (name: string, records: Record<string, unknown>, at: string) =>
  drive.set(name, {
    id: name,
    name: `mission-control-sync-v2-${name}.json`,
    modifiedTime: nextTime(),
    content: JSON.stringify({ version: 2, writerId: name, updatedAt: at, records }),
  });

beforeEach(async () => {
  vi.resetModules();
  const sync = await import("@/lib/cloudSync");
  await sync.signOutOfCloud();
  localStorage.clear();
  drive.clear();
  const { db } = await import("@/lib/db");
  await Promise.all([
    db.decisions.clear(), db.seoIssues.clear(), db.streamItems.clear(), db.watchTerms.clear(),
    db.websites.clear(), db.syncJournal.clear(), db.syncMeta.clear(), db.auditLog.clear(),
  ]);
  vi.resetModules();
});

describe("a browser connected to an account before (MERGE-1)", () => {
  it("holds automatic passes until this page session has pulled the cloud copy", async () => {
    let sync = await import("@/lib/cloudSync");
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(sync.cloudReadiness()).toEqual({ remembered: true, pulledThisSession: true });
    // Reopened the next day: the Google hour has run out, the account is remembered.
    localStorage.removeItem("mc_google_access_token_v1");
    vi.resetModules();
    sync = await import("@/lib/cloudSync");
    const { cloudAllowsAutoSweep } = await import("@/lib/signalSweep");
    expect(sync.getCloudStatus()).toBe("signed-out");
    expect(sync.cloudReadiness()).toEqual({ remembered: true, pulledThisSession: false });
    expect(cloudAllowsAutoSweep(sync.getCloudStatus(), sync.getLastCloudSync(), sync.cloudReadiness())).toBe(false);
    // The tap-to-reconnect pull completes: automatic passes may run again.
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(cloudAllowsAutoSweep(sync.getCloudStatus(), sync.getLastCloudSync(), sync.cloudReadiness())).toBe(true);
  });
});
