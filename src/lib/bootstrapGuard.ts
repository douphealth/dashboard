// Decides whether the starter-catalog bootstrap (portfolio websites and tasks,
// repositories, builds, links, feeds, watch rules, ideas, SEO profiles) needs to
// run on this app open. A run with nothing to add used to cost hundreds of
// IndexedDB transactions on every open; now it runs only when something it
// depends on changed:
//   - the shipped catalog (a build-time fingerprint of the bootstrap sources),
//   - this device's websites or the size of any seeded table (sync, imports,
//     restores and Clear all all change these), or
//   - a week has passed since the last full run.
// The bootstrap modules themselves are loaded only when a run is needed, so
// they stay out of the startup bundle. The guard row lives in the device-local
// `syncMeta` table, which is never synced or exported.
import type { Table } from "dexie";
import { db } from "@/lib/db";

// Replaced at build time by vite.config.ts; absent in development and tests.
declare const __MC_CATALOG_FINGERPRINT__: string | undefined;

const GUARD_ID = "bootstrap-guard";
export const BOOTSTRAP_RERUN_MS = 7 * 24 * 60 * 60_000;

interface BootstrapGuardRow {
  id: string;
  /** When the last full bootstrap finished (also satisfies the shared SyncMetaRow shape). */
  completedAt: string;
  catalog: string;
  dataKey: string;
}

const guardTable = () => db.syncMeta as unknown as Table<BootstrapGuardRow, string>;

/** Build-time fingerprint of the catalog sources; empty means "unknown, always run". */
export function catalogFingerprint(): string {
  return typeof __MC_CATALOG_FINGERPRINT__ === "string" ? __MC_CATALOG_FINGERPRINT__ : "";
}

function hashText(text: string): string {
  // 53-bit string hash (cyrb53); only compares this device's own inputs, never security.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** One read of websites plus key-only counts of every table the bootstrap seeds. */
export async function bootstrapDataKey(): Promise<string> {
  const [websites, ...counts] = await Promise.all([
    db.websites.toArray(),
    db.repos.count(),
    db.buildProjects.count(),
    db.links.count(),
    db.feedSources.count(),
    db.syncHealth.count(),
    db.watchTerms.count(),
    db.ideas.count(),
    db.seoProfiles.count(),
  ]);
  const sites = websites
    .map((site) => [site.id, site.url, site.name, site.status, site.priority, site.appUrls ?? []])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return hashText(JSON.stringify({ sites, counts }));
}

export type CatalogBootstrapOutcome = "ran" | "skipped";

let running: Promise<CatalogBootstrapOutcome> | null = null;

/**
 * Run the portfolio and workspace bootstraps when the guard says something changed.
 * Same-tab calls share one run; cross-tab safety stays inside the bootstraps' own
 * read-write transactions.
 */
export function runCatalogBootstrapIfNeeded(
  options: { now?: number; force?: boolean } = {},
): Promise<CatalogBootstrapOutcome> {
  if (!running) running = run(options).finally(() => (running = null));
  return running;
}

async function run({ now = Date.now(), force = false }: { now?: number; force?: boolean }) {
  const catalog = catalogFingerprint();
  if (!force && catalog) {
    try {
      const [row, dataKey] = await Promise.all([guardTable().get(GUARD_ID), bootstrapDataKey()]);
      const completed = row ? Date.parse(row.completedAt) : NaN;
      const fresh =
        Number.isFinite(completed) && completed <= now && now - completed < BOOTSTRAP_RERUN_MS;
      if (row && fresh && row.catalog === catalog && row.dataKey === dataKey) return "skipped";
    } catch (error) {
      // An unreadable guard only costs a full run; it never skips seeding.
      console.warn("Bootstrap guard unreadable; running the full bootstrap", error);
    }
  }
  const [{ ensurePortfolioBootstrap }, { ensureWorkspaceBootstrap }] = await Promise.all([
    import("@/lib/portfolioBootstrap"),
    import("@/lib/workspaceBootstrap"),
  ]);
  await ensurePortfolioBootstrap();
  await ensureWorkspaceBootstrap();
  // Recorded only after both bootstraps finished, with the state they left behind.
  if (catalog) {
    await guardTable().put({
      id: GUARD_ID,
      completedAt: new Date(now).toISOString(),
      catalog,
      dataKey: await bootstrapDataKey(),
    });
  }
  return "ran" as const;
}
