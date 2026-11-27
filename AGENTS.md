<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

- Private server functions (GitHub/Cloudflare inventory) accept either a Cloudflare Access JWT or the `x-mc-owner-passcode` header matching `MC_OWNER_PASSCODE`; the app is hosted on Lovable, not behind Cloudflare Access, so the passcode is the owner gate.
- `GITHUB_TOKEN` is a single-token fallback used when `GITHUB_PORTFOLIO_TOKENS_JSON` is absent; private repos of an account only load with that account's own token.
- Each device publishes its passphrase-wrapped vault keyring to its own synced settings row (`private-vault-<device>`); unlocking merges every openable keyring and decrypt tries all session keys, so passwords saved on any device open everywhere without overwriting another device's row.
- Private vault access wraps the existing device encryption key with a master passphrase; keep the unwrapped key in tab sessionStorage until the owner presses Lock or closes the tab (owner asked not to re-enter it on every window switch), and preserve legacy ciphertext. Family records use a separate encrypted IndexedDB store so ordinary notes, sync and exports cannot expose them; encrypted vault backup explicitly includes both stores.
- New credential ciphertext derives one cached AES-GCM data key per unlocked session with unique random IVs per value; passphrase wrapping uses a separate PBKDF2 key to avoid repeating expensive derivations for every imported record.
- Family bulk operations validate before transactional writes, preserve private values during shared-field edits and assign fresh import IDs; this prevents partial changes and accidental overwrites. The shared section directory reuses navigation pins for mobile favorites to avoid divergent menus.
- Search data merges the GSC service account and Bing API key plus a second Bing account key (`BING_WEBMASTER_API_KEY_2`) and the owner's signed-in Google/Bing accounts (connector gateway: `LOVABLE_API_KEY`, `GOOGLE_SEARCH_CONSOLE_API_KEY`, `BING_WEBMASTER_TOOLS_API_KEY`), picking one property per host (Domain properties win) so each site is queried once; social (Metricool + Publer) also loads through owner-gated server functions in `src/lib/growthData.functions.ts`, cached 30 min per worker to save API quota. Sites the service account cannot see still load this way.
- Task list, board and print share deterministic view selectors and a live local-day clock; bulk selections are restricted to the current view to prevent hidden-record edits.
- Research article merges preserve the strongest explicit evidence independently of relevance and aggregate provider attribution; unknown evidence must not pass attributed-evidence filters.
- Shared dashboard styling belongs in `src/mc-design-system.css`; refine existing semantic tokens and working surfaces rather than adding another competing theme stylesheet.
- Task reading layouts separate content from actions below laptop width and wrap full titles; preserve dynamic row measurement so longer content remains accessible without changing task records.
- Household planning sends only an explicit description through the owner-gated AI Gateway function; validate suggestions and save only after review into existing personal task/subtask storage.
- Reading controls reuse the existing accessibility store; scale legacy reading surfaces once, and keep section scroll positions separate from account data.
- Google OAuth resolves validated public client IDs through the named runtime bindings and refreshes cached server configuration once per page session; never expose client secrets or tokens as configuration.
- Sidebar personalization uses the existing persisted navigation store and one shared layout resolver for desktop and mobile; hidden sections retain data, and moving a pinned section unpins it so its chosen category controls placement.
- Sidebar layout/pins/hidden/categories sync via the settings row `navigation` (NavigationAccountSync); fresh devices never seed it so they cannot overwrite the account copy.
- Saved data must survive every app update: local database schema changes only add new numbered versions (never edit, drop or rename existing tables/indexes, never delete databases or clear storage outside the owner's explicit "Clear all"), persisted store version bumps must migrate old values, and vault ciphertext formats stay backward-readable.
- Google Calendar mirroring keeps event bodies stable day to day (no changing counters), PUTs known events directly, spaces and caps writes per pass, and honours a shared 10-minute cool-down after a rate limit; this keeps the per-user write quota from being exhausted.
- A vault recovery code wraps a copy of the keyring in the synced `vault-recovery` settings row (stored outside the `private-vault-` prefix); recovery re-wraps the same keys with a new passphrase so no ciphertext changes.
- Cloud sync settles pending local edits per field: the journal records changed field names, an edit not made on top of the latest seen cloud copy only applies those fields, and deletes (tombstones and Trash markers) win over concurrent edits; this stops stale devices from resurrecting deleted tasks or undoing newer edits.
- Provider sections (Cloudflare, GitHub) paint from a device-only last-good snapshot in the separate `mc-view-cache` IndexedDB (never synced/exported), keep its real age so TTLs still refresh in the background, and wipe `private:` keys on owner Lock; this makes reopen instant and saves unauthenticated GitHub quota. When one account/section fails to load, its rows from the last good inventory are carried forward (with the failure still reported) so a provider outage never makes projects vanish.
- Permanent deletes (GitHub repos, Cloudflare Pages/Workers) go only through `src/lib/providerDelete.functions.ts` → `providerDeleteGate.server.ts` (same-origin, viewer sign-in, AND a server-verified admin identity — Cloudflare Access JWT or a Google token checked with Google for this app's client ID, verified email, expiry — whose email is in the admin allowlist; the optional admin passcode is only a second factor and never authorizes alone; exact typed name) → `providerDelete.server.ts`, using dedicated delete keys only; success requires the provider to accept AND a fresh read to no longer find it, anything ambiguous is "unverified" and never hides the row; Pages deployment cleanup is a separate confirmed call. Confirmed deletes are hidden via `deletedResources` marks merged newest-per-key across devices (settings row `deleted-resources`), never by removing saved plans. This keeps irreversible actions deliberate and prevents false success.
- The live site runs on Cloudflare Pages with its own production settings (Lovable secrets never reach it); every server setting it needs must be set on the Pages project AND listed in `cloudflareRuntimeEnv.server.ts`, because that reader only returns named keys.
- GitHub repo delete keys: per-account `GITHUB_DELETE_TOKEN_<OWNER>` settings (owner uppercased, non-alphanumerics → `_`) win over `GITHUB_DELETE_TOKENS_JSON`; each must also be listed in `cloudflareRuntimeEnv.server.ts` so the live Pages site can read it. Why: one key per account is easy to replace and never lent to another account.
- Navigation suggestions come only from device-local `sectionVisits` in the navigation store (never synced); presets and suggestions only change visibility/pins, always keep Today and Settings visible, and go through the editor's undo history. Why: smart changes stay honest, reversible and never lock the owner out.

- The morning email runs entirely from this repo on Cloudflare: the hourly Worker `workers/morning-briefing-cron` (deployed by `.github/workflows/morning-briefing-worker.yml` or wrangler) sends it itself — it never calls the site, so Cloudflare Access can't block it. It shares the `MC_BRIEFING_KV` namespace with the Pages site; that binding is declared in `vite.config.ts` (nitro `cloudflare.wrangler`) because the generated wrangler.json overrides dashboard bindings. Sending uses the owner's Gmail app password over SMTP (`src/lib/morningBriefing/smtp.ts`), stored encrypted with `DIGEST_CRON_SECRET`, which must match on Pages and the Worker; data comes from an encrypted Drive+Calendar snapshot the owner's browser refreshes while the app is open. No Lovable services. Why: owner requires the app to work without Lovable and Google Cloud secrets.
- Phone capture tools (photo, file, paste, typed and voice capture) open from the bottom bar's central Add button via the events in `src/lib/captureEvents.ts`; the floating dock stays desktop-only so it never covers phone content, and event dispatch must stay synchronous inside the tap so browsers allow camera/mic.

- Cloudflare usage meters come from `src/lib/cloudflareUsage.server.ts` (GraphQL analytics + Workers Paid subscription billing period, calendar-month fallback, 15-min isolate cache); billing-period alignment is what makes numbers match the Cloudflare dashboard.
- Pages projects with custom domains are refused before any delete call (`needs_domains`, also mapped from CF code 8000028); detaching domains is its own admin-gated, acknowledged step that never touches DNS records.
- Repo purpose verdicts (`src/lib/repoPurpose.ts`) use only observed evidence and never suggest cleanup while Cloudflare data is incomplete.
- WordPress full checks settle each endpoint independently and report unreadable fields as unknown, never zero; plugin/comment changes require confirmation and WordPress's confirmed status.
- WordPress public evidence (versions, redirects, SEO tags, robots, sitemap) comes from the owner-gated server probe in `src/lib/wpProbe.server.ts` (public hosts only, 15-min cache) because browser CORS hides it; plugin updates compare installed versions with WordPress.org, and unlisted plugins stay unknown, never up to date.
- Apps & Funnels collapses saved app copies (`src/lib/buildProjectDedup.ts`) and same-name registry rows (`groupRegistryRows`) for display only; extra copies are removed only via the owner's "Merge duplicates" button, so cross-device seed copies never show twice and no data is silently deleted.
- The email Worker also collects while the app is closed (`src/lib/backgroundJobs`): every quarter hour, after the email, it spends a small subrequest budget on due jobs (feeds, stale-only mentions, audience, site health confirmed by two probes, Bing search with direct keys only), resuming long passes from `jobs-state:v1`; inputs come from the sealed `collect-config:v1` the site writes with each email snapshot (names, URLs and rule settings only), results are sealed under `collected:<job>:v1`, the email reads them, and the app merges them via the owner-gated `pullCollected` (only after its first cloud pull) with its own stable ids and tombstones, stamping checks with the Worker's run time. Every hourly email run (minute 2) leaves a plain `sender-heartbeat:v1` so Settings and Today can say when the sender is silent or its `DIGEST_CRON_SECRET` differs; the Worker's failed checks are never stamped on app records. Why: intelligence and the 07:00 email must not decay when the app is not opened, and a dead sender must never look "On".
- The email's data copy (`records-snapshot:v2`) holds only the tables the email reads, without settings rows, credentials, notes, the audit log or secret-like fields (`src/lib/morningBriefing/snapshotRecords.ts`), and a shell-level keeper refreshes it from any page (`installBriefingSnapshotKeeper`): two minutes after a change or completed push (at most every ten minutes), when the page is hidden, and every 30 minutes. With a Google token the server reads Drive plus 14 days of calendar; otherwise a device that has pulled from the cloud sends its own records through the owner-gated `snapshot-local` action with honest per-record times, merged newest-per-record into the copy (never replacing it). A missing, unreadable or over-30-hour-old copy is stated first in the email and its subject. Why: the 07:00 email must reflect the latest work without Today open or a live Google session, never read as a false "clear day", and KV must not hold keyrings or passwords.
