# Azure agents — required App Settings for live AP

AP extraction runs without these, but **ezfb form rows stay empty** and metadata PATCH is skipped until login is configured.

Set on the **agents** container (App Service multi-container or `docker-compose.azure.yml` host `.env.azure`).

## Required for ezfb metadata + move-next

| App Setting | Example | Purpose |
|-------------|---------|---------|
| `EZOFIS_API_BASE` | `http://api:5000/api` | Direct to the API container (no nginx hop). Do **not** use `https://cloud.ezofis.com/api` (public hairpin through the internet). |
| `EZOFIS_SERVICE_KEY` | (secret) | **Preferred.** Lets the agents ask the API for a short-lived service token. Must equal the API's `ServiceAuth__InternalKey`. No user login, no shared password |
| `EZOFIS_LOGIN_EMAIL` | service account email | **Deprecated.** Used only when `EZOFIS_SERVICE_KEY` is not set |
| `EZOFIS_LOGIN_PASSWORD` | (secret) | **Deprecated.** Same |

### Service key rollout (replaces the shared pilot login)
1. Generate one key per environment: `openssl rand -base64 48`. Store it in Key Vault. Never commit it, and never reuse one key across environments.
2. Set it on the **API** as `ServiceAuth__InternalKey` and on the **agents** as `EZOFIS_SERVICE_KEY` (same value). Deploy the API first.
3. Check the API start-up log line `AP agent auth provider: TenantPilotTokenService`, and the agents' `classification_credentials_startup` log: `auth_mode` should read `service_token`.
4. Run the admin "ensure pilot user" endpoints once: they rotate each tenant's old shared password to a random one nobody knows.
5. When `auth_mode` has read `service_token` on every agents instance and a real invoice run has succeeded, delete `EZOFIS_LOGIN_*` and `FILE_FETCHER_LOGIN_*`.
6. **Rotation:** change the key in Key Vault, set both sides, restart the API, then the agents. Roll back to the old behaviour with `ServiceAuth__Mode=Pilot` on the API and by unsetting `EZOFIS_SERVICE_KEY`.
7. The token endpoint (`/api/internal/service-token`) is blocked on the public domain by nginx and is reachable only from the agents container.

### Chatbot actions run as the signed-in user (slice 1c, pass-through)
The chatbot's actions (start a workflow, upload a file, create a user, start a ticket) call the API **as the person who is chatting**, so that person's permissions apply and the audit trail shows them. The web app sends the user's token, the API forwards it, and the agents use it for that one request only (never cached, never logged).

- `CHATBOT_REQUIRE_USER_TOKEN` (default `true`): a chatbot request with no usable user token is **refused**. It never falls back to the unrestricted service identity. Set `false` only to roll back.
- `EZOFIS_TOKEN_ISSUER` (default `Ezofis`): tokens we issue are also checked against the request's tenant; a token for another organization is refused. Tokens from an external provider (Entra ID, Auth0) are forwarded and the API checks them.
- **Behaviour change to expect:** before this, any chatbot action ran with unrestricted service access, so a user could get the AI to do things they could not do themselves. Now a user who lacks permission gets a refusal. Check the chatbot with a normal user and an admin on the non-production environment.

### Limiting what a service token can do (slice 1c)
A service token may only call the API routes the agents actually use (workflows, forms, repositories, users read-only, master data, connectors, AP progress and metadata, file download). The list is `ServiceRouteGuard` in the API. Everything else (user management, billing, tenant admin, settings) is outside its remit.

`ServiceAuth__ScopeEnforcement` has three values:
- `Off`: no check.
- `Log` (**default**): nothing is blocked; every out-of-scope call is logged as a warning: `Service token called a route outside its scope: METHOD /path (tenant ..., mode Log, allowed, not enforced yet)`.
- `Enforce`: out-of-scope calls get 403.

