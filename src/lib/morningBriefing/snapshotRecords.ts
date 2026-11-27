/**
 * The server's data copy for the morning email: which records it may hold, and how a device's
 * own records are merged into it. Pure and Worker-safe (no database, no browser APIs).
 *
 * Only the tables the email reads are kept. Settings rows (wrapped vault keyrings, recovery
 * codes), credentials, notes and the audit log never enter it, and fields that look like secrets
 * or private text (website and hosting logins, task descriptions) are dropped from every row.
 * Deleted rows stay as data-less markers, and deletes win over concurrent edits as in cloud sync,
 * so neither an older copy nor a stale device can bring a deleted task back.
 */
import { compareRemote, mergeRemoteRecords, type RemoteRecord, type RemoteRecords } from "@/lib/cloudSyncProtocol";
import { BRIEFING_TABLES, type BriefingHealthRow, type BriefingTable } from "./model";
import { isSecretKey } from "@/lib/secrets";

const TABLES = new Set<string>(BRIEFING_TABLES);
/** Field names that look like secrets or logins; the email never reads them. */
const PRIVATE_FIELD = /pass(word|wd|phrase|code)|secret|token|api[-_]?key|credential|cookie|private[-_]?key|user[-_]?name|login/i;
/** Private or bulky text the email does not use. */
const DROPPED_FIELDS = new Set(["notes", "description", "subtasks", "attachments", "content", "body"]);
const EPOCH = "1970-01-01T00:00:00.000Z";
const FUTURE_SLACK_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Upload limits the route enforces; the browser trims below them first. */
export const DEVICE_UPLOAD_MAX_BYTES = 2_000_000;
export const DEVICE_UPLOAD_MAX_RECORDS = 20_000;
export const HEALTH_ROWS_MAX = 40;

export const tableOfKey = (key: string) => key.slice(0, Math.max(0, key.indexOf("::")));

