# EZOFIS V6 Mobile — notes for Claude

Mobile app for EZOFIS V6 (workflow inbox, approvals, new requests, files, AI). It is a React 18 + Vite 5 app, wrapped with Capacitor 7 for Android and iOS. This folder (`mobile/`) is independent of `../app` (the web front end) and `../api`.

History, decisions and open items: `docs/HANDOFF.md`. API mapping: `docs/workflow-api-integration.md`. How-to steps: the `ezofis-mobile-dev` skill.

## Commands (run from `mobile/`)
```bash
npm install
npm run dev                       # browser on :5173; with .env.development.local (copy .env.example)
                                  # /api goes to the local API, else live calls are blocked by CORS: use sample data
../scripts/dev-start.ps1 -Only api,mobile   # local API + mobile app; refuses while settings point at production
npm run build                     # dist/ for Capacitor → npx cap sync android|ios
SINGLE=1 npx vite build           # dist-single/index.html (one file) for the test APK and previews
tests/e2e/run_all.sh              # mock end-to-end checks (Playwright + Python), no live server
                                  # one-time setup: see tests/e2e/requirements.txt (venv in .venv/)
python3 apk-shell/build_apk.py dist-single/index.html apk-shell/ic_launcher.png /tmp/u.apk && \
python3 apk-shell/sign_v2.py /tmp/u.apk EZOFIS-Mobile-test.apk apk-shell     # SDK-free test APK
```
Before a test APK, bump `versionCode` / `versionName` in `apk-shell/build_apk.py` (`manifest_xml`). The current version is 48 / 6.3.6 (Android) and 6.3.6 (iOS, build number from the TestFlight workflow; minimum iOS 15.0).

## Code map
- `src/api.js`: `API_BASE` (`https://app.ezofis.com/api`, the live address, for every build, store releases included, since 6.3.6, unless `VITE_API_BASE` is set (`https://dev.ezofis.com/api` for a dev test build); local dev uses `/api` through the Vite proxy; `WEB_HOST` is the matching web address shown in messages), sign-in (`loggedFrom: "MOBILE"`, 2FA, tenants), session storage, `authed()` (Bearer + `X-Tenant-Id`). Refresh tokens (API `EzofisAuth:RefreshTokens`): a mobile sign-in may return one; `refreshSession()` swaps it for a new pair shortly before the access token ends or on a 401 (one at a time; the request is retried once), and Sign out revokes it. Without one the session ends with the 1-day access token. A refused refresh or a 401 that can't be refreshed dispatches `SESSION_EXPIRED` (→ Welcome back).
- `src/wf.js`: Workflow API client `wfApi`. Also:
  - meta and form cache (`getMeta`, `getForm`);
  - `toCard`, `formView`, `actionsFor` (rules: `proceedAction`, `buttonColor`), `requestTitle` (the card / request title from `settings.general.requestTitleField(s)`, a field id or label; AP falls back to the invoice number);
  - `tabsFor` (`settings.general.requestTabs`), line items, hidden technical fields, `canStart`.
