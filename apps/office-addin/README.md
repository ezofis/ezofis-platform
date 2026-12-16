# EZOFIS V6 – Office add-ins (Outlook and Word)

Task-pane add-ins that bring EZOFIS V6 into Microsoft Outlook and Word. **One source:** the add-in (screens, sign-in,
every V6 API call) lives once in `src/app/`; each Office app only has a configuration file in `src/config/`. One page,
`index.html`, serves every app: Office says which app opened it.

| Add-in | Status | Code | Manifests | Docs |
|---|---|---|---|---|
| **Outlook** | Complete, in testing | `src/config/outlook.tsx` | `manifest/outlook.*.xml` | [developer guide](docs/outlook/architecture.html), [test checklist](docs/outlook/TESTING.md) |
| **Word** | Complete, in testing | `src/config/word.tsx` | `manifest/word.*.xml` | [developer guide](docs/word/architecture.html), [test checklist](docs/word/TESTING.md), [plan](docs/word/START-HERE.md) |

This is the working repository. When the add-ins are finished they move into the `ezofis-platform` monorepo as
`apps/office-addin` (see "Moving back into ezofis-platform" below).

## Outlook

The Outlook add-in has one **EZOFIS** button (Apps → EZOFIS in Outlook on the web and new Outlook; the EZOFIS tab in
classic Outlook). It opens the task pane on **Save email** when an email is selected, otherwise on **Ask AI** (there is no separate
home page; the Home button in the header opens Ask AI). Selecting another email opens Save email for it, and the Save
form is autosaved as a draft on this computer until it is saved. Laid out as in the approved prototype:

| Part | What it does | Main API |
|---|---|---|
| Sign in | Microsoft work account only (Nested App Authentication), silent; the organisation that accepts it | `/api/auth/tenants`, `/api/auth/social/login` |
| Ask AI | All my files: the EZOFIS assistant. This email (once saved): summary of the email and its attachments | `/repositories/assistant/chatbot`, `…/items/{id}/ai-summary` |
| Find | Search all repositories (or one), filter by field values, "contains" text and date, open in EZOFIS, attach to a new email, start or link a workflow | `…/items/query`, `/files/download-links` |
| Save email | AI picks the repository and reads the fields; choose a folder; saves the email (.eml) and attachments; links them; marks the email "Saved in EZOFIS"; can then start or link a workflow | `document-intelligent-agent`, `uploadForOcr`, `browse/*`, `…/items/upload` |

## Word

The Word add-in adds an **EZOFIS** tab to Word's ribbon with one **EZOFIS** button. It opens the same EZOFIS panel
as Outlook (`src/app/screens/Shell.tsx`, one source for both): Home button, Ask AI, Find, Save; it opens on Ask AI.
Word signs in the same way as Outlook: silently, with the Microsoft account only:

| Part | What it does | Main API |
|---|---|---|
| Sign in | As Outlook; its own session, reported as `WORD` | `/api/auth/*` |
| Ask AI | All my files: the EZOFIS assistant. This document: summary of the copy saved in EZOFIS, the paragraphs of the open document that answer a question (selected in Word from the source chip), related files. Insert into document, copy | `/repositories/assistant/chatbot`, `…/items/{id}/ai-summary` |
| Find | As Outlook; the row action is **Open in new Office file** (Word documents open in a new Word window and remember which EZOFIS file they are) | `…/items/query`, `…/items/{id}/file` |
| Save | Saves the open document (unsaved changes included) as a .docx: AI picks the repository and reads the fields; a document from EZOFIS is saved as a **new version** of its file or as a separate document; then start or link a workflow | `document-intelligent-agent`, `uploadForOcr`, `…/items/upload` |

How each part works: **[docs/word/architecture.html](docs/word/architecture.html)**.

## Layout

