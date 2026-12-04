# Evaluation API (Agents module, slice A1a)

Used by the Evaluation tab and the gate bar of the Agents module. Everything the screen needs comes from these routes: the browser holds no rules. Each route is one call an MCP tool can make later with the same permission check. All paths are under `/api/agent-builder` (the .NET API; the browser never calls the agents service). JSON is snake_case, like the other agent-builder routes. Fixtures: `contracts/agent-builder/fixtures/evaluation/`.

The answers are passed through from the agents service as they are (snake_case, not re-cased). Additive: no existing route or field changes. `GET agents/{slug}/test-sets` and `POST agents/{slug}/test-cases` keep their shape (`run-panel-api.md`).

## Words and rules

- **Test set**: a named list of **cases** of one agent. **Case**: what is given to the agent (`inputs`), what a person expects it to decide (`expected`, for example `{"decision": "approve"}`), tags, notes.
- A case tagged `important` is an **important case**. Cases are `dev` cases; the API creates only dev cases. **Holdout** cases (hidden until a gate run) are not part of the first release: they are never listed or run for a normal user, only an admin sees them in lists.
- **Correct decisions** = the share of all runs whose decision matched the expected one. **Important cases** = the share of runs of important cases that matched. The pass rules are the account's (Settings API, `settings-api.md`; defaults: correct decisions 90%, important cases 100%, at least 5 cases for a first version). Readiness judges the stored evaluation with the same thresholds and first-version rule as the publish route (`publish.account_rules`), so it never says "passing" where publishing would be refused. An agent's own publish policy may only tighten them.
- **Plain language.** No model names, token counts, cost figures, run ids or raw traces in anything a normal user receives. Everything technical is inside one object, `admin`, which the .NET API removes unless the caller is a Tenant Admin or EZOFIS staff. Admin-only: `admin` blocks, holdout cases, the cost in estimates.
- A case may carry a typed `message`, typed `fields` and saved sample `files` (`blob_path` of the `agent-test/...` shape); each run prepares the files the way a test run does. A case that uses a ticket, or a file without such a path, can be saved but cannot be evaluated: starting an evaluation answers 422 `cases_need_files` and names those cases. The cost and time estimate does not yet account for the size of files.

## Permissions

| Route | Needs |
|---|---|
| all `test-sets`, `test-cases`, `evaluations/estimate`, start, cancel, results, `why` | `edit` (route keys `drafts.read` / `drafts.write`) |
| `GET agents/{slug}/evaluations`, `GET .../publish-readiness` | `view` (route key `agents.list`); the answer holds no case text |

Every write is audited: the .NET controller logs `Agent Builder write` (route, agent, status, who) and the agents service logs `agent_eval_*` events with the actor.

## Test sets and cases

| Route | Body / answer |
|---|---|
| `POST agents/{slug}/test-sets` | `{name, description?}` → `201 {test_set}`. 409 `set_exists` |
| `PATCH test-sets/{id}` | `{name?, description?}` → `{test_set}` |
| `DELETE test-sets/{id}` | → `{deleted: true, cases_deleted: n}`. 409 `set_in_use` when an evaluation used it (the evidence of a version stays) |
| `GET test-sets/{id}/cases` | → `{test_set, cases: [case]}` (cases with inputs and expected; `edit` needed) |
| `POST test-sets/{id}/cases` | `{name, inputs, expected?, tags?, important?, notes?}` → `201 {case}`. 409 `case_exists` |
| `GET test-cases/{id}` / `PATCH` / `DELETE` | `case` / `{name?, inputs?, expected?, tags?, important?, notes?}` → `{case}` / `{deleted: true}`. DELETE answers 409 `case_in_use` when an evaluation used the case (it stays as evidence; edit it instead) |
| `POST test-sets/{id}/import` | `{format: "json"\|"csv", content: "<text>", check?: bool}` → `{check, created, skipped, problems:[{row,message}], cases?}`. With `check: true` nothing is stored and the answer adds `would_create` and `preview` (see below) |

`inputs`: `message` (text), `fields` (flat object of text/number/yes-no); the run panel's `files` and `ticket` are accepted; saved sample files are evaluated, tickets are not. Limits: 500 cases per set, 100 000 bytes of inputs and 400 000 of expected output per case, names 1 to 80 characters.

