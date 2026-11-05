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
4. **Deploy:** the compose file in this folder is applied to `ezofis-nonprod-app` with that tag, and the app is restarted.
5. **Check and smoke test:** all three images must be set to the new tag, then `smoke.sh` waits for the app and checks the web app, the API and the viewer.

It changes only the containers. App Settings and secrets stay as set by `apply.sh`; run `apply.sh` when a setting changes.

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