```
index.html                     The one task pane page for every Office app (loads Office.js from Microsoft's CDN)
manifest/<host>.dev.xml        Local development (https://localhost:3100)
manifest/<host>.nonprod.xml    Team testing (https://dev.ezofis.com/office-addin/)
manifest/<host>.prod.xml       Customers (https://cloud.ezofis.com/office-addin/)
public/assets/                 Add-in icons (shared EZOFIS logo, per-add-in ribbon buttons)
src/app/main.tsx, boot.tsx     Start-up: waits for Office, finds out which app opened the page, loads its configuration
src/app/App.tsx                The add-in (sign-in + panel) and HostConfig, what a configuration holds
src/app/screens/               The screens, one for every app: Shell (header, tabs, tour), AskScreen, Find, SaveScreen,
                               workflow sheets, sign-in
src/app/api/                   V6 API calls (bearer token + X-Tenant-Id on every signed-in call)
src/app/auth/                  Microsoft sign-in and the stored session
src/app/host.ts                Which app is running: its own storage keys (ezofis.outlook.… / ezofis.word.…), login history
src/app/office/                Office.js helpers: mailbox.ts (Outlook), document.ts (Word), browser.ts (both)
src/app/ui/                    base.css (all styles), icons, Select, DatePicker, Sheet, loading/error states
src/config/outlook.tsx         ONLY what differs for Outlook: labels, tour, first tab, sign-in, what This email is and
                               what Save saves, Find's Attach to new email (+ its tests: outlook.*.test.tsx)
src/config/word.tsx            ONLY what differs for Word (+ its tests: word.*.test.tsx)
docs/WORKFLOW.md               How changes are made, tested and released (both add-ins)
docs/outlook/, docs/word/      Developer guide and test checklist per add-in
CLAUDE.md                      Rules for working in this repository
.github/workflows/ci.yml       Type-check, tests and build on push and pull request
```

Rule: a screen or behaviour is written once in `src/app/`. A configuration only says what differs (labels, what is
open, what is saved); if two configurations would need the same code, it belongs in `src/app/`.

## Get the latest testing build

