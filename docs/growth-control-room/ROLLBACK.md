# Rollback: Growth Control Room

The change is additive and read-only: one new section, new files under `src/lib/controlRoom*`, `src/components/controlroom`, `src/pages/GrowthControlRoomPage.tsx`, two runtime-env key names, and docs. No database, Dexie or Supabase schema changes. No migrations.

| Situation | Action | Data impact |
|---|---|---|
| Hide the section quickly | Revert the two registration lines: `control-room` in `src/lib/workspaceCatalog.ts` and in `src/layouts/DashboardLayout.tsx` `sectionImporters`; redeploy | none |
| Full revert | `git revert <merge commit>` on `main`; Pages redeploys | none. Device snapshots under `private:control-room-*-v1` are ignored, and cleared on the next owner Lock |
| Index Engine read token leaked | `npx wrangler secret delete READ_TOKEN` in `index-engine/dashboard`, or put a new value; update `INDEX_ENGINE_READ_TOKEN` | The token only reads owner GET routes; it cannot write or trigger runs |
| Hermes read token leaked | Remove its entry from Hermes `API_TOKENS_JSON` and restart the Hermes API; set a new `HERMES_READ_TOKEN` | The token has `runs:read` and `controls:read` only: it cannot start runs, decide opportunities or change controls |
| Hide the Hermes tab only | Unset `HERMES_API_URL` on the Pages project (the tab then says "Hermes not configured" and makes no request) | none. Device snapshot `private:control-room-hermes-v1` is cleared on the next owner Lock |
| Index Engine branch causes trouble | Redeploy the previous Worker version (`npx wrangler rollback` in `dashboard/`). Without `READ_TOKEN` set, the new code path is inert | none |

Pre-merge safety: `bun run check` (typecheck, lint, 1,677 tests, build) passed on the branch, and the Playwright + axe smoke at 1366 px (light/dark) and 390 px reported 0 console errors and 0 WCAG 2.1 AA violations.
