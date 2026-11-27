/** Deterministic merge of independent device snapshots. Never delete an absent row. */
export interface RemoteRecord {
  data: Record<string, unknown> | null;
  deleted: boolean;
  updatedAt: string;
  revision?: string;
}
export type RemoteRecords = Record<string, RemoteRecord>;
export interface RemoteBackup {
  version: 1 | 2;
  updatedAt: string;
  records: RemoteRecords;
  writerId?: string;
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export function revisionOf(record: RemoteRecord): string {
  return record.revision || `${record.updatedAt}:${record.deleted ? 'deleted' : stable(record.data)}`;
}
export function compareRemote(left: RemoteRecord, right: RemoteRecord): number {
  const time = Date.parse(left.updatedAt) - Date.parse(right.updatedAt);
  if (time) return time;
  if (left.deleted !== right.deleted) return left.deleted ? 1 : -1;
  const a = revisionOf(left), b = revisionOf(right);
  return a < b ? -1 : a > b ? 1 : 0;
}
export function mergeRemoteRecords(...snapshots: RemoteRecords[]): RemoteRecords {
  const result: RemoteRecords = Object.create(null);
  for (const snapshot of snapshots) for (const [key, record] of Object.entries(snapshot)) {
    if (!result[key] || compareRemote(record, result[key]) > 0) result[key] = record;
  }
  return result;
}
export function parseBackup(value: unknown): RemoteBackup {
  if (!value || typeof value !== 'object') throw new Error('Invalid cloud backup; no data was overwritten.');
  const b = value as Partial<RemoteBackup>;
  if (![1, 2].includes(b.version as number) || !b.records || typeof b.records !== 'object' || Array.isArray(b.records)) throw new Error('Unsupported cloud backup; no data was overwritten.');
  for (const [key, record] of Object.entries(b.records)) {
    if (!key.includes('::') || !record || typeof record.deleted !== 'boolean' || !Number.isFinite(Date.parse(record.updatedAt)) || (!record.deleted && (!record.data || typeof record.data !== 'object' || Array.isArray(record.data)))) throw new Error('Invalid cloud record; local data was preserved.');
  }
  return b as RemoteBackup;
}


/**
 * A record in the local dirty journal represents explicit user intent on this
 * device. Rebase that intent above the newest remote timestamp so wall-clock
 * skew or a stale remote writer can never silently erase a pending local edit.
 * The revision remains the local mutation's revision for read-back verification.
 */
export function rebaseLocalPending(
  local: RemoteRecord,
  remote?: RemoteRecord,
  nowMs = Date.now(),
): RemoteRecord {
  const localMs = Number.isFinite(Date.parse(local.updatedAt)) ? Date.parse(local.updatedAt) : 0;
  const remoteMs =
    remote && Number.isFinite(Date.parse(remote.updatedAt)) ? Date.parse(remote.updatedAt) : 0;
  const rebasedMs = Math.max(nowMs, localMs, remoteMs + (remote ? 1 : 0));
  return { ...local, updatedAt: new Date(rebasedMs).toISOString() };
}

/**
 * Initial backfill is inferred from a durable local row that does not exist
 * remotely. It is deliberately NOT written into the explicit mutation journal.
 * A new journal entry during the upload wins over the inferred seed and is
 * retried by the next sync cycle. Explicit changes must still match their
 * captured revision before they can be acknowledged.
 */
export function capturedChangeIsCurrent(
  captured: { changedAt: string; revision?: string },
  current: { changedAt: string; revision?: string } | undefined,
  inferredSeed: boolean,
): boolean {
  if (inferredSeed) return current === undefined;
  return current !== undefined &&
    (current.revision || current.changedAt) === (captured.revision || captured.changedAt);
}

export type PendingOutcome = 'local' | 'merged' | 'remote-delete' | 'remote';
/**
 * Settle a pending local change against the newest cloud copy.
 *
 * - When this device had already seen that cloud copy, its edit was made on top
 *   of it, so the local copy wins whole (unchanged behaviour).
 * - Otherwise the two edits were concurrent (for example a phone reopened with
 *   an old copy). Only the fields this device actually changed are applied on
 *   top of the cloud copy, so a stale device can never undo newer edits.
 * - Deletes are sticky: a concurrent edit never brings back a record deleted on
 *   another device, unless the local copy was created after that delete.
 * - An empty field list means nothing changed here beyond creating the row (a
 *   background create of an id that names what it describes, such as a finding):
 *   a cloud copy this device had not seen stays exactly as it is.
 */
export function resolvePendingChange(
  local: RemoteRecord,
  remote: RemoteRecord | undefined,
  options: { fields?: readonly string[]; seenRemote: boolean },
  nowMs = Date.now(),
): { record: RemoteRecord; outcome: PendingOutcome } {
  if (!remote || options.seenRemote || local.deleted) {
    return { record: rebaseLocalPending(local, remote, nowMs), outcome: 'local' };
  }
  const localData = local.data || {};
  if (remote.deleted) {
    const created = Date.parse(String(localData.createdAt ?? ''));
    if (Number.isFinite(created) && created > Date.parse(remote.updatedAt)) {
      return { record: rebaseLocalPending(local, remote, nowMs), outcome: 'local' };
    }
    return { record: remote, outcome: 'remote-delete' };
  }
  if (options.fields && options.fields.length === 0) return { record: remote, outcome: 'remote' };
  const remoteData = remote.data || {};
  let data: Record<string, unknown>;
  if (options.fields) {
    data = { ...remoteData };
    for (const field of options.fields) {
      if (field === 'id') continue;
      if (Object.prototype.hasOwnProperty.call(localData, field) && localData[field] !== undefined) data[field] = localData[field];
      else delete data[field];
    }
  } else {
    data = { ...localData };
    if (remoteData.deletedAt && !localData.deletedAt) data.deletedAt = remoteData.deletedAt;
  }
  data.id = localData.id ?? remoteData.id;
  if (typeof localData.updatedAt === 'string' && typeof remoteData.updatedAt === 'string') {
    data.updatedAt = localData.updatedAt > remoteData.updatedAt ? localData.updatedAt : remoteData.updatedAt;
  }
  return { record: rebaseLocalPending({ ...local, data }, remote, nowMs), outcome: 'merged' };
}
