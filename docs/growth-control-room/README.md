# Growth Control Room

One owner-only section of Mission Control (Growth → **Growth control room**) over every `douphealth` repository. It does not replace the engines: it shows what each one owns, whether it is alive, what the evidence says, and the next three interventions.

| Doc | What it holds |
|---|---|
| [CAPABILITY_MATRIX.md](CAPABILITY_MATRIX.md) | Owner, duplicates, contract, permission, freshness, evidence level and known failures per capability; repository inventory (generated from code) |
| [ADR-001-host.md](ADR-001-host.md) | Why `mission-control-21072026` hosts it, and the alternatives rejected |
| [SECURITY.md](SECURITY.md) | Auth, write surface (none), credentials, and security findings outside this change |
| [RUNBOOK.md](RUNBOOK.md) | Turning it on, verifying, daily use, troubleshooting |
| [ROLLBACK.md](ROLLBACK.md) | How to hide or revert it |
| [PILOT.md](PILOT.md) | GearUpToFit + Affiliate Marketing for Success: baseline, freeze, and measurement plan |

## Branches (not merged, not deployed)

| Repository | Branch `claude/jolly-volta-2puswq` |
|---|---|
| `mission-control-21072026` | This control room, its tests and these docs |
| `index-engine` | `READ_TOKEN` (GET-only bearer). Measurement: final GSC data, an empty or cut-short window stays due instead of scoring 0, site-wide swings left out of effects, no traffic verdict over unread days |
| `alexios-hermes-control-plane` | `outcomes.py`: no zeros for missing data, finalized baselines, per-window status, migration 004; mutations without a measurable baseline are skipped |

## Why the engines have not produced growth (audit 2026-12-11, code + docs + one live read)

Confidence labels: **confirmed** = committed receipts or a live read; **likely** = code path, no run proof.

1. **Engines overwrite each other (confirmed).** aeo-optimization and amazon-optimization edited 226 of the same gearuptofit.com posts. 749 posts were rewritten between 1 and 9 Dec. aeo's live overlap report (2026-12-11) counts 15 posts edited by two engines within 3 days on gearuptofit.com, and 11 on AMFS. Hermes cron and the Hermes control plane also write titles and content. With no single writer per URL, no change can be attributed and pages churn.
2. **Quota is spent several times over (confirmed).** IndexNow and Bing submissions from 3–4 engines (478 gearuptofit.com URLs submitted twice in aeo's window). URL Inspection is run by index-engine, aeo and amazon on the same properties.
3. **The evidence engine is the least connected writer (confirmed).** Index Engine has the best measurement, but it runs on the owner's PC (the hosted runner is off). It has no working WordPress login for gearuptofit.com or AMFS, and publishes no coordination claims.
4. **Measurement turns missing data into zero (confirmed in code).** Index Engine `ledger.py`/`results.py` score absent after-window rows as 0, and `traffic.py` zero-fills days. Hermes `activities/outcomes.py` returns all-zero metrics on empty GSC responses and measures against non-final data. Effects are biased, so "nothing works" and "everything works" are both unproven.
5. **Off-page effort has no result yet (confirmed).** backlink-command-center contacted 161 prospects and won 0 links.
6. **Dead weight (confirmed).** traffic-growth-engine is a prototype with no runs. There are about 20 duplicate Lovable variants (see the matrix).

## Prioritisation used by the action list

Technical/indexation blockers → recovery of search equity → existing pages with demand → content and internal links → AI discoverability → monetization. At most 3 per weekly cycle (`DEFAULT_WEEKLY_INTERVENTIONS`). Work on an uncoordinated domain is marked **blocked** until a single edit owner is confirmed.
