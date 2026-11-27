// ─── Domain Data Store ─────────────────────────────────────────────────────────
// Replaces the monolithic DashboardContext's data state with a Zustand store.
// Each domain's data is fetched via Dexie live queries; CRUD ops are grouped
// into domain-specific actions for fine-grained re-render control.

import { create } from "zustand";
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
  UserSettings,
  WidgetLayout,
} from "@/lib/db";
import { markCloudRecordDirty, markCloudRecordsDirty, queueCloudPush } from "@/lib/cloudSync";

import { planDeduplicatedImport, type BulkImportResult } from "@/lib/dedup";
import { prepareCredentialImport, unmappedSecretFields } from "@/lib/credentialImport";
import { SECRET_FIELDS, sealSecretPatch, sealSecretsForImport } from "@/lib/recordSecrets";
import { markDirty as markVersionsDirty } from "@/lib/versions";
import { logAudit } from "@/lib/audit";
import { stripSecretsForExport } from "@/lib/secrets";

const AUDIT_SKIP = new Set(["auditLog", "syncHealth", "audienceReadings", "streamItems"]);
function labelOf(item: any): string {
  return (
    item?.title || item?.name || item?.label || item?.service || item?.term || item?.id || "record"
  );
}

// ─── Types ──────────────────────────────────────────────────────────────────────

interface DataState {
  // ─── Loading ──────────────────────────────────────────────────────────────
  isLoading: boolean;
  setIsLoading: (v: boolean) => void;

  // ─── Dashboard layout ──────────────────────────────────────────────────────
  dashboardLayout: WidgetLayout[];
  setDashboardLayout: (layout: WidgetLayout[]) => void;
  saveDashboardLayout: (layout: WidgetLayout[]) => Promise<void>;

  // ─── Generic CRUD ──────────────────────────────────────────────────────────
  addItem: <T extends { id: string }>(table: string, item: Omit<T, "id">) => Promise<string>;
  updateItem: <T extends { id: string }>(
    table: string,
    id: string,
    changes: Partial<T>,
  ) => Promise<void>;
  deleteItem: (table: string, id: string) => Promise<void>;
  duplicateItem: (table: string, id: string, overrides?: Record<string, any>) => Promise<string>;
  bulkAddItems: <T extends { id: string }>(table: string, items: Omit<T, "id">[]) => Promise<BulkImportResult>;
  bulkPatch: (table: string, ids: string[], changes: Record<string, any>) => Promise<void>;
  bulkDelete: (table: string, ids: string[]) => Promise<void>;

  // ─── Settings ─────────────────────────────────────────────────────────────
  updateSettings: (changes: Partial<UserSettings>) => Promise<void>;

  // ─── Export/Import ────────────────────────────────────────────────────────
  exportAllData: () => Promise<string>;
  importAllData: (json: string) => Promise<void>;

  // ─── Backward compat ──────────────────────────────────────────────────────
  updateData: (partial: Record<string, any>) => Promise<void>;

  // ─── Push debounce ────────────────────────────────────────────────────────
  _schedulePush: () => void;
}

// ─── Table resolver ─────────────────────────────────────────────────────────────

function getTable(tableName: string) {
  const tables: Record<string, any> = {
    websites: db.websites,
    seoProfiles: db.seoProfiles,
    seoSnapshots: db.seoSnapshots,
    seoQueryObservations: db.seoQueryObservations,
    seoIssues: db.seoIssues,
    seoActions: db.seoActions,
    seoChanges: db.seoChanges,
    seoVisibilityChecks: db.seoVisibilityChecks,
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
    feedSources: db.feedSources,
    streamItems: db.streamItems,
    watchTerms: db.watchTerms,
    audienceAccounts: db.audienceAccounts,
    audienceReadings: db.audienceReadings,
    reminders: db.reminders,
    decisions: db.decisions,
    auditLog: db.auditLog,
    syncHealth: db.syncHealth,
  };
  return tables[tableName];
}