function stripPrivate(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return depth > 4 ? [] : value.slice(0, 500).map((item) => stripPrivate(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  if (depth > 4) return {};
  const out: Record<string, unknown> = {};
  for (const [field, inner] of Object.entries(value as Record<string, unknown>)) {
    if (DROPPED_FIELDS.has(field) || PRIVATE_FIELD.test(field) || isSecretKey(field)) continue;
    out[field] = stripPrivate(inner, depth + 1);
  }
  return out;
}

/** One record as the data copy may hold it, or null when the email has no use for it. */
export function briefingRecord(key: string, record: RemoteRecord | null | undefined): RemoteRecord | null {
  if (!record || typeof record !== "object" || !TABLES.has(tableOfKey(key))) return null;
  if (key.length > 260 || !Number.isFinite(Date.parse(record.updatedAt))) return null;
  const revision = typeof record.revision === "string" ? record.revision.slice(0, 200) : undefined;
  if (record.deleted === true) return { data: null, deleted: true, updatedAt: record.updatedAt, ...(revision ? { revision } : {}) };
  if (!record.data || typeof record.data !== "object" || Array.isArray(record.data)) return null;
  return { data: stripPrivate(record.data) as Record<string, unknown>, deleted: false, updatedAt: record.updatedAt, ...(revision ? { revision } : {}) };
}

/** Keep only what the email reads (BG-9). */
export function briefingSnapshotRecords(records: RemoteRecords | null | undefined): RemoteRecords {
  const out: RemoteRecords = {};
  for (const [key, record] of Object.entries(records || {})) {
    const kept = briefingRecord(key, record);
    if (kept) out[key] = kept;
  }
  return out;
}

/** Where incoming records come from: the Drive backup cloud sync settled, or one device's own. */
export type BriefingRecordSource = "drive" | "device";
/**
 * A record in a device upload. A pending (not yet synced) put carries what it changed: the
 * journal's field names, or `true` when cloud sync only knows the whole record changed.
 */
export type DeviceRecord = RemoteRecord & { changed?: true | string[] };
/** Restores from Trash a device sent that Drive does not have yet: key → when it was made. */
export type PendingRestores = Record<string, string>;

const FIELD_NAME = /^[A-Za-z_$][\w$-]{0,79}$/;
const MAX_RESTORES = 500;

function changedFields(value: unknown): true | string[] | undefined {
  if (value === true) return true;
  if (!Array.isArray(value)) return undefined;
  return value.filter((field): field is string => typeof field === "string" && FIELD_NAME.test(field)).slice(0, 100);
}

const createdAfter = (record: RemoteRecord, deletedAt: string) => {
  const created = Date.parse(String(record.data?.createdAt ?? ""));
  return Number.isFinite(created) && created > Date.parse(deletedAt);
};
const trashedAt = (data: Record<string, unknown> | null | undefined) =>
  typeof data?.deletedAt === "string" && data.deletedAt ? data.deletedAt : null;
const justAfter = (iso: string) => new Date(Date.parse(iso) + 1).toISOString();

/** cloud sync's rule for a concurrent change: only the fields this device changed go on top. */
function applyFields(base: Record<string, unknown>, local: Record<string, unknown>, fields: readonly string[]) {
  const data: Record<string, unknown> = { ...base };
  for (const field of fields) {
    if (field === "id") continue;
    if (Object.prototype.hasOwnProperty.call(local, field) && local[field] !== undefined) data[field] = local[field];
    else delete data[field];
  }
  data.id = local.id ?? base.id;
  if (typeof local.updatedAt === "string" && typeof base.updatedAt === "string") data.updatedAt = local.updatedAt > base.updatedAt ? local.updatedAt : base.updatedAt;
  return data;
}

/** One incoming record against the copy's, settled as cloud sync settles it. */
function settle(current: RemoteRecord, record: RemoteRecord, from: BriefingRecordSource, changed: true | string[] | undefined, restoredAt: string | undefined): RemoteRecord {
  const newer = compareRemote(record, current) > 0;
  if (current.deleted && record.deleted) return newer ? record : current;
  if (current.deleted) {
    // A put against a delete. Drive settled it (a newer put there is a re-creation); a device's
    // put is a concurrent edit, which never brings a record back unless created after the delete.
    return newer && (from === "drive" || createdAfter(record, current.updatedAt)) ? record : current;
  }
  if (record.deleted) {
    // A device's pending delete wins over concurrent edits (placed just above them). Drive's
    // delete wins too, unless the copy's newer put (from a device) was created after it.
    if (from === "device") return newer ? record : { ...record, updatedAt: justAfter(current.updatedAt) };
    return newer || !createdAfter(current, record.updatedAt) ? record : current;
  }
  if (from === "drive") {
    if (newer) return record;
    // The copy holds a newer put a device sent. Drive's Trash still wins over that concurrent
    // edit, unless the device explicitly restored the record from Trash.
    const trash = trashedAt(record.data);
    return trash && !trashedAt(current.data) && !restoredAt ? { ...current, data: { ...current.data, deletedAt: trash } } : current;
  }
  // A device's put. Without a pending change it is that device's synced copy: newest wins.
  if (!changed) return newer ? record : current;
  const local = record.data || {};
  const base = current.data || {};
  let data: Record<string, unknown>;
  if (changed === true) {
    // The whole record (created or seeded here): only if newer, keeping a Trash marker set elsewhere.
    if (!newer) return current;
    data = { ...local };
  } else {
    data = applyFields(base, local, changed);
  }
  if (trashedAt(base) && !trashedAt(data) && !(Array.isArray(changed) && changed.includes("deletedAt"))) data.deletedAt = base.deletedAt;
  return { data, deleted: false, updatedAt: newer ? record.updatedAt : justAfter(current.updatedAt) };
}

/**
 * Merge records into the data copy the way cloud sync settles them (resolvePendingChange), so
 * the copy never shows what cloud sync will not:
 *  - newest record wins, and a record is never removed because it is absent;
 *  - deletes and Trash win over concurrent edits: a stale device's edit never brings back a
 *    record deleted or trashed elsewhere (a delete gives way only to a record created after
 *    it, Trash only to an explicit restore);
 *  - a device's pending change puts only the fields it changed on top of the copy, so newer
 *    changes made elsewhere stay; its pending delete wins over a newer edit;
 *  - Drive is what cloud sync settled, so its newer records win, and its delete or Trash wins
 *    over a newer device edit the copy holds.
 * `restores` (pending restores from Trash, by key) is updated in place. A timestamp from the
 * future (a device clock running fast) is pulled back to now so it cannot win forever.
 */
export function mergeBriefingRecords(
  existing: RemoteRecords | null | undefined,
  incoming: Record<string, DeviceRecord> | null | undefined,
  nowMs = Date.now(),
  from: BriefingRecordSource = "drive",
  restores: PendingRestores = {},
): RemoteRecords {
  const out = mergeRemoteRecords(briefingSnapshotRecords(existing));
  for (const [key, raw] of Object.entries(incoming || {})) {
    const kept = briefingRecord(key, raw);
    if (!kept) continue;
    const record = Date.parse(kept.updatedAt) > nowMs + FUTURE_SLACK_MS ? { ...kept, updatedAt: new Date(nowMs).toISOString() } : kept;
    const changed = from === "device" && !record.deleted ? changedFields(raw.changed) : undefined;
    // Drive caught up with a restore (the device synced it, or something newer happened).
    if (from === "drive" && restores[key] && Date.parse(record.updatedAt) >= Date.parse(restores[key])) delete restores[key];
    const current = out[key];
    if (!current) { out[key] = record; continue; }
    out[key] = settle(current, record, from, changed, restores[key]);
    if (from === "device" && Array.isArray(changed) && changed.includes("deletedAt") && trashedAt(current.data) && !out[key].deleted && !trashedAt(out[key].data))
      restores[key] = record.updatedAt;
  }
  for (const [key, at] of Object.entries(restores)) {
    if (!out[key] || out[key].deleted || trashedAt(out[key].data) || !Number.isFinite(Date.parse(at)) || nowMs - Date.parse(at) > 30 * DAY_MS) delete restores[key];
  }
  for (const key of Object.keys(restores).slice(MAX_RESTORES)) delete restores[key];
  return out;
}

/** Validate a device upload (route input). Throws on anything that is not a record map. */
export function parseDeviceUpload(value: unknown): Record<string, DeviceRecord> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("records must be an object");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > DEVICE_UPLOAD_MAX_RECORDS) throw new Error("too many records");
  const out: Record<string, DeviceRecord> = {};
  for (const [key, raw] of entries) {
    if (!/^[A-Za-z]+::[^\s]{1,200}$/.test(key) || !raw || typeof raw !== "object") continue;
    const record = raw as Partial<DeviceRecord>;
    if (typeof record.deleted !== "boolean" || typeof record.updatedAt !== "string" || record.updatedAt.length > 40) continue;
    const kept = briefingRecord(key, { data: (record.data ?? null) as RemoteRecord["data"], deleted: record.deleted, updatedAt: record.updatedAt, revision: undefined });
    const changed = kept && !kept.deleted ? changedFields(record.changed) : undefined;
    if (kept) out[key] = changed ? { ...kept, changed } : kept;
  }
  return out;
}

