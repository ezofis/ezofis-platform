"""Rule-book and price-book extraction (pure functions)."""
from app.agent_builder.resources.parsers import parse_xlsx
from app.agent_builder.resources.rulebook import RuleImportConfig, extract_rules, map_severity
from app.agent_builder.resources.tables import TableImportConfig, build_lookup
from tests.agent_builder.resource_fixtures import PRICE_ROWS, RULE_SHEETS, make_xlsx


def _codes(ws):
    return [w.code for w in ws]


def test_rules_detected_with_warnings_and_row_numbers():
    ri = extract_rules(parse_xlsx(make_xlsx(RULE_SHEETS)))
    keys = [r["rule_key"] for r in ri.rows]
    assert keys == ["DR-001", "DR-002", "RT-1", "RT-2", "RT-3"]
    dup = next(w for w in ri.warnings if w.code == "duplicate_rule_id")
    assert dup.row == 7 and dup.sheet == "Decision Rules" and "row 6" in dup.message
    miss = next(w for w in ri.warnings if w.code == "missing_rule_id")
    assert miss.row == 8
    assert "no_rule_id_column" in _codes(ri.warnings)  # Required Inputs has no id column
    r = ri.rows[0]
    assert (r["category"], r["when_text"], r["then_text"], r["status"]) == ("Doors", "Door wider than 48 in", "Send to review", "active")
    assert r["extra"]["Authority"] == "Spec" and r["extra"]["_row"] == 5
    assert (ri.rows_read, len(ri.rows)) == (8, 5) or ri.rows_read >= 5


def test_severity_mapping_and_category_falls_back_to_sheet():
    ri = extract_rules(parse_xlsx(make_xlsx(RULE_SHEETS)))
    rt = {r["rule_key"]: r for r in ri.rows}
    assert (rt["RT-1"]["severity"], rt["RT-2"]["severity"], rt["RT-3"]["severity"]) == ("block", "review", "info")
    assert rt["RT-1"]["category"] == "Review Triggers" and rt["RT-1"]["extra"]["severity_raw"] == "Critical"
    assert map_severity("Disqualify") == "block" and map_severity("") == "info"


def test_rules_composite_key_for_table_without_id():
    cfg = RuleImportConfig(key_columns_by_table={"Required Inputs": ["Family", "Field"]})
    ri = extract_rules(parse_xlsx(make_xlsx(RULE_SHEETS)), cfg)
    assert {"Clutch / Width", "Clutch / Hand"} <= {r["rule_key"] for r in ri.rows}
    assert "no_rule_id_column" not in _codes(ri.warnings)


def test_rules_custom_id_column():
    x = make_xlsx({"S": [["Clause", "Text"], ["C1", "a"], ["C2", "b"]]})
    assert not extract_rules(parse_xlsx(x)).rows
    ri = extract_rules(parse_xlsx(x), RuleImportConfig(id_columns=("clause",)))
    assert [r["rule_key"] for r in ri.rows] == ["C1", "C2"]


def test_table_import_numbers_aliases_duplicates():
    ti = build_lookup(parse_xlsx(make_xlsx({"Prices": PRICE_ROWS})), TableImportConfig(key_columns=["Product Code"], alias_columns=["Old Code"]))
    canon = [r for r in ti.rows if "_alias_of" not in r["data"]]
    assert len(canon) == 5 and ti.rows_read == 6  # blank-key row skipped
    by = {r["data"]["Description"]: r["data"] for r in canon}
    assert by["Operator"]["Price CAD"] == 1234.5 and by["Operator"]["_raw"]["Price CAD"] == "$1,234.50"
    assert by["Clutch"]["Price CAD"] == 99 and by["Bracket"]["Price CAD"] == -5
    assert by["Operator again"]["Price CAD"] == 1500
    assert by["Bad price"]["Price CAD"] == "n/a" and "Price CAD_cents" not in by["Bad price"]
    assert (by["Operator"]["Price CAD_cents"], by["Bracket"]["Price CAD_cents"], by["Operator again"]["Price CAD_cents"]) == (123450, -500, 150000)
    aliases = {r["key"][0]: r["data"]["_alias_of"] for r in ti.rows if "_alias_of" in r["data"]}
    assert aliases == {"OLD-100": "WT-100", "OLD-100B": "WT-100", "WT-100": "WT-300"}  # the last one is shadowed by a canonical key
    c = _codes(ti.warnings)
    assert {"duplicate_key", "missing_key", "unparsed_number", "alias_shadowed"} <= set(c)
    assert ti.rows.index(canon[0]) < min(i for i, r in enumerate(ti.rows) if "_alias_of" in r["data"])  # canonical first


def test_table_import_auto_key_and_value_columns():
    ti = build_lookup(parse_xlsx(make_xlsx({"Prices": PRICE_ROWS})), TableImportConfig(value_columns=["Price CAD"]))
    assert ti.key_columns == ["Product Code"] and "auto" in ti.key_source
    assert set(ti.rows[0]["data"]) - {"_table", "_row", "_raw"} == {
        "Product Code", "Price CAD", "Price CAD_cents", "product_code", "price_cad", "price_cad_cents"}


