/**
 * Browser side of the email's data copy: this device's own records for the tables the email
 * reads, with honest times (see snapshotRecords.buildDeviceUpload), and its collector health.
 * Loaded on demand by the snapshot keeper; never part of the Worker or the first screen.
 */
import type { Table } from "dexie";
import { db } from "@/lib/db";
import { readDurableJournal } from "@/lib/syncJournal";
import { BRIEFING_TABLES, type BriefingHealthRow, type BriefingTable } from "./model";
import { buildDeviceUpload, fitDeviceUpload, HEALTH_ROWS_MAX, tableOfKey, type DeviceJournalEntry } from "./snapshotRecords";

/** Health rows about the email itself are not sent with the copy the email is built from. */
const OWN_HEALTH = new Set(["briefing-snapshot", "email-sender"]);

export async function readHealthRows(): Promise<BriefingHealthRow[]> {
  try {
    const rows = await db.syncHealth.toArray();
    return rows
      .filter((row) => row && typeof row.id === "string" && !OWN_HEALTH.has(row.id))
      .slice(0, HEALTH_ROWS_MAX)
      .map((row) => ({
        id: String(row.id).slice(0, 60),
        label: String(row.label || row.id).slice(0, 80),
        status: row.status,
        ...(row.lastSuccessAt ? { lastSuccessAt: row.lastSuccessAt } : {}),
        ...(row.status !== "ok" && row.error ? { error: String(row.error).slice(0, 200) } : {}),
      }));
  } catch {
    return [];
  }
}

export async function readPendingJournal(): Promise<Record<string, DeviceJournalEntry>> {
  const journal = await readDurableJournal();
  const out: Record<string, DeviceJournalEntry> = {};
  for (const [key, change] of Object.entries(journal)) {
    if (!(BRIEFING_TABLES as readonly string[]).includes(tableOfKey(key))) continue;
    out[key] = { operation: change.operation, changedAt: change.changedAt, ...(change.fields ? { fields: change.fields } : {}), ...(change.inferred ? { inferred: true } : {}) };
  }
  return out;
}

/**
 * This device's records for the copy. `deltaOnly` sends just what changed since the last copy
 * (small enough to send while the page closes); otherwise every row the email can still use.
 */
export async function readDeviceUpload(opts: { lastPullAt: string | null; changedKeys: ReadonlySet<string>; deltaOnly?: boolean; now?: number }) {
  const now = opts.now ?? Date.now();
  const journal = await readPendingJournal();
  const tables = db as unknown as Record<BriefingTable, Table<Record<string, unknown>, string>>;
  const rows: Partial<Record<BriefingTable, Record<string, unknown>[]>> = {};
  const wanted = new Map<BriefingTable, string[]>();
  for (const key of [...Object.keys(journal), ...opts.changedKeys]) {
    const table = tableOfKey(key) as BriefingTable;
    if (!(BRIEFING_TABLES as readonly string[]).includes(table)) continue;
    wanted.set(table, [...(wanted.get(table) || []), key.slice(table.length + 2)]);
  }
  for (const table of BRIEFING_TABLES) {
    if (opts.deltaOnly) {
      const ids = [...new Set(wanted.get(table) || [])];
      rows[table] = ids.length ? (await tables[table].bulkGet(ids)).filter((row): row is Record<string, unknown> => !!row) : [];
    } else {
      rows[table] = await tables[table].toArray();
    }
  }
  const built = buildDeviceUpload({ rows, journal, lastPullAt: opts.lastPullAt, changedKeys: opts.changedKeys, now });
  return { ...fitDeviceUpload(built, journal), journal };
}
