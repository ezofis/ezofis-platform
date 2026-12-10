"""Pure scorer tests (no database, no model): the five scenarios of the prototype self-test plus edge cases."""
import pytest

from app.agent_builder.evaluation import scoring as S

HST = 0.13


def quote_actual(lines, freight=375.0, *, total=None, title=True):
    sub = round(sum(q * p for _c, q, p in lines), 2)
    hst = round((sub + freight) * HST, 2)
    tot = round(sub + freight + hst, 2) if total is None else total
    if title:
        return {"Line Item": [{"Product": c, "Qty": q, "Price": p} for c, q, p in lines], "Freight": freight, "Subtotal": sub, "Hst": hst, "Total": tot}
    return {"line_items": [{"product_code": c, "qty": q, "unit_price": p} for c, q, p in lines], "freight": freight, "subtotal": sub, "hst": hst, "total": tot}


EXP = {"lines": [{"product_code": "SGV2_DOOR_OP_1S42_LH", "qty": 2, "unit_price": 4955.28},
                 {"product_code": "SGV2_CLUTCH_G.M.D._LH", "qty": 2, "unit_price": 1161.94}], "freight": 375.0, "total": 15000.0}
LINES = [("SGV2_DOOR_OP_1S42_L", 2, 4955.28), ("SGV2_CLUTCH_G.M.D._L", 2, 1161.94)]


# ------------------------------------------------- the five prototype scenarios
def test_scenario_1_hand_suffix_normalised_perfect_match():
    s = S.score_quote(EXP, quote_actual(LINES))
    assert s["line_set_f1"] == 1.0 and s["exact_line_set"] and s["arith_consistent"] and s["freight_match"]
    assert s["qty_match_rate"] == 1.0 and s["price_match_rate"] == 1.0


def test_scenario_2_wrong_total_breaks_arithmetic():
    assert not S.score_quote(EXP, quote_actual(LINES, total=1.0))["arith_consistent"]


def test_the_tax_rate_comes_from_the_case_and_there_is_none_built_in():
    quote = {"line_items": [{"product_code": "A", "qty": 1, "unit_price": 1000}], "subtotal": 1000.0, "hst": 120.0, "total": 1120.0}
    assert S.tax_rate_of({"tax_rate": 0.12}) == S.Decimal("0.12")
    assert S.tax_rate_of({"subtotal": 2000.0, "freight": 375.0, "hst": 308.75}) == S.Decimal("0.13")
    assert S.tax_rate_of({"lines": []}) is None
    for expected, ok in (({"tax_rate": 0.12}, True), ({"tax_rate": 0.13}, False), ({}, True)):  # no rate: only the sums are checked
        assert S.score_quote(expected, quote)["arith_consistent"] is ok, expected


def test_scenario_3_qualify_label_vs_needs_review():
    m = S.score_qualifier({"decision": "qualify"}, {"Qualify": "Needs Review"})
    assert m["decision_match"] is False and m["review_outcome"] is True and m["hard_reversal"] is False


def test_scenario_4_needs_review_matches_needs_review():
    assert S.score_qualifier({"decision": "needs_review"}, {"Qualify": "Needs Review"})["decision_match"] is True


def test_scenario_5_quote_2_3_presence():
    assert S.variants_present(2, {"quote_2": {"Line Item": [{"x": 1}]}})["variants_present_match"]
    assert not S.variants_present(1, {"quote_2": {"Line Item": [{"x": 1}]}})["variants_present_match"]
    assert S.variants_present(1, {"line_items": [{"product_code": "A"}]})["variants_present_match"]


# ------------------------------------------------------------------ qualifier
def test_hard_reversal_only_for_qualify_disqualify_swap():
    assert S.score_qualifier({"decision": "qualify"}, {"decision": "disqualify"})["hard_reversal"] is True
    assert S.score_qualifier({"decision": "disqualify"}, {"decision": "qualify"})["hard_reversal"] is True
    assert S.score_qualifier({"decision": "disqualify"}, {"decision": "needs_review"})["hard_reversal"] is False


def test_decision_aliases_and_missing_actual():
    assert S.canon_decision("DISQUALIFIED") == "disqualify" and S.canon_decision("Needs Review") == "needs_review" and S.canon_decision("") is None
    ev = S.evaluate_qualifier({"decision": "qualify"}, {})
    assert ev.metrics["decision_match"] is False and "wrong_decision" in ev.failures


def test_wrapped_result_key_is_unwrapped():
    assert S.score_qualifier({"decision": "qualify"}, {"qualifier_result": {"qualify": "qualify"}})["decision_match"]


def test_project_type_match():
    assert S.score_qualifier({"project_type": "Modernization"}, {"project_type": "modernization"})["project_type_match"]
    assert not S.score_qualifier({"project_type": "modernization"}, {"project_type": "new_construction"})["project_type_match"]


