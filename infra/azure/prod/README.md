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
