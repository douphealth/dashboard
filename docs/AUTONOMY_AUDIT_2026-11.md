# Autonomy and efficiency audit and fixes (November 2026)

This records the 27 November 2026 audit of what kept Mission Control from running on its own, quickly and correctly, and what was done about it.

Five investigators each worked one lens and proved their findings by running code: background jobs, the signal-to-action loop, measured runtime cost, failing quality gates, and the ops pipeline. An independent verifier then tried to refute every finding. All 45 findings held up: 4 critical, 17 high, 16 medium and 8 low.

The fixes ran in four parallel tracks, each on its own branch. Every fix was written test-first and adversarially reviewed, and repaired where the review blocked it. A final review then exercised the merged result end to end. It found 11 more issues, mostly where the tracks interact; the most serious was a signed-out device whose automatic work could undo a decision made on another device. Those were fixed and reviewed the same way. The last review found two more instances of the same risk, also fixed.

Rule that came out of this: background work on stable-id records (findings, site-health issues, fix checks, collected stories and mentions) is fill-only until the cloud has the record. A device whose copy may be old therefore never overrides what you decided elsewhere.

## The true bottlenecks (before)

1. **The morning email could not run without you, and could not even deploy.**
   - The Worker's config used a `tsconfig` path that only worked from one folder, so the documented deploy command failed to build.
   - The GitHub deploy job had never deployed, because its secrets are not set. It showed green anyway.
   - A missing or mismatched secret silently did nothing, and nothing told you the email had not gone out.
2. **Nothing happened while the app was closed.**
   - Trends, Mentions, Audience, site checks and search data were collected only in an open browser tab.
   - The email's data copy refreshed only from the Today page.
   - After 3 days without opening the app the email lost the calendar and new mentions; after 7, the audience line too.
3. **Signals never became actions on their own.**
   - Findings existed only after a manual Scan click.
   - The findings engine could not safely be automated: it never cleared old findings, rewrote every finding, used random ids and duplicated active ones.
   - Search Console and Bing drops, WordPress problems, Cloudflare build failures and audience changes had no path to a finding at all.
4. **Website WordPress and hosting passwords were stored and cloud-synced in plain text**, including into the email's server copy.
5. **Every edit re-uploaded the whole dataset, and every open re-downloaded and re-checked it.** The startup catalog bootstrap also repeated on every open, and Today recomputed its intelligence feed about 10 times per change.
6. **The browser quality gate had been red since 4 November.** Stale checks hid real regressions, and they ran only after the CI checks were repeated a second time.
7. **Missing or stale data produced a confident "clear day" email.** Failures of the email, the data copy or collectors never reached Today or the email.

## What runs on its own now

- **The email sender.**
  - It builds from the repository root, and a dry-run build gates every pull request.
  - It runs every quarter hour and writes a heartbeat on each run.
  - It records a secret mismatch as such instead of silently skipping.
  - Today and Settings say when it has not checked in.
- **Unattended collection.**
  - After the email, each Worker run spends a small subrequest budget on due jobs: feeds and mentions every 6 hours (only stale rules), audience every 24 hours, and a daily site-health probe (down, noindex, robots.txt, sitemap, https). Bing data is collected when its key is set on the Worker.
  - Results are sealed in KV. The app pulls them when opened and merges them with the same stable ids it uses itself, so nothing duplicates and archived items stay archived.
  - The email includes them even if the app was never opened.
- **The email's data copy.**
  - It refreshes from any page and after each successful cloud sync, and is merged rather than overwritten.
  - A new or stale device cannot replace your real records, and deletes win.
  - It holds only what the email reads: no passwords, secrets, notes, credentials or vault keys.
  - The calendar covers 14 days.
  - A missing, unreadable or old copy is stated first in the email and never reads as a clear day.
- **Findings.**
  - A background sweep runs at most every 30 minutes, single-flight and with a cross-tab lock. It turns these signals into findings with stable ids:
    - verified mentions, with the website and a "reply, amplify or request a link" action;
    - trend and SEO issues, Search Console and Bing drops;
    - WordPress noindex, robots, sitemap, https, reachability and plugin updates;
    - failed or stuck Cloudflare builds (this app included);
    - audience changes, failing integrations, and overdue payments.
  - Findings clear themselves when fresh, complete evidence says the problem is gone.
  - At most 10 new findings are added per pass, and unchanged evidence writes nothing.
  - Findings show on Today and in the email, and SEO actions become tasks on Today.
  - Fixes are validated automatically.
- **Reminders** reach you from a background tab where browser notifications are allowed, and through Google Calendar popups on phones. Google Tasks and Calendar auto-sync runs again.

## Efficiency

