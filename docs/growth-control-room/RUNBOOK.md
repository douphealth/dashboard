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
4. **Hermes read token (optional; the Hermes tab says "Hermes not configured" until it is set).** Make a token and give Hermes only its hash, with read scopes:
   ```bash
   python3 -c "import secrets,hashlib;t=secrets.token_urlsafe(32);print(t);print(hashlib.sha256(t.encode()).hexdigest())"
   # Hermes .env.api: add {"name":"mission-control","sha256":"<hash>","scopes":["runs:read","controls:read"]} to API_TOKENS_JSON
   docker compose --env-file .env up -d api
   ```
   On this Pages project set `HERMES_API_URL` (variable, the Hermes https origin, e.g. `https://hermes.example.com`) and `HERMES_READ_TOKEN` (secret, the token). Hermes must be reachable over https from Cloudflare.
5. Merge this branch and let the normal Pages build deploy it.
6. Open Mission Control → Growth → **Growth control room** → **Connections**. Expect five adapters: GitHub **Live**, Deployment checks **Live**, Index Engine **Live**, Coordination **Live**, Hermes **Live** (or **Partial** / **Not connected** with the exact reason).

## Verify

- The KPI strip shows Google clicks, impressions and "eligible indexed" with coverage "N of M sites". Evidence age should be under 36 h; older shows as stale.
- **URL intelligence** → choose gearuptofit.com → Load URLs. Row count should match the Index Engine table, and CSV export should work.
- **Execution** → Index Engine runner shows the lease holder and expiry, or "no live lease".
- **Hermes** → blockers, approvals waiting (with a link to decide in the Hermes console), top 3 missions, model spend today and integration health match the Hermes console's Command Center. An integration is green only when Hermes reports it VERIFIED.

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
| Hermes "Hermes not configured" | `HERMES_API_URL` unset or not https, or `HERMES_READ_TOKEN` missing / under 24 chars | Step 4 |
| Hermes "refused the read token" (HTTP 401/403) | Token hash not in Hermes `API_TOKENS_JSON`, or the token lacks `runs:read` | Step 4 with one value |
| Hermes "unreachable" | Hermes API down (`GET /readyz`), HTTP 5xx (503 = Hermes has no `API_TOKENS_JSON`), or no answer within 8 s | Fix Hermes, then Refresh; nothing is shown from a failed read |
| Coordination "uncoordinated" | An editing engine publishes no `portfolio-coord/1` claims | Make that engine publish claims, or stop its edits on that domain |
| Repo shows as **Unclassified** | New repository, not in the registry | Add it to `registry.data.ts` (group, role, sites, verified URL), then `bun scripts/control-room-matrix.ts` |

## Change the weekly cap

`DEFAULT_WEEKLY_INTERVENTIONS` in `src/lib/controlRoom/model.ts` (default 3).
