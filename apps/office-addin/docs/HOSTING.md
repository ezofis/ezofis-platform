# Hosting the add-ins for team testing

Today the add-in runs only on the developer's PC (`npm run dev`, `https://localhost:3100`). Teammates cannot reach another
PC's `localhost`, so for team testing the built files must be served from an HTTPS address everyone can open.
The add-in is static files only (HTML, JS, CSS): no server code, no database.

Two ways. **A** is the final one (planned in README, "Going live"). **B** is a quick stand-in for a first test round.

| | A. dev.ezofis.com | B. Any HTTPS static host |
|---|---|---|
| Address | `https://dev.ezofis.com/office-addin/` | e.g. `https://<host>/office-addin/` |
| Manifest for testers | `manifest/outlook.nonprod.xml` as it is | a copy with the host changed (step B4) |
| Needs | the "Going live" PR in `ezofis-platform` | any HTTPS host the team can reach |
| CORS on the API | none (same origin: `VITE_V6_BASE_URL=/api`) | the API must allow the host (step B6) |
| Time | a platform release | about an hour |

## Common: build the files (both ways)

On a PC with Node 22, in the repository (after `git checkout main` and `git pull`):

```bash
npm ci
```

Create `.env.production.local` (never committed) with the values of the target:

```
VITE_MSAL_CLIENT_ID_PLUGIN=<Application (client) ID of the add-in's Entra app>
VITE_V6_BASE_URL=https://dev.ezofis.com/api     # way B; for way A the platform build uses /api
```

```bash
npm run check
```

The output is the `dist/` folder. It is built for the path `/office-addin/`, so it must be served **under that path**
(`https://<host>/office-addin/index.html`), not at the site root.

## A. dev.ezofis.com (final)

The first platform change (hosting, CI job, `CLAUDE.md` row) is merged in `ezofis-platform` (PR 1152). Since then the
client-id setting has **one name everywhere**: `VITE_MSAL_CLIENT_ID_PLUGIN`, the same key (and the same value) in
`.env.local`, the Docker build argument and **one** GitHub repository variable used by both the non-prod and the
production image builds. The follow-up patch `docs/hosting/ezofis-platform-plugin-var.patch` (against `ezofis-platform`
`main`) changes `apps/web/Dockerfile` and `build-images-nonprod.yml` / `build-images-prod.yml` to read it, and makes the
image build **fail with a clear message** if the value is empty (so an add-in that cannot sign in is never deployed).

To apply it, in the `ezofis-platform` clone, on a new branch from `main` (on Windows use `--ignore-whitespace`; if a
file still fails, apply the rest with `--exclude=<file>` and make that edit by hand):

```bash
git checkout main
git pull
git checkout -b fix/office-addin-plugin-variable
git apply --ignore-whitespace <path to>/ezofis-platform-plugin-var.patch
```

Then copy the add-in source again into `apps/office-addin` (the whole repository's tracked files). Before the build, create
the repository variable **`VITE_MSAL_CLIENT_ID_PLUGIN`** (Settings > Secrets and variables > Actions > Variables >
**Repository variables**, not an Environment variable or a Secret) with the add-in's Entra client id.

The steps are the README's "Going live" section, done in the `ezofis-platform` repository by whoever owns the app image:
1. Add the add-in as a second build context and copy its `dist` into the nginx image at `/usr/share/nginx/html/office-addin`.
2. Add `location ^~ /office-addin/ { try_files $uri =404; add_header Cache-Control "no-cache" always; }` to `nginx.conf`.
3. Entra: add the redirect URI `brk-multihub://dev.ezofis.com` to the non-prod app registration.
4. Release to dev. Check `https://dev.ezofis.com/office-addin/index.html` opens in a browser.
5. Testers use `manifest/outlook.nonprod.xml` and `manifest/word.nonprod.xml` unchanged.

## B. Quick stand-in on another HTTPS host

B1. **Host.** Any static host with a valid HTTPS certificate that testers' PCs can reach (internal web server, Azure
Static Web Apps / Storage static site, S3 + CloudFront ...). A self-signed certificate does not work.

B2. **Upload** the contents of `dist/` so that `https://<host>/office-addin/index.html` opens. Serve with
`Cache-Control: no-cache` (Office caches add-ins hard, so new builds would not reach testers otherwise).

B3. **Entra** (non-prod app registration, Authentication → Single-page application / Mobile and desktop):
add the redirect URI `brk-multihub://<host>`. Without it Microsoft sign-in is refused.

B3b. **API:** the Entra app's client id must be in `SocialLogin:MicrosoftClientIds` on the dev API (it already is if
local testing signs in against dev.ezofis.com).

B4. **Manifests.** Copy `manifest/outlook.nonprod.xml` (and `word.nonprod.xml`) to `outlook.test.xml` and replace every
`https://dev.ezofis.com` with `https://<host>`: the `SourceLocation`, the `bt:Url`, the icon URLs and the
`AppDomain`. Keep the `/office-addin/` path. Do not commit these copies.

B5. **Check in a browser:** `https://<host>/office-addin/index.html` shows "Opening EZOFIS…" and then an error that
Office is missing (it only runs inside Outlook/Word). That means the files are served correctly.

B6. **CORS.** The page now calls `https://dev.ezofis.com/api` from another origin, so the API must allow
`https://<host>` in its CORS list for dev. This is a one-line dev configuration change for the backend team. Without it
every call fails in the browser console with a CORS error.

B7. **Share** the test manifests and `docs/outlook/TESTING.md` (and `docs/word/TESTING.md`), with the install steps
(https://aka.ms/olksideload → Custom Addins → Add from file).

## Updating a build
Rebuild, upload `dist/` again, and testers reload the pane (close and reopen it; if they still see the old one, remove
and re-add the add-in once). Never ask testers to rebuild.

## Checklist before telling the team
- [ ] `https://<host>/office-addin/index.html` opens in a browser
- [ ] The client id is in the API's `SocialLogin:MicrosoftClientIds`
- [ ] The Entra redirect URI `brk-multihub://<host>` is added
- [ ] CORS allows the host (way B only)
- [ ] Each tester's EZOFIS user has login type "MS Entra ID" on dev.ezofis.com
- [ ] You signed in yourself from the hosted copy (not localhost) and opened Archive and Ask AI