Every update merged into `main` publishes a ready-to-use package:
**[office-addin.zip](https://github.com/MoHamed-BiLaL-ez/V6-Office-Plugin/releases/download/testing-latest/office-addin.zip)**
(release "testing-latest"; its notes list what changed). Extract it, copy the `office-addin` folder's contents over
your local copy (keep `.env.local`), then follow "Run it locally". With a git clone, `git pull` does the same.

How each feature works, which API it calls and where files are stored: **[docs/outlook/architecture.html](docs/outlook/architecture.html)**
(open it in a browser). How changes are made, tested and released: **[docs/WORKFLOW.md](docs/WORKFLOW.md)**. What changed:
**[CHANGELOG.md](CHANGELOG.md)**.

## Run it locally

1. `cp .env.example .env.local` and set `VITE_MSAL_CLIENT_ID_PLUGIN` to the non-prod Entra app's client ID.
   Without it, the add-in can't sign in (it says so): sign-in is Microsoft only, there is no password sign-in.
2. `npm install`
3. `npm run certs` once: installs a trusted certificate for `https://localhost`. Office only loads HTTPS add-ins.
4. `npm run dev` serves `https://localhost:3100/index.html` (add `?host=word` to see Word in a browser).
5. Sideload `manifest/outlook.dev.xml` in Outlook: **Get Add-ins → My add-ins → Custom add-ins → Add from file**.
6. Open an email and click **EZOFIS** on the ribbon (new Outlook: under **Apps**).

Word: sideload `manifest/word.dev.xml`. Word on the web: open a document → **Home → Add-ins → More add-ins → My
add-ins → Upload My Add-in**. Word for Windows: `npx office-addin-debugging start manifest/word.dev.xml desktop`.
The **EZOFIS** tab appears on the ribbon. Both add-ins can be signed in at the same time, each with its own session.

The task pane calls `https://dev.ezofis.com/api` by default. To test API changes, set
`VITE_V6_BASE_URL=http://localhost:5000/api` and run the API locally. A development build refuses to start
against `cloud.ezofis.com`.

Code changes show when you reload the task pane. Manifest changes need the add-in sideloaded again.

Debugging: in Outlook on the web use the browser's developer tools; in desktop Outlook right-click the task pane → **Inspect**.

## Checks

```bash
npm run check       # all of the below: type-check, tests, build (run before every push)
npm test            # Vitest, Office.js not needed (includes a check of the manifests)
npm run type-check
npm run build       # dist/, served under /office-addin/
npm run preview     # the built task pane at https://localhost:4173/office-addin/index.html
```

CI (`.github/workflows/ci.yml`) runs `npm run check` on every push to `main` and every pull request. After a push to
`main`, `.github/workflows/release.yml` publishes the testing package; a `v*` tag publishes a permanent release.

## Rules the add-in keeps

- **Workflow forms:** the API does not check required fields when a request starts, so the add-in only fills forms
  it fully understands. Forms with rules, or with a required table, file, signature or master-data field, open in
  EZOFIS.
- **No double copies:** a workflow request uses the documents already saved (`stagedFiles` by item id); linking to
  a request uses `attachments/link` with the stored path.
- **Email file names:** date + subject + a short hash of the Message-ID, so two emails with the same subject never
  become versions of each other.

## Moving back into ezofis-platform

When the add-in is finished, it becomes `apps/office-addin` in `ezofis-platform`, keeping its history:

```bash
# in an up-to-date ezofis-platform clone, on a new branch
git subtree add --prefix=apps/office-addin https://github.com/MoHamed-BiLaL-ez/V6-Office-Plugin.git main
```

(Or copy this repository's files into `apps/office-addin`, without `.git` and `.github`.) Then, in the same branch:

- add the `office_addin` path filter and job to `.github/workflows/pr-checks.yml`, and add `office_addin` to the
  CI gate's `needs` (the job runs the same steps as this repository's `ci.yml`, with
  `working-directory: apps/office-addin` and `cache-dependency-path: apps/office-addin/package-lock.json`);
- add `apps/office-addin` to the table in the root `CLAUDE.md`;
- open the pull request into `main` for review.

## Going live (a separate PR in ezofis-platform)

Nothing below is needed to develop or test locally. It makes the add-in installable from `dev.ezofis.com` and
`cloud.ezofis.com` with `outlook.nonprod.xml` / `outlook.prod.xml`. It assumes the add-in already sits in
`ezofis-platform` at `apps/office-addin`.

1. **Build the add-in into the app image.** `apps/office-addin` is outside the app image's build context
   (`context: ./apps/web` in `.github/workflows/build-images-*.yml`). Add it as a second context
   (`build-contexts: office-addin=./apps/office-addin` with docker/build-push-action) and in `apps/web/Dockerfile`:

   ```dockerfile
   FROM node:22-alpine AS office-addin
   WORKDIR /addin
   COPY --from=office-addin package*.json ./
   RUN npm ci
   COPY --from=office-addin . .
   ARG VITE_MSAL_CLIENT_ID_PLUGIN
   ENV VITE_V6_BASE_URL=/api VITE_MSAL_CLIENT_ID_PLUGIN=$VITE_MSAL_CLIENT_ID_PLUGIN
   RUN npm run build
   # in the final nginx stage:
   COPY --from=office-addin /addin/dist /usr/share/nginx/html/office-addin
   ```

   `VITE_MSAL_CLIENT_ID_PLUGIN` is the add-in's Entra client id: one name and one value in `.env.local`, the Docker build
   argument and the GitHub repository variable, for non-prod and production alike.
2. **Serve it in `apps/web/nginx.conf`**, before the static-file regex block:

   ```nginx
   location ^~ /office-addin/ {
       try_files $uri =404;
       add_header Cache-Control "no-cache" always;   # Office caches add-ins hard; let new builds reach users
   }
   ```
3. **Entra:** add `brk-multihub://cloud.ezofis.com` to the production app registration, and its client id to
   `SocialLogin:MicrosoftClientIds` on the production API (see the setup guide).
4. **Tenant admin page in V6 (Settings → Outlook add-in)**, following the MCP settings page in
   `apps/web/src/pages/settings/SettingsMain.tsx` (a card + a branch gated on `isTenantAdmin`): a Download manifest
   button (`outlook.prod.xml`), an Approve Microsoft sign-in button
   (`https://login.microsoftonline.com/organizations/adminconsent?client_id=<prod client id>`), and the
   Integrated apps steps.

## Not done yet (needs API or web changes)

- Ask AI about an email that is not saved, and drafting a reply (needs the assistant to accept the email's text).
- A server-side search of requests the user may link to (today: the user's own inbox and sent lists).
- Staying signed in past the 1-day V6 token (refresh tokens are mobile-only today).
- Sign-in in Office versions without Nested App Authentication: by design there is no password fallback (Microsoft only).
- Approvals: removed from the add-in (not required); requests are approved in EZOFIS.
- "Already saved" and the "Saved in EZOFIS" bar only know emails saved from the same computer; a Message-ID field in
  the repository would let EZOFIS check across devices.
- The prototype's "In EZOFIS" tag in the mail list: it needs an Outlook category, so mailbox write permission
  (`ReadWriteMailbox`). Left out on purpose; the bar on the open email is shown instead.
- "Contains" filters are checked in the add-in on the rows EZOFIS returns (the API filters by exact value only).
