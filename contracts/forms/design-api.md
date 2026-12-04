# Form design API

Field-by-field editing of a form (design `docs/architecture/mcp-server-design.md` 7.2, 9.2). It edits the same stored definition the web form builder saves, and saves it through the same service, so published forms get their entry columns as usual. Used by the MCP field tools (`services/mcp/src/guided/forms.ts`).

Controller: `FormDesignController`. Signed-in tenant users; external users are refused; changing a form needs the right to edit it (403).

## Routes

| Route | Tool | Class | What it does |
|---|---|---|---|
| `GET /api/forms/design/field-types` | `form_field_types` | read | Field types and the settings each accepts |
| `POST /api/forms/design` | `form_new` | draft | `{name, description?, kind?: "form"\|"master"}` → 201, an empty draft with one panel. 409 `name_conflict` |
| `GET /api/forms/{id}/design` | `form_design_get` | read | Panels, fields, rules, users of the form, issues, `etag` (also the `ETag` header) |
| `POST /api/forms/{id}/design/panels` | `form_panel_add` | live_if | `{title, after_panel_id?}` |
| `POST /api/forms/{id}/design/fields` | `form_field_add` | live_if | `{type, label, panel_id?, after_field_id?, required?, settings?}` |
| `PATCH /api/forms/{id}/design/fields/{fieldId}` | `form_field_update` | live_if | `{label?, required?, settings?, force_rename?}`; the type cannot change |
| `DELETE /api/forms/{id}/design/fields/{fieldId}` | `form_field_remove` | live_if | |
| `POST /api/forms/{id}/design/fields/{fieldId}/move` | `form_field_move` | live_if | `{panel_id?, after_field_id?}`; without `after_field_id`, to the top of the panel |
| `PUT /api/forms/{id}/design/rules` | `form_rules_set` | live_if | `{rules: [...]}`, replaces all |
| `POST /api/forms/{id}/design/validate` | `form_validate` | read | `{changes?: [...]}` (at most 100), applied in memory. Stores nothing |
| `POST /api/forms/{id}/design/preview` | `form_preview` | read | `{values?: {label or field_id: value}}` → errors, calculated values, visible and required fields. Stores nothing |

`live_if`: the tool asks the person when `live` is true in the form's design (a published workflow uses the form).

## ETag and If-Match (design N-12)

- The `etag` is a hash of the stored definition. `GET /api/form/{id}` returns it too (`Etag` and the `ETag` header).
- Every change under `/design` needs `If-Match`: missing → 422 `etag_required`; stale → 409 `stale_etag` with `current_etag`.
- `PUT /api/form/{id}` (the web app's save) honours `If-Match` when sent; without it, it saves as before.
- Saves of one form are serialized by a database advisory lock, so this holds across API instances.

## Answers and errors

A change answers `{panel | field | panels | rules, etag, issues, live, headline}`. Errors are `{error, message, ...}`:

| Status | `error` | When |
|---|---|---|
| 422 | `invalid` | The change would add an error (`issues` lists them) |
| 422 | `duplicate_label` | Another field has the same or nearly the same label |
| 422 | `unsupported_rule` | A rule the form format cannot hold |
| 422 | `rename_needs_force` | Renaming a used field, or a field of a published form, without `force_rename` |
| 409 | `field_in_use` | Removing a field something uses; `uses: [{kind, id, name}]` |
| 404 | `not_found` | No such form, panel or field |

## Field names, rules, formulas

- The **label is the field's name**. Labels are unique in a form and cannot contain `{` or `}`.
- A rule is `{when: [{field, op, value?}], then: [{action, field | panel}], match?}`. Actions: `show`, `hide`, `require`, `enable`, `disable`. Several conditions need `match: "any"`.
- A calculated field takes `settings.formula`, e.g. `{Quantity} * {Unit price}` (field names in braces, numbers, `+ - * /`, brackets). Loops are refused.
- Settings the design API does not know are kept as they are.

## Limits

- No "all of these conditions" rules and no rules that set a value: the builder's format, which every runtime reads, has neither.
- A panel can be shown, hidden or enabled by a rule, but not made required.
- There is no publish route here: publish in the app, or with `PUT /api/form/{id}`.
- **Renaming a field of a published form** starts a new entry column (entry columns follow labels, as with a web save); earlier values stay stored but no longer show. `force_rename` accepts that.
- "Used by" is found by searching the stored definitions of workflows (including agent steps) and reports for the field's id, label or column. It can miss a use written another way, and does not search agent definitions held by the agents service.
- `preview` is the API's own approximation of the browser's behaviour.
