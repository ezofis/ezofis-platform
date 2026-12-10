"""The Output fields editor: plain fields are added, changed and removed; what routing, the headline or a check uses is locked."""
from app.agent_builder.builtin import builtin_definition
from app.agent_builder.definition import definition_from_dict
from app.agent_builder.output_fields import apply_fields, apply_renames, fields_view


def _definition():
    return builtin_definition("document-preparation").to_dict()


def _keep(definition):
    return [{k: f[k] for k in ("path", "type", "description")} for f in fields_view(definition)]


def test_view_lists_plain_fields_and_says_why_one_is_locked():
    fields = {f["path"]: f for f in fields_view(_definition())}
    assert {"summary", "project_name", "deadline"} <= set(fields)
    assert "status" not in fields and "documents" not in fields  # fixed choices and lists are not edited here
    assert fields["project_name"]["locked"] and fields["summary"]["locked"] and not fields["deadline"]["locked"]


def test_saving_the_same_list_changes_nothing():
    d = _definition()
    schema, issues = apply_fields(d, {"fields": _keep(d)})
    assert issues == [] and schema == d["output"]["json_schema"]


def test_add_and_remove_a_field():
    d = _definition()
    fields = [f for f in _keep(d) if f["path"] != "deadline"]
    fields.append({"path": "po_number", "type": "string", "description": "The purchase order number."})
    schema, issues = apply_fields(d, {"fields": fields})
    assert issues == [] and "deadline" not in schema["properties"] and "deadline" not in schema["required"]
    assert schema["properties"]["po_number"] == {"type": ["string", "null"], "description": "The purchase order number."}
    assert "po_number" in schema["required"]
    definition_from_dict({**d, "output": {**d["output"], "json_schema": schema}})  # still a valid definition


def test_a_locked_field_stays_and_bad_input_is_refused():
    d = _definition()
    without = [f for f in _keep(d) if f["path"] != "project_name"]
    schema, issues = apply_fields(d, {"fields": without})
    assert schema is None and "cannot be removed" in issues[0][1]
    for bad in ({"path": "Bad Name", "type": "string"}, {"path": "summary.x", "type": "string"}, {"path": "documents", "type": "string"},
                {"path": "x", "type": "list"}):
        assert apply_fields(d, {"fields": _keep(d) + [bad]})[1], bad
    assert apply_fields(d, ["not", "a", "dict"])[1]


def test_renaming_a_field_takes_the_headline_and_checks_with_it():
    d = _definition()
    fields = _keep(d)
    for f in fields:
        if f["path"] in ("project_name", "spec_doc_id"):
            f["from"], f["path"] = f["path"], {"project_name": "job_name", "spec_doc_id": "spec_id"}[f["path"]]
    renamed, value, issues = apply_renames(d, {"fields": fields})
    assert issues == []
    schema, issues = apply_fields(renamed, value)
    assert issues == [] and "job_name" in schema["properties"] and "project_name" not in schema["properties"]
    assert renamed["display"]["project_field"] == "job_name"
    checks = {c["id"]: c for c in renamed["validators"]}
    assert "job_name" in checks["DP-FIELDS"]["expect"] and checks["DP-SPEC"]["applies_to"] == "spec_id"
    assert "project_name" not in str(checks) and "spec_doc_id" not in str(checks)
    assert d["display"]["project_field"] == "project_name"  # the head is not changed
    definition_from_dict({**renamed, "output": {**renamed["output"], "json_schema": schema}})


def test_a_rename_onto_another_field_is_refused():
    d = _definition()
    clash = [{"path": "deadline", "from": "project_name", "type": "string"}]
    assert apply_renames(d, {"fields": clash})[2]


def test_a_new_table_is_a_new_group_and_goes_away_with_its_last_field():
    d = _definition()
    added = _keep(d) + [{"path": "invoice.number", "type": "string", "description": "The invoice number."}]
    schema, issues = apply_fields(d, {"fields": added})
    assert issues == [] and "invoice" in schema["required"]
    assert list(schema["properties"]["invoice"]["properties"]) == ["number"] and schema["properties"]["invoice"]["required"] == ["number"]
    made = {**d, "output": {**d["output"], "json_schema": schema}}
    definition_from_dict(made)
    schema, issues = apply_fields(made, {"fields": _keep(d)})
    assert issues == [] and schema == d["output"]["json_schema"]
    for path in ("Bad Group.x", "documents.x", "a.b.c"):
        assert apply_fields(d, {"fields": _keep(d) + [{"path": path, "type": "string"}]})[1], path


def test_the_order_of_the_rows_is_kept_even_when_storage_reorders_keys():
    d = _definition()
    wanted = _keep(d)
    wanted.insert(1, {"path": "po", "type": "string", "description": ""})
    schema, issues = apply_fields(d, {"fields": wanted})
    assert issues == []
    top = schema["properties"]
    schema["properties"] = {k: top[k] for k in sorted(top)}  # as jsonb would give it back
    saved = {**d, "output": {**d["output"], "json_schema": schema}}
    assert [f["path"] for f in fields_view(saved) if "." not in f["path"]] == [f["path"] for f in wanted if "." not in f["path"]]
