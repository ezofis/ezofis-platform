# Knowledge, tables and rules editor API (Phase 4, package P4-3)

Lets a person without code create and edit the data an agent uses: **tables** (price books, limits, option rules), **rule sets** (id, category, when, then, severity, authority) and see the **uploaded documents** with their revisions. Price books and rule books stay document uploads (the existing ingest); this API edits typed rows and keeps history.

Fixtures (real answers, pinned by `test_contract_fixtures_equal_real_answers`): `contracts/agent-builder/fixtures/data/*.json`.

## Model

- Every **Save** writes ONE new, immutable resource revision (`agents.resource` + derived `lookup_table`/`lookup_row` or `rulebook`/`rulebook_row`) in one transaction, and one audit row (`agent_edit_audit`, section `table:<name>` / `rules:<name>`). Old revisions are never edited or deleted.
- Agents read `latest-active`, so a Save is used by the next run. With the tenant's evaluation gate on (`draft/settings`) a Save is stored as a **draft** revision (`outcome: "draft"`, `needs: "evaluation"`) that no run uses until `publish`.
- **ETag** of a table / rule set = `r<n>` (its newest revision number). Writes send it as `If-Match` or body `etag`; another value is `409 stale_etag` (`current_etag`), nothing is written. Missing: `422 etag_required`.
- **Rollback** is a NEW revision copied from an older one (history stays linear).
- Tables saved here keep their typed columns in `resource.meta.editor`. An imported table is edited too: columns and types are derived (money = has a `<col>_cents` field), alias rows are re-made from the alias column. Stored rows follow the importer's convention: original header + snake_case alias, `<money>_cents` integers, canonical key text, `_table`, `_row`.
- **Declaration**: creating a table or rule set also adds it to the agent definition (`resources` / `rulebooks`, `latest-active`) through the same Save as `draft/sections/*` (validated by the import loader, live unless the gate is on); deleting removes the reference and keeps every revision; rename copies under the new name and lists the sections that still mention the old one (`still_mentioned_in`).
- Permissions: reading and writing need the Agent Builder **edit** action (route keys `data_read`, `data_write`; .NET reuses `drafts.read` / `drafts.write`). Tenant isolation comes from the tenant-bound repository.

## Agents service (internal) - `/internal/agent-builder/tenants/{tenant}/agents/{slug}/data/...`

| Method | Path | Purpose |
|---|---|---|
| GET | `overview` | `tables[]`, `rule_sets[]`, `documents[]`, `templates[]`, `save` mode |
| GET | `templates` | table templates (`variant_rules`) and column types |
| GET / POST | `tables` | list / create: `{name, columns, key_columns}` or `{name, template}` or `{name, key_columns, text}` (text pasted from a sheet, first line = header) |
| GET / PUT / DELETE | `tables/{name}` | editor model / Save `{columns, key_columns, alias_columns, rows, note, etag}` / remove from the agent (`If-Match` or `?etag=`) |
| POST | `tables/{name}/rows` | `{ops: [{op: add\|update\|delete\|duplicate, key, values, position}], etag, note}` |
| POST | `tables/{name}/paste` | `{text, mode: append\|upsert\|replace, apply, header, etag, note}`; `apply:false` (default) only checks and counts |
| GET | `tables/{name}/rows?q=&offset=&limit=` | search / page rows (code pickers) |
| POST | `tables/{name}/rename` | `{new_name}` |
| GET / POST / PUT / DELETE | `rules`, `rules/{name}` | the same for rule sets; rows `{id, category, when, then, severity: info\|review\|block, authority}` (`enabled`, `extra` of an uploaded rule book are kept) |
| POST | `rules/{name}/rows` | ops by rule id |
| GET | `{tables\|rules}/{name}/history` | revisions: state (`live`, `draft`, `older`, `failed`, `processing`), who, when, note, rows, source (`upload`, `editor`, `rollback`) |
| GET | `{tables\|rules}/{name}/diff?from=&to=` | columns added / removed, rows added / removed / changed by key (cell before / after) |
| POST | `{tables\|rules}/{name}/rollback` | `{revision, etag, note}` |
| POST | `{tables\|rules}/{name}/publish` | `{revision}`: make a draft revision live |
| GET | `documents`, `documents/{name}`, `documents/{name}/revisions/{n}/chunks` | uploaded files with revision status, failure reason and extracted text |
| POST | `variant-rules/preview` | `{form}` or `{row}` -> `{row, form, summary, problems, ok}` |
| POST | `variant-rules/test` | `{table \| rows, price_table, variant, lines_text, facts, price_field?}` -> the `derive_variant` result plus `skipped_readable` |

