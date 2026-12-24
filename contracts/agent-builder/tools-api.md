# Tools registry and formula tools (Phase 4, package P4-6a)

Decision D5 (Seth, 2026-11-20): users can define their own tools as **formula tools**: sandboxed CEL plus table lookup and rule application. Never scripts or code. They are stored **inside the agent version** (so they are versioned, diffed, rolled back and gated by the evaluation exactly like instructions), offered to the model as ordinary function tools, and every call shows in the run record. Phase 4 P4-6 b and c add two more kinds, stored the same way: **web-service tools** (`http_tools`) and **agent tools** (`agent_tools`), described in sections 7 and 8. MCP is not built yet; the registry lists it as `coming_soon`.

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
| `GET .../draft/tools` | `{etag, head, builtin: [{name, kind, enabled, implemented, required, description}], formula: [<tool> + required], other_kinds: [{kind, label, status: "available" | "coming_soon", help}], http: [<web-service tool> + required], agent: [<agent tool> + required], settings: {allow_insecure_http, live_test_enabled}, editor: {value_types, step_kinds, rule_modes, functions: [{name, example, help}], tables: [{name, key_columns, columns}], sandbox, refused_words, limits, methods, auth_types, connectors: [{name, provider, fields: [field names only]}], agents: [{slug, name, published}]}}` (the last five keys are additive; limits gains `http_tools, agent_tools, allowed_hosts, timeout_s, response_bytes, http_calls_per_run, agent_depth, agent_depth_default, agent_calls_per_run`) |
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

## 6. Run record, plain sentences (all kinds)
A `tool_call` step's `request` carries `tool_kind` (`formula`, `http`, `agent`; absent for built-ins) and `tool_label` (the plain name the author gave the tool). The plain sentence is written by the platform at read time: **"Called the exchange-rate service"** (http), **"Asked the Approvals agent"** (agent), each followed by `(did not work: <redacted reason>)` when the call failed. Extension point: `step_sentences.register_kind_sentence(kind, fn)`.

## 7. Web-service tools (`http_tools`, P4-6b)
`http_tools` in the agent definition (omitted when there are none). Defined in `services/agents/app/agent_builder/definition/connectors.py`.

