# Runbook: Growth Control Room

## Turn it on (after approval to merge and deploy)

1. **Index Engine read token.** In `index-engine`, merge branch `claude/jolly-volta-2puswq` (adds `READ_TOKEN`), then:
   ```bash
   openssl rand -base64 36 | tr -d '\n' > /tmp/ie_read_token   # 48 chars
   cd dashboard && npx wrangler secret put READ_TOKEN --config wrangler.worker.jsonc < /tmp/ie_read_token
   # deploy: merging to main runs .github/workflows/deploy-dashboard.yml (or locally: npm run deploy)
   ```
2. **Same value on Mission Control.** Cloudflare dashboard → Pages → `mission-control-21072026` → Settings → Variables and Secrets → add the secret `INDEX_ENGINE_READ_TOKEN` (Production). Then `shred -u /tmp/ie_read_token`.
3. **GitHub token permissions.** The `douphealth` entry in `GITHUB_PORTFOLIO_TOKENS_JSON` needs **Metadata: read** and **Actions: read** on all repositories. Without Actions read, the CI badges stay "Unknown" and Connections says so.
4. Merge this branch and let the normal Pages build deploy it.
5. Open Mission Control → Growth → **Growth control room** → **Connections**. Expect four adapters: GitHub **Live**, Deployment checks **Live**, Index Engine **Live**, Coordination **Live** (or **Partial** with the exact reason).

## Verify

- The KPI strip shows Google clicks, impressions and "eligible indexed" with coverage "N of M sites". Evidence age should be under 36 h; older shows as stale.
- **URL intelligence** → choose gearuptofit.com → Load URLs. Row count should match the Index Engine table, and CSV export should work.
- **Execution** → Index Engine runner shows the lease holder and expiry, or "no live lease".

## Daily use

- **Today** / the top 3: work only these. Order: technical blockers → equity → existing pages with demand → content and links → AI discoverability → monetization. Blocked items say what blocks them.
- Each action names its **owner engine**. Execute there, after approval for anything destructive (redirects, deletions, noindex, consolidation, broad rewrites).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Index Engine "Not connected" | `INDEX_ENGINE_READ_TOKEN` missing or under 24 chars | Steps 1–2 |
| Index Engine "Error: refused (HTTP 401)" | Token mismatch, or the READ_TOKEN branch is not deployed | Re-run steps 1–2 with one value |
| Index Engine "unexpected response (not JSON)" | `INDEX_ENGINE_URL` points at a login page | Unset `INDEX_ENGINE_URL` (default is correct) |
| CI "Unknown" on every repo | Token lacks Actions: read | Step 3 |
| Coordination "uncoordinated" | An editing engine publishes no `portfolio-coord/1` claims | Make that engine publish claims, or stop its edits on that domain |
| Repo shows as **Unclassified** | New repository, not in the registry | Add it to `registry.data.ts` (group, role, sites, verified URL), then `bun scripts/control-room-matrix.ts` |

## Change the weekly cap

`DEFAULT_WEEKLY_INTERVENTIONS` in `src/lib/controlRoom/model.ts` (default 3).