const HEALTH_STATUSES = new Set(["ok", "partial", "stale", "error", "not-configured", "syncing"]);
/** Collector health rows sent with a refresh: at most 40, short plain text, nothing else. */
export function sanitizeHealthRows(value: unknown): BriefingHealthRow[] {
  if (!Array.isArray(value)) return [];
  const out: BriefingHealthRow[] = [];
  for (const raw of value.slice(0, HEALTH_ROWS_MAX)) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim().slice(0, 60) : "";
    const status = typeof row.status === "string" ? row.status : "";
    if (!id || !HEALTH_STATUSES.has(status)) continue;
    const lastSuccessAt = typeof row.lastSuccessAt === "string" && Number.isFinite(Date.parse(row.lastSuccessAt)) ? row.lastSuccessAt.slice(0, 40) : undefined;
    out.push({
      id,
      label: typeof row.label === "string" ? row.label.trim().slice(0, 80) : id,
      status,
      ...(lastSuccessAt ? { lastSuccessAt } : {}),
      ...(typeof row.error === "string" && row.error.trim() ? { error: row.error.trim().slice(0, 200) } : {}),
    });
  }
  return out;
}

// ─── A device's own records ──────────────────────────────────────────────────

/** A pending change: `fields` as cloud sync recorded them (absent, or `inferred`: the whole record). */
export interface DeviceJournalEntry { operation: "put" | "delete"; changedAt: string; fields?: string[]; inferred?: boolean }

