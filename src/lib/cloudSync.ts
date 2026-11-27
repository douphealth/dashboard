import { secureUuid } from "@/lib/recordId";
/**
 * Local-first, account-bound sync. Each writer owns its remote snapshot so a
 * phone upload cannot overwrite a desktop upload. All legacy and v2 files are
 * merged before applying records; absence is never a deletion instruction.
 */
import { db } from '@/lib/db';
import { GDRIVE_APPDATA_SCOPE, GOOGLE_SCOPES, clearGoogleToken, fetchGoogleEmail,
  getGoogleClientId, googleTokenHasScopes, prepareGoogleSignIn, readGoogleToken, requestGoogleToken } from '@/lib/googleDirectAuth';
import { capturedChangeIsCurrent, mergeRemoteRecords, parseBackup, resolvePendingChange, revisionOf,
  type RemoteBackup, type RemoteRecords } from '@/lib/cloudSyncProtocol';
import { applyAndConfirm, createCommittedMutationBuffer } from '@/lib/syncTransactionSafety';
import { readDurableJournal, persistJournalChanges, acknowledgeJournalChanges, newerJournalChange } from '@/lib/syncJournal';
import { addTombstone } from '@/lib/googleSyncState';
import { redactSecrets } from '@/lib/secrets';
import { readCloudLocalEpoch } from '@/lib/cloudLocalEpoch';
import type { Table } from 'dexie';

export type CloudStatus = 'signed-out' | 'connecting' | 'syncing' | 'synced' | 'offline' | 'error';
export type RecordSyncState = 'saved' | 'pending' | 'failed' | 'local-only';
type DirtyOperation = 'put' | 'delete';
type DirtyRecord = { operation: DirtyOperation; changedAt: string; revision?: string; fields?: string[]; inferred?: boolean; createOnly?: boolean };
type DirtyRecordMap = Record<string, DirtyRecord>;
type SyncResult = { ok: boolean; restored: number; remoteRows: number; repairedQueueEntries?: number; error?: string };
type DriveFile = { id: string; name: string; modifiedTime: string };
const LEGACY_NAME = 'mission-control-sync-v1.json';
const PREFIX = 'mission-control-sync-v2-';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const LAST_SYNC_KEY = 'mc-cloud-last-sync';
const USER_EMAIL_KEY = 'mc-cloud-user-email';
const OWNER_KEY = 'mc-cloud-local-owner-v2';
const DIRTY_KEY = 'mc-cloud-dirty-records-v3';
const LEGACY_RECEIPTS_KEY = 'mc-cloud-confirmed-v2';
const DEVICE_KEY = 'mc-cloud-device-v2';
const REQUIRED_FIELDS: Record<string, string[]> = {
  tasks: ['title'], websites: ['name'], notes: ['title'], links: ['title'], repos: ['name'],
  buildProjects: ['name'], ideas: ['title'], credentials: ['label'], customModules: ['name'],
  habits: ['name'], feedSources: ['name'], streamItems: ['title'], watchTerms: ['term'],
  audienceAccounts: ['platform'], reminders: ['title'], decisions: ['title'], validations: ['title'],
};
const COLLECTIONS: Record<string, any> = {
  websites: db.websites, seoProfiles: db.seoProfiles, seoSnapshots: db.seoSnapshots,
  seoQueryObservations: db.seoQueryObservations, seoIssues: db.seoIssues, seoActions: db.seoActions,
  seoChanges: db.seoChanges, seoVisibilityChecks: db.seoVisibilityChecks, tasks: db.tasks,
  repos: db.repos, buildProjects: db.buildProjects, links: db.links, notes: db.notes,
  payments: db.payments, ideas: db.ideas, credentials: db.credentials, customModules: db.customModules,
  habits: db.habits, feedSources: db.feedSources, streamItems: db.streamItems,
  watchTerms: db.watchTerms, audienceAccounts: db.audienceAccounts, audienceReadings: db.audienceReadings,
  reminders: db.reminders, decisions: db.decisions, auditLog: db.auditLog, settings: db.settings,
  validations: db.validations,
};
const listeners = new Set<(status: CloudStatus, error: string | null) => void>();
const dirtyListeners = new Set<() => void>();
let status: CloudStatus = 'signed-out';
let lastError: string | null = null;
let userEmail: string | null = null;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAfter = 0;
let activeSync: Promise<SyncResult> | null = null;
let started = false;
let epoch = 0;
let retryAttempt = 0;
let journalError = false;
let journalReadError = false;
let verifiedToken = '';
let tabWriter = '';
let logicalTime = 0;
let localSeedChecked = false;
let mutationJournalInstalled = false;
let firstQueuedAt = 0;
let lastSyncInMemory: string | null = null;
// Set when a sync proved, from the persisted applied state, that every local record
// without a pending change already matches the cloud (receipts start empty on reopen).
let verifiedClean = false;
// An explicit sign-in always does one full check (download, backfill, apply).
let fullCycleRequired = false;
const MAX_PUSH_LATENCY_MS = 4_000;
const JOURNAL_EXCLUDED = new Set(['auditLog', 'syncHealth']);
const remoteCache = new Map<string, { modifiedTime: string; backup: RemoteBackup }>();
/**
 * What this device last fully verified, per account, in the device-local syncMeta table
 * (never synced or exported): the Drive file versions it applied, whether its existing
 * records were backfilled, and the local epoch (bumped when records are replaced
 * wholesale). When the file list, the pending queue and the epoch are all unchanged, a
 * sync has nothing to download, backfill or apply. Absence of the row only costs a full
 * check; it never changes what is merged.
 */
