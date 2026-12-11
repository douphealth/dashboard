# Capability ownership matrix

Generated from `src/lib/controlRoom/capabilities.ts` (audited 2026-12-11) by `bun scripts/control-room-matrix.ts`. Edit the code, not this file.

Evidence levels: **receipts in repo** = committed run output proves it ran; **code only** = implemented, no proof it runs; **docs claim** = README says so, not verified. Nothing here was verified against live analytics.

| Capability | Owner | Duplicates (to retire or subordinate) | Data contract | Permission | Freshness | Evidence | Known failures |
|---|---|---|---|---|---|---|---|
| URL discovery, indexability and Google/Bing verdicts | `index-engine` | `growthscribe-os`: Reports page health from its own Supabase copy | Index Engine KV summary + site:<domain> tables (evidence_schema 2) | read-only | Daily full run on the owner's PC; table_at per site | docs claim | Runs only while the owner's Windows PC is on; hosted runner is off (hosted-runner.yml gated by vars.HOSTED_RUNNER)<br>9 daily runs died in November 2026 (README); run reaper added 30 Nov |
| URL Inspection API quota | `index-engine` | `aeo-optimization`: Inspects the same properties (787 URLs inspected by both within 7 days, 30-day window)<br>`amazon-optimization`: Up to ~1,900 inspections per property; publishes no claims, so index-engine cannot count them | portfolio-coord/1 kind=inspect + dashboard quota_ledger | writes autonomously (scheduled) | Per run | receipts in repo | quota_ledger.external is never written (sibling spend not recorded)<br>Amazon claims invisible (no data/coord) |
| IndexNow and Bing URL submission | `index-engine` | `aeo-optimization`: Daily Bing submissions and IndexNow (1,912 URLs submitted by both over 30 days)<br>`amazon-optimization`: IndexNow<br>`growthpilot-ai`: IndexNow on by default | portfolio-coord/1 kind=bing\|indexnow | writes autonomously (scheduled) | Per run | receipts in repo | Three to four engines submit the same URLs |
| Post edits (titles, meta, content, schema) | `aeo-optimization` | `amazon-optimization`: 812 claims_rewritten saves on gearuptofit.com (4 and 7 Dec 2026)<br>`alexios-hermes-control-plane`: Writes title/content via /wp-json/wp/v2; STAGING writes not gated<br>`hermes-config-001`: Hermes cron monetization writer and bulk rewrite on the same sites<br>`wise-scribe-engine-d79d3d82`: Browser tool with WordPress app passwords<br>`sota-god-mode-003-love`: Browser tool with WordPress app passwords | portfolio-coord/1 kind=edit (only aeo publishes it) | writes autonomously (scheduled) | Hourly (aeo) | receipts in repo | 226 posts edited by both aeo and amazon in 30 days; 749 gearuptofit posts re-saved 1-9 Dec (index-engine content_churn)<br>No shared lock honoured by all writers; amazon and Hermes publish no claims |
| Internal links | `index-engine` | `aeo-optimization`: Also writes internal links<br>`internal-link-automation`: Suggests links; stores WordPress passwords behind an allow-all policy<br>`backlink-command-center`: Suggestions only | Index Engine link_proposals (D1) with approve/undo | proposes (owner approves) | Per run | docs claim | gearuptofit.com and affiliatemarketingforsuccess.com have no WordPress password on the PC (9 Dec 2026) |
| Noindex, 301 and consolidation | `index-engine` | `aeo-optimization`: prune_noindex enabled on 4 sites (no write yet) | Index Engine prune_proposals (D1), owner approval | writes after approval | Per run | docs claim | Seven gearuptofit pages with 246-762 impressions were noindexed (found 9 Dec 2026) |
| Intervention measurement (ledger, holdout, DiD) | `index-engine` | `alexios-hermes-control-plane`: outcomes.py: absent GSC rows become zeros; baseline not finalized; no controls<br>`traffic-growth-engine`: Prototype experiments table without controls; nothing creates experiments | intervention.v1 + summary.results.ledger / summary.experiment | read-only | Cells due at t+H+3 days | code only | ledger/results: an absent after-window row reads as 0 with no empty-response guard<br>Interventions and the full ledger live only in the PC's SQLite |
| Affiliate optimisation and product boxes | `amazon-optimization` | `basic-app-canvas`: AmzWP Automator (canonical of 8 AmzWP variants)<br>`sublime-cherish-zenith`: Separate AmzWP rewrite with server-side AI | None shared | writes autonomously (scheduled) | Scheduled runs | receipts in repo | Repo and data/ folder are public although the dashboard is behind Access |
| Backlink outreach | `backlink-command-center` | none | None shared | writes autonomously (scheduled) | Daily (cap 12 emails) | receipts in repo | 161 contacted, 0 links won (committed counts)<br>Search Console and Bing keys missing |
| Long-form content generation | `unassigned` | `growthscribe-os`: Canonical of its family<br>`sota-god-mode-003-love`: WP Content Optimizer Pro<br>`edit-ace-engine`: Cycle AI content operations<br>`wise-scribe-engine-d79d3d82`: Authority Engine | None shared | writes after approval | On demand | code only | Four overlapping writers with no shared claim format; owner decision needed |
| Cross-engine claims, leases and cooldowns | `index-engine` | `aeo-optimization`: Authored portfolio-coord/1; publishes claims + overlap reports<br>`amazon-optimization`: ACE shared URL lock (ace-locks branch) | contracts/portfolio-coord.v1, lease.v1, intervention.v1, runner-lease.v1 | read-only | aeo hourly; index-engine coord-publish not yet running | receipts in repo | index-engine publishes no data/coord (coord-publish needs DASHBOARD_URL and ENGINE_TOKEN secrets)<br>Four lock/claim mechanisms; no engine honours all of them<br>A missing sibling file (404) is read as 'nothing to coordinate' by index-engine |
| Repository, deployment and search-performance inventory | `mission-control-21072026` | `mission-control`: Older copy<br>`my-new-mission-control-center`: Early SPA<br>`alexios-mission-control`: Early SPA<br>`growthscribe-os`: Its own growth command center | Owner-gated server functions (Cloudflare Access / owner passcode) | read-only | On open, cached 10-30 min | code only | GitHub tokens lack Actions: read (AUTONOMY_AUDIT_2026-11)<br>Morning-briefing Worker never deployed (secrets unset) |