ITEMS_E = [{"item": "Car door operator", "category": "door operators", "catalog_ref": "SGV2_DOOR_OP_* (kit)"},
           {"item": "Governor", "category": "governors", "catalog_ref": "WG_OL35_* governor family"}]


def test_matched_items_are_matched_by_token_overlap_not_string_equality():
    actual = [{"item": "Door operator for the car", "category": "door operators", "catalog_ref": "SGV2 DOOR OPERATOR - LINEAR"},
              {"item": "Safety gear", "category": "safeties", "catalog_ref": "WS_CSGB_CAR_SAFETIES"}]
    ev = S.evaluate_qualifier({"matched_items": ITEMS_E}, {"matched_items": actual})
    assert ev.metrics["matched_items_precision"] == 0.5 and ev.metrics["matched_items_recall"] == 0.5 and ev.metrics["matched_items_f1"] == 0.5
    assert ev.details["missing_items"] == ["WG_OL35_* governor family"] and ev.details["extra_items"] == ["WS_CSGB_CAR_SAFETIES"]
    assert "missing_item" in ev.failures


def test_matching_is_one_to_one():
    e = [{"catalog_ref": "RG100 roller guide"}]
    a = [{"catalog_ref": "RG100 roller guide"}, {"catalog_ref": "RG100 roller guide"}]
    m = S.score_qualifier({"matched_items": e}, {"matched_items": a})
    assert m["matched_items_precision"] == 0.5 and m["matched_items_recall"] == 1.0


def test_empty_item_lists_are_a_perfect_match_and_one_sided_is_zero():
    assert S.score_qualifier({"matched_items": []}, {"matched_items": []})["matched_items_f1"] == 1.0
    assert S.score_qualifier({"matched_items": ITEMS_E}, {})["matched_items_recall"] == 0.0
    assert S.score_qualifier({"matched_items": []}, {"matched_items": ITEMS_E})["matched_items_precision"] == 0.0


def test_excluded_recall_only_when_expected_has_exclusions():
    assert "excluded_recall" not in S.score_qualifier({"excluded_items": []}, {"excluded_items": ITEMS_E})
    m = S.score_qualifier({"excluded_items": ITEMS_E}, {"excluded_items": ITEMS_E[:1]})
    assert m["excluded_recall"] == 0.5


def test_accepted_label_alone_scores_only_the_decision():
    assert set(S.score_qualifier({"decision": "qualify"}, {"qualify": "qualify", "matched_items": ITEMS_E})) == {"decision_match", "hard_reversal", "review_outcome"}


# ---------------------------------------------------------------------- money
@pytest.mark.parametrize("raw,cents", [(1.005, 101), ("$1,234.50", 123450), (0.015, 2), (None, None), ("", None), ("abc", None), (True, None), (10, 1000), (2654.4, 265440)])
def test_to_cents_is_half_up_on_the_decimal_text(raw, cents):
    assert S.to_cents(raw) == cents


def test_arithmetic_is_checked_in_integer_cents():
    ok = S.arith_check({"line_items": [{"product_code": "A", "qty": 3, "unit_price": 0.335}], "subtotal": 1.01, "hst": 0.13, "total": 1.14})
    # 3 x 0.335 = 1.005 -> 101 cents; hst = 13 % of 101 = 13.13 -> 13 cents; total 114
    assert ok["ok"] is True and ok["computed"] == {"subtotal": 101, "hst": 13, "total": 114}


def test_arithmetic_tolerance_two_cents_then_fails():
    base = {"line_items": [{"product_code": "A", "qty": 1, "unit_price": 100}], "subtotal": 100.0, "hst": 13.0, "total": 113.0}
    assert S.arith_check({**base, "total": 113.02})["ok"] is True
    assert S.arith_check({**base, "total": 113.03})["ok"] is False


def test_hst_includes_freight_and_discount_override_wins():
    q = {"line_items": [{"product_code": "A", "qty": 2, "unit_price": 100, "subtotal_override": 150.0}], "freight": 50.0, "subtotal": 150.0, "hst": 26.0, "total": 226.0}
    r = S.arith_check(q)
    assert r["ok"] is True and r["computed"] == {"subtotal": 15000, "hst": 2600, "total": 22600}


def test_arithmetic_not_scored_when_no_totals_stated_unless_required():
    q = {"line_items": [{"product_code": "A", "qty": 1, "unit_price": 10}]}
    assert S.arith_check(q)["ok"] is None
    assert "arith_consistent" not in S.score_quote({"lines": [{"product_code": "A", "qty": 1}]}, q)
    assert S.score_quote({"lines": [{"product_code": "A", "qty": 1}]}, q, require_totals=True)["arith_consistent"] is False


