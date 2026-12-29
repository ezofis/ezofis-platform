# Error watch: setup (one time)

What you need before the watcher can email: Google OAuth credentials for `notifications@ezofis.com`, three GitHub secrets, real addresses in the routing file, and one switch.

## 1. Google OAuth for notifications@ezofis.com (Gmail API, send only)
Do this signed in as a Google Workspace admin.
1. Google Cloud console → create a project, for example `ezofis-notifications` (no billing needed).
2. APIs & Services → Library → enable **Gmail API**.
3. APIs & Services → OAuth consent screen → user type **Internal** (Workspace). Internal apps do not expire refresh tokens after 7 days, which an "External, Testing" app does. Add the scope `https://www.googleapis.com/auth/gmail.send` (send only; it cannot read mail).
4. Credentials → Create credentials → OAuth client ID → type **Web application**. Add the redirect URI `https://developers.google.com/oauthplayground`. Copy the **client id** and **client secret**.
5. Open https://developers.google.com/oauthplayground → gear icon → tick "Use your own OAuth credentials" and paste the client id and secret. In step 1 type the scope `https://www.googleapis.com/auth/gmail.send`, Authorize APIs, **sign in as `notifications@ezofis.com`** and allow. In step 2 press "Exchange authorization code for tokens". Copy the **refresh token**.
6. Keep the three values in your password manager. Do not paste them into chat, a file in the repo, or an issue.

## 2. GitHub secrets (repository `ezofis/ezofis-platform` → Settings → Secrets and variables → Actions)
| Secret | Value |
|---|---|
| `ERRORWATCH_GOOGLE_CLIENT_ID` | client id from step 1.4 |
| `ERRORWATCH_GOOGLE_CLIENT_SECRET` | client secret from step 1.4 |
| `ERRORWATCH_GOOGLE_REFRESH_TOKEN` | refresh token from step 1.5 |

Or from a terminal (it asks for each value, so nothing is left in shell history): `gh secret set ERRORWATCH_GOOGLE_REFRESH_TOKEN`.

## 3. Routing
Edit `contracts/errors/routing.yaml` by PR: real email addresses for each person (the file has `@example.com` placeholders for everyone), and who gets which area.

## 4. Try it, then switch it on
1. Merge the PR. Actions → **Error watch** → Run workflow with **dry run on** (prints what it would do, sends nothing).
2. Run it again with dry run **off**. If everything is healthy nothing is emailed. To see one real email, temporarily change a URL in `contracts/errors/targets.yaml` to a bad host on a branch and run it from that branch.
3. Set the repository variable `ERROR_WATCH_ENABLED` to `true`. The schedule (every 3 hours) then runs by itself.

## 5. PostHog errors (browser, later API and agents)
Without this the watcher still runs its probes; it just skips errors reported to PostHog.
1. PostHog (US cloud) → your avatar → **Personal API keys** → create a key named `error-watch`, scope **Query: read** only (nothing else), the project set to the EZOFIS project.
2. GitHub secret `ERRORWATCH_POSTHOG_KEY` = that key (`gh secret set ERRORWATCH_POSTHOG_KEY`, paste when asked). Never paste it in chat or an issue.
3. GitHub repository variable `POSTHOG_PROJECT_ID` = the number in the PostHog project's address (`us.posthog.com/project/<number>/…`). It is not a secret.
4. Run **Error watch** with dry run on and read the log line `N problem(s) found`. If PostHog returns nothing but errors exist, send me the (redacted) log: the first run is where field names are confirmed.

A web error alerts only when it hits **3 or more sessions within an hour** (`contracts/errors/targets.yaml`, `posthog.thresholds`); API and agents errors alert on the first event. A PostHog problem issue closes by itself after 72 hours with no matching error (`posthog.quiet_close_hours`; 0 turns this off), and a recurrence opens a new one. Quiet does not prove it is fixed: a rarely used route can be quiet for longer. `posthog.close_unmarked` is `true`, so issues from before this rule close the same way; set it to `false` to keep them open until they fail again. At most `max_quiet_closes` quiet issues close per run, oldest first.

## 6. API errors (server side)
The API now reports unhandled exceptions to the same PostHog project (middleware `ExceptionCaptureMiddleware`). It does nothing until these **App Service settings** exist on each API web app (Azure portal → the web app → Environment variables, or `az webapp config appsettings set`):

| Setting | Value |
|---|---|
| `POSTHOG__KEY` | the public PostHog project key (the same `phc_…` key the web app uses; write-only) |
| `POSTHOG__ENV` | `nonprod` on `ezofis-nonprod-app`, `prod` on `ezofis-prod-app`. Any other value is ignored by the watcher |
| `POSTHOG__HOST` | optional; defaults to `https://us.i.posthog.com` |
| `POSTHOG__RELEASE` | optional; the 7-character commit of the build, shown in the alert |

Set it on nonprod first, then on the prod **staging slot** as well as the production slot, so a swap keeps reporting. What is sent: exception type, method names (including the one that threw), the PostgreSQL error code, the route template, status, correlation id, and opaque tenant and user codes. Never the message, a request body, a query string or an email. If PostHog is slow or down, requests are not affected (events are queued and sent in the background; a full queue drops the oldest).

What users see after an unhandled fault: `{ "error": "Something went wrong", "code": "API-002", "correlationId": "…" }` with status 500, instead of an empty 500. Responses that controllers already build (400, 404 and so on) are unchanged. Alerts arrive as code `API-002` to the Core API team.

When the database has no free connection (Postgres `53300`, `57P03`, or an exhausted Npgsql pool), the answer is status 503 with `Retry-After: 5` and `{ "error": "The service is busy. Please try again in a few seconds.", "code": "DB-001", "correlationId": "…" }`. The PostHog event has the type `DatabaseConnectionsFull`, so error-watch files it under `DB-001` (database connection problems, routed to the platform owner) instead of `API-002`. Other database errors, such as a missing column, stay `API-002`.

## Notes
- The watcher is read-only: it issues GET requests (the same ones as `infra/azure/nonprod/smoke.sh`), opens and closes GitHub issues labelled `error-watch`, and sends mail. It deploys, merges and changes nothing in Azure.
- A problem must fail twice, 15 seconds apart, before it counts.
- An unresolved problem is emailed again after 24 hours at most (`limits.realert_hours`). A probe problem closes itself when the probe passes; a PostHog problem closes after the quiet period (section 5).
- Cost: every 3 hours is about 240 billed minutes a month (hourly would be about 720) of the 2,000 free private-repo Actions minutes. Check the budget before making it more frequent.
- Mail comes from the mailbox's own Gmail quota (about 2,000 a day for Workspace), far above what this sends.