## Repository inventory (104 repos, audited 2026-12-11)

### Indexation (1)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `index-engine` | engine | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | https://index-engine-dashboard.papalexios.workers.dev/ (200) |

### AEO/SEO (4)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `aeo-optimization` | engine | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | https://aeo-optimization.pages.dev/ (200) |
| `internal-link-auto-love` | tool | variant of `internal-link-automation` | - | none |
| `internal-link-automation` | tool | active | - | none |
| `traffic-growth-engine` | engine | active | - | none |

### Content (11)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `ai-image-engine-001-lovable` | tool | variant of `ai-Image-Engine-lovable` | - | none |
| `ai-Image-Engine-lovable` | tool | active | - | none |
| `ai-image-engine-love` | tool | variant of `ai-Image-Engine-lovable` | - | none |
| `edit-ace-engine` | tool | active | - | none |
| `growthscribe-os` | tool | active | - | https://growthscribe-os.papalexios.workers.dev/ (200) |
| `growthscribe-os-1` | tool | variant of `growthscribe-os` | - | none |
| `sota-god-mode-003-love` | tool | active | affiliatemarketingforsuccess.com | https://f50cc153.sota-god-mode-antigravity-002.pages.dev/ (200) |
| `sota-god-mode-014-love` | tool | variant of `sota-god-mode-003-love` | affiliatemarketingforsuccess.com | none |
| `surgical-seo-suite` | tool | variant of `wise-scribe-engine-d79d3d82` | - | none |
| `wise-scribe-engine` | tool | variant of `wise-scribe-engine-d79d3d82` | - | none |
| `wise-scribe-engine-d79d3d82` | tool | active | - | none |

### Affiliate (11)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `amazon-optimization` | engine | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | https://commission-engine.papalexios.workers.dev/ (200) |
| `amazon-product-box` | tool | variant of `AmzWP-006-love` | affiliatemarketingforsuccess.com | none |
| `AmzWP` | tool | variant of `basic-app-canvas` | affiliatemarketingforsuccess.com | none |
| `AmzWP-001` | tool | variant of `basic-app-canvas` | affiliatemarketingforsuccess.com | none |
| `AmzWP-004` | tool | variant of `basic-app-canvas` | affiliatemarketingforsuccess.com | none |
| `AmzWP-006-lovable` | tool | variant of `basic-app-canvas` | affiliatemarketingforsuccess.com | none |
| `AmzWP-006-love` | tool | variant of `basic-app-canvas` | affiliatemarketingforsuccess.com | none |
| `basic-app-canvas` | tool | active | affiliatemarketingforsuccess.com | https://basic-app-canvas.lovable.app/ (200) |
| `newAmzWP-006-lovable` | tool | variant of `AmzWP-006-lovable` | affiliatemarketingforsuccess.com | none |
| `sublime-cherish-zenith` | tool | active | - | none |
| `sublime-cherish-zenith-4d8c3c83` | tool | variant of `sublime-cherish-zenith` | - | none |

