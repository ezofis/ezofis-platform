# Nonprod deployment (ezofis-nonprod)

Puts the real app on the lean nonprod stamp (`infra/azure/lean`). Nothing here touches production (`rg-v6`, `ezofis-app-v6`); `deploy.yml` is not used.

| File | What it does |
|---|---|
| `.github/workflows/build-images-nonprod.yml` | Manual run only. Builds `app`, `api`, `agents` into GHCR as `nonprod-<sha>`. Never pushes `:latest`. Needs an approver in `DEPLOY_APPROVERS`. |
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
