# Nonprod deployment (ezofis-nonprod)

Puts the real app on the lean nonprod stamp (`infra/azure/lean`). Nothing here touches production (`rg-v6`, `ezofis-app-v6`); `deploy.yml` is not used.

| File | What it does |
|---|---|
| `.github/workflows/build-images-nonprod.yml` | Builds `app`, `api`, `agents`, `mcp` into GHCR as `nonprod-<sha>`. Never pushes `:latest`. Needs an approver in `DEPLOY_APPROVERS`. |
| `bootstrap-db.sh` | Creates the catalog tables (EF migrations as a script) and the agents' `orchestrator` tables plus pgvector. Opens the Postgres firewall to your address for the run and closes it again. Safe to re-run. |
| `docker-compose.yml` | The container stack App Service runs (`@@TAG@@` is replaced by `apply.sh`). |
| `apply.sh` | Sets all App Settings and the container stack, then restarts. Generates the app secrets once into `.nonprod-app-secrets.txt` (git-excluded). |

## Order
1. Merge this PR, then run the **Build images (nonprod)** workflow from Actions. Note the tag it prints (`nonprod-<sha>`).
2. `./infra/azure/nonprod/bootstrap-db.sh` (needs Docker and `az login` for `ezofis-nonprod`).
3. Create model deployments in `ezofis-nonprod-ai` (names must match `services/agents/app/llm/model_presets.py`: `gpt-4.1-mini`, `gpt-4o-mini`, `gpt-4.1-nano`, plus `text-embedding-3-small`).
4. `TAG=nonprod-<sha> GHCR_USER=<github user> GHCR_PAT=<classic token, read:packages only> ./infra/azure/nonprod/apply.sh`
5. Sign up the staff tenant using the `STAFF_TENANT_ID` GUID in `.nonprod-app-secrets.txt` (it is `PlatformStaff__TenantIds__0`), then a customer tenant. Smoke test: `/health`, sign in, `/staff`, an OCR upload, the viewer, one chat call.

## Notes
- All settings are App Settings (every container sees all of them). `manageWebAppConfig=false` in the Bicep means a Bicep redeploy does not wipe them.
- `BURGR_CONTENT_MODE=none` until the Burgr key is rotated; set `BURGR_API_KEY` after that.
- Both old model slots (South India and East US presets) point at the one nonprod OpenAI account.
- B1 has 1.75 GB for four containers. Check the plan's Memory working set after the first real run; above about 80% means `planSku=B2`.
- Local secret files (`.nonprod-*`) stay on your machine; move them into the password manager.

## First deployment results (3 Nov 2026, B1, tag `nonprod-b3c7f72`)
- Cold start took about 30 minutes: the one B1 core sat at 99% CPU while the API, agents and web containers started together. After that it settles (CPU 25-60%).
- **Memory settles at about 81%** of the B1 plan, above the 80% line in this README's own rule. It works but is slow; the fix is `planSku=B2`.
- Verified: web and API respond; staff signup (58 s on B1) and customer signup (4.5 s); both logins (about 1.1 s); `GET /api/admin/staff/me` returns `isStaff:true` for the staff tenant and 403 for the customer; the staff AI gateway screens reach the agents; the chatbot route returns 200 through API and agents (19 s).
- Not yet verified: a real model call (the chatbot test returned a search result, not a model answer), OCR from the web app, and a document in the viewer. The OCR firewall rule contains all 43 web app outbound addresses; port 8443 is closed to everyone else, so test OCR from the app, not a laptop.
- The companion VM is stopped by its nightly auto-shutdown; start it before testing OCR or the viewer.
- Chat models: Canada Central has no `gpt-4.1*` or `gpt-4o-mini` quota on this subscription, so nonprod uses `gpt-5.4-mini` and `gpt-5.4-nano`.


## Automatic deploys (staging)

`.github/workflows/deploy-nonprod.yml` makes nonprod the staging environment:

1. A PR is merged into `main`.
2. **Gate:** the commit must come from a merged PR and the `CI gate` check must have passed on the PR's last commit. A direct push is never deployed.
3. **Build:** the three images are built and pushed as `nonprod-<short sha>` (`build-images-nonprod.yml`).
4. **Deploy:** `sitecontainers.sh` points the four containers of `ezofis-nonprod-app` at that tag (Azure starts the new ones), plus the MCP container when `NONPROD_MCP_SIDECAR` is `true` (see MCP server sidecar below).
5. **Check and smoke test:** all three images must be set to the new tag, then `smoke.sh` waits for the app and checks the web app, the API and the viewer.

It changes only the containers (see Sidecar mode below). App Settings and secrets stay as set by `apply.sh`; run `apply.sh` when a setting changes.

**Rollback:** run the workflow by hand (Actions, Deploy to nonprod, Run workflow) and enter an earlier tag, for example `nonprod-ea7b554`. The run summary of every deploy names the version that was running before it.

**One-time setup:** run `setup-github-deploy.sh`. It creates a deploy identity that can only act on the nonprod web app (no password stored) and sets three repository variables. Then turn the automatic run on with `gh variable set NONPROD_AUTODEPLOY --repo ezofis/ezofis-platform --body true`. Until that variable is `true`, only manual runs deploy.


### How long a deploy takes, and why (measured 5 Nov 2026, B1 with 2 instances)

| Phase | Before the build cache | With the cache |
|---|---|---|
| Gate, rollout command, tag check, smoke checks | under 30 s together | the same |
| Build (the three images in parallel) | about 3.6 min (web is the slowest) | about 30 s when little changed |
| Azure pulls the images and swaps the containers | about 6.7 min | see below |

- The wait for the new version is Azure's work, not the pipeline's. Azure keeps the old containers serving until all three new images are pulled and started on each instance.
- The agents image was the slowest pull (about 255 s on each instance). A layer that is identical to one already on the instance is not downloaded again, so the cache only helps when the **running** images were built with it too. The first deploy after the cache was introduced still pulled everything; later deploys should not.
- Each instance pulls on its own. A rollout that changes the container settings and then also restarts the app starts the containers twice (the second start uses images already on the instance, about a minute).
- To read what Azure did: Kudu, `LogFiles/<date>_<instance>_docker.log`, lines "Pulling image", "Pull Image successful, Time taken", "Started multi-container app".


## Sidecar mode (replaces Docker Compose)

Azure retires the Docker Compose feature of App Service on **31 March 2027** (after that, Compose apps are expected to fail). The nonprod web app therefore runs in **sidecar mode**:

| Container | Role | Port | Reached by the others at |
|---|---|---|---|
| `app` (nginx and the web app) | main container, the only one that receives outside traffic | 80 | |
| `api` | sidecar | 5000 | `127.0.0.1:5000` |
| `agents` | sidecar | 8000 | `127.0.0.1:8000` |
| `redis` | sidecar | 6379 | `127.0.0.1:6379` |

