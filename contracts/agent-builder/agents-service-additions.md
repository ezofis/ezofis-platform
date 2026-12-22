# Agents service additions (contract 4.2, implemented by P2-A)

Internal API of `services/agents`, prefix `/internal/agent-builder/tenants/{tenant_id}` (tenant id = canonical UUID; anything else is 404).
Callers: the .NET API only (never a browser). Fixtures: `fixtures/responses/*.json`, `fixtures/envelopes/*.json`; schemas: `responses.schema.json`, `run-envelope.schema.json`, `display.schema.json`.
Phase 1 routes (runs, publish, rollback, publish-policy, BYO, health) stay as they are (see `services/agents/app/agent_builder/README.md`); this file lists only what Phase 2 adds or changes.

## 1. Headers and roles

| Header | Meaning |
|---|---|
| `X-Gateway-Key` | shared key (`GATEWAY_ADMIN_KEY`); missing/wrong = 401, unset on the server = 404 (unchanged) |
| `X-Actor` | user id (GUID) or service name; recorded in audit meta and logs |
| `X-Tenant-Id` | the caller's tenant; for `tenant_admin`, `tenant_user` and `workflow_engine` it MUST equal the tenant in the path (403 otherwise) |
| `X-Actor-Role` | `staff` \| `tenant_admin` \| `workflow_engine` \| `tenant_user` (anything else 403) |
| `X-Actor-Perms` | NEW. Comma list of Agent Builder actions the .NET API computed for the user: `view,create,edit,delete,approve,export,manage`. Required for `tenant_user`; ignored for the other roles |

Effective permissions: `staff`, `tenant_admin` = all actions. `workflow_engine` = exactly run create, run get, run list (no other route, whatever it sends). `tenant_user` = the listed actions.
The browser never sets these headers: the .NET API computes them from the JWT and role data and drops anything the client sent.

## 2. Route table (the required action is configuration, not code)

The mapping route -> required action is one table in the agents service config (`AGENT_BUILDER_ROUTE_ACTIONS`, JSON, default below), so tightening later is a config/data change. Every profile holds all actions by default (decision 5), so the table is permissive in practice.

| Route | Required action | `workflow_engine` |
|---|---|---|
| `GET /agents`, `GET /agents/{slug}`, `GET /agents/{slug}/versions`, `GET /agent-versions/{id}/summary` | `view` | no |
| `POST /agents/import` | `edit` | no |
| `POST /starter-agents/install` | staff only | no |
| `POST /agent-runs` | `create` | yes |
| `GET /agent-runs`, `GET /agent-runs/{id}` | `view` | yes |
| `GET /agent-runs/{id}?detail=full` | `view` + `manage` (prompts) | no |
| `POST /agent-versions/{id}/publish`, `POST /agents/{slug}/rollback` | any Agent Builder access (`view`); the evaluation gate still applies | no |
| `GET/PUT /agents/{slug}/publish-policy` | `manage` | no |
| (future) delete / export of agents | `delete` / `export` | no |

403 (not 404) for a missing action. Unknown role = 403.

## 3. New read endpoints

### `GET /agents?status=published|draft|archived` -> `agentsList`
Default `status=published` (agents with a published version). Fixture `agents.list.json`.

### `GET /agents/{slug}` -> `agentDetail`; `GET /agents/{slug}/versions` -> `versionList`
404 `{"detail": "Agent not found."}`. Fixtures `agent.*.json`, `versions.*.json`.

