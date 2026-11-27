import type { BuildProjectGroup } from "@/lib/buildProjectDedup";
// ─── Per-table live-query hooks ───────────────────────────────────────────────
// Replaces consuming `useDashboard()` for data. Each hook subscribes ONLY to
// its own Dexie table — components no longer re-render when unrelated tables
// mutate. CRUD actions come from the Zustand `dataStore` (stable references).

import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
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
  FeedSource,
  StreamItem,
  WatchTerm,
  AudienceAccount,
  AudienceReading,
  Reminder,
  Decision,
  AuditEntry,
  SyncHealth,
  Validation,
  SEOProfile,
  SEOSnapshot,
  SEOQueryObservation,
  SEOIssue,
  SEOAction,
  SEOChange,
  SEOVisibilityCheck,
} from "@/lib/db";
import { useDataStore } from "@/stores/dataStore";

const EMPTY: readonly any[] = Object.freeze([]);

export const useWebsites = () =>
  useLiveQuery(() => db.websites.toArray(), []) ?? (EMPTY as Website[]);
export const useSEOProfiles = () =>
  useLiveQuery(() => db.seoProfiles.toArray(), []) ?? (EMPTY as SEOProfile[]);
export const useSEOSnapshots = () =>
  useLiveQuery(() => db.seoSnapshots.toArray(), []) ?? (EMPTY as SEOSnapshot[]);
export const useSEOQueryObservations = () =>
  useLiveQuery(() => db.seoQueryObservations.toArray(), []) ?? (EMPTY as SEOQueryObservation[]);
export const useSEOIssues = () =>
  useLiveQuery(() => db.seoIssues.toArray(), []) ?? (EMPTY as SEOIssue[]);
export const useSEOActions = () =>
  useLiveQuery(() => db.seoActions.toArray(), []) ?? (EMPTY as SEOAction[]);
export const useSEOChanges = () =>
  useLiveQuery(() => db.seoChanges.toArray(), []) ?? (EMPTY as SEOChange[]);
export const useSEOVisibilityChecks = () =>
  useLiveQuery(() => db.seoVisibilityChecks.toArray(), []) ?? (EMPTY as SEOVisibilityCheck[]);
// Whole-table reads filter in JS after one plain getAll. A Dexie `.filter()` walks the
// table with a cursor per subscriber; a bare `toArray()` is a single getAll that Dexie's
// liveQuery cache shares between every mounted consumer (Sidebar, TopBar, sync bar, Today)
// and updates optimistically after local writes.
/** Live tasks, excluding soft-deleted ones (see `useTrashedTasks`). */
export const useTasks = () =>
  useLiveQuery(async () => (await db.tasks.toArray()).filter((t) => !t.deletedAt), []) ??
  (EMPTY as Task[]);
/** Tasks in the Trash — restorable for 30 days. */
export const useTrashedTasks = () =>
  useLiveQuery(async () => (await db.tasks.toArray()).filter((t) => !!t.deletedAt), []) ??
  (EMPTY as Task[]);
export const useRepos = () => useLiveQuery(() => db.repos.toArray(), []) ?? (EMPTY as GitHubRepo[]);
// App de-duplication pulls in the public GitHub catalog (about 75 KB), and only pages use
// these hooks, so it loads alongside the first read instead of with the app shell. The
// table read starts first, inside the live query, so later edits still update the hook.
const buildProjectDedup = () => import("@/lib/buildProjectDedup");
/** One row per app: copies saved on several devices are collapsed for display (nothing is deleted). */
export const useBuildProjects = () =>
  useLiveQuery(async () => {
    const [rows, { dedupeBuildProjects }] = await Promise.all([
      db.buildProjects.toArray(),
      buildProjectDedup(),
    ]);
    return dedupeBuildProjects(rows);
  }, []) ?? (EMPTY as BuildProject[]);
export const useBuildProjectGroups = () =>
  useLiveQuery(async () => {
    const [rows, { groupBuildProjects }] = await Promise.all([
      db.buildProjects.toArray(),
      buildProjectDedup(),
    ]);
    return groupBuildProjects(rows);
  }, []) ?? (EMPTY as BuildProjectGroup[]);
export const useLinks = () => useLiveQuery(() => db.links.toArray(), []) ?? (EMPTY as LinkItem[]);
export const useNotes = () =>
  useLiveQuery(
    async () =>
      (await db.notes.toArray()).filter(
        (note) => note.kind !== "ai-prompt" && note.kind !== "family-schedule",
      ),
    [],
  ) ?? (EMPTY as Note[]);
export const useAIPrompts = () =>
  useLiveQuery(
    async () => (await db.notes.toArray()).filter((note) => note.kind === "ai-prompt"),
    [],
  ) ?? (EMPTY as Note[]);
export const usePayments = () =>
  useLiveQuery(() => db.payments.toArray(), []) ?? (EMPTY as Payment[]);
