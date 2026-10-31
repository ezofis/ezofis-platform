# Cutover checklist: production deploys from this repo

Do not deploy production from this repo until every box is ticked. Production keeps deploying from the old `ezofis-app-v6` repo until then. `deploy.yml` has its push trigger commented out on purpose.

## A. Create and secure
- [ ] GitHub organization created (free plan), names lowercase. At least 2 owners.
- [ ] Repository `ezofis-platform` created empty (private), this repo pushed to it.
- [ ] `scripts/bootstrap-org.sh <org>` run; teams created; `CODEOWNERS` committed.
- [ ] Repo settings: squash-merge only, delete branch on merge, issues enabled.
- [ ] Actions variables set: `DEPLOY_APPROVERS` (at least 2 usernames), `AZURE_WEBAPP_NAME`, `AZURE_RESOURCE_GROUP`, `SMOKE_BASE_URL`, `VITE_*` build variables.
- [ ] Actions secrets set: `AZURE_CREDENTIALS`, `EZOFIS_SIGNING_KEY`, and `AZURE_SUBSCRIPTION_ID` if used.
- [ ] A PR into `main` shows the **CI gate** green (open a trivial docs PR to prove it).

## B. Production settings that used to live in files
- [ ] In Azure App Settings set **`TenantPilotUser__Password`**. The imported `appsettings.Production.json` now holds a placeholder. If this is not set first, the pilot user would get the placeholder password.
- [ ] Confirm `EzofisAuth__SigningKey` is set in Azure (it is already read from there).
- [ ] Confirm every other value the API reads from `appsettings.Production.json` is either non-secret or set in App Settings.

## C. First deploy (important)
- [ ] Images are published under a **new** GHCR path (`ghcr.io/<org>/ezofis-platform/{app,api,agents}`). The deploy script keeps unchanged services on their current tag, which does not exist under the new path yet. So **the first deploy must build all three**: run `Deploy` manually with app, api and agents all ticked.
- [ ] Make the GHCR packages readable by Azure (link them to the repo, or add pull credentials to the App Service).
- [ ] Deploy to a **staging slot or test web app first** if one exists. If not, deploy off-hours with someone watching `/health`, `/swagger` and a login.
- [ ] Smoke checks pass; roll back by re-pinning the previous tags in the Azure compose (the old images still exist in the old GHCR path).

## D. Switch
- [ ] Freeze merges in the old repos (announce, then archive).
- [ ] Re-import anything merged to the old `main` or `testing` after the snapshot in `docs/devops/IMPORT_SOURCES.md` (compare commits, port by PR).
- [ ] Uncomment the `push:` trigger in `.github/workflows/deploy.yml` in a PR.
- [ ] Archive `ezofis-app-v6`, `v6api`, `AIorchestrator`, `ez-ocr`, `ezofis-office-viewer` with a README pointing here. Make the public ones private first.
- [ ] Update bookmarks, Azure deployment source, and any other system that points at the old repos.

## E. After
- [ ] Rotate any credential that was ever in an old repo (see `docs/operations/risks-and-upgrades.md`).
- [ ] Start Phase 2 and 3 of `docs/devops/PLAN.md`.