Import formats. `json`: a list of `{name, message?, fields?, expected?, tags?, important?, notes?}` (or `{cases: [...]}`). `csv`: header row with `name`, `message`, `expected` (the decision text; stored as `{"decision": ...}`), optional `tags` (semicolon separated), `important` (yes/no), `notes`; every other column becomes a typed field. A bad row is reported in `problems` and skipped; the rest is created (all-or-nothing is not offered). Rows are numbered from 1 (the first data row, after a CSV header). `preview` (check only, at most 50, fixtures `import.response.json`, `import.response.problems.json`): `[{row, name, inputs, expected, important, tags}]`, each good row as the server read it, so the import screen shows the server's reading instead of parsing the file itself.

`case` view: `{id, test_set_id, name, inputs, expected, tags, important, notes, source, kind: "dev"|"holdout", created_at}` (`kind` shows only for an admin).

## Estimate before a run

`POST agents/{slug}/evaluations/estimate` body `{sets?: [id], cases?: [id], repeats?: 1..5, version_id?}`. Defaults: every set of the agent, every case of those sets, 1 repeat, the open draft (or the live version when there is no draft).

Everyone receives `{cases, runs, version: {id, number, state}, time_text, cases_need_files: [name], ready: bool, problems: [text], partial: bool}`; `time_text` is plain ("about a minute"). Only an admin also receives `admin: {basis, tokens_total: {low, typical, high}, tokens_per_run, cap_total, within_cap, warnings}`. The cap comes from the tenant's settings (default 30 million tokens). Starting does not need a prior estimate call.

### Run some cases only (`cases`)

`cases` names test case ids ("Run this case"; fixtures `estimate.request.cases.json`, `evaluation.start.request.cases.json`). Only those cases run; with `sets` too, every case must belong to one of those sets. An unknown id, another agent's case or a holdout case answers 404; an empty list or more than 500 ids answers 422 `invalid`. Leaving `cases` out runs every case, as before.

Such a run is **partial** (`partial: true` on the estimate, the start answer, the list and the evaluation). It is shown and explained like any evaluation, but it **never decides publishing**: publish readiness and the publish route skip partial runs when they look for the latest evaluation, and naming a partial run in `evaluation_id` is refused ("the evaluation ran only some named test cases"). A run with `sets` alone is not marked partial (unchanged).

## Start, progress, results

`POST agents/{slug}/evaluations` body `{version_id?, sets?, cases?, repeats?}` → `202 {evaluation: {id, state: "running", progress: {done, total}, partial}}`. Runs as a background job in the agents service; the screen polls `GET`. Errors: 409 `evaluation_running` (one at a time per agent; the body names it: `evaluation: {id, state, progress, partial}`), 422 `no_cases`, 422 `cases_need_files`, 429 `too_many_evaluations`.

Retries (MCP gap G-04): an `Idempotency-Key` header (8 to 200 of `A-Z a-z 0-9 . _ : -`; another shape is 422 at the API) makes a repeat safe: the same key from the same person within 10 minutes answers the evaluation it started (202, the same `evaluation`, plus `replayed: true`) instead of a second one or a 409. Only a hash of key and person is stored with the evaluation.

`GET agents/{slug}/evaluations?limit=` → `{evaluations: [summary]}`, newest first, `view`.

`GET agents/{slug}/evaluations/{id}` → `{evaluation}`:

```
state            running | completed | stopped | failed | cancelled
progress         {done, total}
version          {id, number, state}
started_at, finished_at
out_of_date      true when the agent changed after this evaluation ran
partial          true when only named cases ran (the cases filter); never used for publishing
meters           {correct_decisions, important_cases, cases}   same shape as publish-readiness
cases            one row per case: {case_id, name, important, result: right|different|not_run|error, runs, runs_right, why_short}
admin            {tokens_used, latency, model_calls, cap_reached}          admin only
```

`POST agents/{slug}/evaluations/{id}/cancel` → `{evaluation}` (a stopped evaluation is never usable for publishing).

### Why a case passed or failed

`GET agents/{slug}/evaluations/{id}/cases/{case_id}` → `{case: {id, name, important}, expected, got, result, summary, reasons: [text], steps: [text], suggestion: {text, tab} | null, admin?}`.

`summary` and `reasons` are plain sentences ("It answered *reject* where you expected *approve*."). `steps` are the plain run-record sentences (`step_sentences`), never raw prompts. `suggestion.tab` is `instructions`, `skills`, `tables` or `checks`: where to look; it is never applied automatically. `admin` holds the run id and the technical detail.

## Publish readiness

`GET agents/{slug}/publish-readiness` → one object the gate bar shows as it is:

```
state        blocked | passing | published
can_publish  bool        true only when state is passing
headline     one plain sentence
version      {id, number, state}      the version that would be published (or the live one)
etag         the head's ETag (draft-api.md); send it as If-Match on publish to publish exactly this content (MCP gap G-13); absent when there is no version
reasons      [{code, text, action}]   empty unless blocked; action: add_cases | run_evaluation | fix_cases | null
meters       {correct_decisions: {value, threshold, ok}, important_cases: {value, threshold, ok, count}, cases: {count, minimum, ok}}
evaluation   {id, state, finished_at, out_of_date} | null
gate_enabled bool        false when the server runs without the gate (then state is passing and says so)
```

Reason codes: `no_evaluation`, `evaluation_running`, `evaluation_out_of_date`, `evaluation_incomplete`, `evaluation_failed`, `correct_decisions_low`, `important_cases_wrong`, `pass_rate_low` (a kind of case, or the overall match, is below the pass rate the publish gate requires; readiness never says ready when the gate refuses), `too_few_cases`, `no_cases`, `data_changed`, `cannot_verify`. The texts come from the same `publish.judge()` the publish route uses (rewritten in plain words, one `code` per reason) plus the minimum-cases rule. The publish route's own 409 `publish_gate_failed` carries the technical reasons; the screen shows these instead.

State `published` means the agent has no open draft: the live version is the head. The minimum-cases rule applies only to an agent that has never been published.

## Errors

`{error, detail?}` with the existing codes: 403 `forbidden`, 404, 409, 413, 422 `invalid` (`detail` is one plain sentence). Agent not found: 404.

## Try it (interactive test)

A chat-style test on the Evaluation tab: give an input, see the agent's answer and which checks passed. One run is one **turn**; turns of one **try session** share a short history so a conversational agent can be followed up. A try is a **test run**: no workflow, no ticket, nothing but the run record is written (marked `source.kind = test`, node `try`).

| Route | Needs | Body → answer |
|---|---|---|
| `POST agents/{slug}/draft/try` | `create` | `{message?, fields?, files?, target?: "draft"\|"published"}` → `{try}` (turn 1 of a new session). Default target `draft` |
| `POST agents/{slug}/draft/try/{session}/turns` | `create` | `{message?, fields?, files?}` → `{try}` (same target and version as the session) |
| `GET agents/{slug}/draft/try/{session}` | `create` | → `{try}` of the current turn (`running`, or its answer) |
| `DELETE agents/{slug}/draft/try/{session}` | `create` | → `{ended: true}`; stops a running turn |
| `POST agents/{slug}/draft/try/{session}/save-case` | `edit` | `{name, test_set?, turn?, expected?, important?, notes?}` → `201 {test_set, case}` |

`files` are sample files uploaded through `POST test-files` (`[{name, blob_path}]`, at most 25). At least a message, fields or files is required.

`try` answer: `{session, turn, ran, status, summary, output, checks, steps, follow_up_allowed, expires_in_minutes, admin?}`.

- `ran`: `{target, version: {id, number, state}, label}`. The label is the sentence to show: "Running your draft (version 4), not live yet." or "Running the published version (3), live. This is a test: no ticket is created." The server decides it, the UI does not.
- A turn runs in the background. A call that finishes within about 20 seconds answers with the result. A slower one answers `status: running` (no output, checks, steps or `admin`); read the session every few seconds until the status changes. While a turn runs, another turn is refused (409 `try_running`) and the session does not expire. A turn is stopped after 15 minutes (`failed`). At most 3 turns run at once per tenant (429 `too_many_tries`).
- `status`: `running`, `done`, `needs_review` (the agent sent the case to a person) or `failed` (nothing usable; `summary` says so in plain words, never a technical error).
- `output`: the agent's structured answer (null when failed). `checks`: `[{text, ok, severity: "error"|"warning"}]`, one per check that ran, in plain language. `steps`: the plain run-record sentences.
- `admin` (removed for everyone but a Tenant Admin or staff): `{run_id, tokens_in, tokens_out, ms, model}`.
- Errors: 409 `no_draft` (no unpublished changes: try the published version), 409 `no_published_version`, 404 `session_expired` ("This test session ended. Start a new one."), 422 `invalid`, 429 `too_many_tries`. A session lasts 30 minutes since its last turn, holds at most 20 turns, belongs to the person who started it, and is kept in the memory of the agents service (a restart ends it: the same 404).
- A follow-up turn hands the agent the earlier turns as `inputs.conversation` (`[{message, answer}]`), so an agent built for a conversation can use them.

Save as a test case: the case input is that turn's message and fields (files are kept as references and make the case unusable for evaluation until they are removed, see above). `expected` is what the person marks as right (an object such as `{"decision": "approve"}` or just the decision text); when omitted it defaults to the answer's `decision`, or empty. `test_set` is a name (created when missing, default "Saved from Try it"). 409 `case_exists`. Audited like every write.