### Backlinks (1)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `backlink-command-center` | engine | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | https://backlink-command-center.pages.dev/ (200) |

### AI Orchestration (7)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `ai-seo-orchestrator-001` | tool | active | - | none |
| `ai-seo-orchestrator-001-love` | tool | variant of `ai-seo-orchestrator-001` | - | none |
| `alexios-hermes-control-plane` | engine | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | none |
| `hermes-agent` | fork | fork | - | none |
| `hermes-config-001` | config | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | none |
| `openclaw-config` | config | variant of `openclaw-config-001` | - | none |
| `openclaw-config-001` | config | active | - | none |

### Publishing (7)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `growthpilot-ai` | engine | active | - | none |
| `Lovable2WP` | tool | active | - | https://design-dragonfly-desk.lovable.app/ (200) |
| `quiz-forge-ai-pro` | tool | active | - | https://quiz-forge-ai-pro.pages.dev/ (200) |
| `social-harbor-compass` | tool | active | - | none |
| `social-media-co-pilot-love` | tool | active | affiliatemarketingforsuccess.com | none |
| `wp-html-snippet-love` | tool | active | - | none |
| `wp-quiz-forge-love` | tool | variant of `quiz-forge-ai-pro` | - | none |

### Website Apps (54)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `affiliatemarketingforsuccess` | site | active | affiliatemarketingforsuccess.com | https://affiliatemarketingforsuccess.com/ (200) |
| `affiliatemarketingforsuccess-app` | app | active | affiliatemarketingforsuccess.com | none |
| `awesome-spiritual-calculators` | fork | fork | mysticaldigits.com | none |
| `body-recomp-os-guru` | app | variant of `body-recomp-os-guru-7c1356da` | gearuptofit.com | none |
| `body-recomp-os-guru-7c1356da` | app | active | gearuptofit.com | https://fitness-plan.gearuptofit.com/ (200) |
| `body-recomp-os-guru-cb7e904e` | app | variant of `body-recomp-os-guru-7c1356da` | gearuptofit.com | none |
| `border-cover` | site | active | bordercover.shop | https://bordercover.shop/ (200) |
| `border-wise` | site | active | borderwise.online | https://borderwise.online/ (200) |
| `buy-once` | site | active | buyonce.site | https://buyonce.site/ (200) |
| `cabin-volt` | site | active | cabinvolt.shop | https://cabinvolt.shop/ (200) |
| `carrier-index` | site | active | - | none |
| `check-the-tag` | site | active | checkthetag.shop | https://checkthetag.shop/ (200) |
| `claw-compass` | site | variant of `claw-skills-hub` | openclaw-skillshub.com | none |
| `claw-skills-hub` | site | active | openclaw-skillshub.com | https://openclaw-skillshub.com/ (200) |
| `daily-table-nutrition` | app | active | gearuptofit.com | https://daily-table.gearuptofit.com/ (200) |
| `efficientgptprompts-emergency-home` | site | active | efficientgptprompts.com | https://efficientgptprompts.com/ (200) |
| `family-nutrition-os` | app | outside portfolio | - | none |
| `fix-or-refund` | site | active | fixorrefund.shop | https://fixorrefund.shop/ (200) |
| `foodscan` | app | active | gearuptofit.com | https://food-scan.gearuptofit.com/ (200) |
| `form-beauty-studio` | app | active | imagealchemy.app | https://imagealchemy.app/ (200) |
| `frenchie-care-compass` | app | active | frenchyfab.com | https://care-plan.frenchyfab.com/ (200) |
| `frenchie-care-compass-9e1d4a9a` | app | variant of `frenchie-care-compass` | frenchyfab.com | none |
| `frenchyfab` | site | active | frenchyfab.com | https://frenchyfab.com/ (200) |
| `gearup-flow-master` | site | active | gearuptofit.com | https://gearuptofit.com/ (200) |
| `gearuptofit` | site | variant of `gearup-flow-master` | gearuptofit.com | none |
| `gearuptofit-body-recomp-os-guru` | app | variant of `body-recomp-os-guru-7c1356da` | gearuptofit.com | none |
| `gearuptofit-homepage` | site | variant of `gearup-flow-master` | gearuptofit.com | none |
| `gearuptofit-runmatch-ai-buddy` | app | variant of `runmatch-ai-buddy-1282c193` | gearuptofit.com | none |
| `gearuptogrow` | site | active | gearuptogrow.com | https://gearuptogrow.com/ (200) |
| `grow-stack-engine` | app | variant of `grow-stack-engine-945df4aa` | gearuptogrow.com | none |
| `grow-stack-engine-4ae1d6eb` | app | variant of `grow-stack-engine-945df4aa` | gearuptogrow.com | none |
| `grow-stack-engine-945df4aa` | app | active | gearuptogrow.com | https://grow-plan.gearuptogrow.com/ (200) |
| `image-alchemy-pro` | app | variant of `form-beauty-studio` | imagealchemy.app | none |
| `mice-solver-pro` | app | active | micegoneguide.com | https://elimination.micegoneguide.com/ (200) |
| `micegoneguide` | site | active | micegoneguide.com | https://micegoneguide.com/ (200) |
| `mystic-blueprint-maker` | app | active | mysticaldigits.com | https://blueprint.mysticaldigits.com/ (200) |
| `mystical-digits` | site | archived | mysticaldigits.com | https://mysticaldigits.com/ (200) |
| `neural-prompt-coach` | app | active | efficientgptprompts.com | https://promptgrade.efficientgptprompts.com/ (200) |
| `nutri-match-wiz` | app | active | gearuptofit.com | https://gearuptofit.com/supplement-match/ (200) |
| `nutri-match-wiz-1eb55346` | app | variant of `nutri-match-wiz` | gearuptofit.com | none |
| `offramp` | site | active | - | https://offramp-xkm.pages.dev/ (200) |
| `plantastic-haven-pro` | app | variant of `plantastic-haven-pro-8e23ae56` | plantastichaven.com | none |
| `plantastic-haven-pro-8e23ae56` | app | active | plantastichaven.com | https://procare.plantastichaven.com/ (200) |
| `plantastichaven` | site | active | plantastichaven.com | https://plantastichaven.com/ (200) |
| `runmatch-ai-buddy` | app | variant of `runmatch-ai-buddy-1282c193` | gearuptofit.com | none |
| `runmatch-ai-buddy-1282c193` | app | active | gearuptofit.com | https://gearuptofit.com/shoe-finder/ (200) |
| `runmatch-ai-buddy-c4c42964` | app | variant of `runmatch-ai-buddy-1282c193` | gearuptofit.com | none |
| `signal-room` | site | active | signalroom.store | https://signalroom.store/ (200) |
| `solar-payback` | site | active | solarpayback.shop | https://solarpayback.shop/ (200) |
| `stain-solver` | site | active | stainsolver.shop | https://stainsolver.shop/ (200) |
| `stop-that` | site | active | stopthat.shop | https://stopthat.shop/ (200) |
| `tender-atlas` | site | active | tenderatlas.shop | https://tenderatlas.shop/ (200) |
| `wrist-wonderland-hub` | app | active | gearuptofit.com | https://gearuptofit.com/watch-match/ (200) |
| `wrist-wonderland-hub-460cce97` | app | variant of `wrist-wonderland-hub` | gearuptofit.com | none |

### Operations (8)

| Repo | Role | Lifecycle | Sites | Verified URL |
|---|---|---|---|---|
| `alexios-mission-control` | ops | variant of `my-new-mission-control-center` | - | none |
| `alexios-portfolio` | site | active | - | https://alexios-portfolio.pages.dev/ (200) |
| `autonomous-website-sales-engine` | engine | outside portfolio | - | none |
| `connect-your-code` | tool | active | - | none |
| `goal-forge-ai-love` | tool | outside portfolio | - | none |
| `mission-control` | ops | variant of `mission-control-21072026` | - | none |
| `mission-control-21072026` | ops | active | gearuptofit.com, affiliatemarketingforsuccess.com, plantastichaven.com, gearuptogrow.com, mysticaldigits.com, frenchyfab.com, micegoneguide.com, efficientgptprompts.com, openclaw-skillshub.com | https://mission-control-21072026.pages.dev/ (200) |
| `my-new-mission-control-center` | ops | variant of `mission-control-21072026` | - | https://my-new-mission-control-center.pages.dev/ (200) |

