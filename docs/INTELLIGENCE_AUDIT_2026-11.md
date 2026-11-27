# Intelligence audit and fixes: Trends, Mentions, Audience (November 2026)

This records what the 26 November 2026 audit found, what was fixed, what only the owner can decide, and what to build next. One agent found each finding, and a separate verifier then tried to refute it. Every fix was written test-first and adversarially reviewed. Where the review blocked a fix, it was repaired, and the integrated result was reviewed again before merging.

## Scale

- **Areas audited:** Trends, Mentions, Audience, the shared intelligence back end, and app-wide efficiency.
- **Findings:** 70 raised, 49 proven by executing code. 63 were confirmed and 1 stayed uncertain. 6 were refuted: 5 repeated the known CI baseline (fixed separately) and 1 did not apply to the Cloudflare deployment.
- **Severity:** of the 64 that survived, 12 were high, 32 medium and 20 low.
- **Fix work:** four fix branches with 52 must-fix items, four review repairs, and one integration pass with cross-area follow-ups.
- **Final review:** a final adversarial review of the integrated result (merge integrity, logic, Audience and email, and a browser pass) raised 27 findings. 26 survived verification, 4 of them blocking. All were fixed in three more test-first branches, and each branch was reviewed again and approved.
- **Verification on the final commit:**
  - Typecheck and lint are clean.
  - 1,274 of 1,275 tests pass; the one failure is the guard that needs your decision.
  - The production Cloudflare build succeeds.
  - A browser smoke test of Today, Trends, Mentions, Audience, Findings, SEO and Websites on desktop and phone showed no console errors.

## What changed

### Trends

- **Home "For you today":** relevance is no longer faked. It used to match substrings ("ai" in "said", "seo" in "Seoul"). Matches are now word-bounded and tied to each website's niche. Labels say exactly what matched:
  - "Matches GearUpToFit niche: running shoes"
  - "Mentions <site>"
  - "Matches your tracked topic" (only for topics on your enabled feed sources)
  - "Matches search/AI-visibility topic" (for the built-in SEO terms)
- **Site button on each card:** a story that matched one of your websites has a button that opens that site's SEO view. The page says which website it opened for and has a link to jump to that section.
- **Review priority:** relevance comes first, so a fresh but irrelevant story can no longer get the "high" badge.
- **Morning email, "Worth reading":** takes only active, unread, dated stories. It recomputes relevance when it is sent instead of trusting the score stored at collection.
- **Background refresh:** Trends, Mentions and Audience refresh when they are more than 6 hours stale, while the app is open on any page, so you no longer have to visit each section. Home and the 7am email stay current. Paid AI reranking never runs in the background.
- **Tracked topics:** a long tracked Research topic no longer breaks feed refresh for other sources.
- **Sources tab:** "Add sources for my websites" offers one Google News search per website niche, plus Search Engine Roundtable. Nothing is added silently.
- **Research:**
  - Words are stemmed and stop words ignored.
  - Results are ranked before truncation.
  - The same article from Google News and Bing is merged (by publisher name or publisher host).
  - Each result can be captured as a task, saved to Monitor or tracked as a topic.
  - The search survives navigating away, including which results you already saved or captured.
  - A story that retention already removed can still be saved or captured.
  - Google News and Bing copies dated either side of midnight show once.
- **Feed parsing:** feeds decode every HTML entity and emoji, read `content:encoded`, and parse CET/CEST/BST/AEST/IST dates. Undated stories are no longer hidden from the default view.
- **Source health:** failures name the real cause. A source with no feed pauses discovery for 24 hours, and your own "Refresh feeds" retries it immediately.

### Mentions

- **Every website watched:** all 23 portfolio websites have a watch rule, and a website you add gets its rule as soon as you save it.
- **Brand matching:** brands are matched the way people write them: joined ("plantastichaven"), hyphenated, or as the exact domain. A brand written as separate words ("Plantastic Haven") only counts as verified when the watch rule has an identifying anchor word. Otherwise it is kept as an unverified search hit behind the toggle. This stops ordinary headlines such as "Best Outdoor Misting Systems" from being reported as brand mentions.
- **Own sites and muted publishers excluded everywhere:** pages on your own sites, and publishers you muted, are hidden on Mentions and also on Home, in Findings and in the morning email.
- **Duplicates:** the same article found through Google News and Bing is stored once. Two different pages on one site that share a title, such as two videos, are kept apart.
- **Undated results:** they sort by when they were found and are labelled that way.
- **Scans:** scans run in parallel. Paid lookups are limited to one per rule per day across devices, and the cache time shown is the real one.
- **Scan report:** the report, including rejected candidates, persists after you leave the page.
- **Bulk triage:** select rows, then archive, restore or capture them in one step. Each row's evidence chip says exactly where it came from.

