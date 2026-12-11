# ADR-001: Host the Growth Control Room in mission-control-21072026

- Status: accepted (branch `claude/jolly-volta-2puswq`, not merged, not deployed)
- Date: 2026-12-11
- Scope: one control room over all `douphealth` repositories, with live oversight. No new app, database, scheduler or orchestration layer.

## Context

The 2026-12-11 audit covered 104 `douphealth` repositories. It read code and docs, plus one live HTTP check per deployment URL. It did not read live analytics or full run histories. Findings that drive this decision:

- At least five "mission control" variants exist (`mission-control`, `alexios-mission-control`, `mission-control-21072026`, `growthpilot-ai`, `growthscribe-os`), plus several dashboards per engine. One more app would be one more overlapping view.
- Four engines write to the same WordPress sites. On gearuptofit.com, aeo-optimization and amazon-optimization edited 226 posts in common, and 749 posts were rewritten between 1 and 9 Dec. aeo's own report on 2026-12-11 counts 15 posts edited by two engines within 3 days and 478 URLs submitted twice. Only aeo-optimization publishes `portfolio-coord/1` claims.
- Index Engine is the most complete evidence engine. It covers URL state, final-GSC windows, a ranked work list, a measurement ledger and holdouts. But it runs on the owner's PC, its dashboard has no read-only credential, and it is a Worker built for one engine.

## Decision

Host the control room as one section ("Growth control room", Growth group) of `mission-control-21072026`. It reads existing sources and writes nothing.

| Source | How it is read | Owner of the data |
|---|---|---|
| GitHub (repos, latest default-branch run) | Existing `GITHUB_PORTFOLIO_TOKENS_JSON` fine-grained token, Metadata + Actions read | GitHub |
| Deployment URLs | GET of registry URLs only (no user-supplied URLs, no SSRF) | each repo |
| Index Engine evidence | New `INDEX_ENGINE_READ_TOKEN`, GET-only bearer on the owner routes | `index-engine` |
| Engine coordination | Public `portfolio-coord/1` files on raw.githubusercontent.com | each engine |

## Why this host

1. **Auth already exists and fails closed.** It uses a Cloudflare Access JWT or the owner passcode (`requireCloudflareViewer`), and the live site sits behind Access (verified 2026-12-11). An access-gate test proves that every new server function refuses before touching a collector.
2. **The integrations exist.** GitHub multi-account tokens, the Cloudflare and GSC adapters, the `private:` snapshot cache that is wiped on owner Lock, and the runtime-env coverage test that keeps secrets out of the client bundle.
3. **It already has a Growth group and the owner's daily workflow.** So no new URL to remember and no second login.
4. **It is tested.** `bun run check` passes: 247 test files, 1,677 tests, lint 0 errors, and the Cloudflare build.

## Alternatives rejected

- **Index Engine dashboard as host.** Single-engine Worker, password-cookie auth, no repo inventory. Making it the portfolio hub would couple every engine to the PC runner. It stays the evidence owner. The control room reads it.
- **A new repository.** It would repeat the problem this brief is about.
- **`growthpilot-ai` / `growthscribe-os`.** They are a Lovable/Supabase stack with their own copies of page health and IndexNow submission. Both are listed as duplicates to retire, not to build on.
- **iframes of the engine dashboards.** The brief forbids them, and they show no provenance and no freshness.

## Consequences

- Index Engine needs one small change: a GET-only `READ_TOKEN`, on branch `claude/jolly-volta-2puswq` of `index-engine`. Until it is deployed, the Index Engine views say "Not connected" and give the exact fix. They never show zeros.
- The registry (`src/lib/controlRoom/registry.data.ts`) is the curated source for group, role and verified URLs. New GitHub repos show up as **Unclassified** on the next refresh, until they are added.
- Write actions stay in the engine that owns them. The control room recommends, at most 3 per weekly cycle. It links to the owner and names the validation. It never executes.
