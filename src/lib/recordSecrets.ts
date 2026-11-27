/**
 * Secret fields kept outside the credentials table: WordPress and hosting
 * passwords on website records. They are stored encrypted with the private
 * vault key (the same one the Credentials vault uses), so sync, device storage
 * and the Drive app-data file only ever hold ciphertext.
 *
 * Website passwords are encrypted only while a passphrase vault is unlocked:
 * that key is wrapped in the synced keyring and the recovery code, so every
 * device can open what one device wrote. A device without a vault keeps the
 * value as typed and says so, because a device-only key would leave other
 * devices with ciphertext nobody can open.
 */
import { db, type CredentialVault, type Website } from "./db";
import { identityKey } from "./dedup";
import { decryptOrNull, encrypt, vaultProtectionConfigured, vaultSessionActive } from "./encryption";

export const WEBSITE_SECRET_FIELDS = ["wpPassword", "hostingPassword"] as const;
export type WebsiteSecretField = (typeof WEBSITE_SECRET_FIELDS)[number];
export const SECRET_FIELDS: Record<string, readonly string[]> = {
  credentials: ["password", "apiKey"],
  websites: WEBSITE_SECRET_FIELDS,
};
const CIPHERTEXT = /^(mcenc:v[23]:|wcapi:)/;
export function isCiphertext(value: unknown): value is string {
  return typeof value === "string" && CIPHERTEXT.test(value);
}

/** encrypted: new values are sealed; locked: a vault exists but this tab is locked; no-vault: nothing to seal with. */
export type SecretProtection = "encrypted" | "locked" | "no-vault";
export function websiteSecretProtection(): SecretProtection {
  if (vaultSessionActive()) return "encrypted";
  return vaultProtectionConfigured() ? "locked" : "no-vault";
}

export class VaultLockedError extends Error {
  constructor(message = "Unlock your private vault to save website passwords. Nothing was saved.") {
    super(message);
    this.name = "VaultLockedError";
  }
}

/** Website passwords on this record that are still stored as typed. */
export function plaintextWebsiteSecrets(site: Partial<Website>): WebsiteSecretField[] {
  return WEBSITE_SECRET_FIELDS.filter((field) => {
    const value = site[field];
    return typeof value === "string" && value !== "" && !isCiphertext(value);
  });
}

async function sealValue(table: string, plaintext: string): Promise<string> {
  if (table === "credentials") return encrypt(plaintext);
  const protection = websiteSecretProtection();
  if (protection === "locked") throw new VaultLockedError();
  if (protection === "no-vault") return plaintext;
  const sealed = await encrypt(plaintext);
  // Never replace a password with ciphertext this device cannot read back.
  if ((await decryptOrNull(sealed)) !== plaintext) throw new Error("Password encryption could not be verified. Nothing was saved.");
  return sealed;
}

const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));

/**
 * Patch semantics (updateItem): a supplied secret replaces the stored one. A value that
 * equals what is stored keeps the stored ciphertext, so an unchanged password is never
 * re-encrypted (no churn, no unlock needed).
 */
export async function sealSecretPatch<T extends Record<string, unknown>>(
  table: string, patch: T, current?: Record<string, unknown> | null,
): Promise<T> {
  const fields = SECRET_FIELDS[table];
  if (!fields || !fields.some((field) => field in patch)) return patch;
  const out: Record<string, unknown> = { ...patch };
  for (const field of fields) {
    if (!(field in patch)) continue;
    const value = text(patch[field]);
    if (!value || isCiphertext(value)) continue;
    const stored = text(current?.[field]);
    if (stored && (await decryptOrNull(stored)) === value) { out[field] = stored; continue; }
    out[field] = await sealValue(table, value);
  }
  return out as T;
}

/**
 * Import semantics (bulkAddItems): rows merge into the stored record with the same
 * identity and never overwrite a non-empty field, so only values that would actually
 * be written are sealed. Credentials go through prepareCredentialImport instead.
 */
export async function sealSecretsForImport<T extends Record<string, unknown>>(
  table: string, rows: T[], stored: Record<string, unknown>[],
): Promise<T[]> {
  const fields = SECRET_FIELDS[table];
  if (!fields || table === "credentials") return rows;
  const byKey = new Map<string, Record<string, unknown>>();
  for (const row of stored) {
    const key = identityKey(table, row);
    if (key && !byKey.has(key)) byKey.set(key, row);
  }
  const out: T[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || !fields.some((field) => text(row[field]))) { out.push(row); continue; }
    const key = identityKey(table, row);
    const existing = key ? byKey.get(key) : undefined;
    const sealed: Record<string, unknown> = { ...row };
    for (const field of fields) {
      const value = text(row[field]);
      if (!value || isCiphertext(value)) continue;
      const current = text(existing?.[field]);
      // The stored value wins on merge anyway; keep it so nothing needs sealing.
      if (current) { sealed[field] = current; continue; }
      sealed[field] = await sealValue(table, value);
    }
    out.push(sealed as T);
  }
  return out;
}

