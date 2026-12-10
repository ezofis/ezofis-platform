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
    assert {"summary", "rfq.project_name", "rfq.deadline"} <= set(fields)
    assert "status" not in fields and "documents" not in fields  # fixed choices and lists are not edited here
    assert fields["rfq.project_name"]["locked"] and fields["summary"]["locked"] and not fields["rfq.deadline"]["locked"]


def test_saving_the_same_list_changes_nothing():
    d = _definition()
    schema, issues = apply_fields(d, {"fields": _keep(d)})
    assert issues == [] and schema == d["output"]["json_schema"]


def test_add_and_remove_a_field():
    d = _definition()
    fields = [f for f in _keep(d) if f["path"] != "rfq.deadline"]
    fields.append({"path": "rfq.po_number", "type": "string", "description": "The purchase order number."})
    schema, issues = apply_fields(d, {"fields": fields})
    rfq = schema["properties"]["rfq"]
    assert issues == [] and "deadline" not in rfq["properties"] and "deadline" not in rfq["required"]
    assert rfq["properties"]["po_number"] == {"type": ["string", "null"], "description": "The purchase order number."}
    assert "po_number" in rfq["required"]
    definition_from_dict({**d, "output": {**d["output"], "json_schema": schema}})  # still a valid definition


def test_a_locked_field_stays_and_bad_input_is_refused():
    d = _definition()
    without = [f for f in _keep(d) if f["path"] != "rfq.project_name"]
    schema, issues = apply_fields(d, {"fields": without})
    assert schema is None and "cannot be removed" in issues[0][1]
    for bad in ({"path": "rfq.Bad Name", "type": "string"}, {"path": "nowhere.x", "type": "string"}, {"path": "documents", "type": "string"},
                {"path": "rfq.x", "type": "list"}):
        assert apply_fields(d, {"fields": _keep(d) + [bad]})[1], bad
    assert apply_fields(d, ["not", "a", "dict"])[1]


def test_renaming_a_field_takes_the_headline_and_checks_with_it():
    d = _definition()
    fields = _keep(d)
    for f in fields:
        if f["path"] in ("rfq.project_name", "spec_doc_id"):
            f["from"], f["path"] = f["path"], {"rfq.project_name": "rfq.job_name", "spec_doc_id": "spec_id"}[f["path"]]
    renamed, value, issues = apply_renames(d, {"fields": fields})
    assert issues == []
    schema, issues = apply_fields(renamed, value)
    assert issues == [] and list(schema["properties"]["rfq"]["properties"])[0] == "job_name"
    assert renamed["display"]["project_field"] == "rfq.job_name"
    checks = {c["id"]: c for c in renamed["validators"]}
    assert "rfq.job_name" in checks["DP-FIELDS"]["expect"] and checks["DP-SPEC"]["applies_to"] == "spec_id"
    assert "project_name" not in str(checks) and "spec_doc_id" not in str(checks)
    assert d["display"]["project_field"] == "rfq.project_name"  # the head is not changed
    definition_from_dict({**renamed, "output": {**renamed["output"], "json_schema": schema}})


def test_a_rename_onto_another_field_is_refused():
    d = _definition()
    clash = [{"path": "rfq.deadline", "from": "rfq.project_name", "type": "string"}]
    assert apply_renames(d, {"fields": clash})[2]
