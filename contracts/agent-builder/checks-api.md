# Checks editor API (Phase 4, package P4-4)

End users write, edit, test and delete the **checks** of an agent (the validators of its definition) without touching CEL. Decisions (Seth, 2026-11-16): edits are agent-wide for the tenant; **Save** creates a new version that is live by default (history, diff, rollback; optional evaluation gate per tenant) - exactly the draft API of `draft-api.md`. Fixtures: `fixtures/checks/*.json` (real answers; `P4_WRITE_FIXTURES=1 pytest tests/agent_builder/test_p4_checks_pg.py -k write_contract` regenerates them).

## 1. What a check is
A stored validator plus three optional editor fields (the engine ignores them):

| field | meaning |
|---|---|
| `id` | stable key (1-64 of letters, digits, `_ . -`). Derived from `name` when missing (`Freight allowed` -> `FREIGHT-ALLOWED`) |
| `name` | display name |
| `severity` | `error` (blocks the answer, repair round then review) or `warn` (shown only) |
| `message` | text for the agent and reviewer when it fails; for builder checks it defaults to the plain sentence |
| `rule_id` | rule the check enforces (optional) |
| `when` / `expect` | CEL. `expect` must be `true` to pass; `when` false = the check does not apply |
| `applies_to` | output path the check is about |
| `builder` | the plain-language form (below). **When present it is the source of truth**: Save recompiles it and replaces any submitted `when` / `expect`, so the two never disagree. Both are stored, so the check round-trips |
| `explanation` | plain-language reading of an **advanced** check (no `builder`) |

