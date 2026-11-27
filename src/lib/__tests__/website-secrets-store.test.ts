// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { decrypt, encrypt, setVaultSessionKey } from "../encryption";
import { db, type Website } from "../db";
import { useDataStore } from "@/stores/dataStore";
import { encryptWebsiteSecretsInPlace, VaultLockedError } from "../recordSecrets";
import { forceCloudSync } from "../cloudSync";

const ENVELOPE = "mc-private-vault-envelope-v1";
const site = (extra: Partial<Website> = {}) => ({
  name: "Probe Site", url: "https://probe-site.example", wpAdminUrl: "", wpUsername: "admin", wpPassword: "",
  hostingProvider: "", hostingLoginUrl: "", hostingUsername: "", hostingPassword: "", category: "WordPress",
  status: "active" as const, notes: "", plugins: [], dateAdded: "2026-11-01", lastUpdated: "2026-11-01", ...extra,
});
const raw = async () => JSON.stringify(await db.websites.toArray());

beforeEach(async () => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  localStorage.clear();
  sessionStorage.clear();
  setVaultSessionKey(null);
  await Promise.all([db.websites.clear(), db.credentials.clear(), db.auditLog.clear()]);
});
afterEach(() => vi.unstubAllGlobals());

describe("website passwords are stored encrypted when the private vault is unlocked", () => {
  it("encrypts WordPress and hosting passwords on add, never storing them as typed", async () => {
    setVaultSessionKey("vault-key");
    const id = await useDataStore.getState().addItem("websites", site({ wpPassword: "WP-PLAINTEXT-PROBE", hostingPassword: "HOST-PLAINTEXT-PROBE" }));
    const stored = (await db.websites.get(id))!;
    expect(stored.wpPassword).toMatch(/^mcenc:v3:/);
    expect(stored.hostingPassword).toMatch(/^mcenc:v3:/);
    expect(await decrypt(stored.wpPassword)).toBe("WP-PLAINTEXT-PROBE");
    expect(await raw()).not.toMatch(/WP-PLAINTEXT-PROBE|HOST-PLAINTEXT-PROBE/);
    // The history log is synced too: it must not carry them either.
    expect(JSON.stringify(await db.auditLog.toArray())).not.toMatch(/PLAINTEXT-PROBE/);
  });

  it("keeps the stored ciphertext for an unchanged password and encrypts a changed one", async () => {
    setVaultSessionKey("vault-key");
    const id = await useDataStore.getState().addItem("websites", site({ wpPassword: "first" }));
    const before = (await db.websites.get(id))!.wpPassword;
    await useDataStore.getState().updateItem<Website>("websites", id, { wpPassword: "first", notes: "edited" });
    expect((await db.websites.get(id))!.wpPassword).toBe(before);
    await useDataStore.getState().updateItem<Website>("websites", id, { wpPassword: "second" });
    const after = (await db.websites.get(id))!.wpPassword;
    expect(after).toMatch(/^mcenc:v3:/);
    expect(await decrypt(after)).toBe("second");
  });

  it("re-importing a site with the same password adds nothing and re-encrypts nothing", async () => {
    setVaultSessionKey("vault-key");
    await useDataStore.getState().bulkAddItems("websites", [site({ wpPassword: "same" })]);
    const first = await db.websites.toArray();
    const result = await useDataStore.getState().bulkAddItems("websites", [site({ wpPassword: "same" })]);
    expect(result).toMatchObject({ created: 0, updated: 0 });
    expect(await db.websites.toArray()).toEqual(first);
  });

  it("stops a save that changes a password while the vault is locked, and saves nothing", async () => {
    localStorage.setItem(ENVELOPE, "{}");
    const attempt = useDataStore.getState().addItem("websites", site({ wpPassword: "LOCKED-PROBE" }));
    await expect(attempt).rejects.toBeInstanceOf(VaultLockedError);
    expect(await db.websites.count()).toBe(0);
    // Other fields still save while locked.
    const id = await useDataStore.getState().addItem("websites", site());
    await useDataStore.getState().updateItem<Website>("websites", id, { notes: "fine" });
    expect((await db.websites.get(id))!.notes).toBe("fine");
  });

  it("keeps values as typed on a device without a vault (and says so), never with a device-only key", async () => {
    const id = await useDataStore.getState().addItem("websites", site({ wpPassword: "NO-VAULT" }));
    expect((await db.websites.get(id))!.wpPassword).toBe("NO-VAULT");
    expect(localStorage.getItem("mc-encryption-key")).toBeNull();
  });
});