export const useIdeas = () => useLiveQuery(() => db.ideas.toArray(), []) ?? (EMPTY as Idea[]);
export const useCredentials = () =>
  useLiveQuery(() => db.credentials.toArray(), []) ?? (EMPTY as CredentialVault[]);
export const useCustomModules = () =>
  useLiveQuery(() => db.customModules.toArray(), []) ?? (EMPTY as CustomModule[]);
export const useHabits = () =>
  useLiveQuery(() => db.habits.toArray(), []) ?? (EMPTY as HabitTracker[]);
export const useFeedSources = () =>
  useLiveQuery(() => db.feedSources.toArray(), []) ?? (EMPTY as FeedSource[]);
/** One stream kind (all statuses) through the kind index; other kinds' writes do not re-render it. */
export const useStreamByKind = (kind: StreamItem["kind"]) =>
  useLiveQuery(() => db.streamItems.where("kind").equals(kind).toArray(), [kind]) ??
  (EMPTY as StreamItem[]);
/** Active stream items only, through the status index (archived history is not loaded). */
export const useActiveStreamItems = () =>
  useLiveQuery(() => db.streamItems.where("status").equals("active").toArray(), []) ??
  (EMPTY as StreamItem[]);
export const useWatchTerms = () =>
  useLiveQuery(() => db.watchTerms.toArray(), []) ?? (EMPTY as WatchTerm[]);

// ─── Load-aware variants: `undefined` until the first read resolves ───────────
// Same queries as above (Dexie shares the cached read), for derived work that should
// wait for real data instead of running once per table as each resolves.
export const useLoadedWebsites = (): Website[] | undefined =>
  useLiveQuery(() => db.websites.toArray(), []);
export const useLoadedFeedSources = (): FeedSource[] | undefined =>
  useLiveQuery(() => db.feedSources.toArray(), []);
export const useLoadedWatchTerms = (): WatchTerm[] | undefined =>
  useLiveQuery(() => db.watchTerms.toArray(), []);
export const useLoadedActiveStreamItems = (): StreamItem[] | undefined =>
  useLiveQuery(() => db.streamItems.where("status").equals("active").toArray(), []);
export const useAudienceAccounts = () =>
  useLiveQuery(() => db.audienceAccounts.toArray(), []) ?? (EMPTY as AudienceAccount[]);
export const useAudienceReadings = () =>
  useLiveQuery(() => db.audienceReadings.toArray(), []) ?? (EMPTY as AudienceReading[]);
export const useReminders = () =>
  useLiveQuery(() => db.reminders.toArray(), []) ?? (EMPTY as Reminder[]);
export const useDecisions = () =>
  useLiveQuery(() => db.decisions.toArray(), []) ?? (EMPTY as Decision[]);
export const useAuditLog = (limit = 120) =>
  useLiveQuery(() => db.auditLog.orderBy("at").reverse().limit(limit).toArray(), [limit]) ??
  (EMPTY as AuditEntry[]);
export const useSyncHealth = () =>
  useLiveQuery(() => db.syncHealth.toArray(), []) ?? (EMPTY as SyncHealth[]);
export const useValidations = () =>
  useLiveQuery(() => db.validations.toArray(), []) ?? (EMPTY as Validation[]);

// ─── Indexed / paginated query hooks (use these for >500-row tables) ──────────
export const useTasksByStatus = (status: Task["status"]) =>
  useLiveQuery(() => db.tasks.where("status").equals(status).toArray(), [status]) ??
  (EMPTY as Task[]);

export const useTasksByDateRange = (fromISO: string, toISO: string) =>
  useLiveQuery(
    () => db.tasks.where("dueDate").between(fromISO, toISO, true, true).toArray(),
    [fromISO, toISO],
  ) ?? (EMPTY as Task[]);

export const useTasksCount = () => useLiveQuery(() => db.tasks.count(), []) ?? 0;

export const useTasksPage = (offset: number, limit: number) =>
  useLiveQuery(
    () => db.tasks.orderBy("createdAt").reverse().offset(offset).limit(limit).toArray(),
    [offset, limit],
  ) ?? (EMPTY as Task[]);

// ─── Stable action selectors (Zustand actions never change identity) ──────────
export const useAddItem = () => useDataStore((s) => s.addItem);
export const useUpdateItem = () => useDataStore((s) => s.updateItem);
export const useDeleteItem = () => useDataStore((s) => s.deleteItem);
export const useDuplicateItem = () => useDataStore((s) => s.duplicateItem);
export const useBulkAddItems = () => useDataStore((s) => s.bulkAddItems);
export const useBulkPatch = () => useDataStore((s) => s.bulkPatch);
export const useBulkDeleteItems = () => useDataStore((s) => s.bulkDelete);
/** @deprecated whole-collection write — use addItem/updateItem/deleteItem/bulkPatch. */
export const useUpdateData = () => useDataStore((s) => s.updateData);
export const useExportAllData = () => useDataStore((s) => s.exportAllData);
export const useImportAllData = () => useDataStore((s) => s.importAllData);

// Re-export genId so consumers don't need to touch DashboardContext
export { genId } from "@/lib/db";