const SECONDARY_LINE = "Secondary WP user: ";

/** Drop a secondary WordPress password from notes when the same login is in the vault. */
async function cleanSecondaryNotes(site: Website, credentials: CredentialVault[]): Promise<string | null> {
  if (!site.notes || !site.notes.includes(SECONDARY_LINE)) return null;
  const label = `WordPress (secondary) — ${site.name}`.trim().toLowerCase();
  const matches = credentials.filter((row) => text(row.label).trim().toLowerCase() === label && row.password);
  if (!matches.length) return null;
  let changed = false;
  const lines = site.notes.split("\n");
  for (const credential of matches) {
    const password = await decryptOrNull(credential.password);
    if (!password) continue;
    const prefix = `${SECONDARY_LINE}${text(credential.username)} / ${password}`;
    for (const [index, line] of lines.entries()) {
      if (!line.startsWith(prefix)) continue;
      const rest = line.slice(prefix.length);
      if (rest && !/^ \([^()]*\)$/.test(rest)) continue;
      lines[index] = `${SECONDARY_LINE}${text(credential.username)}${rest} · password in Credentials`;
      changed = true;
    }
  }
  return changed ? lines.join("\n") : null;
}

let running: Promise<WebsiteSecretMigration> | null = null;
export type WebsiteSecretMigration = { status: SecretProtection; encrypted: number; notesCleaned: number };

/**
 * Encrypt website passwords that are still stored as typed. Idempotent; runs only while the
 * passphrase vault is unlocked. Each value is round-tripped before it is written, a value
 * edited meanwhile is left alone, and only the changed fields are queued for sync so other
 * devices take just those fields.
 */
export function encryptWebsiteSecretsInPlace(): Promise<WebsiteSecretMigration> {
  running ??= migrate().finally(() => { running = null; });
  return running;
}

async function migrate(): Promise<WebsiteSecretMigration> {
  const status = websiteSecretProtection();
  if (status !== "encrypted") return { status, encrypted: 0, notesCleaned: 0 };
  const sites = await db.websites.toArray();
  const needsNotes = sites.some((site) => typeof site.notes === "string" && site.notes.includes(SECONDARY_LINE));
  const credentials = needsNotes ? await db.credentials.toArray() : [];
  const planned = new Map<string, { before: Partial<Website>; after: Partial<Website> }>();
  for (const site of sites) {
    const before: Partial<Website> = {}, after: Partial<Website> = {};
    for (const field of plaintextWebsiteSecrets(site)) {
      const plaintext = site[field];
      const sealed = await encrypt(plaintext);
      if ((await decryptOrNull(sealed)) !== plaintext) continue;
      before[field] = plaintext; after[field] = sealed;
    }
    const notes = await cleanSecondaryNotes(site, credentials);
    if (notes !== null) { before.notes = site.notes; after.notes = notes; }
    if (Object.keys(after).length) planned.set(site.id, { before, after });
  }
  if (!planned.size) return { status, encrypted: 0, notesCleaned: 0 };
  const written = new Map<string, string[]>();
  let encrypted = 0, notesCleaned = 0;
  await db.transaction("rw", db.websites, async () => {
    for (const [id, { before, after }] of planned) {
      const current = await db.websites.get(id);
      if (!current) continue;
      const patch: Partial<Website> = {};
      for (const [field, value] of Object.entries(after) as [keyof Website, string][]) {
        // Edited on this or another device since it was read: leave the newer value alone.
        if (current[field] !== before[field]) continue;
        (patch as Record<string, unknown>)[field] = value;
      }
      const fields = Object.keys(patch);
      if (!fields.length) continue;
      await db.websites.update(id, patch);
      written.set(id, fields);
      encrypted += fields.filter((field) => field !== "notes").length;
      if (fields.includes("notes")) notesCleaned++;
    }
  });
  if (written.size) {
    const { markCloudRecordDirty, queueCloudPush } = await import("./cloudSync");
    for (const [id, fields] of written) markCloudRecordDirty("websites", id, "put", fields);
    queueCloudPush();
  }
  return { status, encrypted, notesCleaned };
}