```json
{"name": "exchange_rate", "label": "exchange-rate service", "description": "...", "enabled": true,
 "inputs": [{"name": "base", "type": "string"}, {"name": "quote", "type": "string"}],
 "method": "GET", "url": "https://api.rates.example.com/v1/latest/{{base}}?to={{quote}}",
 "allowed_hosts": ["api.rates.example.com"], "headers": {"X-Ref": "{{base}}"}, "body": null,
 "auth": {"type": "bearer", "secret": {"connector": "Rates API", "field": "apiKey"}},
 "timeout_s": 10, "max_response_bytes": 100000, "max_calls": 5,
 "result": [{"name": "rate", "type": "number", "path": "rates.value", "required": true}]}
```
* **Only declared inputs** can appear as `{{name}}`, and only in the path, query, header values and body. Scheme, host and port are fixed text (a placeholder there is refused at save). Path and query values are URL-encoded; a value that is `.` or `..` is refused; a header value with a line break is refused. Bodies are JSON templates (a value that is exactly `{{x}}` keeps the input's type). `Authorization`, `Cookie`, `Host`, `X-Forwarded-*` and similar headers cannot be set (credentials use `auth`).
* **Secrets by reference.** `auth.secret` names a saved connector (as in the tenant's Connector settings) and the field of its configuration; `type` is `bearer`, `header` (with `name`) or `query` (with `name`). The value is read at call time from the run's tenant, never stored in the definition and never in a prompt, trace, run record, result or error message (redacted, also URL-encoded and base64). Save refuses a secret that does not exist. The agents service needs the same key as the API to read encrypted values (`CONNECTOR_SECRETS_KEY`, optional `CONNECTOR_SECRETS_PREVIOUS_KEYS`).
* **Allow-list per agent version, deny-list for the platform.** `allowed_hosts` (1 to 10; exact names or `*.example.org`; never an IP address in any notation, never `localhost` or an internal-looking name). On every call the host is resolved by the platform and the call is refused when ANY address is private, loopback, link-local, multicast, reserved, carrier-grade NAT, a cloud metadata address, or an IPv6 form embedding one (IPv4-mapped, 6to4, Teredo, NAT64). The connection goes to the checked address (no second DNS answer), certificate and Host header use the name. https only unless the tenant administrator allowed http (still deny-listed). Ports 443/8443 (http: 80/8080). `AGENT_BUILDER_HTTP_DENY` adds operator entries (host names, `*.suffix`, CIDR).
* **Redirects** (at most 3) are followed only to a host on the allow-list, re-checked from scratch (scheme, DNS, deny-list); credentials are not sent to a different host.
* **Caps**: timeout 1 to 25 s for the whole call including redirects (default 10), response 1 KB to 1 MB (default 100 KB; a larger answer is an error, never truncated data), request body 64 KB, result 4,000 characters, `max_calls` per tool per run (default 5, max 20), 30 web-service calls per run in total.
* **Result**: the answer must be JSON; each `result` field is read from a dot path (`rates.EUR`, `items.0.id`) and typed (`string`, `number`, `integer`, `boolean`; numeric text is accepted as a number). A missing required field is an error. The model gets `{"result": {...}, "status": 200}` or `{"error": "<label> could not give an answer: <plain reason>"}`.
* **Run record**: next to the `tool_call` step, `{"request": {"event": "http_tool", "tool": name}, "response": {"ok", "method", "host", "path", "status", "bytes", "redirects", "error", "ms"}}` (no query string, no headers).

## 8. Agent tools (`agent_tools`, P4-6c)
```json
{"name": "ask_approvals", "label": "Approvals", "description": "...", "agent": "approvals",
 "inputs": [{"name": "amount", "type": "number"}], "input_map": {"amount": "{{amount}}"},
 "pass_documents": false, "return_fields": ["decision"], "max_depth": 2, "timeout_s": 120, "max_calls": 3}
```
Another PUBLISHED agent of the SAME tenant is offered as a function. A call is a real run of that agent (its own instructions, required tools, checks, repairs and schema apply); the model gets `{"result": <the child's accepted output, or only return_fields>, "outcome"}`, or `{"error": "the <label> agent could not give an answer (<status>): <reason>"}` (the child's rejected output is never passed on). `input_map` maps child input fields (dotted) to a literal or `{{input}}` (default: same names); `pass_documents` hands over the parent's prepared documents.
* **Depth**: the root run is level 0; a call is refused when it would go deeper than the smallest `max_depth` along the chain (default 2, ceiling 3). **Cycles**: the chain of agent slugs is carried down; asking an agent already in the chain (or itself) is refused at run time, and Save/Publish refuses a circle or a chain deeper than 3 through the PUBLISHED agents.
* **Budget**: the child's tokens (its own and its children's, cached tokens included) are added to the parent run's counters, so the parent's `token_budget`, `cached_token_weight` and `token_ceiling` cover the whole tree; the child starts with at most what is left of the parent's budget; no call starts when the parent's budget is used up. The parent run row's `tokens_in/out` and the envelope's `usage` include the children.
* **Trace**: the parent has a step `{"request": {"event": "agent_tool", "tool", "agent"}, "response": {"ok", "child_run_id", "child_agent_version", "child_status", "depth", "tokens_in", "tokens_out", "cached_tokens_in", "latency_ms"}}`; the child run's `input_refs` hold `parent_run_id`, `depth`, `tool`, and it shares the parent's `correlation_id`. (`child_run_id` is removed for non-admins by the run-visibility allow-list like every other technical field.)

## 8b. Connected-system tools (`connector_tools`)

Stored in the definition next to `http_tools` and `agent_tools` (additive; `null` when there are none, so older definitions keep their content
hash):

```json
"connector_tools": [{"name": "quickbooks_pos", "label": "QuickBooks purchase orders", "enabled": true,
                     "system": "QUICKBOOKS", "action": "find_purchase_order", "master": "po_master",
                     "connection_id": "<GUID of the tenant's connection>"}]
```

- `system`: the API connector's `ProviderCode` that has a record provider (today `QUICKBOOKS`). `action`: what it may do (today
  `find_purchase_order`: entity `purchase_order`, searched only by `PO Number`, fills only `po_master`; `find_vendor`: entity `vendor`,
  searched by `Vendor Name` or `Vendor Code` (QuickBooks: the vendor's Id), fills only `vendor_master`). `master`: an entry of `records`, at
  most one tool per master. The web form ticks several masters of one system and saves one tool per ticked master, on the same connection.
  `connection_id`: empty = not chosen yet (the master keeps its own form or table).
- Not offered to the model as a function: at run time the master is read through `find_record` from the connection
  (`POST /api/connector/{id}/records/lookup`, the run's tenant, the agents service token). Read only; never adds or changes anything in the
  connected system.

Routes (agents service `/internal/agent-builder/tenants/{tenant}/agents/{slug}/draft/...`; the .NET API passes them through under
`/api/agent-builder/agents/{slug}/draft/...` with the same names, same permissions as the web-service tools):

| route | purpose |
|---|---|
| `PUT .../tools/connected/{name}` | create or replace one tool (`{tool, etag, note?}`; `required` is ignored: it is not a function of the model). 422 `invalid` when the system or action is unknown, the master is not in `records`, or `connection_id` is not one of the tenant's connections of that system (checked at save, not at publish, so a released copy can pick its own connection later) |
| `DELETE .../tools/connected/{name}` | delete one (ETag in `If-Match` or `?etag=`); 404 when there is no such tool |
| `POST .../tools/connected/test` | always 200 for a bad tool: `{valid, ran, ok, issues, error}`. Without `value` it only validates. With `value` (the action's first key field: a PO number or a vendor name, at most 200 characters) it looks that record up through the connection, exactly as `find_record` in a run: `{found, record: {PO Number, Supplier, Vendor Code, PO Date, PO Amount, Currency, PO Status, lines}, ms, explanation}`. Read only, no model tokens, nothing stored |

`GET .../tools` adds `connected` (the stored tools) and, under `editor`: `systems` (`[{code, name, actions: [{action, label, entity, key_fields, masters}]}]`; `masters` = the only masters the action can fill, e.g. `["po_master"]`; saving another master is refused with 422),
`connections` (the tenant's connections of those systems: `[{id, name, system, connected}]`, no configuration or token), `masters`
(`[{name, description}]`) and `limits.connector_tools`. The "Connected system" entry of `other_kinds` comes with the web form.

## 9. Routes of the two kinds (same authorization and error shape as section 4)
| route | purpose |
|---|---|
| `PUT .../draft/tools/http/{name}` and `.../draft/tools/agent/{name}` | create or replace; body `{tool, required?, note?, etag?}`. Order: shape (422 `invalid`, paths relative to the tool), then the tenant's data (secret exists; other agent exists in this tenant and is published; no circle; depth), then it behaves like the section PUT |
| `DELETE .../draft/tools/http/{name}` and `.../agent/{name}` | delete (ETag in `If-Match` or `?etag=`) |
| `POST .../draft/tools/http/test` | body `{tool, inputs?, live?}`. No `inputs`: validation `{valid, ran: false, issues, live_test_enabled}`. With `inputs`: also `preview: {method, url, headers, body, secret: {connector, field, sent_as}}` (never a value), no network. With `live: true`: calls the REAL endpoint through the same code a run uses, **only when the tenant administrator switched live testing on**; otherwise `{ran: false, blocked: "live_test_disabled", error}`. Result `{ran, ok, result, error, status, ms, explanation}` |
| `POST .../draft/tools/agent/test` | body `{tool, inputs?, run?}`. With `inputs`: `preview: {agent, inputs}` (what the other agent would receive). With `run: true`: really asks the agent through the same code a run uses (uses model tokens): `{ran, ok, result, error, tokens: {in, out}, child_status, ms}` |
| `GET .../draft/tools/settings` / `PUT ...` | tenant switches `{allow_insecure_http, live_test_enabled}`; PUT needs `manage` (`drafts.settings`), both booleans optional |

There is no offline answer for a web service, so a live test is the only way to see a real result; it is off until an administrator turns it on, and each test is one real call to the service (counted by the service, not by the run caps).

Tests: `services/agents/tests/agent_builder/test_p4_http_tools.py`, `test_p4_agent_tools.py`, `test_p4_connector_tools_api.py` (fake transport, fake DNS, fake secret store, scripted models; nothing touches the network).
