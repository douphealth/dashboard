## Apps & Funnels duplicates (Nov 21)
- [x] Show each app/project once: same-name GitHub/Cloudflare rows grouped ("3 places, same name"), saved app copies collapsed for display
- [x] Owner-only "Merge duplicates" button tidies extra saved copies across devices; no data silently deleted
- [x] 261 rows -> 241 unique projects in preview; dedup tests pass

## All websites + search data for new sites (Nov 21)
- [x] Add the 13 missing domains (11 new Cloudflare sites, outdoormisting.com, webmarketingbooks.com) to the Websites list without touching saved sites
- [x] Google Search Console + Bing data for the new sites via the owner's signed-in accounts (all 22 sites load, no errors)
- [x] Second Bing account key (papalexios001) saved and verified: 11 new sites, all 22 sites have Bing data without the sign-in connection
- [x] Pushed to main as 8cf308b, new keys copied to the live site, deployed

## Cloudflare/GitHub/websites/research management (Nov 20)
- [x] Cloudflare: show custom domains per project; detect code 8000028 and add separate confirmed "detach custom domains" step before delete
- [x] Cloudflare: billing-period usage meters (CPU time, requests, today, est. extra cost, heaviest Workers) + per-Worker usage on rows
- [x] GitHub: per-repo purpose verdict (live/elsewhere/active/dormant/cleanup) with delete advice + "Cleanup candidates" filter
- [x] WordPress: per-check results (one failure no longer hides the rest), drafts/pending/users/latest-post counts, needs-attention list, wp-admin shortcuts, confirmed plugin toggles and comment approve/spam
- [x] WordPress: fleet table with filters/sort, saved last checks (refresh only after 6 h), 3–4 sites at a time; plugin updates compared with WordPress.org; server check for WordPress/PHP version, https redirect, noindex, robots, sitemap
- [x] Trends: drop invalid/future dates, merge syndicated copies (same headline+publisher+day) keeping all providers
- [x] Audience: no fake "0 change" from one reading; Publer key refusals shown clearly
- [x] Mentions: source-type filter, "new since last visit", copy link; Audience: Publer reach/engagement/views/clicks vs previous period, top posts, per-account stats
- [x] New Publer key saved and verified (4 workspaces, 27 accounts)
- [ ] Push to douphealth/mission-control-21072026 main when the owner says push

## Safe provider deletes (merged to main as cd379fa and deployed; waiting on admin + delete keys)
- [x] Row Delete buttons + one shared confirmation; server admin gate, dedicated delete keys, provider-confirmed success only, separate Pages cleanup, cross-device marks; 39 mocked-provider tests
- [ ] Set MC_ADMIN_PASSCODE or MC_ADMIN_EMAILS and delete keys (CLOUDFLARE_DELETE_TOKENS_JSON, GITHUB_DELETE_TOKENS_JSON) on the live host — needs the owner's keys
- [ ] Merge and deploy the PR — waits on owner approval

## Speed and capture reliability
- [x] Open Cloudflare and GitHub instantly from the last saved copy, refresh in background, clear owner copies on Lock
- [x] Verify voice capture with real Greek/English speech (word-perfect, 3–4 s)
- [x] Accept phone photos without a file type; never leave photo capture stuck; verify photo → tasks (~5 s)

## Household planning and comfortable navigation
- [x] Add owner-gated AI household checklist generation with review and explicit save
- [x] Expose saved text-size and contrast controls across sections
- [x] Add quick mobile Tasks/Finance access and restore section reading position
- [x] Test real AI generation → editable checklist → saved task/editor → Inbox reload; 140% text/high contrast phone/tablet and Tasks/Finance scroll restoration; 20 focused tests passed

## Cross-device readability
- [x] Improve populated task rows, boards, Finance and shared page controls without changing stored data
- [x] Check 22 loaded phone sections and key sections at 320/390/768/1366/1920px; task capture/editor/reload and 26 regression checks passed
- [ ] Verify populated owner-connected inventory and unlocked private records on every device — requires authorized inventory and private vault access; public layout checks do not verify these states

## Sidebar customization
- [x] Add saved section/category ordering, visibility and custom categories
- [x] Share layout with mobile directory and verify customization after reload — 17 focused tests pass; desktop and phone create/move/hide/show/rename/navigation/reload verified