- **Cloud sync** uploads only changed records, and skips re-downloading and re-checking data that is proven unchanged.
- **The startup bootstrap** runs only when the catalog, websites or seeded tables changed, or once a week.
- **Today** computes its feed once per change instead of about 10 times, and lists read tasks once rather than through four separate cursor scans.
- **First load**:
  - Static assets no longer pass through the Pages Function: `_routes.json` went from 99 truncated rules to 7.
  - Opening a page no longer waits for local storage to open before its code starts downloading.
  - Icons are split out.
  - The startup download is held to a budget in CI: currently 46 files and 1.03 MB, against a budget of 60 files and 1.2 MB.
- **Version history** no longer copies and deserializes the whole database to prune or save automatic versions.
- **Wasted calls on open**, such as the voice engine check and the calendar connector status, are gone or cached.

## Security and correctness

- **Website passwords.** WordPress and hosting passwords are encrypted with the vault key. Existing plaintext is encrypted when you unlock the vault, and a device without a vault says so.
- **Credential import.**
  - Two-password accounts are no longer duplicated.
  - A sparse row cannot crash the Credentials page.
  - Unknown secret-named fields are refused instead of being stored in plain text.
- **Retired digest.** The old Supabase/Resend digest route, which revealed configuration on an unauthenticated GET, is removed, along with its hourly workflow.
- **Runtime settings.** Every server setting the live site reads is listed for the Pages runtime.
- **Browser checks.** Every check now passes on Chromium and WebKit; on `main`, 14 had been failing. Application quality runs only the browser checks; CI runs typecheck, lint, tests, the budget-enforced Cloudflare build and the Worker build.

## What only you can do (in order)

1. **Make the email sender live.**
   - Add these GitHub repository secrets:
     - `CLOUDFLARE_API_TOKEN`, with Workers Scripts Edit and Workers KV Storage Edit.
     - `CLOUDFLARE_ACCOUNT_ID`.
     - `DIGEST_CRON_SECRET`, with exactly the same value as on the Pages project. The deploy job copies it to the Worker.
   - The next push to `main` then deploys the Worker. Alternatively, run once from the repository root:
     - `npx --yes wrangler@4.168.0 deploy --config workers/morning-briefing-cron/wrangler.toml`
     - `npx --yes wrangler@4.168.0 secret put DIGEST_CRON_SECRET --config workers/morning-briefing-cron/wrangler.toml`
2. **Set `MC_OWNER_PASSCODE` on the Cloudflare Pages project** (or put the site behind Cloudflare Access), and enter the passcode once on each device you use. Several features run only with it:
   - pulling the Worker's results;
   - refreshing the email copy without a Google sign-in;
   - background Cloudflare, Search and WordPress checks.
3. **Unlock the private vault once on each device**, so website passwords are encrypted in place. Then **change your WordPress admin and hosting passwords**: they were synced in plain text before, and Google Drive keeps old revisions of the sync file.
4. **Optional Worker keys** for unattended audience and Bing data. Set each with `npx --yes wrangler@4.168.0 secret put <NAME> --config workers/morning-briefing-cron/wrangler.toml`:
   - `YOUTUBE_API_KEY`, `X_BEARER_TOKEN`, `META_ACCESS_TOKEN`, `INSTAGRAM_BUSINESS_ACCOUNT_ID`
   - `BING_WEBMASTER_API_KEY` (and `_2`)

   Leave `MC_ALLOW_PAID_INTELLIGENCE` unset unless you want paid DataForSEO lookups.
5. **Allow browser notifications** for the site once on each computer, and keep Google Calendar notifications on for your phone.
6. **Open the app signed in to Google at least once every 14 days.** Search Console and the calendar can only be read with your sign-in, because the app may not hold Google Cloud secrets.
7. **Optional clean-up:**
   - Ask Lovable to unschedule the Supabase job `mission-control-daily-digest`. It now calls a removed route.
   - Delete the unused GitHub secret `MISSION_CONTROL_DIGEST_CRON_SECRET`.
   - Require the CI and Application quality checks in branch protection for `main`.

## Deliberately not done

- **Unattended Search Console.** It needs a Google Cloud secret or Lovable, which the owner ruled out. It refreshes whenever the app is open and signed in.
- **Private iCal calendar feed.** It would keep the email's calendar working beyond 14 days without a sign-in. It is optional; ask for it if needed.
- **GitHub Actions results as findings.** They need a token with Actions read permission on this repository.
- **Compressed or delta sync files.** Devices on older builds and the email reader could not read them. The current change already removes the repeated downloads.
- **Lazy-loading the capture tools and the sidebar customiser** (about 190 KB). The phone Add button must keep opening the camera inside the tap.
- **Merging the three CI workflows into one and pinning the Bun version.**

## Rollback

Each track is one merge commit on `claude/awesome-planck-bnlq9g`. To undo one without rewriting history, run `git revert -m 1 <merge>`. Never force-push: the branch is connected to Lovable.

No Dexie schema version, index or identity key was changed. The new device-local rows (`syncMeta`) and the KV keys (`sender-heartbeat:v1`, `jobs-state:v1`, `collect-config:v1`, `collected:<job>:v1`, `records-snapshot:v2`) are additive, so a revert leaves saved data readable.
