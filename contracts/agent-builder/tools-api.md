# Tools registry and formula tools (Phase 4, package P4-6a)

Decision D5 (Seth, 2026-11-20): users can define their own tools as **formula tools**: sandboxed CEL plus table lookup and rule application. Never scripts or code. They are stored **inside the agent version** (so they are versioned, diffed, rolled back and gated by the evaluation exactly like instructions), offered to the model as ordinary function tools, and every call shows in the run record. The other tool kinds (web service, another agent, MCP) are not built yet; the registry lists them as `coming_soon`.

## 1. The stored form (additive)
`custom_tools` in the agent definition (omitted when there are none: an agent without formula tools keeps its stored form and content hash). Defined in `services/agents/app/agent_builder/definition/formula.py`.

```json
{"name": "budget_check", "description": "Check an amount against the limit of its category. Returns ok or over.", "enabled": true,
 "inputs": [{"name": "amount", "type": "number", "description": "...", "required": true},
            {"name": "category", "type": "string", "enum": ["travel", "software"], "required": false, "default": "travel"}],
 "steps": [{"id": "limit_row", "kind": "lookup", "table": "limits", "key": "category"},
           {"id": "within", "kind": "calc", "expr": "limit_row.found && amount <= double(limit_row.row.limit)"}],
 "result": [{"name": "status", "type": "string", "expr": "within ? \"ok\" : \"over\""}]}
```

| part | rules |
|---|---|
| `name` | 2-40 chars `[a-z][a-z0-9_]*`; not the name of a built-in tool; unique. This is the function name the model calls |
| `description` | 1-600 chars; what the model reads to decide when to call it |
| `inputs` | up to 12; `type` is `string`, `number` (decimal), `integer` or `boolean`; optional input needs a `default`; `enum` optional. They become the function's JSON Schema (`additionalProperties: false`), validated before evaluation exactly as for any tool |
| `steps` | up to 12, in order; each sees the inputs and the earlier steps by `id`. Names of inputs and steps are lowercase identifiers, unique across both, not CEL reserved words |
| step `calc` | `expr`: a CEL expression; its value is the step's value |
| step `lookup` | `table` (one of the agent's tables) and `key` (CEL giving the key): value `{found: bool, row: {...}}` (`row` is `{}` when not found; guard with `found`) |
| step `rules` | `mode` `first` (default) or `all`; up to 50 `rules` `{id, when, then}`: `when` is CEL (empty = always), `then` a map of up to 10 named CEL values. Value for `first`: `{matched, rule, values}`; for `all`: `{matched, count, rules: [ids], values: [maps]}` |
| `result` | 1-12 named values `{name, type, expr}`; the declared type must match what the expression gives (checked at save where the type is known, at run time otherwise) |
| CEL numbers | a number input is a decimal number. CEL does not mix decimals and whole numbers, so a whole-number literal is read as a decimal when that is what makes the expression type-check (`amount > 1000` means `amount > 1000.0`). An expression that mixes both kinds is refused with a hint |

Functions: the validators' platform functions (`lookup`, `has_row`, `money`, `round2`, `count`, `sum_by`, `clip`) plus CEL's own (`double`, `int`, `string`, `size`, `in`, `?:`, `&&`, string tests). The list is returned by `GET .../draft/tools` under `editor.functions`.

`required_tools` may name a formula tool (the answer is refused until it was called successfully). A formula tool's name also counts in the same check as a built-in one.

## 2. The sandbox (refused at Save, with a plain message)
A formula can reach nothing but its inputs, earlier steps and **the agent's own tables** (read through the run's tenant-bound repository, like the checks). CEL has no file, network, clock or code access. On top of that, Save refuses with `... is not allowed: formula tools run in a sandbox ... They cannot read files, call the network or run code`:
* a call or namespace such as `open(...)`, `http.get(...)`, `os.system(...)`, `eval(...)`, a dunder name; (a table column named `path` is data and is allowed; so is text such as `"open"`);
* a step or tool key such as `script`, `code`, `python`, `url`, `http`, `file`, `command`, or a step `kind` other than `calc`, `lookup`, `rules`;
* anything else CEL does not offer fails the type check (`undeclared reference to ...`).