### Audience

- **Follower history:** there is one reading per profile per UTC day, with the same id on every device. Growth deltas appear, and two devices no longer cancel each other out. Readings older than 30 days are thinned to one per day, keeping the identity-verified one.
- **Social performance:** failures, including partial channel failures, are never cached, and Refresh forces new data. A timeout or an unreadable reply affects only the workspace it came from.
- **No false zeros:** a failed provider or channel is never shown as 0 or added into totals. An unknown Publer queue shows "—", and empty lists say when a provider could not be read.
- **Publer stats:** reach and engagement are paired with the posts they were measured on. Brand cards find their Publer workspace even when it is named differently. The combined chart no longer jumps when a channel's data begins.
- **YouTube:** shows growth when the change is bigger than YouTube's rounding.
- **Profile URLs:** URLs can be edited. Mobile, regional and tab URLs are accepted, and the platform is detected automatically. When you change a URL to a different account, the old account's numbers are no longer shown under it.
- **Morning email:** has an Audience line, for example "Audience: +240 followers vs a week ago". It is built only from identity-verified, like-for-like readings. Stale profiles and changes hidden by rounding are left out rather than guessed. The same handle on two platforms counts as two audiences.
- **Provider keys:** keys are read from the Cloudflare runtime as well as process.env. This also covers the AI gateway used by Smart Find, AI import and voice transcription.

### Security, reliability and speed

- **Access gate:** all intelligence server functions require Cloudflare Access or the owner passcode, like every other infrastructure function. This closes a path where a `*.pages.dev` alias could spend API and AI credits. When a refresh is refused, the toast says so. A refused attempt no longer marks feeds, rules or profiles as checked, so a locked device cannot pause collection on your other devices.
- **Sync journal:** each write records only the rows it changed. 200 seeded records caused 17,954 IndexedDB journal writes before and cause 200 now.
- **Bounded history:** archived items and read trend stories are pruned after 90 days, unreviewed trend stories after 180 days, and trend stories are capped at 2,000. Nothing you captured or linked to a Finding is pruned.
  - Archived mentions stay hidden permanently, even after you edit the watch rule or a provider returns the article under a different URL.
  - A pruned trend story stays blocked while any feed still lists it, and also while its feed is paused or failing.
- **Honest health and lighter background work:** Audience shows as healthy only when every profile is current. Background refreshes check only the rules and profiles that are stale.
- **Smaller reads:** Trends, Mentions, Findings and Today read only the rows they show, through the kind index. The unused WorkspacePulseBar, which was the last whole-table reader, is gone.
- **Faster pages:** opening a deep link no longer downloads the Today page. Print and Today-only stylesheets no longer block other pages.
- **CI:** it had been failing on main since at least 2026-11-21. It is green again apart from one guard that needs your decision (below).

## Decisions only you can make

1. **Lovable AI gateway versus the "standalone" rule: decided, option A (27 November 2026).** The AI gateway stays for Smart Find, the household checklist, AI import and voice transcription. The guard `cloud-resilience › ships no managed-service runtime except the AI gateway the owner chose to keep` now allows exactly two Lovable packages: `@lovable.dev/ai-gateway`, which may be loaded only from server functions or server modules, and the dev-only `@lovable.dev/vite-tanstack-config`. It forbids any application import of Supabase. `@supabase/supabase-js` stays in `package.json` because Lovable's generated files in `src/integrations/supabase` import them, and those files may only be changed in Lovable. To remove the package completely, turn off Lovable Cloud for this project in Lovable.
2. **Strategy for 13 newer websites.** Outdoor Misting, Web Marketing Books and the eleven `.shop`, `.site`, `.store` and `.online` properties have a niche but no goal or revenue model. They are listed as "awaiting strategy" in `portfolio-seed.test.ts`, and the test enforces the list once you fill them in.
3. **Cloudflare Access coverage.** Every hostname that serves the app, including `*.pages.dev` preview aliases, must be behind Access, or `MC_OWNER_PASSCODE` must be set. Intelligence refreshes refuse to run without one of them. This includes local development and Lovable previews.
4. **Brand anchors.** Add one or two identifying words to the watch rules of brands written as separate words, for example "Plantastic Haven" with the anchor "houseplant". Their mentions then count as verified instead of unverified search hits.
5. **Paid lookups.** DataForSEO mention lookups run only where `MC_ALLOW_PAID_INTELLIGENCE` is set. Keep it off unless you want paid coverage.
6. **Deploy the morning-email Worker.** GitHub has never deployed it: its only run, on 14 November, skipped because the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are not set. The email changes above (Audience line, honest "Worth reading", muted and own-site mentions hidden) reach your inbox only after the Worker is redeployed. Either add those two secrets, and the next push to `main` deploys it, or run `npx --yes wrangler@4.168.0 deploy --config workers/morning-briefing-cron/wrangler.toml` once from the repository root (the exact version the workflow uses; every pull request now bundles the Worker the same way). The deploy job now installs from `bun.lock`, because `package-lock.json` is out of sync and `npm ci` would fail.