- `src/controls.jsx`: shared field controls (type → kind, value shapes as the web stores them, display, empty / format checks). Used by New request, the approver's Edit form and MetaForm; add new field types here first. Also the settings rules (`ruleError`, `limits`: content rule, length, number range / decimals, date and time limits), prefix / suffix, help text and tooltip, and the shared `SignaturePad` (also used for signing PDFs).
- `src/scan.js`: QR / barcode from a camera photo (BarcodeDetector, else `@zxing/library` loaded on demand) and `forKind` to fit the scanned text to the field. `tests/e2e/fixtures/make_qr.cjs` writes test QR images.
- `src/formRules.js`: show / read-only / mandatory conditions from the field settings (`enableSettings`, `readonlySettings`, `mandatorySettings`, `settings.logic`, form `settings.rules`), ported from the web `ruleEngine.ts`, for fields and sections (panels); rules may name fields by id, `jsonId` or `name`.
- `src/formEngine.js`: New-request form with web-form parity: defaults, master-data options, cascades, formulas, conditional required, OCR fill, payload.
- `src/i18n.js` + `src/locales/{ar,hi,fr}.js`: app languages (English, Arabic right to left, Hindi, French). `t('English text', vars)` with the English text as key; Settings → Language; `<html lang dir>`. Server content (workflow / form / folder names, action labels) is never translated. How to add or review texts: `docs/translations.md`.
- `src/store.jsx`: app state. `live` = signed in, otherwise sample data from `src/data.js`. `bumpLive()` refreshes live screens.
- `src/repo.js`: repository (Folders) client `repoApi`: browse tree, items query, metadata/delete, staged files (index list, save, export, delete), bulk upload jobs (tracked on the device per tenant). `docApi` (MOBILE_APP_REPOSITORY_API): intelligent upload (classify → OCR → stage → archive), AI summary + `parseSummary`, share / revoke / shared with me, sign requests and signing.
- `src/help.js`: `HELP_URL` (`https://docs.ezofis.com/`, the web's Help link) and `openHelp()`, used by the side menu (Help & docs), Settings and the signed-out screens.
- `src/notifications.js`: server notifications (MOBILE_APP_NOTIFICATIONS_API: GET /api/notifications, PATCH …/read, DELETE …), `relTime` for the `minutesAgo(N)` codes, `toItem`. The store's `notifs` is the server list when signed in (`refreshNotifs`, `markRead`, `removeNotif`).
- `src/background.js` + `public/runners/inbox.js`: background inbox check with `@capacitor/background-runner` (Android WorkManager, about every 15 minutes, also while the app is closed). The app passes the session and the requests already shown; the runner posts a phone notification for new ones. No-op on the web and in the SDK-free test APK.
- `src/LiveWatcher.jsx`: auto-refresh poller (45 s while open, 2 min in the background). Adds new requests to in-app notifications and sends a phone notification.
- `src/download.js`: Download and Share for files (`saveFile`, `shareFile`). A plain `<a download>` does nothing in the app web views, so: Android app → native plugin `EzofisFiles` (`android/.../EzofisFilesPlugin.java`, Downloads/EZOFIS via MediaStore, Open from the toast); iOS app → `@capacitor/filesystem` + `@capacitor/share` (share sheet: Save to Files…); test APK → `prompt('ezofis:save', …)`; browser → `<a download>`. Use it for every new download button.
- `src/notify.js`: phone notifications. Capacitor LocalNotifications, or the test-APK `prompt('ezofis:…')` bridge, or the Web Notification API.
- `src/screens/`:
  - `Assistant.jsx`: the landing screen at `/app/home` (assistant first: greeting, what's waiting, first actions under +, message box → `/app/ask`, sample answers when not signed in). Opened with ✨ from another page (`?from=folders|requests|dashboard`, see `assistantFrom` in `ui.jsx`), the + menu suggests things for that page and is open on arrival;
  - `Home.jsx`: the Dashboard page at `/app/dashboard` (LiveHome / SampleHome: only Updates for you, Quick actions and the Dashboard figures; the assistant lives on `/app/home`);
  - `LiveWorkflow.jsx`: inbox list, ticket detail, actions;
  - `NewRequest.jsx`: new request;
  - `FileViewer.jsx` + `OfficeViewers.jsx`: in-app viewers for pdf, image, eml, msg, docx, xlsx, pptx;
  - `LiveFolders.jsx`: Folders on the repository API (repositories, tree, files, upload with OCR progress, review & export); `Folders.jsx` keeps the sample screens;
  - `MetaForm.jsx`: repository metadata form from the field definitions (GET /repositories/{id}): typed controls, predefined / unique / master options with cascades, required, read-only, tables. Used by Review & export and Intelligent upload (Edit details is web-only);
  - `DocActions.jsx`: Share sheet and Request signatures sheet (not used in the app now: the file menu keeps only Delete, sharing is the share icon at the top), signature status, To sign list (`/app/sign`), signing screen with signature pad (`/app/sign/:id`), intelligent upload, Shared with me;
  - `AskAiChat.jsx`: Ask EZOFIS AI chat (Repository Assistant API, `src/assistant.js`), plus Try an agent (agent icon in the composer, the empty chat's agent list, or the assistant's + menu → `/app/ask?agent=pick`; `?agent=<slug>` starts one): messages and up to 5 files go to that agent as test runs on its published version, follow-ups in the same session when the agent takes them, answers as a short card with the full result in a sheet; `AskAi.jsx`: the sample-data ask sheet used by the Assistant page;
  - `More.jsx`: Notifications, Settings (Connections → MCP connections; Help and support → Help & docs);
  - `Agents.jsx`: Agents (`/app/agents`, side menu and rail, signed in only): the organization's published agents and Try it (`/app/agents/:slug`) on the published version, through `src/agents.js` (Agent Builder API, `contracts/agent-builder/evaluation-api.md`): message, the fields the agent reads, up to 5 sample files (`test-files`), follow-ups, polling while a turn runs, the session ends when the page closes. Try it is the main view (no description: the list shows it; while the agent runs, a progress card with its steps instead of the form; the result opens when the run is done): Result (the answer, What the agent decided as nested groups, chips and numbered items, never raw JSON or empty values, checks, steps, Technical details for admins; Try again as the main button, Follow up / Save as test case / New test as icon buttons). The ⋮ menu opens Conversation (turns and the follow-up box), Run all cases (the agent's test cases on the published version, progress, results and why each case passed or failed) and New test. The side-menu item is highlighted with a New badge until Agents is opened once on the device (`seenAgents` in `ui.jsx`), and the list says that creating and managing agents is done in the browser. Saving test cases and running them need `edit`. No creating, editing or publishing agents (web only). Chat agents are tried on the web (they need a form). Answers use the output schema's `x-display` labels; technical keys (`debug`, ids) are left out;
  - `Mcp.jsx`: Settings → MCP connections (`/app/settings/mcp`), through `src/mcp.js` (the web's Settings > MCP API): status for everyone (`/playground/mcp`), the organization switch with the AI-provider notice, toolsets and read-only keys for admins (`/mcp/settings`; roles are kept and set on the web), setup snippets, and My MCP keys (create, shown once, revoke). A new key's secret is never stored;
  - `Onboarding.jsx`: splash, signed-out screens (Welcome for a new phone; Welcome back when `lastLogin` in `api.js` remembers the last account: email, organization, name and sign-in method, never a token or password), login (starts from `?via=google|microsoft` or `?continue=1`), 2FA. A session that ends goes to Welcome back.
- `apk-shell/`: hand-written DEX/manifest/arsc builder plus APK v2 signer, for test APKs without the Android SDK.
  - Classes: `MainActivity` (WebView) and `FileChooserClient`, which handles file upload (`onShowFileChooser`) and the `onJsPrompt` bridge (phone notifications, and `ezofis:save` for downloads to Download/EZOFIS on Android 10+).
  - It is not the release path: release builds come from `android/` (Capacitor + Gradle).

## Rules that must hold
- **Credentials**
  - Never store, log or show `databaseName` / `connectionString` from sign-in or tenant responses.
  - Never hard-code or commit credentials, tokens or signing keys. `apk-shell/*.pem|*.keystore|*.der` are git-ignored.
- **This repo is public:** use only `@example.com`-style fake data in tests, fixtures and docs.
- **No live writes from tooling:** never call move-next, comments, uploads or start against a real server (app.ezofis.com, the app's default and live, dev.ezofis.com or cloud.ezofis.com) from tests or scripts. Writes are tested with the mocks in `tests/e2e/wfmock.py`.
- **Master-form rows:** these can include a plain-text `Password` column (backend issue). Keep only the columns the form references (`loadMaster`).
- **Social login:** send only a provider-verified email, never a typed one. The backend must verify the provider token before release.
- **Logos:** the sign-in buttons use the providers' own marks (Google "G", Microsoft four squares) in their official colours (`GoogleLogo` / `MicrosoftLogo` in `Onboarding.jsx`); don't restyle or recolour them.
- **Uploads:** max 20 MB per file (`MAX_FILE_MB`).
- **Hidden fields:** never show OCR text or tenant / instance / storage / repository IDs (`isTechnicalKey` / `isTechnicalLabel`).
- **Action buttons and tabs** are data-driven from the workflow JSON: rules `proceedAction` / `buttonColor` and `requestTabs` / `nodeIds`. Don't hard-code per-workflow labels.
- **Auto-refresh** must not reset forms or open tickets. It only refreshes `/app/home`, `/app/dashboard`, `/app/inbox` and `/app/notifications`; elsewhere it marks the data stale.

## UI conventions
- **Theme:** purple `#643094` / `#8300E6`, teal `#0A7C89`. Fonts: Poppins for body text, `var(--head)` for headings. Tokens are in `src/styles.css`.
- **Layout:**
  - Phones: side menu (`SideMenu` in `ui.jsx`): ☰ on the top-level pages (`MENU_ROOTS`) or swipe right; detail pages keep Back. No bottom tabs. Menu: Assistant, Agents, Dashboard, Inbox, New request, Folders; bell and Settings in the header; Help & docs (docs.ezofis.com) and Sign out (confirmed, `useSignOut` in `signOut.js`) at the bottom.
  - Every signed-in page except the assistant shows ✨ (`AssistantBtn`) in its top bar to go back to the assistant.
  - 768 px and up: navigation rail.
  - 960 px and up: split view.
  - Test at 320, 390 and 1024 px wide.
- **File page:** the AI summary sits inside the page, between the file and its metadata; the floating AI Summary button scrolls to it. Overlays are only for the assistant chat. The file menu keeps only Delete (by permission).
- **Text:** user-facing app text goes through `t()` (`src/i18n.js`) with an entry in all three locale files. Arabic is right to left: prefer layouts that mirror on their own (flex, gap); fixed left/right positions need a `[dir="rtl"]` rule (end of `styles.css`); arrows that point forward/back are flipped by `Icon`.
- **Platform styles:** iOS and Android differ via `document.documentElement.dataset.platform`.
- **Refresh buttons:** use `RefreshBtn` (`ui.jsx`). It spins from the tap until the API calls it started have answered (`apiBusy()` in `api.js`).
- **Text must fit:** no text outside its button or pill, nothing past the screen edge, one-line text ends with "…" (`.clip`), long words wrap (`overflow-wrap`), flex children get `min-width: 0`. `tests/e2e/test_flow32.py` checks every screen with `fit_check.js` (320, 390, 1024 px, French and Arabic at 320); add new screens to its list.
- **Long text:** workflow action labels wrap (long ones get a wider column and up to three lines), then end with "…". Search text echoed on screen goes through `clip()` (50 characters, then "…").