// ─── Local persistence status ──────────────────────────────────────────────────
let saveStatusCallbacks: ((status: "saving" | "saved" | "error") => void)[] = [];

export function onSaveStatus(cb: (status: "saving" | "saved" | "error") => void) {
  saveStatusCallbacks.push(cb);
  return () => {
    saveStatusCallbacks = saveStatusCallbacks.filter((c) => c !== cb);
  };
}

function notifySaveStatus(status: "saving" | "saved" | "error") {
  saveStatusCallbacks.forEach((cb) => cb(status));
}

function schedulePush() {
  // Always mark local save as done immediately (IndexedDB write already happened)
  notifySaveStatus("saving");
  try {
    markVersionsDirty();
  } catch {
    /* ignore */
  }
  queueCloudPush();
  notifySaveStatus("saved");
}

// ─── Store ───────────────────────────────────────────────────────────────────────

export const useDataStore = create<DataState>((set, _get) => ({
  isLoading: true,
  setIsLoading: (v) => set({ isLoading: v }),

  dashboardLayout: [],
  setDashboardLayout: (layout) => set({ dashboardLayout: layout }),
  saveDashboardLayout: async (layout) => {
    await db.settings.update("default", { dashboardLayout: layout });
    set({ dashboardLayout: layout });
  },

  // ─── Generic CRUD ──────────────────────────────────────────────────────────
  addItem: async <T extends { id: string }>(
    table: string,
    item: Omit<T, "id">,
  ): Promise<string> => {
    const result = await _get().bulkAddItems(table, [item]);
    const id = result.ids[0];
    if (!id) throw new Error("No record was saved.");
    if (result.created && !AUDIT_SKIP.has(table)) {
      logAudit({ action: "create", collection: table, recordId: id, label: `${labelOf(item)} (${table})` });
    }
    return id;
  },

  updateItem: async <T extends { id: string }>(
    table: string,
    id: string,
    changes: Partial<T>,
  ): Promise<void> => {
    const tableRef = getTable(table);
    if (!tableRef) throw new Error(`Unknown table: ${table}`);
    // Tasks track when they were last actively touched — powers the review loop
    const touched: Record<string, any> =
      table === "tasks" && !(changes as any).touchedAt
        ? { ...changes, touchedAt: new Date().toISOString().split("T")[0] }
        : (changes as any);
    const touchesSecret = (SECRET_FIELDS[table] ?? []).some((field) => field in touched);
    const previous = AUDIT_SKIP.has(table) && !touchesSecret ? null : await tableRef.get(id);
    // Web Crypto finishes before the write; website and vault passwords are stored encrypted.
    const patch = touchesSecret ? await sealSecretPatch(table, touched, previous) : touched;
    const updated = await tableRef.update(id, patch);
    if (!updated) throw new Error("This record no longer exists. Your edits were not saved; keep the draft and refresh the task list.");
    if (previous && !AUDIT_SKIP.has(table))
      logAudit({
        action: "update",
        collection: table,
        recordId: id,
        label: `${labelOf(previous)} (${table})`,
        detail: Object.keys(patch).slice(0, 6).join(", "),
        before: previous,
      });
    markCloudRecordDirty(table, id);
    schedulePush();
  },

  deleteItem: async (table: string, id: string): Promise<void> => {
    const tableRef = getTable(table);
    if (!tableRef) throw new Error(`Unknown table: ${table}`);
    const removed = AUDIT_SKIP.has(table) ? null : await tableRef.get(id);
    await tableRef.delete(id);
    if (removed)
      logAudit({
        action: "delete",
        collection: table,
        recordId: id,
        label: `${labelOf(removed)} (${table})`,
        before: removed,
      });
    markCloudRecordDirty(table, id, "delete");
    schedulePush();
  },

  duplicateItem: async (
    table: string,
    id: string,
    overrides: Record<string, any> = {},
  ): Promise<string> => {
    const tableRef = getTable(table);
    if (!tableRef) throw new Error(`Unknown table: ${table}`);
    const original = await tableRef.get(id);
    if (!original) throw new Error(`Item not found: ${id}`);
    const newId = genId();
    const { id: _oldId, ...rest } = original;
    const now = new Date().toISOString().split("T")[0];
    const clone = { ...rest, id: newId, ...overrides };
    // Add " (Copy)" to name/title/label fields
    if (clone.title && !overrides.title) clone.title = `${clone.title} (Copy)`;
    else if (clone.name && !overrides.name) clone.name = `${clone.name} (Copy)`;
    else if (clone.label && !overrides.label) clone.label = `${clone.label} (Copy)`;
    // Reset dates
    if (clone.createdAt && !overrides.createdAt) clone.createdAt = now;
    if (clone.dateAdded && !overrides.dateAdded) clone.dateAdded = now;
    if (clone.lastUpdated && !overrides.lastUpdated) clone.lastUpdated = now;
    if (clone.updatedAt && !overrides.updatedAt) clone.updatedAt = now;
    await tableRef.put(clone);
    markCloudRecordDirty(table, newId);
    schedulePush();
    return newId;
  },

  bulkAddItems: async <T extends { id: string }>(
    table: string, items: Omit<T, "id">[],
  ): Promise<BulkImportResult> => {
    const tableRef = getTable(table);
    if (!tableRef) throw new Error(`Unknown table: ${table}`);
    if (!Array.isArray(items) || items.length > 5000) throw new Error("Import at most 5,000 records at a time.");
    // Web Crypto must finish BEFORE opening IndexedDB's write transaction.
    const incoming = table === "credentials"
      ? await prepareCredentialImport(items as any[], await tableRef.toArray())
      : SECRET_FIELDS[table]
        ? await sealSecretsForImport(table, items as any[], await tableRef.toArray())
        : items;
    notifySaveStatus("saving");
    try {
      const plan = await db.transaction("rw", tableRef, async () => {
        // Re-read under the write lock: concurrent tabs/imports cannot duplicate rows.
        const staged = planDeduplicatedImport(table, await tableRef.toArray(), incoming);
        const writes = [...staged.creates, ...staged.updates];
        if (writes.length) await tableRef.bulkPut(writes);
        return staged;
      });
      const writes = [...plan.creates, ...plan.updates];
      if (writes.length) {
        markCloudRecordsDirty(table, writes.map(row => row.id));
        schedulePush();
      } else notifySaveStatus("saved");
      return plan.result;
    } catch (error) {
      notifySaveStatus("error");
      throw error;
    }
  },

  bulkPatch: async (table: string, ids: string[], changes: Record<string, any>): Promise<void> => {
    const tableRef = getTable(table);
    if (!tableRef) throw new Error(`Unknown table: ${table}`);
    if (ids.length === 0) return;
    await db.transaction("rw", tableRef, async () => {
      for (const id of ids) await tableRef.update(id, changes);
    });
    if (!AUDIT_SKIP.has(table)) {
      for (const id of ids) {
        logAudit({
          action: "update",
          collection: table,
          recordId: id,
          label: `${id} (${table})`,
          detail: Object.keys(changes).slice(0, 6).join(", "),
        });
      }
    }
    markCloudRecordsDirty(table, ids);
    schedulePush();
  },

  bulkDelete: async (table: string, ids: string[]): Promise<void> => {
    const tableRef = getTable(table);
    if (!tableRef) throw new Error(`Unknown table: ${table}`);
    if (ids.length === 0) return;
    const removed = AUDIT_SKIP.has(table) ? [] : await tableRef.bulkGet(ids);
    await tableRef.bulkDelete(ids);
    for (const item of removed) {
      if (item)
        logAudit({
          action: "delete",
          collection: table,
          recordId: item.id,
          label: `${labelOf(item)} (${table})`,
          before: item,
        });
    }
    for (const id of ids) markCloudRecordDirty(table, id, "delete");
    schedulePush();
  },

  // ─── Settings ─────────────────────────────────────────────────────────────
  updateSettings: async (changes) => {
    await db.settings.update("default", changes);
    // Sync individual Zustand stores
    const { useSettingsStore } = await import("@/stores/settingsStore");
    if (changes.userName || changes.userRole || changes.theme) {
      await useSettingsStore.getState().updateSettings(changes);
    }
    const { useNavigationStore } = await import("@/stores/navigationStore");
    if (changes.sidebarCollapsed !== undefined) {
      useNavigationStore.getState().setSidebarCollapsed(changes.sidebarCollapsed);
    }
    schedulePush();
  },

  // ─── Export ────────────────────────────────────────────────────────────────
  exportAllData: async (): Promise<string> => {
    const [
      websites,
      seoProfiles,
      seoSnapshots,
      seoQueryObservations,
      seoIssues,
      seoActions,
      seoChanges,
      seoVisibilityChecks,
      tasks,
      repos,
      buildProjects,
      links,
      notes,
      payments,
      ideas,
      credentials,
      customModules,
      habits,
      settings,
    ] = await Promise.all([
      db.websites.toArray(),
      db.seoProfiles.toArray(),
      db.seoSnapshots.toArray(),
      db.seoQueryObservations.toArray(),
      db.seoIssues.toArray(),
      db.seoActions.toArray(),
      db.seoChanges.toArray(),
      db.seoVisibilityChecks.toArray(),
      db.tasks.toArray(),
      db.repos.toArray(),
      db.buildProjects.toArray(),
      db.links.toArray(),
      db.notes.toArray(),
      db.payments.toArray(),
      db.ideas.toArray(),
      db.credentials.toArray(),
      db.customModules.toArray(),
      db.habits.toArray(),
      db.settings.get("default"),
    ]);
    const data = stripSecretsForExport({
      websites,
      seoProfiles,
      seoSnapshots,
      seoQueryObservations,
      seoIssues,
      seoActions,
      seoChanges,
      seoVisibilityChecks,
      tasks,
      repos,
      buildProjects,
      links,
      notes,
      payments,
      ideas,
      credentials,
      customModules,
      habits,
      settings,
      _meta: {
        exportedAt: new Date().toISOString(),
        version: "9.1",
        counts: {
          websites: websites.length,
          seoProfiles: seoProfiles.length,
          seoSnapshots: seoSnapshots.length,
          seoQueryObservations: seoQueryObservations.length,
          seoIssues: seoIssues.length,
          seoActions: seoActions.length,
          seoChanges: seoChanges.length,
          seoVisibilityChecks: seoVisibilityChecks.length,
          tasks: tasks.length,
          repos: repos.length,
          buildProjects: buildProjects.length,
          links: links.length,
          notes: notes.length,
          payments: payments.length,
          ideas: ideas.length,
          credentials: credentials.length,
          customModules: customModules.length,
          habits: habits.length,
        },
        totalItems:
          websites.length +
          seoProfiles.length +
          seoSnapshots.length +
          seoQueryObservations.length +
          seoIssues.length +
          seoActions.length +
          seoChanges.length +
          seoVisibilityChecks.length +
          tasks.length +
          repos.length +
          buildProjects.length +
          links.length +
          notes.length +
          payments.length +
          ideas.length +
          credentials.length +
          customModules.length +
          habits.length,
      },
      // Legacy compat fields
      exportedAt: new Date().toISOString(),
      version: "9.1",
      secretPolicy: "secrets-excluded",
    });
    return JSON.stringify(data, null, 2);
  },

  // ─── Import ────────────────────────────────────────────────────────────────
  importAllData: async (json: string): Promise<void> => {
    const data = JSON.parse(json);
    // Validate it's a Mission Control backup
    if (!data || typeof data !== "object") throw new Error("Invalid backup file");
    const tableMap: Record<string, any> = {
      websites: db.websites,
      seoProfiles: db.seoProfiles,
      seoSnapshots: db.seoSnapshots,
      seoQueryObservations: db.seoQueryObservations,
      seoIssues: db.seoIssues,
      seoActions: db.seoActions,
      seoChanges: db.seoChanges,
      seoVisibilityChecks: db.seoVisibilityChecks,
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
    // ── Validate EVERYTHING before touching a single row ──────────────
    // A corrupt backup must never be able to wipe existing data.
    const staged: [string, any, any[]][] = [];
    const problems: string[] = [];
    for (const [key, table] of Object.entries(tableMap)) {
      const rows = data[key];
      if (rows === undefined || rows === null) continue;
      if (!Array.isArray(rows)) {
        problems.push(`"${key}" is not a list`);
        continue;
      }
      const bad = rows.findIndex(
        (r: any) => !r || typeof r !== "object" || typeof r.id !== "string" || !r.id,
      );
      if (bad !== -1) {
        problems.push(`"${key}" row #${bad + 1} is missing a valid id`);
        continue;
      }
      // The vault encrypts only password and apiKey; a secret under any other key would be restored and synced in plaintext.
      const leaking = key === "credentials" ? rows.findIndex((r: any) => unmappedSecretFields(r).length > 0) : -1;
      if (leaking !== -1) {
        const fields = unmappedSecretFields(rows[leaking]).map((field) => `"${field}"`).join(", ");
        problems.push(`"credentials" row #${leaking + 1} has a secret in an unmapped field (${fields})`);
        continue;
      }
      staged.push([key, table, rows]);
    }
    if (problems.length) {
      throw new Error(`Backup rejected — nothing was changed. Problems: ${problems.join("; ")}`);
    }
    if (!staged.length) {
      throw new Error("Backup rejected — no recognisable Mission Control data found.");
    }

    // Single transaction: any failure rolls the whole import back.
    await db.transaction("rw", Object.values(tableMap), async () => {
      for (const [, table, rows] of staged) {
        await table.clear();
        if (rows.length > 0) await table.bulkPut(rows);
      }
    });
    if (data.settings) await db.settings.put({ ...data.settings, id: "default" });
    for (const [key, , rows] of staged) {
      markCloudRecordsDirty(
        key,
        rows.map((row: any) => row.id),
      );
    }
    // Reload settings
    const { useSettingsStore } = await import("@/stores/settingsStore");
    await useSettingsStore.getState().loadSettings();
    schedulePush();
  },

  // ─── Backward compat ──────────────────────────────────────────────────────
  updateData: async (partial: Record<string, any>): Promise<void> => {
    const tableMap: Record<string, any> = {
      websites: db.websites,
      seoProfiles: db.seoProfiles,
      seoSnapshots: db.seoSnapshots,
      seoQueryObservations: db.seoQueryObservations,
      seoIssues: db.seoIssues,
      seoActions: db.seoActions,
      seoChanges: db.seoChanges,
      seoVisibilityChecks: db.seoVisibilityChecks,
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
    for (const [key, value] of Object.entries(partial)) {
      if (key === "userName" || key === "userRole") {
        await db.settings.update("default", { [key]: value });
        const { useSettingsStore } = await import("@/stores/settingsStore");
        await useSettingsStore.getState().updateSettings({ [key]: value } as any);
      } else if (tableMap[key] && Array.isArray(value)) {
        const previousIds = (await tableMap[key].toArray()).map((row: any) => row.id as string);
        await tableMap[key].clear();
        if (value.length > 0) await tableMap[key].bulkPut(value);
        const nextIds = value.map((row: any) => row.id as string).filter(Boolean);
        markCloudRecordsDirty(key, nextIds);
        const nextIdSet = new Set(nextIds);
        markCloudRecordsDirty(
          key,
          previousIds.filter((id: string) => !nextIdSet.has(id)),
          "delete",
        );
      }
    }
    schedulePush();
  },

  _schedulePush: schedulePush,
}));
