"""P4-3 pure logic: typed tables, validation, paste, diff, rules, variant-rule template (no database)."""
import pytest

from app.agent_builder import data_edit as de
from app.agent_builder.tools.variants import derive

COLS = [{"name": "Code", "type": "text"}, {"name": "Price CAD", "type": "money"}, {"name": "Qty", "type": "number"}, {"name": "Active", "type": "yes_no"}]


def model(rows, **kw):
    return {"columns": COLS, "key_columns": ["Code"], "rows": rows, **kw}


def test_validate_normalises_cells_and_stored_shape_matches_import_convention():
    m = de.validate_table(model([{"Code": " a-1 ", "Price CAD": "$1,234.50", "Qty": "3", "Active": "yes"}, {"Code": "B", "Price CAD": 2, "Qty": 1.5, "Active": False}, {}]))
    assert len(m["rows"]) == 2 and m["rows"][0] == {"Code": "a-1", "Price CAD": 1234.5, "Qty": 3, "Active": True}
    stored, keys = de.to_lookup("books", m)
    d = stored[0]["data"]
    assert keys == ["Code"] and stored[0]["key"] == ["a-1"]
    assert d["Price CAD_cents"] == 123450 and d["price_cad"] == 1234.5 and d["price_cad_cents"] == 123450 and d["_table"] == "books" and d["_row"] == 1
    assert stored[1]["data"]["Price CAD_cents"] == 200


def test_validation_messages_are_readable_and_complete():
    with pytest.raises(de.Issues) as e:
        de.validate_table(model([{"Code": "A", "Price CAD": "abc"}, {"Code": "a"}, {"Code": ""  , "Qty": "1"}, {"Code": "C", "Price CAD": "1.234"}, {"Code": "D", "Active": "maybe"}]))
    msgs = " | ".join(i["message"] for i in e.value.issues)
    assert "Row 1, Price CAD: 'abc' is not a number" in msgs and "already used by row 1" in msgs and "key (Code) is empty" in msgs
    assert "fractions of a cent" in msgs and "not Yes or No" in msgs


def test_column_and_key_rules():
    for bad, frag in [({"columns": [], "key_columns": ["x"], "rows": []}, "at least one column"),
                      (model([], key_columns=["Nope"]), "not a column"),
                      ({"columns": [{"name": "A b", "type": "text"}, {"name": "a-b", "type": "text"}], "key_columns": ["A b"], "rows": []}, "too alike"),
                      ({"columns": [{"name": "_x", "type": "text"}], "key_columns": ["_x"], "rows": []}, "underscore"),
                      ({"columns": [{"name": "A", "type": "blob"}], "key_columns": ["A"], "rows": []}, "type must be")]:
        with pytest.raises(de.Issues) as e:
            de.validate_table(bad)
        assert frag in " ".join(i["message"] for i in e.value.issues)


def test_alias_columns_make_alias_rows_after_canonical_rows():
    m = de.validate_table({"columns": [{"name": "Code", "type": "text"}, {"name": "Old", "type": "text"}], "key_columns": ["Code"], "alias_columns": ["Old"],
                           "rows": [{"Code": "NEW1", "Old": "O1, O2"}, {"Code": "NEW2", "Old": ""}]})
    stored, _ = de.to_lookup("t", m)
    assert [r["key"][0] for r in stored] == ["NEW1", "NEW2", "O1", "O2"] and stored[2]["data"]["_alias_of"] == "NEW1"
    back = de.editor_from_stored([r["data"] for r in stored], ["Code"], None)
    assert [c["name"] for c in back["columns"]] == ["Code", "Old"] and back["alias_columns"] == ["Old"] and len(back["rows"]) == 2


def test_roundtrip_stored_to_editor_hides_derived_fields_and_guesses_types():
    m = de.validate_table(model([{"Code": "A", "Price CAD": 10, "Qty": 2, "Active": True}]))
    stored, keys = de.to_lookup("t", m)
    back = de.editor_from_stored([r["data"] for r in stored], keys, None)
    assert back["columns"] == COLS and back["rows"] == m["rows"]
    assert de.editor_from_stored([r["data"] for r in stored], keys, {"editor": {"columns": COLS}})["columns"] == COLS


def test_paste_with_header_without_header_and_new_table():
    r = de.paste_to_rows("Qty\tCode\n5\tX1\n6\tX2", COLS)
    assert r["header_used"] and r["rows"][0] == {"Qty": "5", "Code": "X1"}
    r = de.paste_to_rows("X1\t$5.00\t2\tyes", COLS)
    assert not r["header_used"] and r["rows"][0]["Code"] == "X1" and r["rows"][0]["Price CAD"] == "$5.00"
    r = de.paste_to_rows("sku,unit price,stock,ok\nA,1.50,3,yes\nB,2,4,no", None)
    assert [(c["name"], c["type"]) for c in r["columns"]] == [("sku", "text"), ("unit price", "money"), ("stock", "number"), ("ok", "yes_no")]
    with pytest.raises(de.Issues):
        de.paste_to_rows("   ", COLS)