## Google sync regression and shared usability
- [x] Validate configuration candidates and read native Cloudflare Google bindings
- [x] Replace sync setup dead-end with inline save-and-connect recovery
- [x] Retain related-section navigation on phones and sidebar scrolling
- [x] Test configuration recovery and check Google popup/setup and section navigation — 75 tests passed; setup and simulated consent checked; eleven phone sections render without page errors or document overflow
- [ ] Verify real Google Drive/Tasks/Calendar readback — needs an available OAuth client ID and Google consent

## Dashboard efficiency and quality
- [x] Unify task list/board scope, current-day counts and broader local search
- [x] Restrict bulk task actions to visible selections with pending guards and failure reporting
- [x] Preserve research provenance, exclude invalid/future dates and expose all research results
- [x] Refine shared dashboard hierarchy, controls and phone reading layouts
- [x] Verify task create → list/board → bulk completion → visible reload readback; check 12 sections at phone/tablet/desktop widths and research accuracy tests (42 tests pass)
- [ ] Verify live Trends research and remaining connected section workflows — requires usable provider responses and owner-authorized inventory; not covered by layout checks

## Family bulk actions and mobile menu
- [x] Add encrypted family bulk import with validation and preview, selected-record edits and confirmed deletion
- [x] Redesign mobile directory with favorites, category filters, clearer section rows and current-section state
- [x] Test encrypted bulk operations and verify phone/desktop workflows — 19 tests pass; bulk add/edit/delete and reload verified; favorites verified at 390px and 320px

## Mobile and private vault
- [x] Simplify mobile menu and improve touch controls across sections
- [x] Improve GitHub and Cloudflare phone layouts
- [x] Add passphrase-protected credential management with 1,500-entry import, search, bulk edit/delete and encrypted backups
- [x] Add protected family records for identity and banking details
- [x] Run security/import tests and verify mobile and desktop workflows
- [ ] Verify connected Cloudflare mobile inventory — current preview returns no connected inventory after owner unlock
- [ ] Deploy mobile/vault updates to external Cloudflare site — not deployed in this turn

## Standalone runtime
- [x] Remove Lovable-dependent cloud sync, auth prompts, and status UI
- [x] Remove Lovable runtime integrations from active app paths
- [x] Keep IndexedDB persistence, local snapshots, JSON export, and restore as the defaults
- [x] Replace the build plugin with the standard TanStack Start Vite plugin
- [x] Disable server email because standalone servers cannot access private browser records
- [x] Verify tests, type safety, and browser behavior

## Standalone account sync and deployment
- [x] Restore optional self-hosted account sync without Lovable runtime services
- [x] Preserve direct Google sign-in, Tasks, and Calendar synchronization
- [x] Replace the disconnected Google dead-end with guided save-and-connect setup
- [x] Stop unauthenticated Google requests and hydration warnings
- [x] Repair the repository's Cloudflare Pages deployment configuration
- [ ] Redeploy Cloudflare Pages and verify the target URL
- [ ] Verify local-only and signed-in workflows end to end

## Current
- [x] Connect GitHub + Cloudflare keys
- [ ] Upgrade GitHub & Cloudflare sections (filters, accuracy, management)
- [ ] Audit Trends, Mentions, Audience, Review, Findings, Captures, Reminders, Finance
- [ ] App-wide visual polish
- [x] Trends: GitHub Changelog feed falsely flagged as blocked (fixed)
- [x] Connect Google: friendly message when sign-in ID missing
- [ ] Google sync — waiting on user's Google OAuth Client ID
- [x] Mentions: DataForSEO connected, brand-stem search (results verified)
- [ ] Bring data from old device — user exports backup on old device, imports here
- [ ] Refined-dark visual polish pass, section by section
- [ ] Search Console (service account JSON) → SEO section
- [ ] Bing Webmaster (key saved) → SEO section
- [ ] Metricool (token saved, needs userId/blogId) → Audience section

## Vault recovery, calendar quota, family notes
- [x] Stop Google Calendar 403s at the source (stable overdue titles, direct updates, paced/capped writes, shared cool-down, shared reads)
- [x] Add recovery code + "Forgot passphrase" flow; tested protect → code → lock → recover → records readable
- [x] Bulk add family text as one Markdown note; tested save, reload, reveal, Tidy formatting
- [ ] Two-device live walk (laptop unlock → phone opens passwords without reload) — needs the owner's real devices