# ---------------------------------------------------------------------- quote
def test_missing_extra_and_wrong_quantity_lines():
    act = quote_actual([("SGV2_DOOR_OP_1S42_L", 3, 4955.28), ("EXTRA_PART", 1, 10.0)], title=False)
    ev = S.evaluate_quote(EXP, act)
    assert ev.metrics["exact_line_set"] is False and ev.metrics["line_set_precision"] == 0.5 and ev.metrics["line_set_recall"] == 0.5
    assert ev.metrics["qty_match_rate"] == 0.0
    assert ev.details["missing_lines"] == ["SGV2CLUTCHGMDL"] and ev.details["extra_lines"] == ["EXTRAPART"]
    assert ev.details["qty_mismatch"] == [{"code": "SGV2DOOROP1S42L", "expected": 2.0, "actual": 3.0}]
    assert {"missing_item", "extra_item", "wrong_quantity"} <= set(ev.failures)


def test_repeated_codes_are_merged_by_summing_quantities():
    act = {"line_items": [{"product_code": "RG100", "qty": 1, "unit_price": 765}, {"product_code": "RG-100", "qty": 1, "unit_price": 765}]}
    assert S.score_quote({"lines": [{"product_code": "RG100", "qty": 2, "unit_price": 765}]}, act)["exact_line_set"]


def test_left_right_hand_variants_stay_distinct():
    assert S.code_key("WG_OL35_RC_LH") == "WGOL35RCL" and S.code_key("WG_OL35_RC_RH") == "WGOL35RCR" and S.code_key("x-l") == "XL"
    m = S.score_quote({"lines": [{"product_code": "G_LH", "qty": 1}]}, {"line_items": [{"product_code": "G_RH", "qty": 1}]})
    assert m["exact_line_set"] is False


def test_price_mismatch_and_price_agnostic_mode():
    act = quote_actual([("SGV2_DOOR_OP_1S42_L", 2, 4000.0), ("SGV2_CLUTCH_G.M.D._L", 2, 1161.94)])
    exp = {**EXP, "total": 99999.0}
    ev = S.evaluate_quote(exp, act)
    assert ev.metrics["price_match_rate"] == 0.5 and "wrong_price" in ev.failures and "total_delta_pct" in ev.metrics
    ag = S.evaluate_quote(exp, act, price_agnostic=True)
    assert "price_match_rate" not in ag.metrics and "total_delta_pct" not in ag.metrics and ag.metrics["exact_line_set"] and "wrong_price" not in ag.failures


def test_total_delta_and_exact_total():
    act = quote_actual(LINES)
    exp = {**EXP, "total": act["Total"]}
    m = S.score_quote(exp, act)
    assert m["total_match_exact"] is True and m["total_delta_pct"] == 0.0
    m2 = S.score_quote({**EXP, "total": act["Total"] * 2}, act)
    assert m2["total_delta_pct"] == -50.0 and m2["total_abs_delta_pct"] == 50.0 and m2["total_match_exact"] is False


def test_freight_not_scored_when_expected_has_none():
    assert "freight_match" not in S.score_quote({"lines": EXP["lines"]}, quote_actual(LINES))
    assert S.score_quote({**EXP, "freight": 400.0}, quote_actual(LINES))["freight_match"] is False


def test_empty_expected_and_empty_actual():
    m = S.score_quote({"lines": []}, {})
    assert m["line_set_f1"] == 1.0 and m["exact_line_set"] is True
    assert S.score_quote(EXP, {})["line_set_recall"] == 0.0


def test_quote_variants_split_and_case_scoring():
    q1, q2 = quote_actual(LINES, title=False), quote_actual([("SGV2_DOOR_OP_1S42_L", 2, 4955.28)], title=False)
    actual = {**q1, "quote_2": q2}
    assert sorted(S.quote_variants(actual)) == [1, 2]
    exp = {"estimates": [EXP, {"lines": [{"product_code": "SGV2_DOOR_OP_1S42_LH", "qty": 2, "unit_price": 4955.28}]}]}
    ev = S.evaluate_quote_case(exp, actual)
    assert ev.metrics["exact_line_set"] and ev.metrics["q2_exact_line_set"] and ev.metrics["variants_present_match"]
    missing = S.evaluate_quote_case(exp, q1)
    assert missing.metrics["q2_exact_line_set"] is False and "missing_variant" in missing.failures and missing.metrics["variants_present_match"] is False


def test_quote_case_without_expected_estimates_is_not_scored():
    assert S.score_quote_case(None, {"line_items": []}) == {} and S.score_quote_case({"estimates": []}, {}) == {}