- **Settings are App Settings only.** In sidecar mode a per-container environment value is read as the *name* of an App Setting, so a literal value arrives empty (and overrides an App Setting of the same name). Found by running a test container that printed its environment. `apply.sh` therefore sets the addresses (`API_UPSTREAM`, `AGENTS_UPSTREAM`, `REDIS_URL`, `EZOFIS_API_BASE`, the API's `Agents__ChatUrl`) as App Settings, and `sitecontainers.sh` writes no per-container environment.
- All containers share one network, so they use `127.0.0.1` and each needs its own port. Nothing guarantees the start order (Compose's `depends_on` is ignored), so a service must cope with a sibling that is still starting.
- `sitecontainers.sh <tag>` writes the four containers (image, port, environment). `apply.sh` and the deploy workflow both call it. The nginx addresses come from `API_UPSTREAM` and `AGENTS_UPSTREAM`; the image defaults (`api:5000`, `agents:8000`) are the Compose names, so Compose still works if it is ever needed.
- The registry password stays an App Setting (`DOCKER_REGISTRY_SERVER_PASSWORD`); each container names it with `passwordSecret`.
- The sidecar mode costs nothing extra: App Service bills the plan instance, not the containers.
- **Back to Compose** (only before 31 Mar 2027): `git show <earlier commit>:infra/azure/nonprod/docker-compose.yml`, then `az webapp config container set --multicontainer-config-type compose --multicontainer-config-file <file>`.


## MCP server sidecar (fifth container)

The EZOFIS MCP server (`services/mcp`, design `docs/architecture/mcp-server-design.md` 3.3 and 3.4) runs as a fifth container next to the others, so coding agents reach the API over `127.0.0.1:5000` with no public hop, and the server always ships with the same tag as the API.

| Container | Role | Port | Reached at |
|---|---|---|---|
| `mcp` | sidecar | 8100 | `127.0.0.1:8100` (nginx `MCP_UPSTREAM`) |

**How it is wired**
- `build-images-nonprod.yml` builds `ghcr.io/ezofis/ezofis-platform/mcp:nonprod-<sha>` on every deploy, with the tool catalogue baked in.
- `sitecontainers.sh` writes the `mcp` container **only when `MCP_SIDECAR=true`**. Otherwise it leaves it out and deletes an `mcp` container left by an earlier run. `deploy-nonprod.yml` sets `MCP_SIDECAR` from the repository variable `NONPROD_MCP_SIDECAR`. A rollback to a tag that has no MCP image deploys without the container instead of failing.
- nginx (`apps/web/nginx.conf`): the host names `mcp.ezofis.com` and `mcp-nonprod.ezofis.com` get their own `server` block, which serves only `/mcp` and `/mcp/*`. On every other host, including the app's own address and customer custom domains, only `/mcp/health` passes through (for the smoke check). `/mcp` answers 404 there.
- `smoke.sh` checks `/mcp/health` and that `/mcp` answers 404 on the app host when `SMOKE_MCP=1`. With `SMOKE_MCP_HOST=https://mcp-nonprod.ezofis.com`, it checks the MCP host too.
- `apply.sh` sets `MCP_UPSTREAM`, `EZOFIS_API_INTERNAL`, `EZOFIS_PUBLIC_BASE`, `Mcp__Enabled=true` and the limits (`Mcp__RateLimitPerMinute` 120, `Mcp__TenantRateLimitPerMinute` 600, `Mcp__DestructivePerHour` 20, `Mcp__KeyMaxDays` 90).

**Why it is off by default:** the MCP server refuses to start without `Mcp__ServerSecret`. A sidecar that keeps failing can keep the whole site from starting. `apply.sh` never creates, reads or prints that secret. With `MCP_SIDECAR=true`, it refuses to run until the setting exists (it checks the name only).

### Turning it on (Seth, by hand, in this order)
1. **Plan size (costs money).** B1 already settles at about 81% memory with four containers. The MCP container measured about 35 MB idle locally; the design allows 80 to 120 MB under use. Move the plan to B2 before the pilot (`planSku=B2` in `infra/azure/lean`, or `az appservice plan update --sku B2`). This is a decision for Seth.
2. **The shared secret, once.** It must be the same value for the API and the MCP server. Both read the one App Setting. This command creates it inside a private temporary file and sends it straight to Azure, so it never appears on screen or on a command line:
   ```bash
   umask 077; f=$(mktemp); python3 -c 'import json,secrets; print(json.dumps([{"name":"Mcp__ServerSecret","value":secrets.token_hex(32),"slotSetting":False}]))' > "$f"; az webapp config appsettings set -g ezofis-nonprod-rg -n ezofis-nonprod-app --subscription ezofis-nonprod --settings "@$f" -o none; rm -f "$f"
   ```
   Instead, if the secret is kept in Key Vault, pass `MCP_SECRET_REF='@Microsoft.KeyVault(SecretUri=https://<vault>.vault.azure.net/secrets/<name>/)'` to `apply.sh`. The app's managed identity then needs read access to that secret. Rotation: copy the old value to `Mcp__ServerSecretPrevious` first. The API accepts both values for a day.
3. **Settings and containers:** `MCP_SIDECAR=true TAG=nonprod-<sha> ./infra/azure/nonprod/apply.sh`, with a tag built after this change.
4. **Automatic deploys keep it:** `gh variable set NONPROD_MCP_SIDECAR --repo ezofis/ezofis-platform --body true`. Without this, the next merge removes the container again.
5. **Host name (optional for the first tests):** add a CNAME `mcp-nonprod.ezofis.com` → `ezofis-nonprod-app.azurewebsites.net` and the `asuid.mcp-nonprod` TXT record, then add the host name and a managed certificate to the web app. Until then, nothing but the health check can be reached. The endpoint is served only on the MCP host.
6. **Check:** `SMOKE_MCP=1 SMOKE_MCP_HOST=https://mcp-nonprod.ezofis.com bash infra/azure/nonprod/smoke.sh https://ezofis-nonprod-app.azurewebsites.net`, then the plan's memory working set in the portal. Then run S11 (end to end with Claude Code).

**Turning it off:** `gh variable set NONPROD_MCP_SIDECAR --body false`, then redeploy (or run `sitecontainers.sh <tag>` without `MCP_SIDECAR`). To refuse MCP calls without redeploying, set `Mcp__Enabled=false`: the API refuses every MCP key, and the server answers 503.

## Tailscale sidecar (GPU boxes)

An optional container, `tailscale` (`infra/tailscale-sidecar`, see its README), joins the EZOFIS tailnet and gives the agents a local port per GPU box (`127.0.0.1:9001` = gpu-box, `127.0.0.1:9002` = gpu-box-3060). The agents then call our own Qwen boxes directly instead of through the public `ezinferencebox-app` door. It uses the same Tailscale setup as the GPUbox_tailscale app, which already runs this way on App Service.

| Container | Role | Ports | Reached by the others at |
|---|---|---|---|
| `tailscale` | sidecar | 9001-9099 (one per box), 1056 (Tailscale's own proxy, inside the container) | `127.0.0.1:9001`, `127.0.0.1:9002`, ... |

- `sitecontainers.sh` writes the `tailscale` container **only when `TAILSCALE_SIDECAR=true`**. Otherwise it leaves it out and deletes one left by an earlier run. `deploy-nonprod.yml` sets it from the repository variable `NONPROD_TAILSCALE_SIDECAR`. A rollback to a tag that has no Tailscale image deploys without the container.
- If the tailnet login fails, the container keeps running and the ports answer 502, so the agents fall back to their next model and the site still starts.

**Turning it on (the platform owner, once):**
1. **Tailscale (admin console):** create a **reusable, ephemeral** auth key tagged `tag:ezofis-nonprod`, and allow that tag in the access rules to reach only the GPU boxes on their API port (443). The key lasts at most 90 days: note when to renew it.
2. **App Settings** (portal: the web app > Settings > Environment variables, so the key never appears in a shell history): `TS_AUTHKEY` (the key), `TS_HOSTNAME=ezofis-nonprod-app`, `TS_TAGS=tag:ezofis-nonprod`, `TS_GPU_ROUTES=9001=gpu-box.tail115a9a.ts.net@100.101.100.51,9002=gpu-box-3060.tail115a9a.ts.net@100.73.100.106`, `TS_GPU_INSECURE_HOSTS=gpu-box.tail115a9a.ts.net` (gpu-box has a self-signed certificate).
3. **Memory:** the container needs roughly 40 to 80 MB (Tailscale and Caddy; an estimate, measure it). B1 already runs near 81% memory, so check the plan's memory after turning it on.
4. **Containers:** `TAILSCALE_SIDECAR=true TAG=nonprod-<sha> ./infra/azure/nonprod/apply.sh` with a tag built after this change (it refuses while `TS_AUTHKEY` or `TS_GPU_ROUTES` is missing), and `gh variable set NONPROD_TAILSCALE_SIDECAR --repo ezofis/ezofis-platform --body true` so the next merge keeps it.
5. **Check:** the log shows `ts-sidecar: joined the tailnet as ezofis-nonprod-app`, and the node appears in the Tailscale admin.
6. **Use it:** in the AI Orchestrator console (Catalog > Available models) set the GPU box model's URL to `http://127.0.0.1:9001/v1` with the box's own key, then send a chat and check in the log that no fallback happened.

**Turning it off:** put the model URL back to `https://ezinferencebox-app.azurewebsites.net/v1` (seconds), then `gh variable set NONPROD_TAILSCALE_SIDECAR --body false` and redeploy (or run `sitecontainers.sh <tag>` without `TAILSCALE_SIDECAR`). Delete the auth key in the Tailscale admin if it is no longer needed.