### `GET /agent-versions/{id}/summary` -> `versionSummary`
What the editor and the ticket view need, **no prompts, no instructions, no rule text**:
`output_schema` (JSON Schema with `x-display` hints, see `display.schema.json`), `display` (the definition's display block), `routing` (`field` and the outcome list `{value, outcome}`, e.g. `decision` -> QUALIFY/NEEDS_REVIEW/DISQUALIFY), `inputs` (`accepts_files`, `documents`, `fields`), `validators` (id, severity, applies_to, message), `tools`, `on_failure`, `model.source`. `id` may be any version (draft, published, retired). `routing` is `null` for an agent without output routing; the outcomes are listed in the order of the routing field's `enum` in the output schema (stored definitions are JSONB and do not keep YAML key order). `inputs.accepts_files` is true when the agent declares `inputs.documents` (files are prepared server-side, section 4) or has a Document Preparation tool. `content_hash` is the raw SHA-256 hex of the definition. Fixtures `version-summary.*.json`; a PG test asserts the real output equals them (ids and `state` aside).

`GET /agents` rows: `icon` is derived from `kind` (extract `file-text`, classify `tags`, decide `file-search`, generate `sparkles`; there is no icon column), `display` is `{tab_title}` of the current (else newest) version, `current_version` is null until a version is published. `status=published` (default) lists non-archived agents that have a published version; `draft` and `archived` filter by the agent status.

### `POST /agents/import` (`edit`)
Body: `{"definition": "<YAML or JSON text>", "format": "yaml|json"}` (or an object). Creates the agent if the slug is new and saves a DRAFT version (never publishes); 422 with path-qualified issues on an invalid definition (the Phase 1 loader errors, including the new `display` validation). Response: the version row view used by publish (`{"version": {id, agent_id, number, state, content_hash, published_at, meta}}`), 201; a `warnings` list (unknown `x-display` hint keys) is added when there are any. An agent has one editable draft: importing again overwrites it (same version number). 422 body: `{"detail": {"error": "invalid_definition", "issues": [{"path", "message"}]}}`.

### `POST /starter-agents/install` (staff only)
Installs `document-preparation` and `ftl-qualify` for the tenant (wraps `builtin.ftl_import`/the definition importers), publishing them **without** the gate (starter agents are trusted content). Idempotent: an agent whose published `content_hash` already equals the shipped one is `skipped` (`{slug, version, reason: "up_to_date"}`). The static definition check still runs: **FTL Qualify cites rule books and a price book that are customer data (imported with `python -m app.agent_builder.builtin.ftl_import`), so on a tenant without them it is saved as a DRAFT and reported as `{slug, version, state: "draft", issues: [...]}`**; Document Preparation publishes. The version meta of a published starter has `starter: true`. Response `starterInstall` (`starter-agents.install.response.json`).

## 4. Changes to the run API

### Request (`POST /agent-runs`)
Phase 1 fields stay. New or clarified:
* `inputs.files[]` items: `{"name", "blob_path" | "content_b64" | "path"}`.
  * `blob_path` = path inside the tenant's blob container `ezts{tenantId}` (e.g. `inbox/2026/11/14/<guid>_spec.pdf`), the same value the API passes to static-metadata OCR (#260). The service reads it through the existing tenant blob reader; the container comes from the path's TENANT, never from the request, so a path can never reach another tenant (leading `/`, `..`, scheme or container prefixes are 422).
  * `content_b64` only for small files (the body cap `AGENT_BUILDER_MAX_INPUT_BYTES` still applies to the request body, default 5 MB). `path` (agents container filesystem) stays for local development only and is refused unless `AGENT_BUILDER_ALLOW_LOCAL_PATHS=true`.
  * Size cap per blob file: `AGENT_BUILDER_MAX_FILE_BYTES` (default 100 MB); over the cap -> that file becomes a document with status `unreadable`, reason `file_too_large`, not a failed run.
* **Files are prepared by the service for any agent that declares `inputs.documents`** (new, was only inside Document Preparation's tools): before the model loop, `docprep.prepare_files(inputs.files)` runs (cached by content hash, so Document Preparation then Qualify on the same files parse once) and its result becomes `inputs.documents` and `inputs.email`. Unreadable and `needs_ocr` documents are listed to the model as unreadable, as in Phase 1. No OCR is attempted (decision 1). **Qualify inputs gap (resolved by P2-A):** Document Preparation's output has no document text, so FTL Qualify cannot take it as `inputs.documents`. When the caller gives `inputs.files` and no `inputs.documents`, the service prepares the files itself (text layer, cached by content hash) and Qualify receives the text; the engine therefore sends Qualify the same `inputs.files` (blob paths) as Document Preparation, plus `inputs.steps.prep` for the RFQ header fields. A caller that already sends `inputs.documents` (a map of doc id to prepared document) is left alone. After preparation `inputs.files` is reduced to names and blob paths in the stored run.
* `inputs.steps.<key>` = `{"status", "outcome", "output"}` of an earlier node's run, passed through verbatim (the engine builds it from stored runs; the agent sees it as input, fields selected by the definition's `inputs.fields`).
* Role of the caller and the actor are recorded in `run.input_refs` (`actor_role`, `actor`, `source`, and for blob files `blob_files`). Runs created by `workflow_engine` are abandoned by the reaper after `AGENT_BUILDER_ENGINE_STALE_RUN_S` (default 900) instead of `AGENT_BUILDER_STALE_RUN_S`.
* NEW `overrides` (all optional; recorded in `run.input_refs.effective_config` with the version number): `{"node_note": "<=1000 chars appended to the instructions", "validator_severity": {"<id>": "error|warn"}, "ocr": "auto|off", "record_sources": {"<master name>": "<form id>", "table:<table id>", "agent:<table name>" or "connector:<connection id>"}}`. `record_sources` (node setting `recordSources`) points one of the definition's `records` at another form of the tenant, at a table of Settings > Tables (`table:<id>`), or at one of the agent's own tables (`agent:<name>`, read at the revision the run uses, like `lookup`), for that run only, so each workflow can use its own master (for example its own PO master) with the same agent version; only names the definition declares, values must be form ids, `table:<id>`, `agent:<name>` or, for `po_master` only, `connector:<id>` (else 422). `connector:<id>` reads purchase orders live from the tenant's connection (QuickBooks today), searched by PO Number only; nothing is written to it. A `records` entry marked `optional: true` (no form of its own) is available to the run only when `record_sources` names it; otherwise the run does not have it and the agent skips the work that needs it. `ocr` (node setting `inputs.ocr`, default `auto`) decides whether images and scanned PDF pages are read through the platform OCR service (`ocr_extract_url`, at most `AGENT_BUILDER_OCR_MAX_PAGES` pages per file); with `off`, or when OCR finds no text, they stay `needs_ocr`. A `validator_severity` entry may tighten (`warn` -> `error`); loosening a validator that is `error` in the definition is 422 unless the definition sets `on_failure.allow_node_loosen: true`.
* NEW `source` (optional, audit only): `{"kind": "workflow|test|rerun", "node": "<activity id>"}`.
* `mode: "async"` (what the engine uses) returns 202 as in Phase 1 (`run-accepted.async.json`); idempotency key `instance:activity:attempt`; a repeat with the same key returns 200 `created:false` with the same run id.

### Run envelope
Phase 1 envelope plus **`display`**: `{tab_title, insight, summary, headline_amount, currency, score, reference_no, project, party, chip}`, resolved from the definition's `display` block (see `display.schema.json`; `insight` is clipped to 120 chars; `chip` = `status_map[outcome]`). `summary` and `insight` of the envelope are now taken from `display.summary_field` / `display.insight_field` (fixes FTL Qualify, whose fields are `reasoning` and `ai_insight`). Schema: `run-envelope.schema.json`. Fixtures: `envelopes/*.json`.

Run outcomes the engine must handle:
| status | outcome | output | meaning / what the node does |
|---|---|---|---|
| `succeeded` | routing outcome | object | route by `outcomes[outcome]`; unrouted outcome = failure policy |
| `review` | the definition's `on_failure.outcome` (e.g. `NEEDS_REVIEW`) | null | validators still failing after repairs; route like that outcome if the node maps it, else the review route; `review.errors` go to the ticket comment |
| `failed` | null | null | `error` = `<kind>: <message>`; retry with `attempt+1` when `kind` is `abandoned`, `interrupted`, `model_timeout`, `model_error`; otherwise failure policy |
| `running` / `queued` | null | null | keep polling |
Document Preparation maps `needs_ocr`, `failed` (nothing readable) to its own outcomes `NEEDS_OCR`, `FAILED`: these are `succeeded` runs and route like any outcome (the sample node settings send them to review).

### `GET /agent-runs/{id}` -> `runRecord` (`run-record.ftl-qualify.qualify.json`)
Unchanged from Phase 1 apart from `run.display`.

## 5. Definition changes (YAML/JSON key `display`, validated by `definition/schema.py`)
`display` block per `display.schema.json#/$defs/agentDisplay`; `x-display` hints inside `output.json_schema` per `#/$defs/xDisplay` (hints never affect validation; an unknown hint key is a definition warning, an invalid value is an error). Both built-in definitions get a display block (`fixtures/display/*.json` are the exact values) and FTL Qualify gets the hints from `fixtures/schemas/ftl-qualify.output.schema.json`. A test in `services/agents/tests/agent_builder/test_p2_contracts.py` keeps the fixture schemas equal to the built-in YAML schemas minus the hints, so P2-A changing a YAML schema must update the fixture in the same commit.

## 6. Settings added by P2-A
`AGENT_BUILDER_ROUTE_ACTIONS` (JSON object, route key -> list of actions; keys: `agent_read, agent_import, starter_install, run_create, run_get, run_list, run_get_full, publish, rollback, policy_read, policy_write, tenant_health`; values: the seven actions, `any` or `staff`; unknown keys/values are ignored so a typo cannot open a route; `workflow_engine` stays limited to run create/get/list whatever the table says), `AGENT_BUILDER_MAX_FILE_BYTES` (100000000), `AGENT_BUILDER_ALLOW_LOCAL_PATHS` (false), `AGENT_BUILDER_ENGINE_STALE_RUN_S` (900; reaper limit for runs created by `workflow_engine`, decision Q23). Document them in `.env.example` and the README.