def test_diff_tables_and_rules():
    a = de.validate_table(model([{"Code": "A", "Price CAD": 1}, {"Code": "B", "Price CAD": 2}]))
    b = de.validate_table(model([{"Code": "A", "Price CAD": 5}, {"Code": "C", "Price CAD": 3}]))
    d = de.diff_tables(a, b)
    assert d["summary"] == "1 added, 1 removed, 1 changed" and d["changed_rows"]["items"][0]["changes"][0] == {"column": "Price CAD", "before": 1, "after": 5}
    ra = de.validate_rules([{"id": "R1", "when": "x", "then": "y"}])
    rb = de.validate_rules([{"id": "R1", "when": "x", "then": "z", "severity": "block"}, {"id": "R2", "then": "q"}])
    assert de.diff_rules(ra, rb)["summary"] == "1 added, 0 removed, 1 changed"


def test_rules_validation_and_storage():
    with pytest.raises(de.Issues) as e:
        de.validate_rules([{"id": "R 1", "when": "a"}, {"id": "R2"}, {"id": "r3", "then": "x"}, {"id": "R3", "then": "x"}, {"id": "R4", "when": "a", "severity": "huge"}])
    msgs = " ".join(i["message"] for i in e.value.issues)
    assert "no spaces" in msgs and "write when it applies" in msgs and "already used by rule 3" in msgs and "severity must be" in msgs
    rows = de.validate_rules([{"id": "R1", "category": "Price", "when": "w", "then": "t", "severity": "Needs review", "authority": "Contract", "extra": {"src": "p3"}}])
    st = de.rules_to_stored(rows)
    assert st[0]["severity"] == "review" and st[0]["extra"] == {"src": "p3", "authority": "Contract"}
    assert de.rules_from_stored(st)[0]["authority"] == "Contract" and de.rules_from_stored(st)[0]["extra"] == {"src": "p3"}


FORM = {"key": "V2-1", "variant": 2, "order": 1, "title": "Swap clutch", "rule_ids": ["RT-1", "RT-2"], "action": "replace",
        "applies_when": {"has_categories": ["clutch"], "missing_categories": ["hold"], "facts_true": ["heavy"], "facts_false": []},
        "built_from": {"category": "clutch", "code_pattern": r"^(?P<size>\d+)-STD$"}, "add_codes": ["{size}-HD", "{size}-HD2"], "add_category": "clutch",
        "quantity_multiplier": 2, "place": "after_source", "note": "check", "remove_category": "clutch",
        "never_use": {"pattern": "HOLD", "reason": "held product"}, "no_option_text": "No heavy-duty option."}


def test_variant_form_row_summary_roundtrip():
    row = de.variant_row_from_form(FORM)
    assert row["target_codes"] == "{size}-HD | {size}-HD2" and row["rule_ids"] == "RT-1 RT-2" and row["requires_facts"] == "heavy" and row["qty_multiplier"] == "2"
    assert de.variant_row_issues(row) == []
    f = de.variant_form_from_row(row)
    assert f["add_codes"] == FORM["add_codes"] and f["applies_when"]["has_categories"] == ["clutch"]
    s = de.describe_variant_row(row)
    assert "replace the clutch lines with {size}-HD, {size}-HD2" in s and "never when the quote already has lines of hold" in s and "quantity x 2" in s and "RT-1, RT-2" in s


def test_variant_row_problems():
    row = de.variant_row_from_form({**FORM, "add_codes": ["{nope}-X"], "variant": 1, "built_from": {"category": "clutch", "code_pattern": "(["}})
    p = " ".join(de.variant_row_issues(row))
    assert "from 2" in p and "not a valid pattern" in p
    row = de.variant_row_from_form({**FORM, "add_codes": ["{nope}-X"]})
    assert "does not capture 'nope'" in " ".join(de.variant_row_issues(row))
    with pytest.raises(de.Issues):
        de.validate_table({"columns": de.VARIANT_TEMPLATE["columns"], "key_columns": ["key"], "rows": [{**row, "action": "fly"}]}, template=de.VARIANT_TEMPLATE)


async def test_template_row_runs_in_derive_and_says_why_a_rule_is_skipped():
    row = de.variant_row_from_form(FORM)
    skip = de.variant_row_from_form({**FORM, "key": "V2-2", "order": 2, "applies_when": {"facts_true": ["never_true"]}, "title": "Other"})
    prices = {"40-HD": {"price_cad_cents": 5000, "category": "clutch", "description": "HD 40"}}

    async def lookup(code):
        return {"revision": 1, "row": prices[code]} if code in prices else None

    lines = de.parse_base_lines("code\tcategory\tqty\tunit_price\n40-STD\tclutch\t3\t10\nFRT\tfreight\t1\t5")
    out = await derive([row, skip], 2, lines, {"heavy": True}, lookup, price_field="price_cad_cents")
    assert out["status"] == "generated" and out["rule_ids"] == ["RT-1", "RT-2"]
    assert [l["code"] for l in out["lines"]] == ["FRT", "40-HD"] and out["lines"][1]["qty"] == 6
    assert out["skipped"][0]["key"] == "V2-2" and "never_true" in out["skipped"][0]["why"]


def test_base_lines_parse_errors():
    with pytest.raises(de.Issues) as e:
        de.parse_base_lines("A1\n")
    assert "needs a code and a category" in e.value.issues[0]["message"]
