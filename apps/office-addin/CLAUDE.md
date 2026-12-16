# CLAUDE.md — EZOFIS Office add-ins (Outlook and Word)

The working repository for the EZOFIS V6 Office add-ins: Outlook (complete, in testing) and Word (in progress). One
project and **one source**: the add-in lives once in `src/app/`; each Office app has only a configuration file in
`src/config/`. When finished it moves into the
`ezofis-platform` monorepo as `apps/office-addin` (see README, "Moving back into ezofis-platform"), so keep it
self-contained and follow that repository's conventions.

Stack: React 19, TypeScript, Vite 6, Office.js, MSAL (Nested App Authentication), Vitest 5 + jsdom. Node 22.

## Commands
```bash
npm install
npm run certs        # once: trusted https://localhost certificate (Office only loads HTTPS)
npm run dev          # https://localhost:3100/index.html (?host=word for Word in a browser); sideload manifest/<app>.dev.xml
npm run check        # type-check + tests + build: run before every push
npm test             # all unit tests, including the manifest checks
npx tsc -b           # type-check
npm run build        # dist/, served under /office-addin/
```

## Rules (always)
- No secrets or real data in commits. `.env.local` (client id, API URL) is never committed; test data uses `@example.com`.
- The add-in's Entra client id has one name everywhere: `VITE_MSAL_CLIENT_ID_PLUGIN` (`.env.local`, Docker build argument,
  GitHub repository variable). Never invent another name per environment.
- Never call write endpoints on `cloud.ezofis.com`. Test against `dev.ezofis.com` (a dev build refuses production).
- Every API call carries the bearer token and `X-Tenant-Id` (`src/app/api/client.ts`); never mix organisations.
- No Approvals in the add-ins (removed as not required): requests are approved in the EZOFIS web app.
- AI credits: EZOFIS AI (OCR, summaries, assistant) runs only on a user action: Archive extracts the fields once the user
  chooses a folder (as V6's upload does); Ask AI answers questions. Never call it on its own (opening a tab, selecting an email).
- Workflow start forms: the API doesn't check required fields at start, so only fill forms the add-in fully
  understands (`parseWorkflowForm` blockers); otherwise open in EZOFIS.
- Screens follow each add-in's approved prototype (colours, sizes, class names: all in `src/app/ui/base.css`).
- Keep each add-in's three manifests in step (`src/manifests.test.ts` checks them); all manifests carry the
  `package.json` version.
- One source: screens and behaviour are written once in `src/app/`. A configuration (`src/config/<app>.tsx`) only says
  what differs for its app; code two configurations would share belongs in `src/app/`. Never copy code between apps.
- File names and versions: the add-in never renames a file to dodge a version; the repository's Version Strategy in EZOFIS
  decides (Word's explicit "Separate new document" is the one exception).
- No visible scrollbars: nothing important below the fold (pin actions, `.pfoot`); wrap rows (Find's filter bar), and show long lists a page at a time (`src/app/ui/Pager.tsx`).
- Messages: say what happened and what to do, in plain words; never show technical text. Log each failure with
  `logIssue(area, …)` from `src/app/log.ts` (never tokens, passwords or document content).
- Add or update tests next to the code (`*.test.ts`) for every change; keep `docs/<host>/TESTING.md` current.

## Workflow
- Never commit to `main`: branch (`feat/`, `fix/`, `chore/`, `test/`), pull request, CI green, then merge.
- Every PR adds a line under "Unreleased" in `CHANGELOG.md`; versions in `package.json` and every manifest move
  together. Full process: `docs/WORKFLOW.md`.
- Merges to `main` publish the testing zip (`release.yml`, release "testing-latest"); tags `v*` publish versions.

## Layout
- `index.html` — the one page for every Office app; `src/app/main.tsx` asks Office which app opened it and loads that
  app's configuration
- `src/app/` — the add-in: `App.tsx` (sign-in + panel, `HostConfig`), `screens/` (`Shell` = header, tabs, tour;
  `AskScreen`; `Find`; `SaveScreen`; sheets), `api/` (V6 calls), `auth/`, `office/` (Office.js helpers), `ui/`
- `src/app/host.ts` — which app runs: storage keys via `storageKey()` (never hard-code `ezofis.outlook.`), `loggedFrom()`
- `src/config/outlook.tsx`, `src/config/word.tsx` — the only per-app source: labels, tour, first tab, sign-in mode, the
  `AskSource` (what "This email/document" is) and `SaveSource` (what is saved, what EZOFIS AI reads, after saving),
  Find's row action. Their tests sit next to them (`<app>.*.test.tsx`)
- Archive (Save) is folder-first: Choose folder → "Extracting fields…" (OCR of the email and ticked attachments) → fields → Document details
- `manifest/` — `<app>.dev.xml` (localhost), `.nonprod.xml` (dev.ezofis.com), `.prod.xml` (cloud.ezofis.com); all point at `index.html`
- `docs/outlook/`, `docs/word/` — developer guide and test checklist per app; `docs/WORKFLOW.md` — the process
