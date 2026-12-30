# Agent Builder (Phase 1 core)

Agents are **data** (a definition) run by one **generic runner**. Nothing here imports or depends on the
hard-coded agents (`app/ftl`, ...) or on routes and tables outside the `agents` schema.

```
definition/   YAML/JSON -> AgentDefinition (pydantic), loader with readable errors, content hash
store/        tenant-DB schema (versioned SQL in db/tenant/agents/), AgentBuilderRepository (tenant-scoped),
              resources_repo.py (transactional ingestion store)
runner/       AgentRunner: model client, prompt, tool loop, repair loop, run trace, result envelope
tools/        submit_output, calculate, lookup, search_rules, get_rule, load_skill, load_rule, read_document, search_memory
docprep/      Document Preparation: textlayer.py (eml/pdf/docx/text -> prepared documents, statuses, cache), ocr.py (images and scanned pages) and its tools
builtin/      built-in agent definitions shipped as data (document-preparation.yaml, ...)
resources/    ingestion of files into resources: parsers (pdf/docx/xlsx), chunker, embedder, rule-book and price-book import
validators/   CEL engine (cel-expr-python), static publish checks, computed fields, adapter for the runner
contracts.py  the seam between runner/tools and the validator engine (Validator, ValidationContext, ...)
```

## How a run flows

1. `definition` -> `store`: a definition is imported as a **draft** version; `publish_version` makes it immutable and
   current (and retires the previous one). Rule books and lookup tables (rows) are uploaded per agent, with revisions.
2. `AgentRunner.run_version(version_id, inputs)` resolves the model, creates the run row (idempotent per
   `instance:activity:attempt`), runs a **preflight** (tools implemented, output schema valid, validators compile,
   rule books / tables / resources exist) and builds the prompt.
3. Bounded **tool loop**: the model calls tools (`lookup`, `calculate`, `search_rules` ...); every call is a trace step.
4. The model must finish with `submit_output`. The tool checks the JSON Schema, then the **validators**:
   * `CelValidator.validate` evaluates every validator over the output. Sources: the output itself, tenant-scoped
     `lookup("table", key)` over **prefetched** rows (the engine is synchronous; rows are fetched through the run's
     tenant-bound repository and the evaluation repeats until nothing is missing), and `has_rule` against the run's
     rule-book ids. A **failed or errored** validator of severity `error` blocks; `warn` is recorded only.
   * Blocking results go back to the model as `{id (rule id), path, message}` for a **repair round**
     (`on_failure.max_repairs`). Still failing -> status `review` (outcome from `on_failure`), never a guessed output.
     A token-budget overrun also ends as `review`. Before that happens the runner stops the searching: when one more tool round could use up
     the tokens the final answer needs, only `submit_output` is offered and the model is told to submit what it has, without guessing.
   * When validation passes, `CelValidator.finalize` fills the schema's `computed` fields (platform-computed, never by the
     model) and that output is what is stored.
5. The envelope (status, outcome, output, warnings, review info, usage) is rebuilt from the stored run.

A definition that has validators but no engine configured, or whose validators do not compile, is **refused**
(`failed`, `validators_unavailable`, before any model call): rules are never silently skipped.

## Resources (rule books, price books, documents)

`resources/ingest.py: ingest_resource(repo, embedder, agent_id=, name=, data=, filename=, options=IngestOptions(kind=...))`
turns an uploaded file into a new **revision** of a named resource, in one transaction (`ResourcesRepository.activate_ingested`):

* `kind="document"`: parsed, chunked (page/section kept), embedded (pgvector, optional) -> `resource_chunk`; read by `search_memory`.
* `kind="rulebook"`: rule rows (rule id, category, when/then, severity, status) from an Excel/Word/PDF table -> `agents.rulebook`
  and `rulebook_row`; the rule ids are what `get_rule`, `search_rules` and the validators' `has_rule` see.
* `kind="table"`: a price book or other reference table -> `agents.lookup_table` / `lookup_row` (key column auto-detected or
  configured, alias columns such as old codes become extra keys, price columns parsed to numbers: `"$1,234.50"` -> `1234.5`).
  Rows keep their original column names, so a validator reads a price as `lookup("price_book", code)["Price CAD"]` (dollars,
  compared with `money(...)`); tables you build with integer cents work the same.

One active revision per agent and name: a successful import supersedes the previous one (its chunks and rows are kept for replays);
a failed import is stored as `failed` and the previous revision stays active. `search_memory` and `lookup` only use the
active (or pinned) revision. The runner records the used revisions in `run.resource_revisions`. A definition refers to them by name:
`rulebooks: [{name: qual}]` and `resources: [{name: price_book, kind: table}, {name: manual, kind: document}]`.

**Upload in the web** (Skills tab, "Uploaded documents"): `knowledge_upload.py` reads the file in the background (OCR for scanned
pages and images, no embeddings) and adds the document and `search_memory` to the agent; contract in
`contracts/agent-builder/data-api.md`.

CLI (needs the tenant database; `--embedder fake` needs no model, `none` skips embeddings):