## What to build next (ranked by leverage)

1. **Today's growth brief (AW-9).** Replace "For you today" with five ranked actions across Trends, Mentions and Audience. Each action names its website and has "Make task" and "Dismiss". This is the biggest productivity gain: one screen tells you what to do for traffic today.
2. **Unlinked mentions to link requests (MN-13).** Check each verified mention page for a link to your site. Unlinked ones become a "Request link" task, with a validation 14 days later. This turns mentions directly into backlinks.
3. **Per-site story clusters and content briefs (TR-15).** Group rising stories (3 or more publishers in 72 hours) per website and offer a content brief for the matching site.
4. **AI-answer citations (MN-14 / IN-9).** Record AI Overview presence from the SERP data you already fetch. Then add opt-in, weekly LLM-mention checks through DataForSEO, once the endpoint's fields are confirmed.
5. **Collection without opening the app (IN-7 phase 2).** Have the morning Worker collect feeds, mentions and audience once a day, and let the app pull the results using the same stable ids.
6. **Audience targets and post-to-idea (AU-13, AU-14).** Add a per-profile target and pace linked to its website, "Make content idea" from top posts, and a weekly cross-network summary.
7. **Pinterest through Metricool (AU-9), topic watches (IN-8), competitor PR-gap watch (MN-15).**
8. **Clean-up.** Retire the duplicate "Action queue" menu entry (AW-13). Merge the stacked theme token layers so the "sage" values apply (AW-11 step 3).

## Known limitations

- Feed discovery cannot tell an unreachable page from a page with no feed. Your own "Refresh feeds" retries paused sources.
- Tombstone rows merge across devices last-write-wins. Concurrent prunes on two devices usually write the same ids. Dated trend tombstones are kept until 180 days after publication, so the synced tombstone row is larger than before.
- A story you save from Research on a device that has not synced since it opened can be removed again by another device's earlier prune. Saving it again restores it.
- Two copies of one article that differ only by a feed parameter in the URL (for example `?rss=1`) may now show as two mentions.
- If you start a full Mentions scan or Audience refresh while a background refresh of only the stale items is running, yours joins that partial run. Press it again afterwards for a full pass.
- After you change a profile URL, the cut-off between the old and new account uses this device's clock. A clock running fast can hide the new account's first reading until the next refresh.
- A failed Social performance refresh clears the figures shown before it, rather than keeping them labelled as stale.
- The stricter niche rule can miss a few real matches written in reverse order (for example "shoes for running" for the niche "running shoes").
- Without a Google sign-in, a device that has finished a cloud sync can still refresh the email's tasks and collected data (owner passcode or Cloudflare Access), but not its calendar; a browser that never finished one sends nothing: the email keeps the 14 days last read with Google, then says "Calendar not refreshed since …". Reading calendars through their private iCal address, which would need no sign-in, was not built.
- Fresher web-search coverage for Mentions (DataForSEO Content Analysis and a time-window parameter) waits until those request shapes are confirmed in DataForSEO's documentation.

## Rollback

Every change sits in its own merge commit on `claude/awesome-planck-bnlq9g`. To undo one area without rewriting history, run `git revert -m 1 <merge commit>`. For example, revert the Mentions repairs and then the Mentions fixes. Never force-push: the branch is connected to Lovable. No database schema version, index or identity key was changed, so reverting leaves saved data readable.
