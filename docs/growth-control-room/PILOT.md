# Pilot: gearuptofit.com + affiliatemarketingforsuccess.com

## Baseline captured 2026-12-11 (live reads only)

| Signal | gearuptofit.com | affiliatemarketingforsuccess.com | Source |
|---|---|---|---|
| Homepage | HTTP 200 | HTTP 200 | control-room deployment check |
| Posts edited by two engines within 3 days | 15 | 11 | aeo-optimization `data/coord/report/<domain>.json` (2026-12-11) |
| URLs submitted by two engines (aeo window) | 478 | 120 | same report |
| Engines publishing edit claims | aeo-optimization only | aeo-optimization only | `portfolio-coord/1` files |
| Coordination verdict | uncoordinated | uncoordinated | control room |
| Google clicks/impressions, 28 d final | **not observed** | **not observed** | needs the Index Engine read token. Recorded on first connection, not estimated here |
| Eligible URLs indexed | **not observed** | **not observed** | same |

## Week 0: stop the churn (needs owner approval; no code here changes it)

1. Confirm **one edit owner per site** (proposed: aeo-optimization, the only engine that publishes claims). Pause scheduled post edits from amazon-optimization, the Hermes cron rewrite and the Hermes control plane on these two domains.
2. Confirm **one submitter**: Index Engine for IndexNow/Bing/Inspection. Turn the others off for these domains.
3. Deploy the Index Engine READ_TOKEN branch and connect the control room (RUNBOOK steps 1–2). Record the first finalized 28-day window as the baseline row in this file.

## Weeks 1–8: at most 3 interventions per week

- Take the top 3 from **Today**, in tier order. Each names its owner engine and validation.
- Each intervention gets a ledger row in Index Engine (`executed_at`, kind, URL). Matched untouched pages on the same site act as controls (Index Engine holdouts).
- Read outcomes only on **finalized** GSC windows: 7, 14, 28 and 56 days after `executed_at`, excluding the most recent 3 days. A window with missing days is "incomplete", never zero.

## Success and stop rules

- Success: a positive difference-in-differences against the holdout arm at 28 d, with the CI excluding 0, in more than one kind of intervention.
- Stop an intervention kind if its 28-day effect is negative with the CI excluding 0, or if it causes an indexation regression (eligible indexed % down by more than 2 points).
- Expand to the other seven sites only after the pilot has two complete 28-day readings.
