# apps/mobile — notes for Claude

Kept short on purpose. Per-file code map and full UI conventions: `docs/CODE_MAP.md`. History and open items: `docs/HANDOFF.md`. API mapping: `docs/workflow-api-integration.md`. How-to steps: the `ezofis-mobile-dev` skill. Read these only when needed.

React 18 + Vite 5, plain JS/JSX, Capacitor 7 (Android/iOS). Independent of `apps/web` and `services/api`.

## Commands (from `apps/mobile/`)
```bash
npm install && npm run dev        # :5173; copy .env.example → .env.development.local so /api goes to the local API
../../scripts/dev-start.ps1 -Only api,mobile
npm run build                     # dist/ → npx cap sync android|ios
SINGLE=1 npx vite build           # dist-single/index.html for the test APK
tests/e2e/run_all.sh              # mock e2e (Playwright + Python), no live server
```
Test APK: `apk-shell/build_apk.py` then `apk-shell/sign_v2.py` (no Android SDK). Bump `versionCode`/`versionName` in `build_apk.py` first (now 41 / 6.2.1). Release builds come from `android/`.

## Key files
`src/api.js` (base URL, sign-in, `authed()`, refresh tokens) · `src/wf.js` (workflow client, `actionsFor`, `tabsFor`) · `src/controls.jsx` (field controls: add new field types here first) · `src/formRules.js` / `src/formEngine.js` (form rules, new-request form) · `src/repo.js` (folders, `docApi`) · `src/i18n.js` + `src/locales/` · `src/store.jsx` · `src/screens/*` · `src/ui.jsx`.

## Rules that must hold
- Never store, log or show `databaseName` / `connectionString` from sign-in or tenant responses. No credentials, tokens or signing keys in code.
- Fake `@example.com` data only in tests, fixtures and docs.
- No live writes (move-next, comments, uploads, start) against dev.ezofis.com or cloud.ezofis.com from tests or scripts; use the mocks in `tests/e2e/wfmock.py`.
- Master-form rows may include a plain-text `Password` column: keep only the columns the form references (`loadMaster`).
- Social login sends only a provider-verified email. Keep Google/Microsoft logos in their official marks and colours.
- Uploads: max 20 MB per file (`MAX_FILE_MB`).
- Never show OCR text or tenant/instance/storage/repository IDs (`isTechnicalKey` / `isTechnicalLabel`).
- Action buttons and tabs come from the workflow JSON (`proceedAction`, `buttonColor`, `requestTabs`, `nodeIds`): no hard-coded per-workflow labels.
- Auto-refresh must not reset forms or open tickets: it refreshes only `/app/home`, `/app/dashboard`, `/app/inbox`, `/app/notifications`.
- User-facing text goes through `t()` with entries in all locale files (ar, hi, fr). Server content is never translated. Arabic is RTL: prefer flex/gap; fixed left/right needs a `[dir="rtl"]` rule.
- Use tokens from `src/styles.css`, `RefreshBtn` for refresh, `clip()` for echoed search text. Test at 320, 390 and 1024 px.
