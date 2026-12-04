# EZOFIS Office add-ins

Task-pane add-ins that bring EZOFIS V6 into Microsoft Office. **Outlook comes first**; Word follows in `src/word/`.

Status: first milestone. Sign-in (Microsoft or email and password, with organisation picker and 2FA), the email
open in Outlook, and the user's repositories. Ask AI, Find, Save email and workflow actions come next.

## Layout

```
manifest/outlook.dev.xml   Outlook manifest for local development (https://localhost:3100)
public/assets/             Add-in icons
taskpane.html              Task pane entry page (loads Office.js from Microsoft's CDN)
src/outlook/               Outlook task pane: App.tsx and screens/
src/shared/api/            V6 API calls (bearer token + X-Tenant-Id on every signed-in call)
src/shared/auth/           Microsoft sign-in (Nested App Authentication) and the stored session
src/shared/office/         Office.js helpers (current email, item changes)
```

## Run it locally

1. `cp .env.example .env.local` and set `VITE_MSAL_CLIENT_ID` to the non-prod Entra app's client ID.
   Without it, only email and password sign-in is offered.
2. `npm install`
3. `npm run certs` once: installs a trusted certificate for `https://localhost`. Office only loads HTTPS add-ins.
4. `npm run dev` serves `https://localhost:3100/taskpane.html`.
5. Sideload `manifest/outlook.dev.xml` in Outlook: **Get Add-ins → My add-ins → Custom add-ins → Add from file**.
6. Open an email and click **EZOFIS** on the ribbon (new Outlook: under **Apps**).

The task pane calls `https://dev.ezofis.com/api` by default. To test API changes, set
`VITE_V6_BASE_URL=http://localhost:5000/api` and run the API locally. A development build refuses to start
against `cloud.ezofis.com`.

Code changes show when you reload the task pane. Manifest changes need the add-in sideloaded again.

Debugging: in Outlook on the web use the browser's developer tools; in desktop Outlook right-click the task pane → **Inspect**.

## Checks

```bash
npm test            # Vitest, Office.js not needed
npm run type-check
npm run build       # dist/, served under /office-addin/
npm run preview     # the built task pane at https://localhost:4173/office-addin/taskpane.html
```

CI runs type-check, tests and build on every PR that touches `apps/office-addin` (`pr-checks.yml`).

## Not done yet

- `manifest/outlook.nonprod.xml` and `outlook.prod.xml`, and serving `dist/` at `/office-addin/` from the app
  container (`apps/web/nginx.conf`, `apps/web/Dockerfile`).
- The sign-in fallback page (`auth.html`) for Outlook versions without Nested App Authentication.
- Staying signed in past the 1-day V6 token (refresh tokens are mobile-only today).