type CloudAppliedRow = {
  id: string; completedAt: string; fileMap: Record<string, string>;
  seedChecked: boolean; localEpoch: string; remoteRows: number;
};
const appliedTable = () => db.syncMeta as unknown as Table<CloudAppliedRow, string>;
const appliedId = (email: string) => `cloud-applied:${email}`;
async function readApplied(email: string): Promise<CloudAppliedRow | null> {
  try {
    const row = await appliedTable().get(appliedId(email));
    return row && row.fileMap && typeof row.fileMap === 'object' && typeof row.localEpoch === 'string' ? row : null;
  } catch { return null; }
}
function sameFileMap(a: Record<string, string>, b: Record<string, string>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => b[k] === a[k]);
}
async function sha256Hex(text: string): Promise<string | null> {
  try {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}
// Disposable optimization only. Never put record receipts into localStorage.
const receiptCache = new Map<string, string>();
// Cloud revision each record had when this device last applied it. Unlike receipts it
// survives local edits, so a sync can tell "edited on top of the latest" from "concurrent".
const seenRevisions = new Map<string, string>();
// Google links of rows deleted here, carried in the cloud tombstone so other devices
// can remove the Google copy too instead of re-importing it.
const deleteHints = new Map<string, Record<string, unknown>>();
let dirtyCache: DirtyRecordMap = {};
let journalWrites: Promise<void> = Promise.resolve();
async function flushJournal() {
  await journalWrites;
  dirtyCache = await readDurableJournal();
  journalReadError = false;
}
function persistChanges(changes: DirtyRecordMap) {
  journalWrites = journalWrites.catch(() => undefined).then(() => persistJournalChanges(changes)).then(() => {
    for (const [k,v] of Object.entries(changes)) {
      // Durable now: keep it visible to readers (pending count, field unions)
      // until the next full journal read replaces the cache.
      dirtyCache[k] = dirtyCache[k] ? newerJournalChange(dirtyCache[k], v) : v;
      if (sameChange(unsavedMutations[k],v)) delete unsavedMutations[k];
    }
    journalError = false;
    dirtyListeners.forEach(cb => cb());
  }).catch(error => {
    journalError = true;
    setStatus('error','IndexedDB sync journal could not be saved. Local records are preserved; export a backup.');
    throw error;
  });
  void journalWrites.catch(() => undefined);
}
const unsavedMutations: DirtyRecordMap = {};
function key(collection: string, id: string) { return `${collection}::${id}`; }
function readDirty(): DirtyRecordMap {
  return { ...dirtyCache, ...unsavedMutations };
}
function setStatus(next: CloudStatus, error: string | null = null) {
  status = next; lastError = error;
  listeners.forEach(callback => callback(next, error));
  dirtyListeners.forEach(callback => callback());
}
function writeDirty(records: DirtyRecordMap): boolean {
  // Upserts only; removal requires revision-checked durable acknowledgement.
  const additions: DirtyRecordMap = {};
  for (const [k, v] of Object.entries(records)) {
    if (!sameChange(dirtyCache[k], v)) additions[k] = v;
  }
  if (Object.keys(additions).length) persistChanges(additions);
  return !journalError;
}
function newChange(operation: DirtyOperation): DirtyRecord {
  logicalTime = Math.max(Date.now(), logicalTime + 1);
  return { operation, changedAt: new Date(logicalTime).toISOString(), revision: secureUuid() };
}
/**
 * A new pending change, carrying the union of field names changed since the last
 * successful sync. `fields: undefined` means the whole record. `inferred` marks a
 * change queued without field details; the database hook supplies them later.
 * `createOnly` marks a background create that only fills a row the cloud lacks
 * (`fields: []`); the database hook's whole-record entry for that create never widens it.
 * `background` marks an automatic write (the signal sweep, the Worker merge): on a row the
 * cloud has never received (still fill-only) it adds no fields, so it never decides over a
 * copy another device saved. Owner actions on that row still add theirs.
 */
function nextChange(recordKey: string, operation: DirtyOperation, fields?: readonly string[], inferred = false, createOnly = false, background = false): DirtyRecord {
  const change = newChange(operation);
  if (operation === 'delete') return change;
  const previous = readDirty()[recordKey];
  const fillOnly = previous?.operation === 'put' && previous.createOnly;
  if (createOnly || (fillOnly && (background || (!inferred && !fields)))) {
    change.createOnly = true;
    change.fields = previous?.operation === 'put' && previous.fields ? [...previous.fields] : [];
    return change;
  }
  if (fillOnly) change.createOnly = true;
  if (inferred) {
    if (previous?.operation === 'put') { if (previous.fields) change.fields = previous.fields; if (previous.inferred) change.inferred = true; }
    else if (!previous) change.inferred = true;
    return change;
  }
  if (!fields) return change;
  if (!previous || previous.inferred) change.fields = [...new Set(fields)];
  else if (previous.operation === 'put' && previous.fields) change.fields = [...new Set([...previous.fields, ...fields])];
  return change;
}
function sameChange(a?: DirtyRecord, b?: DirtyRecord) {
  return !!a && !!b && (a.revision || a.changedAt) === (b.revision || b.changedAt);
}
/** Record keys whose next journaled put is a background create (see expectCloudRecordsCreated). */
const expectedCreates = new Set<string>();
const mutationBuffer = createCommittedMutationBuffer((changes, fields, background) => {
  // Journal only what this transaction changed. Every earlier pending change is
  // already queued by its own persistChanges call; re-sending them made a burst
  // of n single-record writes cost about n²/2 journal writes.
  const next: DirtyRecordMap = {};
  for (const [recordKey, operation] of changes) {
    const created = operation === 'put' && expectedCreates.delete(recordKey);
    const change = nextChange(recordKey, operation, fields.get(recordKey), false, created, background);
    next[recordKey] = change;
    unsavedMutations[recordKey] = change;
    receiptCache.delete(recordKey);
  }
  writeDirty(next);
  queueCloudPush(650);
});
function installMutationJournal() {
  if (mutationJournalInstalled || typeof window === 'undefined') return;
  mutationJournalInstalled = true;
  for (const [collection, table] of Object.entries(COLLECTIONS)) {
    if (JOURNAL_EXCLUDED.has(collection)) continue;
    table.hook('creating', function (this: any, primKey: unknown, obj: any, transaction: any) {
      this.onsuccess = (createdKey: unknown) => {
        const id = String(primKey ?? obj?.id ?? createdKey ?? '');
        if (id) mutationBuffer.stage(transaction, key(collection, id), 'put');
      };
    });
    table.hook('updating', function (this: any, mods: unknown, primKey: unknown, _obj: unknown, transaction: any) {
      const id = String(primKey ?? '');
      const fields = mods && typeof mods === 'object' ? Object.keys(mods as object).map(f => f.split('.')[0]) : undefined;
      this.onsuccess = () => { if (id) mutationBuffer.stage(transaction, key(collection, id), 'put', fields); };
    });
    table.hook('deleting', function (this: any, primKey: unknown, obj: any, transaction: any) {
      const id = String(primKey ?? '');
      if (id && collection === 'tasks' && (obj?.gtaskId || obj?.gcalEventId)) {
        deleteHints.set(key(collection, id), { id, gtaskId: obj.gtaskId, gtaskListId: obj.gtaskListId, gcalEventId: obj.gcalEventId });
      }
      this.onsuccess = () => { if (id) mutationBuffer.stage(transaction, key(collection, id), 'delete'); };
    });
  }
}
export async function repairStaleCloudJournal(): Promise<number> {
  await flushJournal();
  const captured = { ...readDirty() };
  if (journalReadError) throw new Error('The sync queue is unreadable. No pending entries were discarded.');
  const stale: string[] = [];
  for (const [recordKey, change] of Object.entries(captured)) {
    if (change.operation !== 'put') continue;
    const [collection, id] = recordKey.split('::');
    const table = COLLECTIONS[collection];
    if (!table || !id) continue;
    if (!await table.get(id)) stale.push(recordKey);
  }
  // Re-read after all awaits: a user may have created/edited a row in the meantime.
  const next = { ...readDirty() };
  let repaired = 0;
  for (const recordKey of stale) {
    if (sameChange(next[recordKey], captured[recordKey])) { delete next[recordKey]; repaired++; }
  }
  if (repaired) {
    await acknowledgeJournalChanges(Object.fromEntries(stale.filter(k => !next[k]).map(k => [k, captured[k]])));
    await flushJournal();
  }
  return repaired;
}
function validRecord(collection: string, data: unknown, id: string): data is Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const row = data as Record<string, unknown>;
  return row.id === id && (REQUIRED_FIELDS[collection] || []).every(field => typeof row[field] === 'string');
}
function hasSession() {
  const token = readGoogleToken();
  return !!token && googleTokenHasScopes(token, [GDRIVE_APPDATA_SCOPE]);
}
function writerId() {
  let device = localStorage.getItem(DEVICE_KEY);
  if (!device) { device = secureUuid(); localStorage.setItem(DEVICE_KEY, device); }
  if (navigator.locks) return device;
  if (!tabWriter) tabWriter = secureUuid();
  return `${device}-${tabWriter}`;
}
async function bindIdentity(accessToken: string, currentEpoch: number) {
  if (verifiedToken === accessToken && userEmail) return;
  const email = (await fetchGoogleEmail(accessToken))?.trim().toLowerCase();
  if (epoch !== currentEpoch || readGoogleToken()?.access_token !== accessToken) throw new Error('Account changed during sync; no data was transferred.');
  if (!email) throw new Error('Could not verify the connected Google account. Reconnect before syncing.');
  const clientId = getGoogleClientId();
  // Owner identity must fail closed, not silently become null on a parsing error.
  const rawOwner = localStorage.getItem(OWNER_KEY);
  const owner = rawOwner ? JSON.parse(rawOwner) as { email: string; clientId: string } : null;
  if (rawOwner && (!owner || typeof owner.email !== 'string' || typeof owner.clientId !== 'string')) throw new Error('Stored account identity is invalid. Sync was blocked to protect local data.');
  const legacyEmail = localStorage.getItem(USER_EMAIL_KEY)?.toLowerCase();
  if ((owner && (owner.email !== email || owner.clientId !== clientId)) || (!owner && legacyEmail && legacyEmail !== email)) {
    throw new Error(`This browser contains data for ${owner?.email || legacyEmail}. Reconnect that account with the original Google app. Account mixing was blocked; local data is preserved.`);
  }
  localStorage.setItem(OWNER_KEY, JSON.stringify({ email, clientId }));
  localStorage.setItem(USER_EMAIL_KEY, email);
  userEmail = email; verifiedToken = accessToken;
}
async function driveJson<T>(url: string, accessToken: string, currentEpoch: number, init: RequestInit = {}): Promise<T> {
  if (epoch !== currentEpoch || readGoogleToken()?.access_token !== accessToken) throw new Error('Google session changed. Reconnect to sync.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, { ...init, cache: 'no-store', signal: controller.signal,
      headers: { ...init.headers, Authorization: `Bearer ${accessToken}` } });
    if (response.status === 401) throw new Error('Google session expired. Reconnect on this device; local changes are retained.');
    if (!response.ok) throw new Error(`Google Drive sync failed (${response.status}). Local changes remain queued.`);
    const data = await response.json() as T;
    if (epoch !== currentEpoch || readGoogleToken()?.access_token !== accessToken) throw new Error('Account changed while syncing. Local data was preserved.');
    return data;
  } finally { clearTimeout(timer); }
}
async function listRemote(accessToken: string, currentEpoch: number): Promise<DriveFile[]> {
  const files: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ spaces: 'appDataFolder',
      q: `trashed=false and (name='${LEGACY_NAME}' or name contains '${PREFIX}')`,
      fields: 'nextPageToken,files(id,name,modifiedTime)', pageSize: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const page = await driveJson<{ files?: DriveFile[]; nextPageToken?: string }>(`${DRIVE_FILES}?${params}`, accessToken, currentEpoch);
    files.push(...(page.files || [])); pageToken = page.nextPageToken;
  } while (pageToken);
  const listed = new Set(files.map(file => file.id));
  for (const id of remoteCache.keys()) if (!listed.has(id)) remoteCache.delete(id);
  return files;
}
async function readRemote(files: DriveFile[], accessToken: string, currentEpoch: number) {
  const snapshots: RemoteRecords[] = [];
  for (let offset = 0; offset < files.length; offset += 4) {
    const group = await Promise.all(files.slice(offset, offset + 4).map(async file => {
      const cached = remoteCache.get(file.id);
      if (cached?.modifiedTime === file.modifiedTime) return cached.backup.records;
      const raw = await driveJson<unknown>(`${DRIVE_FILES}/${encodeURIComponent(file.id)}?alt=media`, accessToken, currentEpoch);
      const backup = parseBackup(raw);
      remoteCache.set(file.id, { modifiedTime: file.modifiedTime, backup });
      return backup.records;
    }));
    snapshots.push(...group);
  }
  return { files, records: mergeRemoteRecords(...snapshots) };
}
type WrittenFile = { id: string; modifiedTime?: string; media: string; checksumMatched: boolean };
async function writeRemote(fileId: string | undefined, backup: RemoteBackup, accessToken: string, currentEpoch: number): Promise<WrittenFile> {
  const name = `${PREFIX}${backup.writerId}.json`;
  const metadata = fileId ? { name } : { name, parents: ["appDataFolder"] };
  const boundary = `mc_${secureUuid()}`;
  const media = JSON.stringify(backup);
  // Drive reports the SHA-256 of the stored content; a match proves the upload byte for
  // byte, so the full read-back download is only needed when it is missing or differs.
  const expected = await sha256Hex(media);
  const body = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${media}\r\n`, `--${boundary}--`,
  ].join('');
  const fields = 'fields=id,modifiedTime,sha256Checksum';
  const target = fileId ? `${DRIVE_UPLOAD}/${encodeURIComponent(fileId)}?uploadType=multipart&${fields}` : `${DRIVE_UPLOAD}?uploadType=multipart&${fields}`;
  const saved = await driveJson<{ id: string; modifiedTime?: unknown; sha256Checksum?: unknown }>(target, accessToken, currentEpoch, {
    method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  if (!saved.id) throw new Error('Google Drive backup failed: Drive did not acknowledge the write. Changes remain queued.');
  remoteCache.delete(saved.id);
  return {
    id: saved.id,
    modifiedTime: typeof saved.modifiedTime === 'string' ? saved.modifiedTime : undefined,
    media,
    checksumMatched: !!expected && typeof saved.sha256Checksum === 'string' && saved.sha256Checksum.toLowerCase() === expected,
  };
}
/**
 * Build initial cloud backfill in memory from durable IndexedDB records. If a
 * transfer fails it is reconstructed on retry. Never copy thousands of existing
 * records into the small localStorage mutation journal just to seed a new device.
 * Explicit local edits still use the durable mutation journal.
 */
async function seedMissingRecords(remote: RemoteRecords): Promise<DirtyRecordMap> {
  const dirty = readDirty();
  if (journalReadError || journalError) throw new Error('Pending local changes could not be read. Cloud backfill paused.');
  const missing: DirtyRecordMap = {};
  for (const [collection, table] of Object.entries(COLLECTIONS)) {
    if (JOURNAL_EXCLUDED.has(collection)) continue;
    const rows = await table.toArray();
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !row.id) continue;
      const recordKey = key(collection, row.id);
      if (!dirty[recordKey] && !remote[recordKey]) missing[recordKey] = newChange('put');
    }
  }
  return missing;
}
function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null; retryAfter = 0;
}
async function syncCycle(): Promise<SyncResult> {
  const token = readGoogleToken();
  if (!token || !googleTokenHasScopes(token, [GDRIVE_APPDATA_SCOPE])) {
    setStatus('signed-out', 'Connect the same Google account on both devices to synchronize tasks.');
    return { ok: false, restored: 0, remoteRows: 0, error: lastError || undefined };
  }
  if (!navigator.onLine) { setStatus('offline', 'Offline: local changes await synchronization.'); return { ok: false, restored: 0, remoteRows: 0, error: lastError || undefined }; }
  const currentEpoch = epoch;
  setStatus('syncing');
  try {
    await flushJournal();
    if (journalReadError) throw new Error('The sync queue is unreadable. Local and cloud records were left unchanged.');
    if (journalError || Object.keys(unsavedMutations).length) throw new Error('Pending changes are not durably queued. Keep this tab open and export a backup.');
    await bindIdentity(token.access_token, currentEpoch);
    await repairStaleCloudJournal();
    const files = await listRemote(token.access_token, currentEpoch);
    const fileMap: Record<string, string> = Object.fromEntries(files.map(file => [file.id, file.modifiedTime]));
    const localEpoch = readCloudLocalEpoch();
    const applied = !fullCycleRequired && userEmail ? await readApplied(userEmail) : null;
    const trusted = !!applied && localEpoch !== null && applied.localEpoch === localEpoch;
    await flushJournal();
    if (trusted && applied!.seedChecked && sameFileMap(applied!.fileMap, fileMap) && !Object.keys(readDirty()).length
      && !journalError && !journalReadError && Object.keys(unsavedMutations).length === 0) {
      // Nothing changed in the cloud or here since the last verified sync: no download,
      // no backfill scan and no apply transaction. A sign-out or account switch during the
      // checks above must not be reported as a completed sync.
      if (epoch !== currentEpoch || readGoogleToken()?.access_token !== token.access_token) throw new Error('Account changed during sync; nothing was changed.');
      verifiedClean = true;
      lastSyncInMemory = new Date().toISOString();
      try { localStorage.setItem(LAST_SYNC_KEY, lastSyncInMemory); } catch { /* display only */ }
      clearRetry(); retryAttempt = 0; localSeedChecked = true;
      setStatus('synced');
      return { ok: true, restored: 0, remoteRows: applied!.remoteRows };
    }
    const remote = await readRemote(files, token.access_token, currentEpoch);
    // A persisted backfill holds only while every cloud file it saw is still there; when a
    // file disappeared, local records are backfilled again (absence never means deletion).
    const vanished = !!applied && Object.keys(applied.fileMap).some(id => !(id in fileMap));
    const seededBefore = trusted && applied!.seedChecked && !vanished;
    const initialSeeds = vanished || (!localSeedChecked && !seededBefore) ? await seedMissingRecords(remote.records) : {};
    // Explicit user edits take precedence over inferred initial backfill.
    await flushJournal();
    const explicitDirty = readDirty();
    const captured = { ...initialSeeds, ...explicitDirty };
    const merged = mergeRemoteRecords(remote.records);
    const repairedQueueEntries = new Set<string>();
    const outboundKeys: string[] = [];
    for (const [recordKey, change] of Object.entries(captured)) {
      const [collection, id] = recordKey.split('::');
      const table = COLLECTIONS[collection];
      if (!table || !id) throw new Error(`Unknown queued collection ${collection}. Queue retained for recovery.`);
      const data = change.operation === 'delete' ? null : await table.get(id);
      // Backfilled records have no journal entry until a user explicitly edits them.
      // Do not confuse the absence of a journal entry with a stale backfill seed.
      const inferredSeed = Object.prototype.hasOwnProperty.call(initialSeeds, recordKey) &&
        !Object.prototype.hasOwnProperty.call(explicitDirty, recordKey);
      if (!capturedChangeIsCurrent(change, readDirty()[recordKey], inferredSeed)) continue;
      if (!data && change.operation !== 'delete') { repairedQueueEntries.add(recordKey); continue; }
      const remoteRecord = merged[recordKey];
      const deleting = change.operation === 'delete';
      const originalCandidate = { data: deleting ? (deleteHints.get(recordKey) ?? null) : (data || null), deleted: deleting, updatedAt: change.changedAt, revision: change.revision };
      const differsFromRemote = !!remoteRecord && (remoteRecord.deleted !== deleting || (!deleting && JSON.stringify(remoteRecord.data) !== JSON.stringify(originalCandidate.data)));
      const resolved = resolvePendingChange(originalCandidate, remoteRecord, {
        fields: change.inferred ? undefined : change.fields,
        seenRemote: !!remoteRecord && seenRevisions.get(recordKey) === revisionOf(remoteRecord),
      });
      // A fill-only create that the cloud already holds changes nothing there and loses nothing here.
      if (differsFromRemote && resolved.outcome !== 'remote') {
        const conflictId = `sync-conflict-${change.revision || `${collection}-${id}-${change.changedAt}`}`;
        const removedElsewhere = resolved.outcome === 'remote-delete';
        const conflict = { id: conflictId, at: new Date().toISOString(), action: 'sync', collection, recordId: id,
          label: removedElsewhere ? 'Deleted on another device; this device\'s last copy kept here' : 'Remote version preserved before applying pending local edit',
          // The history log is synced too, so its copy never carries live passwords or keys.
          before: redactSecrets(removedElsewhere ? originalCandidate.data : remoteRecord?.data ?? null) };
        await db.auditLog.put(conflict as any);
        merged[key('auditLog', conflictId)] = { data: conflict, deleted: false, updatedAt: change.changedAt, revision: conflictId };
      }
      if (resolved.outcome === 'remote-delete' || resolved.outcome === 'remote') { repairedQueueEntries.add(recordKey); continue; }
      merged[recordKey] = resolved.record;
      outboundKeys.push(recordKey);
    }
    let appliedFileMap: Record<string, string> | null = { ...fileMap };
    if (outboundKeys.length) {
      const writer = writerId();
      const file = remote.files.filter(f => f.name === `${PREFIX}${writer}.json`).sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime) || a.id.localeCompare(b.id))[0];
      const backup: RemoteBackup = { version: 2, writerId: writer, updatedAt: new Date().toISOString(), records: merged };
      const written = await writeRemote(file?.id, backup, token.access_token, currentEpoch);
      // Either Drive's checksum proves the stored bytes, or the copy is read back and checked.
      const verified = written.checksumMatched
        ? parseBackup(JSON.parse(written.media))
        : parseBackup(await driveJson<unknown>(`${DRIVE_FILES}/${encodeURIComponent(written.id)}?alt=media`, token.access_token, currentEpoch));
      for (const recordKey of outboundKeys) {
        if (!verified.records[recordKey] || revisionOf(verified.records[recordKey]) !== revisionOf(merged[recordKey])) throw new Error('Cloud read-back did not match the write. Changes remain queued.');
      }
      // This device's own new file version is already known: the next poll must not download it.
      if (written.modifiedTime) {
        remoteCache.set(written.id, { modifiedTime: written.modifiedTime, backup: verified });
        appliedFileMap[written.id] = written.modifiedTime;
      } else appliedFileMap = null;
    }
    const currentSession = () => epoch === currentEpoch && readGoogleToken()?.access_token === token.access_token;
    if (!currentSession()) throw new Error('Account changed before applying sync.');
    for (const cachedKey of receiptCache.keys()) if (!merged[cachedKey]) receiptCache.delete(cachedKey);
    let restored = 0;
    await applyAndConfirm(receiptCache, staged => db.transaction('rw', Object.values(COLLECTIONS), async transaction => {
      // Suppress only this transaction, not concurrent user-initiated transactions.
      mutationBuffer.ignore(transaction);
      for (const [recordKey, record] of Object.entries(merged)) {
        const [collection, id] = recordKey.split('::');
        const table = COLLECTIONS[collection];
        if (!table || !id) continue;
        const dirty = readDirty()[recordKey];
        if (journalReadError || journalError) throw new Error('Sync queue became unavailable. Local application was rolled back.');
        if (!dirty && receiptCache.get(recordKey) === revisionOf(record)) continue;
        if (dirty && !sameChange(dirty, captured[recordKey])) continue;
        if (!currentSession()) throw new Error('Sync cancelled.');
        if (record.deleted) {
          const hint = record.data;
          if (collection === 'tasks' && hint && !(await table.get(id)) && (hint.gtaskId || hint.gcalEventId)) {
            // Never had the row here: still let Google sync remove the Google copy instead of re-importing it.
            addTombstone({ taskId: id, listId: hint.gtaskListId as string | undefined, gtaskId: hint.gtaskId as string | undefined, eventId: hint.gcalEventId as string | undefined });
          }
          await table.delete(id);
        }
        else if (validRecord(collection, record.data, id)) {
          const local = await table.get(id);
          if (JSON.stringify(local) !== JSON.stringify(record.data)) { await table.put(record.data); restored++; }
        } else throw new Error(`Invalid ${collection} record. No local records were overwritten.`);
        staged.set(recordKey, revisionOf(record));
      }
    }), currentSession);
    for (const [k, v] of receiptCache) seenRevisions.set(k, v);
    for (const k of outboundKeys) if (merged[k]?.deleted) deleteHints.delete(k);
    await flushJournal();
    const acknowledged = new Set([...outboundKeys, ...repairedQueueEntries]);
    await acknowledgeJournalChanges(Object.fromEntries(Object.entries(captured).filter(([k]) => acknowledged.has(k))));
    await flushJournal();
    const current = readDirty();
    // Remember what was verified, only when nothing is left pending, so a reopen or an idle
    // poll with the same cloud files can skip the download, backfill and apply entirely.
    if (!Object.keys(current).length && appliedFileMap && userEmail && localEpoch !== null && currentSession()) {
      try {
        await appliedTable().put({ id: appliedId(userEmail), completedAt: new Date().toISOString(), fileMap: appliedFileMap,
          seedChecked: true, localEpoch, remoteRows: Object.keys(merged).length });
      } catch { /* an optimization only: the next sync does a full check */ }
    }
    fullCycleRequired = false;
    lastSyncInMemory = new Date().toISOString();
    // A display timestamp is not a sync prerequisite; never undo a verified sync for it.
    try { localStorage.setItem(LAST_SYNC_KEY, lastSyncInMemory); } catch { /* display only */ }
    clearRetry(); retryAttempt = 0; localSeedChecked = true;
    setStatus(Object.keys(current).length ? 'syncing' : 'synced');
    if (Object.keys(current).length) queueCloudPush(250);
    if (restored) protectWebsiteSecrets();
    // The morning email reads the private Drive backup directly on the server.
    return { ok: true, restored, remoteRows: Object.keys(merged).length, repairedQueueEntries: repairedQueueEntries.size };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Synchronization failed';
    if (epoch === currentEpoch) {
      setStatus(navigator.onLine ? 'error' : 'offline', message);
      if (++retryAttempt <= 4 && hasSession()) {
        const wait = Math.min(60_000, 3_000 * 2 ** retryAttempt);
        clearRetry(); retryAfter = Date.now() + wait;
        retryTimer = setTimeout(() => { retryTimer = null; retryAfter = 0; void synchronize(); }, wait);
      }
    }
    return { ok: false, restored: 0, remoteRows: 0, error: message };
  }
}
function synchronize(): Promise<SyncResult> {
  if (activeSync) return activeSync;
  const run = () => syncCycle();
  const operation: Promise<SyncResult> = Promise.resolve().then(async () => {
    if (typeof navigator !== 'undefined' && navigator.locks) return await navigator.locks.request('mc-cloud-sync-v2', run);
    return await run();
  }).finally(() => { activeSync = null; });
  activeSync = operation;
  return operation;
}
export function onDirtyRecordsChange(callback: () => void) { dirtyListeners.add(callback); return () => { dirtyListeners.delete(callback); }; }
export function getRecordSyncState(collection: string, id: string): RecordSyncState {
  if (!hasSession() || status === 'signed-out') return 'local-only';
  if (readDirty()[key(collection, id)]) return status === 'error' ? 'failed' : 'pending';
  if (journalReadError || journalError) return 'failed';
  return receiptCache.has(key(collection, id)) || verifiedClean ? 'saved' : 'pending';
}
export function markCloudRecordDirty(collection: string, id: string, operation: DirtyOperation = 'put', fields?: readonly string[],
  options: { background?: boolean } = {}) {
  if (!COLLECTIONS[collection] || !id) return;
  const recordKey = key(collection, id);
  const change = nextChange(recordKey, operation, fields, operation === 'put' && !fields, false, !!options.background);
  unsavedMutations[recordKey] = change; receiptCache.delete(recordKey);
  persistChanges({ [recordKey]: change });
}
/**
 * Automatic work (the signal sweep, the Worker merge) writes rows through here, together with
 * `markCloudRecordDirty(..., { background: true })`. While a row is still a fill-only create the
 * cloud has never received (see markCloudRecordCreated), these writes keep it fill-only: on sync
 * a copy another device saved, with the owner's decision, stays whole, and this device's row is
 * uploaded whole only when the cloud has none. On any other row their fields sync as usual.
 */
export function writeInBackground<T>(tables: Table<any, any>[], write: () => Promise<T>): Promise<T> {
  return db.transaction('rw', tables, async transaction => {
    mutationBuffer.background(transaction);
    return await write();
  });
}
/**
 * A background create of a row whose id names what it describes (the same finding or site
 * check on every device). It is journaled fill-only: on sync it uploads the row when the
 * cloud has none, and never replaces a copy another device saved (the owner's decision,
 * reason or linked task). Edits made here afterwards still sync field by field.
 */
export function markCloudRecordCreated(collection: string, id: string) {
  if (!COLLECTIONS[collection] || !id) return;
  const recordKey = key(collection, id);
  const change = nextChange(recordKey, 'put', undefined, false, true);
  unsavedMutations[recordKey] = change; receiptCache.delete(recordKey);
  persistChanges({ [recordKey]: change });
}
/**
 * markCloudRecordCreated for rows about to be added in the current transaction, without a journal
 * write of its own: the database hook's entry for each add is written fill-only. Call the returned
 * release once the transaction has settled, so an aborted add never makes a later write fill-only.
 */
export function expectCloudRecordsCreated(collection: string, ids: readonly string[]): () => void {
  if (!COLLECTIONS[collection]) return () => {};
  const keys = ids.filter(Boolean).map((id) => key(collection, id));
  keys.forEach((recordKey) => expectedCreates.add(recordKey));
  return () => keys.forEach((recordKey) => expectedCreates.delete(recordKey));
}
export function markCloudRecordsDirty(collection: string, ids: string[], operation: DirtyOperation = 'put') {
  const changes: DirtyRecordMap = {};
  ids.forEach(id => {
    if (!COLLECTIONS[collection] || !id) return;
    const recordKey = key(collection, id), change = nextChange(recordKey, operation, undefined, operation === 'put');
    changes[recordKey] = change; unsavedMutations[recordKey] = change; receiptCache.delete(recordKey);
  });
  if (Object.keys(changes).length) persistChanges(changes);
}
export function getCloudStatus() { return status; }
export function getCloudError() { return lastError; }
export function getCloudUserId() { return userEmail; }
export function getLastCloudSync() { if (lastSyncInMemory) return lastSyncInMemory; try { return localStorage.getItem(LAST_SYNC_KEY); } catch { return null; } }
export function getPendingCloudCount() { return Object.keys(readDirty()).length; }
/** Whether automatic background writes on this browser can rely on its copy (see cloudReadiness). */
export interface CloudReadiness { remembered: boolean; pulledThisSession: boolean }
/**
 * A browser connected to an account before (`remembered`) may hold an old copy until this page
 * session completes a pull: once its one-hour Google session runs out it reads as signed out,
 * while the owner may have decided things on another device since. Never-connected browsers
 * are local-only and need no pull.
 */
export function cloudReadiness(): CloudReadiness {
  let remembered = false;
  try { remembered = !!localStorage.getItem(USER_EMAIL_KEY) || !!localStorage.getItem(OWNER_KEY); } catch { /* no storage: nothing remembered */ }
  return { remembered, pulledThisSession: lastSyncInMemory !== null };
}
export function onCloudStatus(callback: (next: CloudStatus, error: string | null) => void) {
  listeners.add(callback); callback(status, lastError); return () => { listeners.delete(callback); };
}
export function queueCloudPush(delay = 900) {
  if (journalError || journalReadError) return;
  if (!hasSession()) { setStatus('signed-out', 'Saved on this device. Connect Google to sync with your other device.'); return; }
  const now = Date.now();
  if (!firstQueuedAt) firstQueuedAt = now;
  const remaining = Math.max(0, MAX_PUSH_LATENCY_MS - (now - firstQueuedAt));
  const wait = Math.max(Math.min(Math.max(0, delay), remaining), retryAfter - now);
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushTimer = null; firstQueuedAt = 0; void synchronize(); }, wait);
}
export async function flushCloudChanges() {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null; firstQueuedAt = 0; clearRetry();
  let result = await synchronize();
  if (result.ok && getPendingCloudCount()) result = await synchronize();
  return result;
}
export const pullFromCloud = () => synchronize();
export async function retryCloudPush() { retryAttempt = 0; return flushCloudChanges(); }
export const forceCloudSync = () => flushCloudChanges();
function installRefreshListeners() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const refresh = () => {
    if (document.visibilityState !== 'hidden' && navigator.onLine && hasSession() && Date.now() >= retryAfter) void synchronize();
  };
  const flushBeforeBackground = () => {
    if (getPendingCloudCount() > 0 && hasSession() && navigator.onLine && Date.now() >= retryAfter) void flushCloudChanges();
  };
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  window.addEventListener('pagehide', flushBeforeBackground);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushBeforeBackground(); else refresh(); });
  window.addEventListener('storage', event => {
    if (event.key === DIRTY_KEY) receiptCache.clear();
    if ([DIRTY_KEY, USER_EMAIL_KEY, 'mc_google_access_token_v1'].includes(event.key || '')) queueCloudPush(250);
  });
  setInterval(refresh, 15_000);
}
export async function signInToCloud(): Promise<void> {
  try {
    setStatus('connecting');
    const token = await requestGoogleToken({ scope: GOOGLE_SCOPES, prompt: 'select_account' });
    epoch++; verifiedToken = ''; remoteCache.clear(); receiptCache.clear(); seenRevisions.clear(); clearRetry(); retryAttempt = 0; localSeedChecked = false;
    verifiedClean = false; fullCycleRequired = true;
    await bindIdentity(token.access_token, epoch);
    installRefreshListeners();
    if (activeSync) await activeSync;
    const result = await flushCloudChanges();
    if (!result.ok) throw new Error(result.error || 'Sync did not complete');
  } catch (error) { setStatus('error', error instanceof Error ? error.message : 'Google connection failed'); throw error; }
}
export async function signOutOfCloud() {
  epoch++; verifiedToken = ''; remoteCache.clear(); receiptCache.clear(); seenRevisions.clear(); clearRetry(); localSeedChecked = false;
  verifiedClean = false;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null; firstQueuedAt = 0;
  clearGoogleToken(); userEmail = null; setStatus('signed-out');
}
export async function requestEmailCode(_email: string) { return { ok: false, error: 'Connect your Google account instead.' }; }
export async function verifyEmailCode(_email: string, _code: string) { return { ok: false, error: 'Connect your Google account instead.' }; }
export async function verifyMagicLink(_url: string, _email?: string) { return { ok: false, error: 'Connect your Google account instead.' }; }
/**
 * Google access tokens last one hour, so a device reopened later would show
 * only its own stale copy. When this device was connected before, renew the
 * token on the user's first tap (popups need a gesture) and pull the latest.
 */
let reconnectInstalled = false;
let reconnecting = false;
let reconnectPausedUntil = 0;
const RECONNECT_PAUSE_MS = 3 * 60_000;
/** True when this device was connected before but its one-hour Google session ran out. */
export function cloudNeedsReconnect() {
  if (typeof window === 'undefined') return false;
  try { return !!localStorage.getItem(USER_EMAIL_KEY) && !hasSession(); } catch { return false; }
}
/** Renew the Google session for the remembered account. Must run inside a tap or key press. */
export function reconnectCloud(): Promise<void> {
  const remembered = localStorage.getItem(USER_EMAIL_KEY) || undefined;
  reconnecting = true;
  setStatus('connecting', 'Loading your latest changes from your Google account…');
  return requestGoogleToken({ scope: GOOGLE_SCOPES, prompt: '', loginHint: remembered })
    .then(async token => {
      epoch++; verifiedToken = ''; remoteCache.clear(); clearRetry(); retryAttempt = 0;
      reconnectPausedUntil = 0;
      await bindIdentity(token.access_token, epoch);
      installRefreshListeners();
      const result = await flushCloudChanges();
      if (!result.ok) throw new Error(result.error || 'Sync did not complete');
    })
    .catch(error => {
      // A closed or blocked window must not reopen on every following tap.
      reconnectPausedUntil = Date.now() + RECONNECT_PAUSE_MS;
      setStatus('signed-out', error instanceof Error ? error.message : 'Tap "Load latest" to get your newest changes.');
      throw error;
    })
    .finally(() => { reconnecting = false; });
}
function installGestureReconnect() {
  if (reconnectInstalled || typeof window === 'undefined') return;
  reconnectInstalled = true;
  // The tap-to-reconnect popup needs Google's sign-in script loaded before the tap, but only
  // on a device that was connected before. A never-connected device loads it from the
  // Connect controls instead of on every open.
  let remembered = false;
  try { remembered = !!localStorage.getItem(USER_EMAIL_KEY); } catch { /* treat as not connected */ }
  if (remembered) void prepareGoogleSignIn().catch(() => undefined);
  const onGesture = () => {
    if (reconnecting || Date.now() < reconnectPausedUntil || !navigator.onLine) return;
    if (!cloudNeedsReconnect() || !getGoogleClientId()) return;
    void reconnectCloud().catch(() => undefined);
  };
  // Touch screens only allow a popup from a completed tap (click/touchend),
  // not from the moment a finger lands, so listen for those events.
  window.addEventListener('click', onGesture, true);
  window.addEventListener('touchend', onGesture, true);
  window.addEventListener('keydown', onGesture, true);
}
/** Website passwords that arrive as typed (older builds, other devices) are encrypted once this tab's vault is unlocked. */
function protectWebsiteSecrets() {
  if (typeof window === 'undefined') return;
  void import('@/lib/recordSecrets').then(m => m.encryptWebsiteSecretsInPlace()).catch(() => undefined);
}
export async function startCloudSync(_force = false): Promise<{ signedIn: boolean; restored: number }> {
  installMutationJournal(); installRefreshListeners(); installGestureReconnect();
  await flushJournal();
  const result = await synchronize();
  protectWebsiteSecrets();
  return { signedIn: hasSession() && result.ok, restored: result.restored };
}
if (typeof window !== 'undefined') {
  try { localStorage.removeItem(LEGACY_RECEIPTS_KEY); } catch { /* disposable legacy receipts only */ }
  installMutationJournal();
  void flushJournal().catch(() => { journalReadError = true; });
}
