# Prod deployment (ezofis-prod)

Prod is one web app (`ezofis-prod-app`) on a **P1v3** plan with a **staging** slot, in subscription `ezofis-prod` (3dd01d44-7e06-4ad3-9fb9-1f0dfe1a918e), resource group `ezofis-prod-rg`, Canada Central. Containers run in sidecar mode, same as nonprod. Postgres, storage and Azure OpenAI sit beside it in the same resource group. OCR and the viewer are on the shared VM.

## Create (once)
1. The subscription is bought through a reseller, so App Service quota (P1v3 = 2) is requested through them. Until then the plan cannot be created.
2. `az deployment sub create --location canadacentral --template-file infra/azure/lean/main.bicep --parameters environment=prod planSku=P1v3 deploySlot=true postgresAdminPassword=<from infra/azure/lean/.prod-secrets.txt> 'allowedClientIps=["<your ip>"]'` (safe to repeat).
3. `ENVIRONMENT=prod bash infra/azure/nonprod/bootstrap-db.sh` (creates the database schema; needs Docker).
4. Create the model deployments in `ezofis-prod-ai` after a quota check (names as in nonprod).
5. `bash infra/azure/prod/setup-github-deploy.sh` (deploy identity limited to the prod web app; sets AZURE_PROD_CLIENT_ID and AZURE_PROD_SUBSCRIPTION_ID).
6. `TAG=prod-<sha> GHCR_USER=... GHCR_PAT=... bash infra/azure/prod/apply.sh` (App Settings and containers on production and the staging slot).
7. Add the prod web address to the viewer's allowed sites (`infra/vm/deploy.sh`, 4th argument) so the viewer can be embedded.

## Release (every time)
1. Merge to main. Nonprod deploys and is tested.
2. Run **Build images (prod)** with the tested `nonprod-<sha>`: api and agents are copied, the web image is rebuilt with the prod address.
3. Run **Deploy to prod staging slot** with `prod-<sha>`. It smoke-tests the slot. Check it by hand if you want.
4. Run **Swap prod** with the same tag. About a minute, no dropped requests in the spike.

## Roll back
Run **Swap prod** again with the tag that was live before (the previous swap's summary names it).

## Notes
- All three workflows are manual and limited to `DEPLOY_APPROVERS`. Prod has no automatic deploy.
- Staging and production share one database, so a release's schema changes must still work with the previous version.
- App Settings are applied to both the slot and production by `apply.sh`; they are not slot-sticky.
- The prod Hangfire schema is `hangfire_prod` (the API never auto-creates the name `hangfire`).

## MCP server sidecar (prepared, not applied)
Prepared the same way as nonprod (`infra/azure/nonprod/README.md`, "MCP server sidecar"). Nothing here has been run against prod. Each step needs Seth's explicit OK.
- `apply.sh` now also sets `MCP_UPSTREAM`, `EZOFIS_API_INTERNAL`, `EZOFIS_PUBLIC_BASE` (= `PROD_HOST`), the limits and **`Mcp__Enabled=false`**: the kill switch stays off on prod until the pilot ends (design 3.4). It never creates, reads or prints `Mcp__ServerSecret`. `MCP_SECRET_REF` (a Key Vault reference) and `MCP_SIDECAR=true` work as on nonprod, and the settings go to production and the staging slot.
- nginx already routes `mcp.ezofis.com` to the sidecar. That host serves nothing else, and `/mcp` answers 404 on every other host, so it is never reachable through customer custom domains.

**Before the MCP container can run on prod (all manual, each with Seth's OK):**
1. Set prod's own `Mcp__ServerSecret` (a different value from nonprod), with the command in the nonprod README pointed at `-g ezofis-prod-rg -n ezofis-prod-app --subscription ezofis-prod`, once for production and once with `--slot staging`. Or use a Key Vault reference through `MCP_SECRET_REF`.
2. **Workflow changes, not made yet** (a follow-up PR): `build-images-prod.yml` must copy `mcp:nonprod-<sha>` to `mcp:prod-<sha>` as it does for api and agents. `deploy-prod-staging.yml` must pass `MCP_SIDECAR` (for example from a `PROD_MCP_SIDECAR` variable) and `SMOKE_MCP=1` to `sitecontainers.sh` and `smoke.sh`. Until then, a staging deploy writes no MCP container and removes one that `apply.sh` added.
3. DNS: CNAME `mcp.ezofis.com` → `ezofis-prod-app.azurewebsites.net` plus the `asuid.mcp` TXT record, then the custom host name and a managed certificate on the prod app.
4. `MCP_SIDECAR=true TAG=prod-<sha> bash infra/azure/prod/apply.sh`, then the release flow. Turn on `Mcp__Enabled=true` only when the pilot starts.
5. Memory: P1v3 (8 GB) has room. Check the working set after the first start anyway.