export interface DeviceUploadInput {
  rows: Partial<Record<BriefingTable, Record<string, unknown>[]>>;
  /** Pending (not yet synced) changes on this device, keyed `table::id`. */
  journal: Record<string, DeviceJournalEntry>;
  /**
   * This device's last successful cloud pull. The keeper sends nothing without one and the server
   * refuses such an upload; null (epoch times) only remains for this pure function's callers.
   */
  lastPullAt: string | null;
  /** Records changed on this device since its last refresh of the copy (sent whatever their age). */
  changedKeys?: ReadonlySet<string>;
  now: number;
}

const validTime = (value: unknown, nowMs: number) => {
  const t = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(t) && t <= nowMs + FUTURE_SLACK_MS ? new Date(t).toISOString() : null;
};

/** Stories and readings the email can still use; older ones already in the copy stay as they are. */
function withinWindow(table: BriefingTable, row: Record<string, unknown>, nowMs: number) {
  const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);
  if (table === "streamItems") {
    if (row.kind === "mention") return nowMs - time(row.discoveredAt) <= 30 * DAY_MS;
    const at = Math.max(time(row.publishedAt) || 0, time(row.discoveredAt) || 0);
    return nowMs - at <= 3 * DAY_MS;
  }
  if (table === "audienceReadings") return nowMs - time(row.capturedAt) <= 21 * DAY_MS;
  return true;
}

/**
 * This device's records for the data copy, each with an honest time so a stale device never
 * wins over newer copies: a pending change carries the time it was made; otherwise the row's
 * own updatedAt; otherwise the device's last cloud pull (the row was current then). Pending
 * deletes are sent as deletions.
 */
export function buildDeviceUpload(input: DeviceUploadInput): Record<string, DeviceRecord> {
  const { journal, now } = input;
  const fallback = input.lastPullAt && validTime(input.lastPullAt, now) ? validTime(input.lastPullAt, now)! : EPOCH;
  const out: Record<string, DeviceRecord> = {};
  for (const table of BRIEFING_TABLES) {
    for (const row of input.rows[table] || []) {
      const id = row && typeof row.id === "string" ? row.id : "";
      if (!id) continue;
      const key = `${table}::${id}`;
      const pending = journal[key];
      if (!pending && !input.changedKeys?.has(key) && !withinWindow(table, row, now)) continue;
      const updatedAt = (pending && validTime(pending.changedAt, now)) || validTime(row.updatedAt, now) || fallback;
      const kept = briefingRecord(key, { data: row, deleted: false, updatedAt });
      // A pending put says what it changed, so the server settles it as cloud sync will.
      const changed = pending?.operation === "put" ? (pending.inferred || !pending.fields ? true : pending.fields.slice(0, 100)) : undefined;
      if (kept) out[key] = changed ? { ...kept, changed } : kept;
    }
  }
  for (const [key, change] of Object.entries(journal)) {
    if (change.operation !== "delete" || out[key] || !TABLES.has(tableOfKey(key))) continue;
    const updatedAt = validTime(change.changedAt, now);
    if (updatedAt) out[key] = { data: null, deleted: true, updatedAt };
  }
  return out;
}

/**
 * Keep an upload under the route's size limit: drop the oldest stories and readings that have
 * no pending change first. Returns the records and whether anything was left out.
 */
export function fitDeviceUpload(records: Record<string, DeviceRecord>, journal: Record<string, DeviceJournalEntry>, maxBytes = DEVICE_UPLOAD_MAX_BYTES - 100_000) {
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  let total = size(records);
  if (total <= maxBytes) return { records, trimmed: false };
  const out = { ...records };
  const age = (record: DeviceRecord) => {
    const d = record.data || {};
    return Math.max(Date.parse(String(d.discoveredAt ?? d.capturedAt ?? "")) || 0, Date.parse(String(d.publishedAt ?? "")) || 0);
  };
  const droppable = Object.entries(out)
    .filter(([key, record]) => !journal[key] && !record.deleted && ["streamItems", "audienceReadings"].includes(tableOfKey(key)))
    .sort((a, b) => age(a[1]) - age(b[1]));
  for (const [key, record] of droppable) {
    if (total <= maxBytes) break;
    total -= size({ [key]: record }) - 2;
    delete out[key];
  }
  return { records: out, trimmed: true };
}