Names the definition lists but that have no data yet (an imported agent names its tables and rule sets; their rows are added afterwards) appear in `overview`, `tables` and `rules` with `missing: true`, `rows: 0`, `revisions: 0`, `declared: true` (the field is absent on every other entry). `POST tables` / `POST rules` with such a name fills it (the definition already lists it, so the agent is not changed). `409 name_exists` stays for a name that already has data, or that the definition lists as the other kind (a table named like a rule set).

Validation (422 `{error: "invalid", issues: [{path, message, row?, column?}]}`, nothing stored): at least one column and a key; column names unique after normalising and not starting with `_`; **keys non-empty and unique** (case-insensitive); numbers parse (`$1,234.50` ok); money at most 2 decimals; Yes/No; rule ids unique, no spaces; text sizes; row and column caps (20,000 / 60). A template table keeps its columns and each row is checked (variant number from 2, code templates only use names the code pattern captures, valid patterns).

## Document upload

| Method | Path | Purpose |
|---|---|---|
| POST | `documents` | Browser: multipart `file` to the API (50 MB; pdf, docx, xlsx, xlsm, csv, tsv, txt, md, png, jpg, tiff). The API stores it under `agent-knowledge/` and sends the agents `{blob_path, file_name}`. `202 {name, revision, state: "processing"}` |
| POST | `documents/{name}/publish` | `{revision}`: make a draft document revision live and add it to the agent |
| DELETE | `documents/{name}` | take the document off the agent (no ETag). Read revisions are kept; uploads that never could be read are deleted |

- The resource name is the file name with other characters than letters, digits, `_ . -` replaced by `_`. The same name again is a new revision. `409 busy` while it is still being read, `409 name_exists` when a table or rule set has the name.
- Reading happens in the background (`knowledge_upload.py`); the overview shows `processing`, `failed` (with `error`), `draft` or `live`, and `notices: [{code, message, pages}]` (`ocr_used`, `needs_ocr`, `ocr_failed`, `ocr_page_limit`, `table_detection_failed`, `not_attached`). A revision still pending after an hour is shown as failed.
- Scanned PDF pages and images are read through the OCR service (`ocr_extract_url`; `AGENT_BUILDER_KNOWLEDGE_OCR_MAX_PAGES`, default 200).
- After a successful read the definition gets the resource (`kind: document`, `latest-active`) **and the `search_memory` tool**. With the evaluation gate on the revision stays a draft until published. Removing the last resource also removes `search_memory`.
- Search is keyword search with the English text configuration; no embeddings are written.

## Variant-rule template (`variant_rules`)

The machine-readable rules table of the generic `derive_variant` tool (see its docstring). The form maps to the columns:

| Form | Column |
|---|---|
| when it applies: has categories / facts true | `requires_categories`, `requires_facts` |
| when it never applies: already has categories / facts true | `forbids_categories`, `forbids_facts` |
| built from category, code pattern | `source_category`, `source_code_regex` |
| what to add / replace, product codes (`|` alternatives, `{name}` from the pattern) | `action` (`add`/`replace`/`manual`), `target_codes`, `remove_category` |
| category, quantity multiplier, where, note, never use pattern and reason | `target_category`, `qty_multiplier`, `place`, `line_note`, `skip_target_regex`, `skip_reason` |
| rule book ids, text when no option applies | `rule_ids`, `no_option_reason` |

`variant-rules/test` runs `derive` on pasted base lines (`code, category, quantity, unit price`) with the rows on screen (not saved) and the agent's price table; true facts are passed as given (no document evidence is needed to test the rules).

## .NET proxy (web) - `/api/agent-builder/agents/{slug}/data/{**rest}`

One catch-all in `AgentBuilderDataController.cs` with an allow-list of method + path (everything else 404, never forwarded). GET needs `edit` (route `drafts.read`), POST/PUT/DELETE need `edit` (`drafts.write`). `If-Match: r<n>` is copied into the body `etag` (a body value wins); DELETE sends it as `?etag=`. Only `q`, `offset`, `limit`, `from`, `to` are forwarded as query (numbers checked). Bodies are JSON objects, at most 6 MB. Write calls are audited (`data.post` etc., path and status, no body). Answers pass through unchanged (snake_case; refusals as `{error, ...}`).

## Not in this package

Upload of rule books and price books (existing ingest); activating an older uploaded document revision; evaluation of a draft data revision (publishing a draft is `edit`-only today, the evaluation hook comes with the data gate work).