def test_quote_result_wrapper_is_unwrapped():
    assert sorted(S.quote_variants({"quote_result": quote_actual(LINES, title=False)})) == [1]


# ------------------------------------------------------------------- critical
def test_critical_pass():
    assert S.critical_pass("qualifier", {"decision_match": True}) is True
    assert S.critical_pass("qualifier", {"decision_match": False}) is False
    assert S.critical_pass("qualifier", {}) is None
    assert S.critical_pass("quote", {"exact_line_set": True, "arith_consistent": True}) is True
    assert S.critical_pass("quote", {"exact_line_set": True, "arith_consistent": False}) is False
    assert S.critical_pass("quote", {"exact_line_set": True}) is True  # nothing stated -> nothing to be inconsistent
    assert S.critical_pass("quote", {"exact_line_set": False, "arith_consistent": True}) is False
    assert S.critical_pass("quote", {}) is None


# ------------------------------------------------------------------ aggregates
def test_aggregate_means_booleans_and_numbers_and_ignores_text():
    agg = S.aggregate([{"a": True, "b": 2.0, "c": "x"}, {"a": False, "b": 4.0}, {"a": True}])
    assert agg == {"a": {"mean": 0.6667, "n": 3}, "b": {"mean": 3.0, "n": 2}}


def test_aggregate_by_tag_counts_rows_once_per_tag():
    rows = [(["qualify", "eml"], {"decision_match": True}), (["qualify", "pdf"], {"decision_match": False}), (["disqualify"], {"decision_match": True})]
    by = S.aggregate_by_tag(rows)
    assert by["qualify"]["decision_match"] == {"mean": 0.5, "n": 2} and by["eml"]["decision_match"]["mean"] == 1.0 and by["disqualify"]["decision_match"]["n"] == 1


def test_run_variation_noise_floor():
    sig = lambda d, *items: {"decision": d, "items": list(items)}  # noqa: E731
    v = S.run_variation({"stable": [sig("qualify", "door operator"), sig("qualify", "door operator")],
                         "noisy": [sig("qualify"), sig("disqualify"), sig("qualify")], "single": [sig("qualify")]})
    assert v["cases_with_repeats"] == 2 and v["runs_in_those_cases"] == 5
    assert v["decision_unstable_case_rate"] == 0.5
    assert v["decision_pairwise_agreement"] == round((1 + 1 / 3) / 2, 3) and v["decision_modal_share"] == round((1 + 2 / 3) / 2, 3)
    assert v["per_case"]["noisy"]["decisions"] == {"disqualify": 1, "qualify": 2} and "single" not in v["per_case"]


def test_run_variation_without_repeats_is_just_counts():
    assert S.run_variation({"a": [{"decision": "qualify"}]}) == {"cases_with_repeats": 0, "runs_in_those_cases": 0}


def test_run_variation_line_sets():
    v = S.run_variation({"a": [{"lines": {"X": 1.0}}, {"lines": {"X": 2.0}}], "b": [{"lines": {"X": 1.0}}, {"lines": {"X": 1.0}}]})
    assert v["line_set_unstable_case_rate"] == 0.5


@pytest.mark.parametrize("expected", [{"decision": "QUOTED"}, {"outcome": "QUOTED"}])
def test_an_agent_that_answers_with_outcome_is_scored_on_it(expected):
    ev = S.evaluate_qualifier(expected, {"outcome": "QUOTED", "quotes": []})
    assert ev.metrics["decision_match"] is True
    miss = S.evaluate_qualifier(expected, {"outcome": "NO_QUOTE"})
    assert miss.metrics["decision_match"] is False
    assert miss.details["decision"] == {"expected": "quoted", "actual": "no_quote"}


def test_decision_wins_over_outcome():
    assert S.decision_value({"decision": "approve", "outcome": "other"}) == "approve"
    assert S.decision_value(None) is None


def test_an_agent_that_answers_under_its_own_name_is_scored_on_the_field_it_routes_on():
    definition = {"output": {"routing": {"field": "status", "map": {"prepared": "READY"}}}}
    answer = S.with_routed_decision({"status": "prepared"}, definition)
    assert S.evaluate_qualifier({"decision": "Prepared"}, answer).metrics["decision_match"] is True
    assert S.evaluate_qualifier({"decision": "partial"}, answer).metrics["decision_match"] is False
    assert S.with_routed_decision({"outcome": "x", "status": "y"}, definition) == {"outcome": "x", "status": "y"}
    nested = {"output": {"routing": {"field": "result.state"}}}
    assert S.with_routed_decision({"result": {"state": "ok"}}, nested)["decision"] == "ok"
    for output, spec in ((None, definition), ({"status": None}, definition), ({"status": "prepared"}, {}), ({"status": "prepared"}, None)):
        assert S.with_routed_decision(output, spec) == output
