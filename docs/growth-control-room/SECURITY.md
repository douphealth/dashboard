# Security model: Growth Control Room

## Boundaries

| Concern | Control | Proof |
|---|---|---|
| Who can read | Every server function calls `requireCloudflareViewer`: a Cloudflare Access JWT (team domain + AUD) or the `x-mc-owner-passcode` header equal to `MC_OWNER_PASSCODE`, compared in constant time. With neither configured, a preview alias gets `not_configured`. | `src/lib/controlRoom/__tests__/access-gate.test.ts` (fails closed for all 6 functions; positive control with the passcode) |
| Caching | `Cache-Control: private, no-store` on every response. Client copies live in the `private:` snapshot store, which owner Lock wipes. | access-gate test, `useControlRoom.ts` |
| Secrets in the bundle | Secrets are read only in `*.server.ts` through `readCloudflareRuntimeEnv` KEYS; `runtime-env-coverage.test.ts` enforces it | existing test |
| Write surface | None. No function writes to GitHub, Index Engine, Hermes, WordPress or any engine. Index Engine is read with GET only, `redirect: "manual"`, JSON-only. `/api/engine/state` (heartbeat side effect) and `/api/status` (writes a cache row) are never called. Hermes is read with GET only on four `/v1` routes (console summary, integration health, PRIORITIZED opportunities, system status), `redirect: "manual"`, JSON-only, 8 s timeout. | `collectors.test.ts` and `hermes.test.ts` assert the method, the redirect mode and the routes |
| SSRF | Deployment checks fetch only URLs from the static registry. The Index Engine origin and `HERMES_API_URL` must be https (Hermes: no credentials, query or fragment). Site names are validated as domains before any request. | `collectors.test.ts`, `hermes.test.ts` |
| Credentials shown in the UI | Only setting **names** and remediation text. Values are never returned. | Connections workspace |

## Credentials used

| Name | Where | Scope | Rotation |
|---|---|---|---|
| `GITHUB_PORTFOLIO_TOKENS_JSON` | Pages project secret (already present) | Fine-grained, `douphealth`: Metadata read, Actions read | Per GitHub token expiry |
| `INDEX_ENGINE_READ_TOKEN` | Pages project secret (new) | Must equal the Index Engine Worker secret `READ_TOKEN`. That token is GET-only on an allowlist of owner routes, and cannot trigger runs or write | Rotate both together; 32+ random chars |
| `INDEX_ENGINE_URL` | Optional Pages variable | Defaults to the production dashboard origin | - |
| `HERMES_API_URL` | Pages variable (new) | The Hermes API https origin (the one serving `/v1` and `/console`); unset = the Hermes tab says "Hermes not configured". The console deep link is this URL + `/console` | - |
| `HERMES_READ_TOKEN` | Pages project secret (new) | A Hermes API token with scopes `runs:read` and `controls:read` only (Hermes `API_TOKENS_JSON` stores its SHA-256). Read only by `hermes.server.ts`, sent only as a bearer header to `HERMES_API_URL`; never returned to the browser, logged or cached. Only a complete read is cached (60 s, server memory); errors are not | Remove its entry from Hermes `API_TOKENS_JSON` and set a new one; 32+ random chars |

## Findings outside this change (reported, not fixed; owner approval needed)

1. `hermes-config-001` `MEMORY.md` lines 6, 7 and 97 appear to contain real WordPress application passwords. **Rotate those application passwords in WordPress first**, then purge them from the file and its history.
2. `internal-link-automation`: Supabase RLS policy allows all access to `sites`, which stores `wp_app_password` in plaintext.
3. `mission-control-21072026`: `aiParseImport` and `/api/voice/transcribe` have no owner gate. Anyone who can reach the deployment can spend AI credits. The live site is behind Access, which mitigates this, but preview aliases may not be.
4. 21 tool repositories keep third-party API keys in the browser (localStorage / client env).
5. `amazon-optimization` is public, including its `data/` folder.