Rollout:
1. Deploy with the default `Log`. Run real work (an invoice run, a chatbot action, a connector lookup, a file fetch) on the non-production environment.
2. Search the API logs for `outside its scope`. **Each line is either a route to add to `ServiceRouteGuard` (the agents legitimately need it) or a call that should not happen.** Fix the list or the caller. Do this for at least a week of normal traffic.
3. When there are no unexpected lines, set `ServiceAuth__ScopeEnforcement=Enforce`. Rollback is setting it back to `Log` or `Off`.
4. Once every agents instance reads `auth_mode: service_token` and the deprecated login settings are deleted, set `ServiceAuth__AllowPilotEmailBypass=false`. From then on only the signed `svc=agents` claim grants unrestricted access; the `pilot@ezofis.com` email match no longer does.
   - The switch turns off the email match **everywhere at once**: workflow security, repository security and the repository access check all use one shared rule. While it is on in production, the API logs a warning at start-up.
   - After flipping it, run real work on the non-production environment first and watch for 403s or missing data; if something needed the email, add the signed claim there instead of turning the switch back on. See plan section 22.7 for the stages that follow (the system actor, then removing the user).
| `EZOFIS_ENV` | `live` | Auth env (`trial` for demo stacks) |

## AI gateway: failover and what Burgr may read (gateway slice 1)

Every model call now goes through one path with the failover policy from Burgr's guide. All settings are optional; the defaults are the documented policy.

| Setting | Default | Meaning |
|---|---|---|
| `LLM_ATTEMPTS_PER_MODEL` | `3` | Tries per model for a temporary error (429, 408, 409, 425, 5xx, timeout, dropped connection). 400/401/403/404 are never retried |
| `LLM_MODELS_TO_TRY` | `4` | Most models tried per call (the chosen one, then Burgr's ranked fallbacks, then the rest of the request's model list) |
| `LLM_BACKOFF_SECONDS` / `LLM_BACKOFF_CAP_SECONDS` | `0.5` / `8` | Wait before a retry: doubles each time, capped |
| `BURGR_TIMEOUT_SECONDS` | `1.5` | Longest we wait for Burgr's decision (was 8). After 3 failures in a row Burgr is skipped for 30 s |
| `BURGR_CONTENT_MODE` | `full` | What Burgr may read: `full` (all messages), `system_only` (system prompt only), `none` (never call Burgr). Any other value means `none` |
| `BURGR_NO_CONTENT_TENANTS` | empty | Comma-separated tenant ids that always get `none` (for example the Canada-only group S) |

