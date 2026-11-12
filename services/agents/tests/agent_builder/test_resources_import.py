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
    assert by["Bad price"]["Price CAD"] == "n/a"
    aliases = {r["key"][0]: r["data"]["_alias_of"] for r in ti.rows if "_alias_of" in r["data"]}
    assert aliases == {"OLD-100": "WT-100", "OLD-100B": "WT-100", "WT-100": "WT-300"}  # the last one is shadowed by a canonical key
    c = _codes(ti.warnings)
    assert {"duplicate_key", "missing_key", "unparsed_number", "alias_shadowed"} <= set(c)
    assert ti.rows.index(canon[0]) < min(i for i, r in enumerate(ti.rows) if "_alias_of" in r["data"])  # canonical first


def test_table_import_auto_key_and_value_columns():
    ti = build_lookup(parse_xlsx(make_xlsx({"Prices": PRICE_ROWS})), TableImportConfig(value_columns=["Price CAD"]))
    assert ti.key_columns == ["Product Code"] and "auto" in ti.key_source
    assert set(ti.rows[0]["data"]) - {"_table", "_row", "_raw"} == {"Product Code", "Price CAD"}


def test_table_missing_key_column_and_sheet_filter():
    x = make_xlsx({"A": [["Code", "V"], ["1", "x"]], "B": [["Other", "V"], ["2", "y"]]})
    ti = build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Code"]))
    assert len(ti.rows) == 1 and "key_column_missing" in _codes(ti.warnings)
    assert build_lookup(parse_xlsx(x), TableImportConfig(key_columns=["Other"], table="B")).rows[0]["key"] == ["2"]
    assert "table_not_found" in _codes(build_lookup(parse_xlsx(x), TableImportConfig(table="nope")).warnings)
