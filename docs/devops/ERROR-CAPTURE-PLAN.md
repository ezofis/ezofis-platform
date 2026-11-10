# Error capture plan: seeing what users hit (web, API, agents, PostHog)

Status: plan for approval, written 2026-11-10. Builds on `ERROR-WATCH-PLAN.md` (phase 1 is live: probes, issues, alert email).
Goal: every error a user runs into on **prod and nonprod** is recorded once, fingerprinted, matched to a catalogue code (or `UNCLASSIFIED`), and raised through the same issue and email path as the probes.

## What the code does today (checked 2026-11-10)
- **API:** no global exception handler (`Program.cs` has none). Controllers catch only `ArgumentException` / `InvalidOperationException` (hundreds of `return BadRequest(new { error = ex.Message })`); only 6 catch `Exception`. So a real fault bubbles up as a bare 500 with nothing recorded centrally. Messages are returned to the user as-is.
- **Agents:** a handler turns unhandled exceptions into `500 {"detail": "Internal server error.", "correlation_id": …}` and writes an audit row. That table is not reachable from GitHub Actions.
- **Web:** PostHog autocapture of exceptions is on (`capture_exceptions`), but errors carry their message text, and nothing tags the release.
- **Mobile:** no error reporting at all.

## Decision to approve: PostHog is the single store for errors
The first plan proposed PostHog **plus** an incident table in the platform database. Reading the code, a table is not needed and would pull the work into the careful-review lane (schema change, new endpoint to read it). Instead, **web, API and agents all send an `$exception` event to the same PostHog project**, and the watcher reads them from there.
- No database change, no new API endpoint, no new Azure resource, no Application Insights.
- One place to look, one replay link for browser errors, one query for the watcher.
- Trade-off: errors depend on a third party (US cloud, data masked as already decided). If PostHog is down we lose capture, not the app. The probes from phase 1 keep working either way.

### What an error event contains (and never contains)
Sent: environment (`prod`/`nonprod`), source (`web`/`api`/`agents`), release (commit sha), exception **type**, **stack frames as file and line only**, route **template** (`/api/forms/{id}`, never the real id), HTTP status, correlation id, opaque tenant id and user id, and for the web the PostHog session id.
Never sent: exception **messages**, request or response bodies, headers, query strings, emails, names, document or field values. Messages are dropped because they can carry client data (for example a failed validation quoting a value).

## How an error becomes a catalogue code
- Each event gets a **fingerprint** = source + exception type + top stack frame (file:line) + route template.
- `catalog.yaml` gains optional `match:` rules (source, exception type, route pattern). The first matching entry gives the code, lane and owner. No match gives `UNCLASSIFIED` and an alert to Seth and Arun.
- A new `UNCLASSIFIED` fingerprint is the signal to add a catalogue entry. The catalogue grows from real errors, one PR at a time, in the area's team.
- Spikes of 4xx (for example sign-in failures) are counted, never alerted one by one.

## Work, in order (each is its own PR)
| # | PR | Touches | Lane | Needs from the owner |
|---|---|---|---|---|
| 1 | **Web:** `before_send` strips exception messages and query strings, adds release and source tags, keeps `env`; error boundary so a crashed page is reported with a friendly message | `apps/web` | Auto | none |
| 2 | **Watcher:** read `$exception` (and rage and dead clicks) from PostHog by HogQL, group by fingerprint, apply `match:` rules, one issue per fingerprint with env labels, count and last-seen updates, replay link in the email | `scripts/error-watch`, `contracts/errors` | Auto | A PostHog **personal API key** (read-only: query) and the **project id**, stored as GitHub secret `ERRORWATCH_POSTHOG_KEY` and variable `POSTHOG_PROJECT_ID`. Never in chat |
| 3 | **API:** one exception middleware after the correlation id: records the event above, returns `{ "error": "Something went wrong", "code": "API-002", "correlationId": "…" }`, stops leaking internals for unhandled faults. Existing 400 validation responses stay as they are | `services/api` | Auto, but reviewed by the Core API team (global middleware) | `POSTHOG__KEY`, `POSTHOG__HOST`, `POSTHOG__ENV` in each App Service's settings (the key is the same public project key) |
| 4 | **Agents:** the existing unhandled handler also sends the event (type, route, correlation id, no message) | `services/agents` | Auto | same three settings for agents |
| 5 | **Daily digest** email (new, recurring, open per environment) | `scripts/error-watch` | Auto | none |
| 6 | **Mobile:** add reporting to `apps/mobile` with the same rules | `apps/mobile` | Auto | decide whether mobile uses the same project |
| Later | Proactive signals: rage clicks and drop-offs per page become issues; slow pages (web vitals) | watcher | Auto | none |

Order matters: 1 and 2 first (browser errors reach the team the same week), then 3 and 4 (server errors), then 5.

## Rules for every PR here
- Tests first for the fingerprint and redaction functions (the part that protects client data).
- A test that fails if an event carries a message, a body, a query string or an email-shaped value.
- Nothing is switched on in prod until the same change has run on nonprod for a day.
- App-setting changes are made by a deploy approver, never committed.

## Costs
PostHog: error events count toward the free monthly allowance (check the current limit on the PostHog pricing page before prod). Azure: none. GitHub Actions: the watcher stays hourly (about 720 free minutes a month).

## Open questions
1. Same PostHog project for mobile, or a separate one?
2. Which team reviews the API middleware (Core API: Aravinthan and Arasu)?
3. Should an `UNCLASSIFIED` web error that affects only one session still alert, or only when it repeats (suggested: only at 3 or more sessions in an hour)?