## 3. Run time
Caps, each giving a clear error result to the model (never a crash): 400 expression evaluations per call, 3 s per call (0.5 s per evaluation inside the engine), 4,000 characters of result, 5 s tool timeout. The model gets `{"result": {...}}` or `{"error": "<name> could not give an answer: Step 'x': ..."}`. The run record gets, next to the normal `tool_call` step, a step `{"request": {"event": "formula_tool", "tool": name}, "response": {"ok", "steps": [{"id", "kind", "value", "summary"}], "error", "ms"}}` where `summary` is a plain sentence ("Looked up travel in limits: found", "Applied the level rules: rule R2 matched", "Worked out within = false").

## 4. Routes (agents service; the .NET API proxies them under `/api/agent-builder/agents/{slug}/draft/...` with the same names)
Authorization: reading and testing `drafts.read`, saving and deleting `drafts.write` (both need `edit`). Errors as in `draft-api.md` (422 `invalid` with `issues: [{path, message}]`, 409 `stale_etag`, 422 `etag_required`).

| route | purpose |
|---|---|
| `GET .../draft/tools` | `{etag, head, builtin: [{name, kind, enabled, implemented, required, description}], formula: [<tool> + required], other_kinds: [{kind, label, status: "coming_soon", help}], editor: {value_types, step_kinds, rule_modes, functions: [{name, example, help}], tables: [{name, key_columns, columns}], sandbox, refused_words, limits}}` |
| `PUT .../draft/tools/formula/{name}` | create (new name) or replace one tool; body `{tool, required?, note?, etag?}` (ETag also in `If-Match`). `tool.name` may differ from `{name}` (rename; `required_tools` follows). Validates the shape and type-checks every expression, then behaves exactly like the section PUT: new version, live at once unless the evaluation gate is on. Answer: the section PUT's answer plus `tool` |
| `DELETE .../draft/tools/formula/{name}` | delete one (ETag in `If-Match` or `?etag=`); it also leaves `required_tools` |
| `POST .../draft/tools/formula/test` | body `{tool, inputs?}`; the tool may be unsaved. Without `inputs`: validation only `{valid, ran: false, issues}`. With: `{valid, ran: true, ok, result, error, steps, explanation: [sentences], ms, issues: []}`. Always 200 for a bad tool (`valid: false`, `issues`) or bad inputs (`ok: false`, `error`) |
| `GET/PUT .../draft/sections/formula_tools` | the whole list (writable section; the section PUT validates exactly as above) |

**Tester equals run**: the tester builds the same function tool a run offers and calls it through the same registry code (same argument validation, evaluation and table reads), so it gives the answer a run gives. A test reads the agent's *head* version's tables (pinned or active revision, like a run of that version).

The draft diff (`GET .../draft/diff`) has `formula_tools: {changed, added, removed, changed_items, reordered}`.

## 5. Acceptance scenario: "budget check" built on the screens only
Synthetic data only. An agent has a table `limits` (key `category`, column `limit`): travel 5000, software 1200.
1. Node panel -> **Tools** -> **Add tool**. Name `budget_check`; description "Check a purchase amount against the spending limit of its category. Returns ok or over."
2. Inputs: `amount` (Number), `category` (Text).
3. Steps: **Add table lookup** (name `limit_row`, table `limits`, key `category`); **Add calculation** (name `within`, `limit_row.found && amount <= double(limit_row.row.limit)`).
4. Gives back: `status` (Text) = `within ? "ok" : "over"`; `limit` (Number) = `limit_row.found ? double(limit_row.row.limit) : 0.0`.
5. Switch on "The agent must call this tool before it can finish". **Try it**: amount 6000, category travel -> status `over`, limit 5000; amount 4000 -> `ok`; category yachts -> `over` (no row). **Save tool**: a new version is live.
6. A run of that agent: the model sees `budget_check` as a function, calls it, the run record shows the call, its result and the plain steps ("Looked up travel in limits: found"); `submit_output` before the call is refused with "call budget_check first".

Tests: `services/agents/tests/agent_builder/test_p4_formula_tools.py::test_acceptance_budget_check_is_called_in_a_run_and_tester_gives_the_same_answer` (scripted model, no model calls) and `test_routes_create_test_edit_delete`; screens: `AgentToolsSection.test.tsx`.