def test_table_missing_key_column_and_sheet_filter():
    x = make_xlsx({"A": [["Code", "V"], ["1", "x"]], "B": [["Other", "V"], ["2", "y"]]})
    ti = build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Code"]))
    assert len(ti.rows) == 1 and "key_column_missing" in _codes(ti.warnings)
    assert build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Other"], table="B")).rows[0]["key"] == ["2"]
    assert "table_not_found" in _codes(build_lookup(parse_xlsx(x), TableImportConfig(table="nope")).warnings)


def test_cents_exact_for_float_artifacts_and_sub_cent_warning():
    x = make_xlsx({"P": [["Code", "Price"], ["A", 1010.4], ["B", 5210.08], ["C", 0.1 + 0.2], ["D", "1.005"]]})
    ti = build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Code"]))
    cents = {r["key"][0]: r["data"].get("Price_cents") for r in ti.rows}
    assert cents["A"] == 101040 and cents["B"] == 521008
    assert cents["D"] is None and "sub_cent_price" in _codes(ti.warnings)


def test_lookup_keeps_null_and_bool_types():
    x = make_xlsx({"P": [["Code", "Note", "Active"], ["A", None, True], ["B", "x", False]]})
    ti = build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Code"]))
    assert ti.rows[0]["data"]["Note"] is None and ti.rows[0]["data"]["Active"] is True and ti.rows[1]["data"]["Active"] is False


def test_rule_status_original_spelling_kept_and_hidden_columns_read():
    import io

    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["rule_id", "text", "secret", "Status"])
    ws.append(["R1", "t", "keep me", "RESOLVED"])
    ws.column_dimensions["C"].hidden = True
    buf = io.BytesIO()
    wb.save(buf)
    r = extract_rules(parse_xlsx(buf.getvalue())).rows[0]
    assert r["status"] == "resolved" and r["extra"]["status_raw"] == "RESOLVED" and r["extra"]["secret"] == "keep me"


def test_stored_text_keeps_inner_spacing():
    x = make_xlsx({"P": [["Code", "Description"], ["A", "keep  two  spaces"]], "R": [["rule_id", "text", "note"], ["R1", "a  b", "c  d"]]})
    p = parse_xlsx(x)
    assert build_lookup(p, TableImportConfig(key_columns=["Code"], table="P")).rows[0]["data"]["Description"] == "keep  two  spaces"
    r = extract_rules(p).rows[0]
    assert (r["when_text"], r["extra"]["note"]) == ("a  b", "c  d")


def test_snake_case_and_custom_column_aliases_and_cents():
    x = make_xlsx({"P": [["Product Code", "Width (in)", "Price CAD", "Old Code"], ["A1", 42, "$1,000.50", "O-1"]]})
    cfg = TableImportConfig(key_columns=["Product Code"], alias_columns=["Old Code"], column_aliases={"Price CAD": "price"})
    ti = build_lookup(parse_xlsx(x), cfg)
    d = ti.rows[0]["data"]
    assert d["Price CAD"] == d["price_cad"] == d["price"] == 1000.5
    assert d["Price CAD_cents"] == d["price_cad_cents"] == d["price_cents"] == 100050
    assert d["width_in"] == 42 and d["product_code"] == "A1" and d["old_code"] == "O-1"
    alias_row = ti.rows[1]["data"]  # the old code is a key: the key column (and its alias) show the alias value
    assert alias_row["Product Code"] == alias_row["product_code"] == "O-1" and alias_row["_alias_of"] == "A1"


def test_alias_clash_and_bad_alias_are_skipped_with_warning():
    x = make_xlsx({"P": [["Code", "Price", "price"], ["A", "1", "2"]]})
    ti = build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Code"], column_aliases={"Code": "not valid!"}))
    assert {"column_alias_skipped"} <= set(_codes(ti.warnings))
    d = ti.rows[0]["data"]
    assert d["Price"] == "1" or d["Price"] == 1  # original headers untouched
    assert d["code"] == "A"


def test_snake_aliases_can_be_disabled():
    ti = build_lookup(parse_xlsx(make_xlsx({"P": [["Product Code", "V"], ["A", "x"]]})), TableImportConfig(key_columns=["Product Code"], snake_aliases=False))
    assert "product_code" not in ti.rows[0]["data"]


def test_test_id_is_a_default_rule_id_column():
    x = make_xlsx({"Training Examples": [["Test ID", "Scenario", "Must Not Do"], ["T-001", "s1", "m1"], ["T-002", "s2", "m2"]]})
    ri = extract_rules(parse_xlsx(x))
    assert [r["rule_key"] for r in ri.rows] == ["T-001", "T-002"] and ri.rows[0]["extra"]["Must Not Do"] == "m1"