**Switch failover off:** set `LLM_ATTEMPTS_PER_MODEL=1` and `LLM_MODELS_TO_TRY=1` (one plain call, as before).
Each call writes one log line, `llm_gateway_decision` (tenant, intent, models tried, attempts, Burgr's reasons, time). It never contains a prompt, an answer or a key. Counters: `orchestrator_llm_attempts_total`, `orchestrator_llm_failovers_total`, `orchestrator_burgr_decisions_total`.

## AI gateway: our own models, pinning, answer checks (gateway slice 2)

These use Burgr's documented features. Burgr never connects to our boxes and never receives their keys or addresses.

| Setting | Default | Meaning |
|---|---|---|
| `BURGR_PRIVATE_MODELS` | `off` | `off`: cloud models only. `allow`: Burgr may pick our own boxes, ranked with the cloud models (Burgr drops them by itself when a request sends `tools`). `only`: every request stays on our own boxes. A typo means `off` |
| `BURGR_PRIVATE_ONLY_TENANTS` | empty | Tenant ids that always get `only` (stay on our hardware) |
| `GPU_BOX1_API_KEY` .. `GPU_BOX4_API_KEY` | empty | Keys for the tailnet boxes. `app/llm/private_models.json` says which Burgr entry uses which URL and key (box 1 = 9B on gpu-box, 2 = 4B on gpu-box-3060, 3 = 4B on ezofis-canada :443, 4 = 4B on ezofis-canada :8443) |
| `BURGR_RETIREMENT_BUFFER_DAYS` | `30` | Burgr avoids routes retiring within this many days (0 = off) |
| `BURGR_EXCLUDE` | empty | Comma-separated model names Burgr must not choose |
| `BURGR_PIN_ENABLED` | `true` | Reuse a pin Burgr hands out (Settings > Workloads in Burgr's console) instead of asking each time. **Burgr hands out no pins while its prompt screen is on** (`prompt_check`, on by default), so turn the screen off for tasks you want pinned |
| `LLM_ANSWER_CHECK_MODE` | `shadow` | Applies only to calls that pass `check=`. `shadow` records failures and changes nothing. `enforce` retries the same model once, then moves down Burgr's ranking (at most `max_attempts`, default 3). `off` ignores `check` |
| `BURGR_REPORT_QUALITY` | `false` | Send Burgr the result of each check (fixed codes only, never text). An owner must also switch on Settings > Smart retry in Burgr, or Burgr refuses them |

How the boxes are called: the Qwen3.5 servers think by default and cut short answers off, so `private_models.json` sends `chat_template_kwargs: {"enable_thinking": false}` on every call. The servers were started without tool calling, so requests with tools never go to them (Burgr already knows: their entries say no tools). When Burgr ranks several of our boxes ahead of the cloud models, the gateway allows one more model than `LLM_MODELS_TO_TRY` so a cloud model is still reachable.

To add or move a box: register it in Burgr (`burgr_probe.py`, through a relay that sends thinking off if the server thinks by default), then add one entry to `private_models.json`. The key of the entry is the one Burgr shows (`private/<slug>`).

## EZOFIS Decide (typed decisions on our GPU box)

One shared client (`app/integrations/decide.py`) for every feature that asks short classification questions ("is this an invoice?",
"which email type is this?"). Used by Python code in this service, the Agent Builder tool `ez_decide` and `POST /internal/decide`
(for the API; needs `X-Gateway-Key`, see below). Off by default; every caller falls back to its normal path when it is off or fails.

| Setting | Meaning |
|---|---|
| `DECIDE_ENABLED` | `true` to use it. Default `false` |
| `DECIDE_BASE_URL` | Default `http://127.0.0.1:9003`: the Tailscale sidecar's route to the Decide box (`TS_GPU_ROUTES`, `infra/tailscale-sidecar`). Plain http on loopback; the sidecar does the TLS |
| `DECIDE_API_KEY` | **Secret.** The Bearer key of the Decide server. Set only in App Settings |
| `DECIDE_MODEL` | Default `typed-decisions` |
| `DECIDE_TIMEOUT_S` | Default `20` |
| `DECIDE_MAX_FIELD_CHARS` | Longest text sent per field (default `6000`); longer text is cut and reported as `truncated` |
| `DECIDE_CLASSIFICATION_TENANTS` | Tenants whose document classification (`POST /chat` intent `classification`, e.g. the MJB US pipeline) asks Decide "is this an invoice?" instead of the LLM: comma-separated tenant UUIDs (the `tenantId` the caller sends), or `*` for all. Empty (default) = nobody. If Decide fails, the LLM classifies as before. The answer is INVOICE or OTHER; the contract is unchanged, and `classification.model` is `EZOFIS Decide` |
| `DECIDE_INVOICE_THRESHOLD` | Score from which Decide's answer counts as an invoice. Default `0.556` |

## Staff console: AI gateway controls (agents side)

| Setting | Meaning |
|---|---|
| `GATEWAY_ADMIN_KEY` | Secret the API presents (`X-Gateway-Key`) to read recent routing decisions and change the gateway settings in the staff console. **24 characters or more**; unset or shorter means the routes answer 404 (off). Set the same value on the API as `AiGateway__AdminKey`. nginx never proxies `/internal/` to the internet |

Settings staff change in the console are saved in Redis (`gateway:settings`) and applied on top of the environment settings at start-up, so they survive a restart. "Reset" in the console removes them. Only the settings listed in `app/llm/gateway_admin.py` (`EDITABLE`) can be changed there: never keys, addresses or the model catalog.

Per-customer gateway policy (smart retry, governance screen, what Burgr may read, our own models, pins) is saved in Redis (`gateway:tenant-policy`) and applied at the moment a model is called, on top of the global settings above. The model and fallbacks per customer and inference point are the catalog tables the Test Console already edits (`catalog_tenant_models`, `catalog_tenant_agent_models`), so a change in either place is the same change.

**Invoice extraction now asks for answer checks.** The extraction call passes a check (the answer must hold a JSON object with an invoice number, vendor or total; a document the model calls `other` passes). With the default `LLM_ANSWER_CHECK_MODE=shadow` this only records failures. Switch a customer to `enforce` in the staff console to retry and move to the next configured model when an answer fails.

Recent decisions (the last 1,000 since the process started) are kept in memory, with no prompt, answer or key.

## OCR service on the companion VM

| Setting | Meaning |
|---|---|
| `OCR_EXTRACT_URL` | Address of the OCR service, for example `https://ezofis-<env>-vm.canadacentral.cloudapp.azure.com:8443/api/extract_text`. **Set it explicitly in every environment.** The built-in default is the public address of the old OCR container app in the old subscription; leaving it unset sends documents there |
| `OCR_API_KEY` | Sent as the `X-Api-Key` header. The VM's Caddy refuses OCR calls without it. Unset means no header. The key is created on the VM by `infra/vm/deploy.sh` |

Empty `OCR_EXTRACT_URL` means no OCR service: text PDFs and Word files are still read directly, scanned images and scanned PDFs return no text. See `infra/vm/README.md`.

## Required for AP pipeline (Catalog-driven — Phase 2)

| App Setting | Example | Purpose |
|-------------|---------|---------|
| `AP_PIPELINE_FROM_DB` | `true` | Runner reads `platform_ap_pipeline` / `tenant_ap_pipeline` for skill order, enable, thresholds, flags. Set `false` only to roll back to code defaults. |
| `DATABASE_URL` | Postgres host | Tenant AP tables in `ezofis_Tenant_{first8}` |
| `CATALOG_DATABASE_URL` | Catalog DB | Pipeline + agent packs + tenant connection strings |
| `CATALOG_CONNECT_ATTEMPTS` / `CATALOG_CONNECT_RETRY_S` | `5` / `3` (defaults) | Startup tries the catalog DB this many times, waiting `retry_s × n` s after failure n. If all fail the service runs on `DATABASE_URL` (no tenant lists, no tenant model choices) and `/health` says `"status": "degraded", "catalog": "fallback"`: restart the agents container once the database is reachable. |
| `AZURE_STORAGE_CONNECTION_STRING` | Blob | Download for `filepath` OCR |
| `REDIS_URL` | `redis://redis:6379/0` | Sessions / rate limit |

Agents image default is `AP_PIPELINE_FROM_DB=true`; still set it explicitly on Azure so App Settings stay the source of truth.

See [docs/AP_PIPELINE_FROM_DB.md](../docs/AP_PIPELINE_FROM_DB.md).

## Test Console login (`/console`)

| App Setting | Example | Purpose |
|-------------|---------|---------|
| `CONSOLE_USER` | `ops-admin` | Username for the browser login prompt on `/console` and every `/console/*` API |
| `CONSOLE_PASSWORD` | (secret, 12+ characters) | Same |

If either is missing, or the password is shorter than 12 characters, the console is **off** (404). Other routes (`/chat`, `/health`, agent APIs) are not affected. See `app/control/console_auth.py`.

## GHCR pull (agents/api/app images)

App Service pulls `ghcr.io/tech-ezofis-git/ezofis-app-v6/*:latest`. If `DOCKER_REGISTRY_SERVER_PASSWORD` is empty, new images fail to pull and agents often never start.

Set with **merge** (`az webapp config appsettings set`), never a partial ARM PUT:

| App Setting | Value |
|-------------|-------|
| `DOCKER_REGISTRY_SERVER_URL` | `https://ghcr.io` |
| `DOCKER_REGISTRY_SERVER_USERNAME` | GitHub org or user that can read the packages |
| `DOCKER_REGISTRY_SERVER_PASSWORD` | PAT with `read:packages` |

## After changing settings

1. Restart the **agents** container (not only API).
2. Re-run one AP invoice.
3. Check `ap_skill_artifacts.metadata_push` — should have `ezfbFieldsUpdated > 0`, not `login_not_configured`.

## docker-compose.azure.yml

Copy `/.env.azure.example` to `.env.azure` on the VM, fill secrets, then:

```bash
docker compose -f docker-compose.azure.yml up -d agents
```