```bash
cd services/agents
export AGENT_BUILDER_DATABASE_URL=postgresql://...      # or --dsn
python -m app.agent_builder.resources import --tenant demo --agent toy-quote --create-agent \
  --name price_book --kind table --key-col "Product Code" --alias-col "Old Code" --embedder fake prices.xlsx
python -m app.agent_builder.resources import --tenant demo --agent toy-quote \
  --name qual --kind rulebook --rule-id-col "Rule ID" --embedder fake rules.xlsx
python -m app.agent_builder.resources import --tenant demo --agent toy-quote --name manual --kind document --embedder fake manual.docx
python -m app.agent_builder.resources report --tenant demo --agent toy-quote [--name price_book] [--json]
```

`import` prints the report (rows read/kept, warnings such as duplicate or missing ids and unparsed numbers). Further options:
`--value-col`, `--price-col`, `--sheet`, `--rule-key TABLE=COL1,COL2`, `--chunk-words`, `--overlap-words`, `--json`.
An end-to-end example (Excel rule book and price book -> toy agent with `lookup` and `has_rule` validators) is
`tests/agent_builder/test_resources_e2e_pg.py`.

### Rule-book precedence (several rule books)
When a definition lists several rule-book resources (`rulebooks:` first, then `resources:` of kind `rulebook`), their ORDER is the
precedence: the first book that has a rule id wins. This is how a separate "written overrides" document takes precedence over the
main rule book. `get_rule` returns the winner with `source` (`<resource> r<revision>`) and `overrides` (later books that also
define the id); asking for a later book explicitly (`rulebook=`) adds `overridden_by`. `search_rules` lists each id once (the
winner; shadowed copies are skipped unless a single book is requested). The prompt's rule-book summary says "precedence n of m" and
marks `(overrides X)` / `(OVERRIDDEN by Y: do not use this one)`. Rule ids compare case-insensitively in search and summary; `get_rule`
matches the exact key. Nothing in the code knows about specific books or customers.

### Column names in price books / tables
Every column is stored under its original header (`Price CAD`) and under its snake_case identifier (lower case, each run of
non-letters/digits becomes `_`: `Price CAD` -> `price_cad`, `Width (in)` -> `width_in`), so a validator can write
`lookup("price_book", code).price_cad` or `["Price CAD"]`. `--column-alias "Price CAD=price"` (repeatable) adds more names
(identifiers only). Parsed price columns also get an exact integer `<column>_cents` (`Price CAD_cents`, `price_cad_cents`, `price_cents`).
An alias that clashes with another column or alias is skipped with a `column_alias_skipped` warning; the original header always stays.
Alias (old code) rows show the alias value under the key column and its aliases and carry `_alias_of`.
Default rule-id column names: `rule_id, trigger_id, issue_id, source_id, test_id, id, rule_no, rule_number, rule_key, ref, reference`.

## Plugging the engine in

```python
from app.agent_builder.runner import AgentRunner
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check

runner = AgentRunner(repo, resolver, validator_factory=cel_validator_factory())

# publish with the static checks (syntax/types, unknown output fields, unknown rule ids / tables, non-boolean
# when/expect, invalid computed); on issues nothing is published and DefinitionError lists them with paths
await repo.publish_version(version_id, check=publish_check)
await repo.import_definition(text, publish=True, check=publish_check)   # draft is saved, publish refused
```

The hook is opt-in: `publish_version(version_id)` without `check` behaves as before.

## Run from the command line (fake model, real engine)

No model call, no network; needs a scratch PostgreSQL (see `tests/agent_builder/README.md` for the docker command).
The CLI wires the real CEL engine.

```bash
cd services/agents
python -m app.agent_builder.runner app/agent_builder/definition/examples/toy-summarizer.yaml input.json \
  --database-url "$AGENT_BUILDER_TEST_DATABASE_URL" --tenant demo --fake-script script.json
```

`script.json` is the list of assistant turns the fake model plays, e.g.
`[{"tool_calls":[{"name":"submit_output","arguments":{"output":{"summary":"..","decision":"ok"}}}]}]`.
To see a repair round with the real engine, add a validator to the toy definition
(`validators: [{id: V-LEN, expect: "size(summary) <= 30", message: "summary must be at most 30 characters", applies_to: summary}]`)
and give the fake script a too-long summary first, then a short one: the trace shows
`model_call, tool_call, validator, repair, model_call, tool_call, validator` and the run succeeds.
The toy agent of the end-to-end tests (three validators, a lookup table and a computed field) is in
`tests/agent_builder/toy_quote.py`.

## Tests

```bash
cd services/agents
pytest tests/agent_builder -q          # no database, no network; DB tests skip
```

With a database (also runs the repository, migration and PostgreSQL end-to-end tests):

```bash
docker run -d --rm --name ab-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=agentbuilder_test \
  -p 55432:5432 pgvector/pgvector:pg16
export AGENT_BUILDER_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/agentbuilder_test
pytest tests/agent_builder -q
```

Details per file: `tests/agent_builder/README.md`. The validator language and limits: `validators/README.md`.

## Document Preparation (built-in agent, WP7)

`builtin/document-preparation.yaml` is a normal definition (kind `extract`). Its tools (`docprep/tools.py`: `list_attachments`,
`read_email`, `read_attachment`, `detect_headings`, `read_form_fields`) read the run's `inputs.files`
(`[{"name", "path" | "content_b64"}]`, given by the platform, never chosen by the model) through `docprep/textlayer.py`:
PyMuPDF text layer, DOCX, e-mail and attachments, text/HTML.

