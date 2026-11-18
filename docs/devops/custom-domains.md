# Custom domains

Who does this: the **platform owner** (Azure, DNS, certificates, sign-in app registrations). Developers do not change these by
hand. This page lists what the repo expects, so the change can be done once and checked.

## Now: nonprod at https://dev.ezofis.com

Nonprod is the web app `ezofis-nonprod-app` (resource group `ezofis-nonprod-rg`, subscription `ezofis-nonprod`). It must answer on
**both** names:

| Name                                           | Status                                                      |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `https://ezofis-nonprod-app.azurewebsites.net` | keeps working (Azure's own name; deploy smoke test uses it) |
| `https://dev.ezofis.com`                       | new custom domain, the address people use                   |

### What the repo already does (no action)

- **Web app:** `VITE_BASE_URL` may be a path such as `/`, which the browser resolves against the address the page was opened on
  (`apps/web/src/utils/origin.ts`). Built that way, one image calls its API on `dev.ezofis.com` or on
  `ezofis-nonprod-app.azurewebsites.net`, never across sites. `VITE_V6_BASE_URL` is already `/api`.
  **Still to do (needs someone with GitHub `workflow` permission):** in `.github/workflows/build-images-nonprod.yml`, change
  `VITE_BASE_URL=${{ env.NONPROD_HOST }}` to `VITE_BASE_URL=/`. Until then the nonprod image keeps the azurewebsites address
  built in, and pages on dev.ezofis.com call that name across sites (it works only because the API allows any origin).
- **API:** CORS allows any origin and there is no `AllowedHosts` limit, so no API change is needed for a new host name.
- **Public links** (emails, webhooks, connector return page): `infra/azure/nonprod/apply.sh` already sets them from
  `PUBLIC_HOST=https://dev.ezofis.com`. They point at dev.ezofis.com as soon as DNS works.
- **Microsoft sign-in** uses the page origin (`apps/web/src/main.tsx`) as redirect URI, so each name must be registered (below).
- **Smoke test:** `deploy-nonprod.yml` checks the azurewebsites name only. Optional later change (also a workflow file): run
  `infra/azure/nonprod/smoke.sh https://dev.ezofis.com` as a second step so deploys check the custom domain too.

### Steps for the platform owner

1. **DNS** (zone `ezofis.com`):
   - `CNAME  dev  →  ezofis-nonprod-app.azurewebsites.net`
   - `TXT    asuid.dev  →  <Custom Domain Verification ID>`. The ID is on the web app: _Custom domains_ page, or
     `az webapp show -g ezofis-nonprod-rg -n ezofis-nonprod-app --query customDomainVerificationId -o tsv`.
   - If the zone is behind a proxy (for example Cloudflare), keep the record **DNS only** until the certificate is issued.
2. **Custom domain on the web app:** _Custom domains → Add custom domain_, domain `dev.ezofis.com`, type CNAME, then validate.
   CLI: `az webapp config hostname add -g ezofis-nonprod-rg --webapp-name ezofis-nonprod-app --hostname dev.ezofis.com`.
3. **Certificate:** add an **App Service managed certificate** for `dev.ezofis.com` and bind it with **SNI SSL**.
   CLI: `az webapp config ssl create -g ezofis-nonprod-rg -n ezofis-nonprod-app --hostname dev.ezofis.com`, then
   `az webapp config ssl bind --certificate-thumbprint <thumbprint> --ssl-type SNI -g ezofis-nonprod-rg -n ezofis-nonprod-app`.
   Managed certificates renew by themselves while the CNAME stays in place.
4. **Google sign-in** (Google Cloud console, OAuth client used by nonprod, `VITE_GOOGLE_CLIENT_ID`): add
   `https://dev.ezofis.com` to **Authorised JavaScript origins**. Keep the azurewebsites entry.
5. **Microsoft sign-in** (Entra app registration used by nonprod, `VITE_MSAL_CLIENT_ID_DEFAULT`): under
   _Authentication → Single-page application_, add redirect URI `https://dev.ezofis.com` (the site root, no path). Keep the
   azurewebsites entry.
6. **Connector OAuth** (Google Drive, OneDrive, Dropbox, SAP, ...): the return address is stored per provider in the nonprod
   catalog database, `catalog."ConnectorProviders"."RedirectUri"`. If these should run on dev.ezofis.com, change the nonprod rows to
   `https://dev.ezofis.com/api/connector/oauth/callback` **and** register the same address in each provider's console. A provider
   accepts only the addresses registered with it, so pick one name per provider.
7. **App Settings:** run `infra/azure/nonprod/apply.sh` (or check by hand) so these are `https://dev.ezofis.com…`:
   `RepositoryShare__FrontendBaseUrl`, `RepositorySignRequest__FrontendBaseUrl`, `WatchFox__WebhookUrl`,
   `EmailIngest__WorkflowWebhookUrl`, `ConnectorOAuth__DefaultSuccessRedirectUrl`. If the WatchFox / mail webhooks are registered
   on the outside service as well, update them there too.
8. **Office viewer (VM):** the viewer only allows embedding from the origins in `FRAME_ANCESTORS`. Re-run
   `infra/vm/deploy.sh` with `https://dev.ezofis.com` in the origins list (the example in `infra/vm/README.md` already has it), if
   the running VM was set up without it.
9. **After it works:** change `contracts/errors/targets.yaml` (`envs.nonprod.web`) to `https://dev.ezofis.com` in a PR so the
   error watcher (and its certificate-expiry check) watches the name people use.

### Check

```bash
nslookup dev.ezofis.com                       # CNAME to ezofis-nonprod-app.azurewebsites.net
curl -sI https://dev.ezofis.com/health        # 200, valid certificate
infra/azure/nonprod/smoke.sh https://dev.ezofis.com
infra/azure/nonprod/smoke.sh https://ezofis-nonprod-app.azurewebsites.net
```

Then sign in on both names with email, Google and Microsoft, open a document in the viewer, and check that a "shared with you"
email links to dev.ezofis.com.

## Later: at the production switch (not now)

Production will move from `cloud.ezofis.com` to `app.ezofis.com` when Classic (V5), which lives at `app.ezofis.com` today, is
stopped. Do not do any of this before that day.

- **Classic proxy blocks must go.** `apps/web/nginx.conf` proxies `/v5/`, `/v5app/`, the Classic sidecar apps
  (`PDFViewer`, `docsviewer`, `DocsEditor`, `DocsMerge`, `v5viewer`, `EZPORTAL`), `/js/` and a few more paths to
  `https://app.ezofis.com`. Once app.ezofis.com is V6 itself, these would loop back to V6, so remove them (and the Classic gateway
  code in `apps/web/src/lib/classic-gateway.ts`) in the same release. `/v5-api/` goes to `https://api.ezofis.com` (the Classic
  API); remove it too when Classic is stopped.
- **cloud.ezofis.com must keep working.** Released mobile apps call `https://cloud.ezofis.com/api`, and old emails and bookmarks
  point there. Keep cloud.ezofis.com as a second custom domain on the production web app (preferred: the API keeps answering
  there), or redirect it with a status that keeps the method and body (307/308) for `/api/*`. A plain 301/302 breaks `POST` calls
  from the mobile app.
- Also at that switch: production DNS + certificate for app.ezofis.com, Google and Microsoft redirect URIs, the prod App
  Settings with public addresses, `PROD_HOST`, `contracts/errors/targets.yaml` (`envs.prod.web`), the code that checks for
  `cloud.ezofis.com` by name (`apps/web/src/api/axios.ts`, `apps/web/src/main.tsx` `MSAL_REDIRECT_PAGE_HOSTS`,
  `apps/web/src/lib/classic-gateway.ts`), and the VM's `FRAME_ANCESTORS`.
