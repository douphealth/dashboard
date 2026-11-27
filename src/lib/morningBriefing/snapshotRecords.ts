/**
 * The server's data copy for the morning email: which records it may hold, and how a device's
 * own records are merged into it. Pure and Worker-safe (no database, no browser APIs).
 *
 * Only the tables the email reads are kept. Settings rows (wrapped vault keyrings, recovery
 * codes), credentials, notes and the audit log never enter it, and fields that look like secrets
 * or private text (website and hosting logins, task descriptions) are dropped from every row.
 * Deleted rows stay as data-less markers so an older copy from another device cannot bring a
 * deleted task back.
 */
import { mergeRemoteRecords, type RemoteRecord, type RemoteRecords } from "@/lib/cloudSyncProtocol";
import { BRIEFING_TABLES, type BriefingHealthRow, type BriefingTable } from "./model";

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
    if (DROPPED_FIELDS.has(field) || PRIVATE_FIELD.test(field)) continue;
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

/**
 * Merge newer records into the data copy, newest per record (the same rule as cloud sync).
 * A record is never removed because it is absent, and a timestamp from the future (a device
 * clock running fast) is pulled back to now so it cannot win forever.
 */
export function mergeBriefingRecords(existing: RemoteRecords | null | undefined, incoming: RemoteRecords | null | undefined, nowMs = Date.now()): RemoteRecords {
  const clamp = (records: RemoteRecords) => {
    const out: RemoteRecords = {};
    for (const [key, record] of Object.entries(records)) {
      out[key] = Date.parse(record.updatedAt) > nowMs + FUTURE_SLACK_MS ? { ...record, updatedAt: new Date(nowMs).toISOString() } : record;
    }
    return out;
  };
  return mergeRemoteRecords(briefingSnapshotRecords(existing), clamp(briefingSnapshotRecords(incoming)));
}

/** Validate a device upload (route input). Throws on anything that is not a record map. */
export function parseDeviceUpload(value: unknown): RemoteRecords {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("records must be an object");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > DEVICE_UPLOAD_MAX_RECORDS) throw new Error("too many records");
  const out: RemoteRecords = {};
  for (const [key, raw] of entries) {
    if (!/^[A-Za-z]+::[^\s]{1,200}$/.test(key) || !raw || typeof raw !== "object") continue;
    const record = raw as Partial<RemoteRecord>;
    if (typeof record.deleted !== "boolean" || typeof record.updatedAt !== "string" || record.updatedAt.length > 40) continue;
    const kept = briefingRecord(key, { data: (record.data ?? null) as RemoteRecord["data"], deleted: record.deleted, updatedAt: record.updatedAt, revision: undefined });
    if (kept) out[key] = kept;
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

export interface DeviceJournalEntry { operation: "put" | "delete"; changedAt: string }

export interface DeviceUploadInput {
  rows: Partial<Record<BriefingTable, Record<string, unknown>[]>>;
  /** Pending (not yet synced) changes on this device, keyed `table::id`. */
  journal: Record<string, DeviceJournalEntry>;
  /** This device's last successful cloud pull; null if it was never connected. */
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
export function buildDeviceUpload(input: DeviceUploadInput): RemoteRecords {
  const { journal, now } = input;
  const fallback = input.lastPullAt && validTime(input.lastPullAt, now) ? validTime(input.lastPullAt, now)! : EPOCH;
  const out: RemoteRecords = {};
  for (const table of BRIEFING_TABLES) {
    for (const row of input.rows[table] || []) {
      const id = row && typeof row.id === "string" ? row.id : "";
      if (!id) continue;
      const key = `${table}::${id}`;
      const pending = journal[key];
      if (!pending && !input.changedKeys?.has(key) && !withinWindow(table, row, now)) continue;
      const updatedAt = (pending && validTime(pending.changedAt, now)) || validTime(row.updatedAt, now) || fallback;
      const kept = briefingRecord(key, { data: row, deleted: false, updatedAt });
      if (kept) out[key] = kept;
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
export function fitDeviceUpload(records: RemoteRecords, journal: Record<string, DeviceJournalEntry>, maxBytes = DEVICE_UPLOAD_MAX_BYTES - 100_000) {
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  let total = size(records);
  if (total <= maxBytes) return { records, trimmed: false };
  const out = { ...records };
  const age = (record: RemoteRecord) => {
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