**OCR (`docprep/ocr.py`).** Each run gets an `OcrReader` (bound in `current_ocr` by the run API) unless the workflow node sets
`inputs.ocr = "off"` (sent as `overrides.ocr`) or `ocr_extract_url` is empty. With a reader, image files and PDF pages without a usable
text layer (that hold an image) are sent to the platform OCR service, a page at a time (`AGENT_BUILDER_OCR_MAX_PAGES` per file,
`AGENT_BUILDER_OCR_WORKERS` at once, `AGENT_BUILDER_OCR_TIMEOUT_S` each). Such a document is `ok` with `ocr_pages` and `text_source`
(`ocr` or `mixed`) and a warning that OCR text can be misread. What OCR cannot read stays `needs_ocr` (reason `ocr_failed` or
`ocr_no_text`); an OCR outage is not cached, so the next run tries again. Without a reader (tests, evaluation, OCR off) a scanned PDF or
an image is reported `needs_ocr` (a PDF with some blank pages lists `pages_needing_ocr`). A broken or unsupported file is `unreadable`,
each with a reason. The text-layer tools read files in a worker thread, never on the event loop. The overall status is `prepared` / `partial` / `needs_ocr` / `failed`; validators `DP-*` reject
a result whose statuses, OCR list or specification choice disagree with the documents, so a wrong claim is repaired or ends in review.
Parsing is cached by content hash (`PrepCache`), so a re-run costs no extra parsing. The key is tenant + content hash + reader
(`reader_kind`) + OCR setting + `PREP_VERSION`, and a file being read is locked per key, so two runs that need the same new file at
once read it once. With `AGENT_BUILDER_PREPARED_CACHE=true` (off by default) a document read for a run is also kept in the tenant
database (`agents.prepared_document`, migration `0011`, compressed JSON) and found there after a restart or deploy, or from another
process (`docprep/shared_cache.py`). The run API binds it per request; a lookup or save waits at most
`AGENT_BUILDER_PREPARED_CACHE_TIMEOUT_S` (5) and any database problem only logs `agent_prepared_cache_failed` and reads the file as
before. OCR outages are never kept. The reaper deletes rows unused for `AGENT_BUILDER_PREPARED_CACHE_DAYS` (30). Raise
`PREP_VERSION` whenever the reader changes what it produces for the same bytes. `textlayer.prepare_files` returns the same
`{"email", "documents"}` shape the runner and `read_document` expect, so it is also the production replacement for the dev-only
`evaluation/dev_inputs.py`. Tests: `tests/agent_builder/test_docprep_*.py` (synthetic files from `docprep_support.py`).

## FTL Qualify as data (WP8)

`builtin/ftl-qualify.yaml` is the FTL qualifier as a normal definition: instructions and the five decision steps ported from the legacy
`skills/ftl_qualifier/SKILL.md` and `rules/*.mdc` (no references to the legacy code backstops), rule books `ftl-overrides` (listed first =
precedence) and `ftl-rulebook`, the price book `ftl-price-book` (table: exact `lookup` plus `search_memory`), an output schema (decision
qualify / disqualify / needs_review, matched and excluded items with evidence = doc id, page and exact quote, reasons with rule ids and
references) and 12 CEL validators. FTL's files are customer data and are not in the repository:

```bash
cd services/agents
python -m app.agent_builder.builtin --tenant T --assets DIR_WITH_THE_THREE_XLSX --dsn postgresql://... --embedder fake   # or configured
```

(`builtin/ftl_import.py`: saves the draft, imports the three files with the recipe, publishes with the static publish check.)

The validators replace the legacy code overrides, with one difference that is on purpose: **nothing overrides the model's answer**. A failing
check is returned to the model with its rule id (repair round) and, if it stays wrong, the run ends in `review` (`NEEDS_REVIEW`), never a guess.

| legacy override | validator |
|---|---|
| `_enforce_new_construction_disqualify` | `FTL-NEWCON` |
| `_enforce_unknown_project_type_needs_review` | `FTL-UNKNOWN` |
| `_enforce_ambiguous_item_qualify_threshold` | `FTL-THRESHOLD` |
| lone detector / zero grounded items (`_enforce_unsupported_operator_lone_detector`, Step 3/4) | `FTL-LONE`, `FTL-ZERO` |
| `_fit_inbox_insight` (trim to 120) | `FTL-INSIGHT` (reject instead of trim) |
| quote alignment: safeties never auto-quoted, no power supply next to an operator, catalog codes | `RT-014`, `DET-002`, `FTL-CATALOG` (+ `FTL-AMBIGUOUS`, `FTL-GROUNDED`, `FTL-RULE-IDS`) |

Not ported: `_enforce_wittur_allowed_operator_package` (dead code in the legacy agent), the keyword tagger (replaced by a fixed `category`
enum in the output), the code-computed "structure signal" (the model classifies; Document Preparation provides headings) and the quote-side
companion logic. A validator with a `rule_id` reports that rule id (`RT-014`, `DET-002`).

Added after the port: `FTL-NEWCON-EVIDENCE`. A `new_construction` answer must carry `project_type_evidence` (doc_id, page, the exact
words that show an all-new installation), and that quote must not say modernization. It stops a "modernization" RFQ with unreadable
attachments from being labelled new construction to disqualify it. The field is optional for the other project types.