A check with no `builder` is **advanced** (CEL only). The shipped checks of the FTL agents are advanced; their plain readings are hand-written data files (`services/agents/app/agent_builder/builtin/**/check_explanations*.json`, `{id: {text, hash}}`; a reading is used only while the check's `when`+`expect` still hash to `hash`, so an edited check never shows a stale reading; a test keeps the files in step with the shipped checks). `explanation` on a saved check wins over the shipped one. No model call is made.

## 2. Builder form
```json
{"v": 1, "template": "sum_equals",
 "scope": {"path": "orders[]", "quantifier": "every"},
 "when": [{"field": "item.category", "op": "eq", "value": "clutch"}],
 "params": {...}}
```
* `scope` (optional): the rows the check looks at - a list field of the output (`orders[]`, or `orders[].lines[]`, at most 2 levels), `every` row (default) or `any` row. No scope: the answer as a whole.
* Field references are strings: `output.freight` (top-level / nested object field), `item.qty` (current row, innermost scope), `parent.id` (the row one level up), `each.category` (an element of an aggregate's list, in `where` only).
* Condition `{field, op, value}`; ops `eq ne gt gte lt lte in not_in empty not_empty contains starts_with` (`GET .../checks/editor` lists them). Conditions on `output.` fields become the check's own `when`; conditions on `item.`/`parent.` apply per row.
* Measure: `{"kind":"number","value":4}`, `{"kind":"field","field":ref}`, `{"kind":"count","array":ref,"where":[cond]}`, `{"kind":"sum","array":ref,"field":"qty","where":[cond]}`.
* Ten templates (ids, `params`): `equals_lookup` (`field`, `table`, `key`, `column`, `if_row_missing` fail|pass), `count_equals` (`left`, `right` measures), `value_in_list` (`field`, `values`, `negate`), `sum_equals` (`left`, `right`), `required_when` (`field`; needs `when`), `none_of_category` (`array`, `field`, `values`), `at_most` (`measure`, `max`, `op` lte|lt|gte|gt|eq), `text_not_empty` (`field`), `whole_documents_read` (no params), `terms_addressed` (`terms`, `matched_list`, `ruled_out_list`; `field` params with `lists: true` pick a list of rows). The last two ask about the run itself (pages read, words the documents mention), so they always pass in the tester and in replays. The editor view returns the template list with titles and parameter descriptions so the UI is data-driven.

## 3. Endpoints
Under `/internal/agent-builder/tenants/{tenant}/agents/{slug}/draft/` (agents service) and `/api/agent-builder/agents/{slug}/draft/` (.NET, same bodies, snake_case). All use the draft routes' actions: **`edit`** (route key `drafts.read` / `draft_read`; the tester and compiler are POSTs but read-only).

| Method and path | Body | Answer |
|---|---|---|
| `PUT sections/checks` | `{value: [check...], note?, etag}` | the draft API's save answer (`published` / `draft` / `unchanged`). `value` is the **whole list** |
| `GET sections/checks` | | the stored validators (writable) |
| `GET checks/editor` | | `{etag, head, checks:[check + plain], fields, templates, operators, tables, rule_ids, on_failed_allow_node_loosen}` |
| `POST checks/compile` | `{builder}` | `{ok, when, expect, summary, applies_to, issues}` (200 even when `ok` is false; nothing stored) |
| `POST checks/test` | `{check, run_id? \| test_case_id? \| output?}` (exactly one sample) | tester answer, below |
| `GET checks/samples?limit=` | | `{runs:[{id,status,outcome,started_at,agent_version,instance_id}], test_cases:[{id,name,test_set,has_output}]}` |

`plain` on a check in the editor view: `{kind: builder|advanced, text, source: builder|saved|shipped|null}`. `fields`: every output field for the picker, `{path, label, type, array, in_array, relative, enum?}` (`[]` marks list items; `in_array` is the innermost enclosing list, `relative` the path inside it).

### Save validation
`PUT sections/checks` normalizes (builder checks recompiled, ids derived, duplicates and unknown keys refused) and runs the checks an import runs: CEL syntax and types, unknown field names with a "did you mean" hint. Failures are **422 `invalid`** with `issues:[{path, message}]` (`checks[2].expect`, `checks[0].builder.params.field`; for a builder check the path is `checks[i].builder...`); nothing is stored. **Unknown rule ids and tables** (`has_rule`, `lookup`, `has_row`) are the **publish checks** of every edit: the edit is stored as the open draft with `outcome: "draft"`, `needs: "fixes"`, `publish_blocked: {error: "definition_check_failed", issues: [...]}`, and the live version is unchanged. 409 `stale_etag` as for every save. `read-only` sections are unchanged (knowledge, tables, tools, output).

### Tester answer (`POST checks/test`)
`{valid, outcome: passed|failed|skipped|errored, passed, severity, message, rule_id, explanation, plain, evidence, sample}`.
* `valid: false` + `issues` when the check itself is not valid yet (not an HTTP error); `sample_problem` when the sample cannot be read (unknown run, other agent's run, run with no output, no test-case output). A run that was **rejected** by the agent's own checks is tested on its rejected output (`sample.note` says so).
* `explanation`: plain words (`Failed: For every row of orders: the sum of qty in lines where category is operator must equal ...` plus one line per failing row with the field values). `evidence`: `[{where: "orders #2 > lines #1", failing, values:[{label, value, error?}]}]` (at most 10 rows; `any` checks show the first rows). For advanced checks, `evidence` is the top-level fields the expression reads.
* `lookup` / `has_row` read the tenant's real tables (active or pinned revision, as in a run). Nothing is stored and no model is called.

## 4. Web
`apps/web`: Checks section of the node panel (`AgentChecksSection` -> `AgentChecksEditor`): list with severity and plain text; add / edit / delete; builder with field picker (answer fields, row fields, list fields); **Advanced** opens the expression (and `Use a template instead`); Test panel (past run, saved test case or pasted answer); Save checks (own Save: a new version, same ETag rules). **Severity at this node** stays a node setting (`validatorOverrides`, stricter only). No CEL is visible unless Advanced is opened. When the editor cannot load (older API) the section falls back to the read-only list with the per-node switch.
