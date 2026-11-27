// ─── Deduplication Engine ───────────────────────────────────────────────────────
// Content-based fingerprinting to prevent duplicate entries across all tables.
// Each entity type has specific "identity" fields that define what makes it unique.
// Two items are considered duplicates if their fingerprints match, regardless of
// differing IDs (which are randomly generated).

import { db, genId } from "@/lib/db";
import type {
  Website,
  Task,
  GitHubRepo,
  BuildProject,
  LinkItem,
  Note,
  Payment,
  Idea,
  CredentialVault,
  CustomModule,
  HabitTracker,
} from "@/lib/db";

// ─── Normalization ──────────────────────────────────────────────────────────────

function norm(s: string | undefined | null): string {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normUrl(url: string | undefined | null): string {
  let u = norm(url);
  u = u
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
  return u;
}

// ─── Fingerprint Functions ──────────────────────────────────────────────────────
// Each returns a string that uniquely identifies the "content" of an item.
// If two items have the same fingerprint, they are duplicates.

function fpWebsite(item: Partial<Website>): string {
  return `w|${normUrl(item.url)}|${norm(item.name)}`;
}

function hasMeaningfulFingerprint(tableName: string, item: any): boolean {
  switch (tableName) {
    case "websites":
      return Boolean(normUrl(item?.url) || norm(item?.name));
    case "links":
      return Boolean(normUrl(item?.url) || norm(item?.title));
    case "repos":
      return Boolean(normUrl(item?.url) || norm(item?.name));
    case "credentials":
      return Boolean(norm(item?.label) || norm(item?.service) || normUrl(item?.url));
    default:
      return true;
  }
}

function fpTask(item: Partial<Task>): string {
  // Include dueDate in fingerprint — two tasks with the same title on the same date are duplicates
  return `t|${norm(item.title)}|${norm(item.dueDate)}|${norm(item.category)}|${norm(item.linkedProject)}`;
}

function fpRepo(item: Partial<GitHubRepo>): string {
  return `r|${normUrl(item.url)}|${norm(item.name)}`;
}

function fpBuild(item: Partial<BuildProject>): string {
  return `bp|${norm(item.name)}|${normUrl(item.projectUrl)}`;
}

function fpLink(item: Partial<LinkItem>): string {
  return `l|${exactLinkKey(item)}`;
}

function fpNote(item: Partial<Note>): string {
  return JSON.stringify(["notes", (item as any).kind ?? "note", norm(item.title), item.content ?? ""]);
}

function fpPayment(item: Partial<Payment>): string {
  // A recurring subscription can produce the same amount to the same vendor
  // every month. Collapsing different dates/currencies loses actual expenses.
  // Verified provider references take precedence over descriptive matching.
  if (item.sourceRef?.trim()) {
    return JSON.stringify(["payment-source", norm(item.source), item.sourceRef.trim()]);
  }
  return JSON.stringify([
    "payment", norm(item.title), item.amount ?? 0, norm(item.currency),
    norm(item.type), norm(item.from), norm(item.to),
    norm(item.dueDate), norm(item.paidDate), norm(item.createdAt),
  ]);
}

function fpIdea(item: Partial<Idea>): string {
  return `i|${norm(item.title)}|${norm(item.category)}`;
}

function fpCredential(item: Partial<CredentialVault>): string {
  return credentialIdentity(item);
}

function fpCustomModule(item: Partial<CustomModule>): string {
  return `cm|${norm(item.name)}`;
}

function fpHabit(item: Partial<HabitTracker>): string {
  return `h|${norm(item.name)}|${norm(item.frequency)}`;
}

// ─── Table-to-fingerprint mapping ───────────────────────────────────────────────

type FingerprintFn = (item: any) => string;

const FINGERPRINT_MAP: Record<string, FingerprintFn> = {
  websites: fpWebsite,
  tasks: fpTask,
  repos: fpRepo,
  buildProjects: fpBuild,
  links: fpLink,
  notes: fpNote,
  payments: fpPayment,
  ideas: fpIdea,
  credentials: fpCredential,
  customModules: fpCustomModule,
  habits: fpHabit,
};

/**
 * Get the fingerprint function for a given table name.
 */
export function getFingerprint(table: string): FingerprintFn | null {
  return FINGERPRINT_MAP[table] ?? null;
}

/**
 * Build a Set of fingerprints from existing items in a Dexie table.
 */
export async function getExistingFingerprints(tableName: string): Promise<Set<string>> {
  const fp = FINGERPRINT_MAP[tableName];
  if (!fp) return new Set();

  const tableRef = getTableRef(tableName);
  if (!tableRef) return new Set();

  const items = await tableRef.toArray();
  return new Set(items.map((item: any) => fp(item)));
}

export interface BulkImportResult {
  created: number;
  updated: number;
  skipped: number;
  ids: string[];
}

/** Full URL identity: path case, query values, tracking IDs and fragments matter. */
export function exactLinkKey(item: Partial<LinkItem>): string {
  const raw = String(item.url ?? "").trim();
  let url = raw;
  try { url = new URL(raw).href; } catch { /* Validation is owned by intake. */ }
  return JSON.stringify([url, norm((item as any).website)]);
}

/** Different accounts or labels are not interchangeable vault entries. */
export function credentialIdentity(item: Partial<CredentialVault>): string {
  return JSON.stringify(["credentials", norm(item.label), norm(item.service),
    String(item.url ?? "").trim(), String(item.username ?? "").trim()]);
}

export function credentialSecretsConflict(a: any, b: any): boolean {
  return ["password", "apiKey"].some(key => a[key] && b[key] && a[key] !== b[key]);
}

/** Pure O(n + m) planner. No writes, mutations, or secret values in diagnostics. */
export function planDeduplicatedImport(
  tableName: string,
  stored: any[],
  incoming: any[],
  makeId: () => string = genId,
) {
  // Every row per identity: one credential label/account may hold several passwords.
  const byKey = new Map<string, any[]>();
  const creates = new Map<string, any>();
  const updates = new Map<string, any>();
  const ids: string[] = [];
  const remember = (key: string, row: any) => {
    const list = byKey.get(key) ?? [];
    const at = list.findIndex(candidate => candidate.id === row.id);
    if (at === -1) list.push(row); else list[at] = row;
    byKey.set(key, list);
  };
  for (const row of stored) {
    const key = identityKey(tableName, row);
    if (key) { const list = byKey.get(key) ?? []; list.push(row); byKey.set(key, list); }
  }
  for (const [index, raw] of incoming.entries()) {
    let item = raw;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Row ${index + 1} must be a record. Nothing was saved.`);
    }
    const healId = tableName === "credentials" ? item.__healsSecretOf : undefined;
    if (healId) {
      // Replace an unreadable stored secret in place: incoming secrets win, other fields merge.
      const { __healsSecretOf: _drop, ...clean } = item;
      const target = updates.get(healId) ?? creates.get(healId) ?? stored.find(row => row.id === healId);
      if (target) {
        const { merged } = mergeRecords(target, clean);
        for (const field of ["password", "apiKey"]) if (clean[field]) merged[field] = clean[field];
        if (creates.has(healId)) creates.set(healId, merged); else updates.set(healId, merged);
        const healedKey = identityKey(tableName, target);
        if (healedKey) remember(healedKey, merged);
        ids.push(healId);
        continue;
      }
      item = clean;
    }
    const key = hasMeaningfulFingerprint(tableName, item) ? identityKey(tableName, item) : null;
    const candidates = key ? byKey.get(key) ?? [] : [];
    // Same label/account with a different secret is kept as its own entry, so a
    // credential joins the first stored variant whose secrets agree with it.
    const existing = tableName === "credentials"
      ? candidates.find(candidate => !credentialSecretsConflict(candidate, item))
      : candidates[0];
    if (existing) {
      if (typeof existing.id !== "string" || !existing.id.trim()) {
        throw new Error("A stored record has an invalid ID. Nothing was saved; restore a verified backup.");
      }
      const { merged, changed } = mergeRecords(existing, item);
      ids.push(existing.id);
      if (changed) {
        remember(key!, merged);
        if (creates.has(existing.id)) creates.set(existing.id, merged);
        else updates.set(existing.id, merged);
      }
    } else {
      // Allocate the key BEFORE adding a new row to the same-batch identity map.
      const row = { ...item, id: makeId() };
      if (!row.id || typeof row.id !== "string") throw new Error("Could not allocate a record ID.");
      creates.set(row.id, row);
      ids.push(row.id);
      if (key) remember(key, row);
    }
  }
  return { creates: [...creates.values()], updates: [...updates.values()],
    result: { created: creates.size, updated: updates.size,
      skipped: incoming.length - creates.size - updates.size, ids } satisfies BulkImportResult };
}

/** Preview only. Enriched records stay in the preview until explicitly committed. */
export async function deduplicateItems<T>(tableName: string, items: T[]): Promise<T[]> {
  const tableRef = getTableRef(tableName);
  const plan = planDeduplicatedImport(tableName, tableRef ? await tableRef.toArray() : [], items);
  return [...plan.creates, ...plan.updates] as T[];
}

/**
 * Check if a single item already exists in the given table (by content fingerprint).
 */
export async function isDuplicate(tableName: string, item: any): Promise<boolean> {
  const fp = FINGERPRINT_MAP[tableName];
  if (!fp) return false;
  if (!hasMeaningfulFingerprint(tableName, item)) return false;

  const existing = await getExistingFingerprints(tableName);
  return existing.has(fp(item));
}

// ─── Table reference resolver (mirrors dataStore) ───────────────────────────────

function getTableRef(tableName: string) {
  const tables: Record<string, any> = {
    websites: db.websites,
    tasks: db.tasks,
    repos: db.repos,
    buildProjects: db.buildProjects,
    links: db.links,
    notes: db.notes,
    payments: db.payments,
    ideas: db.ideas,
    credentials: db.credentials,
    customModules: db.customModules,
    habits: db.habits,
  };
  return tables[tableName];
}

// ─── Identity keys (looser than fingerprints) ───────────────────────────────────
// Fingerprints require *every* identity field to match, so "acme.com" imported
// twice with different names stayed as two rows. Identity keys match on the one
// thing that really identifies the record, so near-duplicates get merged.

export function identityKey(tableName: string, item: any): string | null {
  switch (tableName) {
    case "repos": {
      const normalized = normUrl(item?.url);
      if (normalized) {
        const parts = normalized.split("/").filter(Boolean);
        // Repositories are identified by the full owner/repo path, never just
        // by github.com. The old host-only key collapsed every GitHub project
        // into one record and merged unrelated metadata together.
        if (parts.length >= 3 && parts[0] === "github.com") {
          return `repos|${parts[0]}|${parts[1]}|${parts[2]}`;
        }
        return `repos|${normalized}`;
      }
      return norm(item?.name) ? `repos|${norm(item.name)}` : null;
    }
    case "links":
      return item?.url ? `links|${exactLinkKey(item)}` : null;
    case "websites": {
      const host = normUrl(item?.url).split("/")[0];
      return host
        ? `${tableName}|${host}`
        : norm(item?.name || item?.title)
          ? `${tableName}|${norm(item?.name || item?.title)}`
          : null;
    }
    case "credentials":
      return credentialIdentity(item);
    case "buildProjects":
      return norm(item?.name) ? `buildProjects|${norm(item.name)}` : null;
    default: {
      const fp = FINGERPRINT_MAP[tableName];
      return fp ? fp(item) : null;
    }
  }
}

const SKIP_MERGE_FIELDS = new Set(["id", "createdAt"]);

function isEmptyValue(v: any): boolean {
  return (
    v === undefined ||
    v === null ||
    v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0)
  );
}

/**
 * Enrich `base` with anything `extra` knows and `base` doesn't.
 * Never destroys existing data: empty fields get filled, arrays get unioned,
 * longer text wins only when the base value is blank.
 */
export function mergeRecords<T extends Record<string, any>>(
  base: T,
  extra: T,
): { merged: T; changed: boolean } {
  const merged: any = { ...base };
  let changed = false;

  for (const [k, v] of Object.entries(extra)) {
    if (SKIP_MERGE_FIELDS.has(k) || isEmptyValue(v)) continue;
    const cur = merged[k];

    if (Array.isArray(cur) || Array.isArray(v)) {
      const a = Array.isArray(cur) ? cur : [];
      const b = Array.isArray(v) ? v : [];
      const seen = new Set<string>();
      const union = [...a, ...b].filter((x) => {
        const key = typeof x === "object" ? JSON.stringify(x) : String(x);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (union.length !== a.length) {
        merged[k] = union;
        changed = true;
      }
      continue;
    }

    if (isEmptyValue(cur)) {
      merged[k] = v;
      changed = true;
      continue;
    }

    // Prefer the richer note/description text.
    if (
      typeof cur === "string" &&
      typeof v === "string" &&
      (k === "notes" || k === "description") &&
      v.length > cur.length &&
      !cur.includes(v)
    ) {
      merged[k] = cur && !v.includes(cur) ? `${cur}\n${v}` : v;
      changed = true;
    }
  }

  return { merged, changed };
}

/**
 * Smart-dedup an entire table: near-duplicates are MERGED into the first
 * occurrence (so any extra info the duplicate carried is preserved) and then
 * removed. Returns the number of duplicate rows folded away.
 */
export async function deduplicateTable(tableName: string): Promise<number> {
  // Never silently remove vault records during startup, even with matching labels.
  if (tableName === "credentials") return 0;
  const tableRef = getTableRef(tableName);
  if (!tableRef) return 0;

  const items = await tableRef.toArray();
  const keepers = new Map<string, any>();
  const toDelete: string[] = [];
  const toUpdate = new Map<string, any>();

  for (const item of items) {
    const key = identityKey(tableName, item);
    if (!key) continue;
    const existing = keepers.get(key);
    if (!existing) {
      keepers.set(key, item);
      continue;
    }

    const { merged, changed } = mergeRecords(existing, item);
    if (changed) {
      keepers.set(key, merged);
      toUpdate.set(merged.id, merged);
    }
    toDelete.push(item.id);
  }

  await db.transaction("rw", tableRef, async () => {
    if (toUpdate.size > 0) await tableRef.bulkPut([...toUpdate.values()]);
    if (toDelete.length > 0) await tableRef.bulkDelete(toDelete);
  });
  if (toDelete.length > 0) {
    console.log(
      `🧹 Dedup: merged ${toDelete.length} duplicate(s) into existing "${tableName}" records`,
    );
  }

  return toDelete.length;
}

/**
 * Smart-dedup ALL tables. Returns total duplicates merged away.
 */
export async function deduplicateAll(): Promise<number> {
  const tables = Object.keys(FINGERPRINT_MAP);
  let total = 0;
  for (const table of tables) {
    total += await deduplicateTable(table);
  }
  if (total > 0) {
    console.log(`🧹 Total dedup: merged ${total} duplicate(s) across all tables`);
  }
  return total;
}

/**
 * Find the id of an existing record that is a content duplicate of `item`.
 * Used so callers never receive an empty id when an add is folded into an
 * existing record.
 */
export async function findDuplicateId(tableName: string, item: any): Promise<string | null> {
  const fp = FINGERPRINT_MAP[tableName];
  if (!fp) return null;
  if (!hasMeaningfulFingerprint(tableName, item)) return null;
  const tableRef = getTableRef(tableName);
  if (!tableRef) return null;
  const target = fp(item);
  const rows: any[] = await tableRef.toArray();
  const match = rows.find((r) => fp(r) === target);
  return match?.id ?? null;
}