Offline evaluation without model credentials: `builtin/ftl_replay.py` turns RECORDED legacy runs into a `--fake-script` for the evaluation
runner (what the new validators accept or reject); it does not measure a model.

## Tenant schema in the running service

`store/startup.py`. `AGENT_BUILDER_SCHEMA_MODE`:

* `lazy` (default): the first Agent Builder call for a tenant applies the pending `db/tenant/agents/NNNN_*.sql` files (versioned,
  checksummed, session advisory lock, so instances starting together do not race), once per process per tenant.
* `startup`: lazy, plus a background pass over every active catalog tenant after boot (does not block or fail the boot).
* `off`: the service never changes a tenant database; endpoints answer 503 until `scripts/apply_tenant_agents_schema.py` was run.

A failure stays with its tenant: that tenant's requests get 503 with a generic message for `AGENT_BUILDER_SCHEMA_RETRY_S`
(default 60), the cause is logged redacted (`agent_builder_schema_ensure_failed`), other tenants are unaffected.

## Run API and observability (WP10)

Internal, `X-Gateway-Key` + `X-Actor-Role` (`staff` | `tenant_admin`) + `X-Actor` + `X-Tenant-Id`, exactly like the BYO endpoints
(`api.py`, `api_common.py`). Paths below are under `/internal/agent-builder/tenants/{tenant}`:

| Call | What |
|---|---|
| `POST /agent-runs` | body `{agent: slug [, version: n] \| version_id, inputs, mode: sync\|async, idempotency_key, correlation_id, workflow_id, instance_id, activity_id, attempt}`. `sync` returns the result envelope (200, also for `review`/`failed`: the outcome is in the body). `async` returns 202 `{run_id, location}` once the run record exists; 429 when `AGENT_BUILDER_MAX_CONCURRENT_RUNS` are in flight. `agent` alone runs the published version; a draft can be run with `version` or `version_id`. |
| `GET /agent-runs/{run_id}?detail=summary\|full` | envelope + stored record + trace (model calls, tool calls, validator results, repairs, per-step ms/tokens). Secrets are masked and long strings clipped in the trace. |
| `GET /agent-runs?agent=&status=&outcome=&limit=&cursor=` | run summaries, newest first, keyset cursor. |
| `GET /health` (gateway key only) and `GET /health` under a tenant | subsystem health (validator engine, BYO key storage, schema mode, async slots); tenant schema version, run counts, runs stuck `running` over an hour. |

```bash
curl -s -X POST "$AGENTS/internal/agent-builder/tenants/$TENANT/agent-runs" \
  -H "X-Gateway-Key: $GATEWAY_ADMIN_KEY" -H "X-Actor-Role: staff" -H "X-Actor: me@example.com" -H "Content-Type: application/json" \
  -d '{"agent":"document-preparation","inputs":{"documents":{}},"mode":"sync"}'
```

Logs (`orchestrator.agent_builder`, JSON): `agent_run_requested`, `agent_run_started`, `agent_run_finished` carry `run_id, tenant_id,
agent, agent_version, correlation_id`, status, tokens, latency, model_ref, counts. Never inputs, documents, outputs, prompts or keys.
`agent_run_requested` also has `prepare_ms` (blob download + document preparation before the run exists). File reading adds
`agent_run_files_fetched` (`tenant_id, files, failed, bytes, ms`) and one `agent_document_prepared` per file read (`tenant_id`,
first 12 characters of the content hash, `file_ext, bytes, kind, status, pages, ocr_pages, cache` = hit | shared | miss, `total_ms`, and on
a miss `text_ms, fields_ms, tables_ms, ocr_ms` with their `*_calls`). No file names. The cache key is the content hash plus the
reader (`reader_kind`), so the PDF inside an email and the same PDF stored beside it are read once.
Metrics (`GET /metrics`, fixed labels only): `agent_builder_runs_total{outcome}` (outcome = run status: succeeded, review, failed; the label key is reused because `tests/test_metrics_no_identifier_leakage.py` fixes the allowed keys) (review rate = review / all),
`agent_builder_run_failures_total{kind}`, `agent_builder_run_latency_seconds{outcome}`, `agent_builder_tokens_total{kind}`,
`agent_builder_validator_failures_total{kind}`, `agent_builder_repairs_total`, `agent_builder_schema_ensure_total{outcome}`,
`agent_builder_async_runs_in_flight`.

### Publish, rollback, reaper

* `POST .../agent-versions/{version_id}/publish` `{evaluation_id?}`: publishes a draft only if a stored evaluation of exactly this
  definition passed (`publish.py`: same version, `version_content_hash` equal to the version's `content_hash`, completed, nothing
  skipped/lost/capped, `critical_pass_rate >= AGENT_BUILDER_PUBLISH_MIN_CRITICAL_PASS_RATE` (1.0), runner failures
  `<= ..._MAX_FAILED_RATE` (0.0)). The latest completed evaluation decides unless `evaluation_id` names one. Refusal is 409 with the
  reasons. `AGENT_BUILDER_PUBLISH_GATE=false` switches the gate off (recorded as `gate: disabled` in the audit). Static publish checks
  (`publish_check`) still run. The previous published version is retired and kept. Audit: `meta.published_by`, `published_by_role`,
  `publish_evidence`, `published_at`, log `agent_version_published`.