describe("encrypting existing website passwords in place", () => {
  it("does nothing without an unlocked vault", async () => {
    await db.websites.put({ id: "w1", ...site({ wpPassword: "OLD-PLAIN" }) } as Website);
    expect(await encryptWebsiteSecretsInPlace()).toMatchObject({ status: "no-vault", encrypted: 0 });
    localStorage.setItem(ENVELOPE, "{}");
    expect(await encryptWebsiteSecretsInPlace()).toMatchObject({ status: "locked", encrypted: 0 });
    expect((await db.websites.get("w1"))!.wpPassword).toBe("OLD-PLAIN");
  });

  it("encrypts plaintext values once, keeps ciphertext, and strips a vaulted secondary password from notes", async () => {
    setVaultSessionKey("vault-key");
    const sealed = await encrypt("ALREADY");
    await db.websites.bulkPut([
      { id: "w1", ...site({ name: "Siteone", url: "https://siteone.com", wpPassword: "OLD-WP", hostingPassword: "OLD-HOST", notes: "Secondary WP user: editorA / WP-PASS-A2 (ed@siteone.com)\nVirusdie protected" }) },
      { id: "w2", ...site({ name: "Sitetwo", url: "https://sitetwo.com", wpPassword: sealed, notes: "Secondary WP user: editorB / NOT-IN-VAULT" }) },
    ] as Website[]);
    await db.credentials.put({ id: "c1", label: "WordPress (secondary) — Siteone", service: "WordPress", url: "", username: "editorA", password: await encrypt("WP-PASS-A2"), apiKey: "", notes: "", category: "Infrastructure", createdAt: "" });
    const result = await encryptWebsiteSecretsInPlace();
    expect(result).toEqual({ status: "encrypted", encrypted: 2, notesCleaned: 1 });
    const one = (await db.websites.get("w1"))!;
    expect(await decrypt(one.wpPassword)).toBe("OLD-WP");
    expect(await decrypt(one.hostingPassword)).toBe("OLD-HOST");
    expect(one.notes).toBe("Secondary WP user: editorA (ed@siteone.com) · password in Credentials\nVirusdie protected");
    const two = (await db.websites.get("w2"))!;
    expect(two.wpPassword).toBe(sealed);
    expect(two.notes).toContain("NOT-IN-VAULT"); // no vault copy found: nothing is removed
    expect(await raw()).not.toMatch(/OLD-WP|OLD-HOST|WP-PASS-A2/);
    expect(await encryptWebsiteSecretsInPlace()).toEqual({ status: "encrypted", encrypted: 0, notesCleaned: 0 });
  });
});

describe("what sync uploads to Drive", () => {
  it("uploads only ciphertext and a redacted conflict history", async () => {
    setVaultSessionKey("vault-key");
    localStorage.setItem("mc_google_access_token_v1", JSON.stringify({ access_token: "token", expires_at: Date.now() + 30 * 60_000, scope: "https://www.googleapis.com/auth/drive.appdata" }));
    const files = new Map<string, { name: string; body: string; modifiedTime: string }>();
    const uploads: string[] = [];
    let next = 0;
    const id = await useDataStore.getState().addItem("websites", site({ wpPassword: "SYNC-WP-PROBE", hostingPassword: "SYNC-HOST-PROBE" }));
    // An older device already uploaded this site with its password as typed.
    files.set("remote-old", { name: "mission-control-sync-v2-old-device.json", modifiedTime: "2026-11-01T00:00:00Z",
      body: JSON.stringify({ version: 2, writerId: "old-device", updatedAt: "2026-11-01T00:00:00Z", records: {
        [`websites::${id}`]: { data: { id, ...site({ name: "Remote copy", wpPassword: "REMOTE-PLAINTEXT" }) }, deleted: false, updatedAt: "2026-11-01T00:00:00Z", revision: "old" },
      } }) });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
      if (url.startsWith("https://openidconnect.googleapis.com/")) return json({ email: "owner@example.com" });
      if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
        const body = String(init?.body ?? "");
        uploads.push(body);
        const content = body.split("\r\n\r\n")[2].split("\r\n--")[0];
        const existing = url.match(/files\/([^?]+)/)?.[1];
        const fileId = existing ? decodeURIComponent(existing) : `file-${++next}`;
        const name = existing ? files.get(fileId)!.name : JSON.parse(body.split("\r\n\r\n")[1].split("\r\n")[0]).name;
        files.set(fileId, { name, body: content, modifiedTime: new Date(Date.now() + next).toISOString() });
        return json({ id: fileId });
      }
      const media = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
      if (media) return new Response(files.get(decodeURIComponent(media[1]))!.body, { status: 200 });
      if (url.startsWith("https://www.googleapis.com/drive/v3/files?")) {
        return json({ files: [...files.entries()].map(([fileId, f]) => ({ id: fileId, name: f.name, modifiedTime: f.modifiedTime })) });
      }
      return new Response("not found", { status: 404 });
    }));
    const result = await forceCloudSync();
    expect(result.ok).toBe(true);
    expect(uploads.length).toBeGreaterThan(0);
    const uploaded = uploads.join("\n");
    expect(uploaded).not.toMatch(/SYNC-WP-PROBE|SYNC-HOST-PROBE/);
    expect(uploaded).not.toContain("REMOTE-PLAINTEXT");
    const conflict = (await db.auditLog.toArray()).find((entry) => entry.id.startsWith("sync-conflict-"));
    expect(conflict?.before).toMatchObject({ name: "Remote copy", wpPassword: "[redacted]" });
  });
});