* `POST .../agents/{slug}/rollback` `{version}`: re-publishes an earlier version as a new version (not gated again; it passed when first
  published). Audit in `meta.rolled_back_from`, `rolled_back_by`.
* Reaper (`reaper.py`): runs still `running`/`queued` after `AGENT_BUILDER_STALE_RUN_S` (3600) become `failed` with `abandoned: ...`.
  Startup sweep over catalog tenants (never creates schema) and every `AGENT_BUILDER_REAPER_INTERVAL_S` (600) for tenants used by this
  process; `FOR UPDATE SKIP LOCKED`, so instances do not collide. `AGENT_BUILDER_REAPER_ENABLED=false` turns it off.

### Per-agent thresholds and resource drift
* `GET|PUT .../agents/{slug}/publish-policy` (`{min_critical_pass_rate, min_overall_match}`, numbers 0..1 or null = server default; stored on
  `agents.agent.publish_policy` with `updated_by`/`updated_at`). `min_critical_pass_rate` applies to each case kind; `min_overall_match` to
  the rate pooled over all kinds. The publish gate evidence (and the version's audit meta) names each applied threshold and its source
  (`agent` / `server default`). Server defaults: `AGENT_BUILDER_PUBLISH_MIN_CRITICAL_PASS_RATE` (1.0), `..._MIN_OVERALL_MATCH` (unset).
* The evaluation runner stores the resource revisions the version resolved to (`revisions.py`) at its start and end. The gate refuses when
  they differ from what the version resolves to now (a re-uploaded rule book, price book or document), or changed during the evaluation,
  or were not recorded (older evaluations): "rule book 'x' was revision 2 in the evaluation but is revision 3 now". Pinned revisions do not drift.

### Known limits (accepted)
* `GET agent-runs/{id}?detail=full` returns the stored prompts, including document text, to staff and tenant admins (secret-looking
  keys and tokens are masked). Logs never carry them.
* Async runs execute in the service process only: a restart loses in-flight runs (the reaper later marks them abandoned; a clean
  shutdown records them as failed `interrupted`). There is no durable queue before Phase 2.


## Phase 2 additions (P2-A)
Contract: `contracts/agent-builder/agents-service-additions.md` (fixtures in `contracts/agent-builder/fixtures/`).
* **Catalog endpoints** (`catalog_api.py`): `GET /agents`, `/agents/{slug}`, `/agents/{slug}/versions`, `/agent-versions/{id}/summary` (output schema, display, routing, inputs, validators; no prompts), `POST /agents/import` (a draft, `edit`), `POST /starter-agents/install` (staff; Document Preparation publishes, FTL Qualify stays a draft until its rule books are imported).
* **Staff bundle install** (`staff_setup.py`, `builtin/bundles.py`): `POST /internal/gateway/tenants/{tenant}/agent-builder/bundles/{bundle}/install` with `{apply, overwrite_tenant_edits}` (behind the gateway key; the API's `AiGatewayController` adds the staff check, the Agent Builder flag and the number series). A bundle is an agent definition + its tables/rule books + the number series it uses; the registry `BUNDLES` names them (today `ftl-quote`: price book, freight, recommendations, rule book v1.1, overrides, inFlow reference, series `EST` `{name}-{n:000000}`). `apply: false` is a dry run that changes nothing and reports per part `would_create` / `would_update` / `kept` / `none`; `apply: true` does it and publishes. Idempotent: up to date = same bundled source digest (`source_file_ref` `bundle:<digest>`). Data or an agent the customer changed, or a draft the customer saved, is kept and reported unless `overwrite_tenant_edits`. No embeddings. The series are created by the API in the customer's workflow database (only when missing, starting after the highest number already on the tickets); an existing series is never changed.
* **Roles and permissions** (`api_common.authorize_route`): `staff`, `tenant_admin` (bound to `X-Tenant-Id`), `tenant_user` (actions from `X-Actor-Perms`), `workflow_engine` (run create/get/list only). The route -> required actions table is `DEFAULT_ROUTE_ACTIONS`, overridable with `AGENT_BUILDER_ROUTE_ACTIONS`. An endpoint without an entry in `ENDPOINT_ROUTES` answers 403.
* **`display` + `x-display`** (`definition/schema.py`, `display.py`): the definition's `display` block says where the headline facts are; the envelope carries the resolved `display` and its `summary`/`insight` come from it. Unknown hint keys are warnings (`definition_warnings`), bad values are errors.
* **Files** (`files.py`): `inputs.files[].blob_path` is read from the tenant container (`ezts{tenantId}`, the tenant of the request) with `AGENT_BUILDER_MAX_FILE_BYTES` (100 MB); over the cap is an `unreadable` document. `content_b64` stays for small files, `path` needs `AGENT_BUILDER_ALLOW_LOCAL_PATHS=true`. Agents that declare `inputs.documents` (FTL Qualify) get their files prepared server-side. Tests inject a reader with `app.state.agent_builder_blob_reader`.
* **Overrides** (`overrides.py`): `overrides.node_note` and `overrides.validator_severity` per run, recorded in `run.input_refs.effective_config`.
* Tests: `test_p2a_authz.py` (route x role matrix, 232 cases), `test_p2a_display.py`, `test_p2a_files.py`, `test_p2a_overrides.py`, `test_p2a_catalog_pg.py` (needs the scratch Postgres).


## PDF form fields in prepared documents
`docprep/formfields.py` ties every AcroForm widget to what a person sees: the printed caption of its row, the numbered column header above a grid cell (`Config #1`), the nearest bold heading, and for check boxes / radio buttons the option text and an explicit `selected` / `not_selected` state. Empty or blank-only fields are `empty`. The answers are appended to the text of their page (`[Form fields on this page ...]` block), so every consumer of the document text (`read_attachment`, `read_document`, the prompt of agents such as Qualify that take `inputs.documents`) sees them; before, the answers lived only in a `form_fields` list of cryptic names (`TextField1[24]`) that only the Document Preparation tool exposed. `read_form_fields` returns answered fields with captions, `not_selected` and `unfilled` caption lists. Generic: no form is special-cased. Tests: `test_docprep_formfields.py` (synthetic form from `docprep_support.survey_form_pdf`).

## `required_tools`: make the agent use a tool before it can finish

```yaml
tools: [submit_output, lookup, derive_variant]
required_tools: [derive_variant]     # optional, default []
```

- Each name must be in the agent's `tools` (not `submit_output`); checked when the definition loads and at publish.
- `submit_output` is refused until every listed tool has returned a result (not an error) at least once in the run. The tool result says which tools are missing and what to do; the trace shows a step with `request.event = "required_tools"` (`missing`, `called`). The system prompt tells the model about the gate.
- A refusal is NOT a repair round (the repair budget is for bad outputs). It is bounded instead: after `2 + len(required_tools)` refusals the run ends in `review` with reason `required_tools_missing`. On the last forced round the missing tools are still offered together with `submit_output`.
- When all tool rounds are used, the model is told once that searching is over and what it still has to call (the missing required tools, then `submit_output`). If it answers without a tool call it gets one reminder, with a tool call required; a second reply without one ends the run as `failed` (`no_output`).
- A call that repeats an earlier one exactly is answered from memory, and the model is told so (`repeated_call` in the result). After 3 tool rounds in a row with nothing but repeats it is offered only `submit_output` and the missing required tools. If that answer is refused by the checks, all tools come back for the correction. Only read-only tools count (`PURE_TOOLS` in `runner/engine.py`).

## Object arguments sent as JSON text

Some models (small self-hosted ones above all) send an object or list argument as JSON *text*, e.g. `{"output": "{\"decision\": ...}"}`. Before the schema check, `ToolRegistry.execute` reads such a top-level argument as the object (or list) when its schema asks for that kind and does not allow a string, and the text parses as exactly that kind (`unwrap_json_text_args` in `tools/base.py`). It applies to every tool, `submit_output` included, so it no longer costs a repair round. Text that is not JSON, JSON of the other kind, and arguments whose schema allows a string are left for the schema check as before. Each unwrap is recorded as a trace step (`request.event = "json_text_arguments"`, `response.unwrapped = {argument: "object" | "array"}`).

The text is read with `json.loads(..., strict=False)`, so a raw line break or tab inside a text value (common in long fields such as `reasoning`) does not make it fail; anything else that is not valid JSON still does. When such text starts like JSON (`{` or `[`) but does not parse, the model gets the JSON error, its character position and a short piece of text around it (`output: was sent as text that is not valid JSON (Expecting ',' delimiter at character 812, near "…"). Send output as a JSON object, not as a string.`) instead of the plain "is not of type 'object'", so its repair can fix the real mistake. The same details are recorded as a trace step (`request.event = "json_text_not_parsed"`, `response.not_json = {argument: {error, position, near}}`). One slip is fixed instead of reported: valid JSON followed only by extra closing brackets (`{…}}`, seen at the end of long answers) is read without them, and the `json_text_arguments` step lists what was dropped (`response.trimmed = {argument: "}"}`); any other text after the JSON (words, a second object) is still an error.

## Platform-computed fields in a submission

A property marked `computed` in the output schema (any depth) is filled by the platform, so it is not shown to the model in the output contract, is not required, and is silently dropped if the model sends it anyway (trace step `request.event = "computed_fields_ignored"`, with the paths). Unknown fields still fail the schema check. The platform fills the computed fields before the validators run, so validators can read them. Exception: a computed field whose expression reads itself (`clip(note, 120)`) is model input that the platform adjusts, so it stays in the contract.

A top-level property marked `"from_tool": "<tool>"` (one of the agent's tools, not `submit_output`, not also `computed`) is filled by the platform with that tool's successful calls in the run: a list of `{arguments, result}`, oldest first, the last 20 kept, `[]` when it was not called. Like a computed field it is not shown to the model and is replaced if the model sends it. It is filled before the computed fields and validators run, so they can rely on what a tool really returned (the AP Invoice duplicate check reads its `search_tickets` hits this way instead of trusting the model to copy them).

## `find_record` (entries of the tenant's own master forms, read only)

```yaml
tools: [submit_output, find_record]
records:
  - name: po_master              # what the model passes as source (lowercase, digits, _)
    form: Purchase Orders        # the form's name in this tenant, or form_id: <uuid>
    key_fields: [PO Number]      # optional: the only fields a search may use (default: any field)
    fields: []                   # optional: the only fields returned (default: every field of the form)
```

- The model calls `find_record(source, match={"PO Number": "4500123"}, limit=5)`: an exact match (trimmed, case ignored) on one to three
  fields. The answer is `{source, found, count, more, records}`; each record has `record_id` and the form's field labels; a grid field
  (order lines) comes back as rows with the grid columns' labels.
- The model can read only the forms listed under `records`, and only forms of the run's tenant (`wForm."tenantId"`). Deleted entries and
  bookkeeping columns are left out. Only SELECTs; values are bound parameters, table and column names come from the database catalog.
- Limits: 20 entries per call, 12,000 characters per answer (`truncated`), the tool's 20 s timeout. A problem (unknown source or field, a
  field outside `key_fields`, two forms with the same name, a missing form) goes back to the model as an error; the run continues.
- `records` is checked when the definition loads: `find_record` needs at least one entry, and `records` need the tool. A definition
  without `records` keeps its content hash. Code: `tools/records.py`, `store/records_repo.py`. Tests: `test_find_record.py`.
- Each workflow step may point a master at its own form, or at a table of Settings > Tables (`table:<id>`), with the node setting
  `recordSources` -> `overrides.record_sources`. A table answers in the same shape as a form: `record_id` is the row's id, the fields are
  the column labels, and a list column (order lines) comes back as rows. A list column cannot be searched. An entry with
  `optional: true` needs no `form`: it is a master each workflow may choose. A run whose step chose none does not have it
  (`overrides.resolve_optional_records`: the entry is removed, and with no entry left `find_record` too), and the instructions get a
  short "Optional master forms in this run" section that says which optional masters are available, so the agent skips the work that
  needs a missing one (AP Invoice's `vendor_master`). The draft section `records` reports `optional` so the designer can offer "none".

An optional entry may have `instructions`: what the model is told, only in a run whose workflow chose that master (AP Invoice's
`goods_receipt_master`). An output field with `from_tool: find_record` may add `from_source: <entry>`: it then gets only the calls on that
master, and is null in a run that does not have it. A field the model answers only with a certain master may have `for_source: <entry>` and
`otherwise: <CEL value>`: a run without that master does not ask the model for it, and the platform fills in the value.

A master can also be read live from a connected system (QuickBooks first) with a **connected-system tool** of the agent
(`connector_tools`, code `connected.py`, model `definition/connectors.py`):
`{name, label, system: QUICKBOOKS, action: find_purchase_order, master: po_master, connection_id}`. It is not a function of its own for
the model: for each run `resolve_connector_tools` (right after the workflow step's `record_sources`, so the agent's tool wins) points the
master at the connection (`connector_id`, `entity: purchase_order`, `key_fields: ["PO Number"]`) and adds a short "Read live from
QuickBooks" note to the instructions. `find_record` then asks the API (`POST /api/connector/{id}/records/lookup`, allow-listed in
`contracts/service-routes.json`), which answers with the standard PO field names (PO Number, Supplier, PO Amount, PO Line Item, ...), so the
instructions and checks do not change. One match field only; the model's spelling of the key is fixed (`po_number` -> `PO Number`). Read
only: the master has no form or table, so word search (`search_records`) and the sandbox `add_record` are switched off for it, and AP
Invoice's "did it try to add the PO" check stays off. A tool without a connection (an agent released to another tenant) leaves the master
as it is. A connection that does not answer is a plain error for the model; the run goes on. Tests: `test_connector_tools.py`.
The designer saves, deletes and tests these tools through `.../draft/tools/connected/...` (`connector_tools_api.py`, contract
`contracts/agent-builder/tools-api.md` section 8b). A save checks that the connection is one of the tenant's, of the tool's system
(`connector_checks.check_connected_tools`, at save only); the tester looks one PO up through the connection, read only. Tests:
`test_connected_tools_api.py`.

### `search_records` (a master by words)
A `records` entry may have `text_search: {instructions: ...}`, together with the tool `search_records`. `find_record` needs an exact value;
this one takes `words` (up to 40) and is meant for a list such as a chart of accounts. The tool and those instructions are there only when
the run reads that master from a table of Settings > Tables (`overrides.resolve_text_search`). A table of up to 150 rows that fits in 12,000
characters comes back whole (`complete: true`); from a longer one come the rows that hold at least one of the words, the rows with the most
words first. Values are text. A deleted table is an answer with a `note`, not an error. An output field with `from_tool: search_records` is
null in a run without the tool and `[]` when the tool was not called, so a check can require the search only where it is possible.
Code: `tools/search_records.py`. Tests: `test_ap_gl_coding.py`.

### `add_record` (a missing entry, sandbox only)
A `records` entry may have `sandbox_add: {key: [PO Number, PO No], auto_prefix: AUTO-, instructions: ...}`, together with the tool
`add_record`. The tool and those instructions are there only when the tenant's catalog `Environment` is `sandbox` and the step points that
master at a table (`overrides.resolve_sandbox_records`); an unknown environment counts as not a sandbox. The tool saves nothing: it checks
the values against the table's columns and records one `add` in `table_changes`, like `change_rows`. The API adds the row after a run that
passed, and checks itself that the tenant is a sandbox and the table is a master of the step; no writer permission is needed for that.
Try it and evaluation runs save nothing. Code: `tools/add_record.py`. Tests: `test_add_record.py`.

## `search_tickets` (earlier tickets of a workflow, read only)

```yaml
tools: [submit_output, search_tickets]
tickets:
  - name: same_workflow          # no workflow / workflow_id: the workflow of the ticket the run works on
    key_fields: [Invoice Number, Vendor]
  - name: invoices
    workflow: Invoice Process    # or workflow_id: <uuid>; form: <name> when the tickets use more than one form
    fields: [Invoice Number, Vendor, Amount]
```

- The model calls `search_tickets(source, match={"Invoice Number": "INV-77", "Vendor": "Acme"}, limit=5)`: an exact match (trimmed,
  case ignored) on one to three form fields. The answer is `{source, found, count, more, tickets}`, newest first; each ticket has
  `ticket` (its number), `instance_id`, `status` (Pending, Running, Paused, Completed, Failed, Cancelled), `created_at` and `fields`.
- **The ticket the run works on is never in the answer.** The runner passes the run's `workflow_id` / `instance_id` to the tools
  (`ToolContext.workflow_id`, `.instance_id`); a source without a workflow needs them. A run outside a ticket (a test, "Try it" or evaluation run) gets an empty answer with a `note`,
  not an error, so `required_tools: [search_tickets]` can still be met there.
- Where the data comes from: `workflow."Workflows"` (this tenant only), `workflow.process_form_<wf>` (ticket -> form entry, deleted links
  left out), the form entry (read like `find_record`) and `workflow.workflow_instances_<wf>` (number, status, start time; optional).
- Same rules and limits as `find_record`: only SELECTs, bound values, 20 tickets per call, 12,000 characters, 20 s. Code: `tools/tickets.py`,
  `store/tickets_repo.py`. Tests: `test_search_tickets.py`.

## `ez_decide` (EZOFIS Decide: score a short classification question)

```yaml
tools: [submit_output, ez_decide]
instructions: |
  Call ez_decide with state {subject, sender, body, attachment_text} and the question
  {"invoice": {"type": "noul", "instructions": "Is this an invoice?"}}. It is an invoice when noul >= 0.556.
  If ez_decide is not available, decide from the text yourself.
```

- Sends the text and questions to EZOFIS Decide, our typed-decisions server on the GPU box (`app/integrations/decide.py`), and returns
  `{answers: {<question>: {<answer>: score}}, ms, truncated}`. Cheaper than another model turn for yes/no and pick-one decisions.
- Off unless the service has `DECIDE_ENABLED=true` and a key; then, and when Decide is slow or failing, the model gets a tool error that
  says to decide from the text itself, and the run goes on. Long text is cut per field (`DECIDE_MAX_FIELD_CHARS`); `truncated` names the fields.
- Nothing is written, and the text goes only to our own GPU box. Code: `tools/decide.py`. Tests: `test_ez_decide_tool.py`.

## `derive_variant` (table-driven alternatives of a quote)

Generic: the model supplies base lines (`code`, `category`, `qty`, `unit_price`) and boolean `facts`; a rules table (kind `table`) decides, a price table gives codes and prices (integer cents). Arguments `price_field`, `status_field`, `category_field`, `blocked_status` name the price table's columns. Rules table columns (all text): `key`, `variant`, `order`, `title`, `rule_ids`, `action` (`replace` | `add`, else the rule is reported as not derivable), `requires_categories`, `forbids_categories`, `requires_facts`, `forbids_facts`, `source_category`, `source_code_regex` (named groups become `{placeholders}`), `target_codes` (`|` separated templates), `target_category`, `remove_category`, `skip_target_regex`, `skip_reason`, `qty_multiplier`, `place` (`after_source` | `append`), `line_note`, `no_option_reason`. Full semantics: the docstring of `tools/variants.py`; an insurance example is in `tests/agent_builder/test_required_tools_and_generic.py`. Engine code must not name a customer or product: a test scans for that (customer-specific data lives in `builtin/`).

## Releases (EZOFIS tenant -> client tenants)

EZOFIS builds and tests an agent in its own tenant; `releases.py` copies a published version of it into a client tenant, published, under
one fixed slug and name (`ap-invoice-2` in the EZOFIS tenant -> `ap-invoice`, "AP Invoice", in every client). A dry run says what would
happen; states: missing, up_to_date, update_available, tenant_edited (kept; the release waits as a draft), kept_tenant_draft, slug_taken
(the client's own agent, never taken over). A roll-back releases an earlier version as the client's next version. Version 1 releases
agents without tables or rule books only. Staff routes in `staff_setup.py`; contract `contracts/agent-builder/releases-api.md`.

A released agent is open to the client like its own agents: it can be listed, run, used in workflows, read and changed. A later release
that finds the client's changes keeps them and waits as a draft (`tenant_edited`). Tests: `test_releases_unit.py` (no database), `test_releases_pg.py`.

## Thinking (reasoning) of OpenRouter models

For a model whose API base is `openrouter.ai` (`runner/openrouter.py`), every call sends a thinking level: the agent's `model.params.reasoning_effort`,
else the "Thinking level" of the catalog model (console, Models), else `low`. Without one OpenRouter uses the model's own default, which is `high` for some
models: slow, and long enough to be cut off. The model's reasoning is sent back with its tool calls in the next round, only to the same model, so it
does not start over each time. It counts as input tokens and is never stored with the run; the trace shows `reasoning_effort` and `reasoning_tokens`.
