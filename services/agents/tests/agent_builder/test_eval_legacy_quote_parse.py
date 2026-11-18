"""Recovering the quote of a hard-coded-workflow ticket row (synthetic shapes only)."""
from app.agent_builder.evaluation import legacy_quote_parse as lp

QR = {"quote_1": {"line_items": [{"product_code": "A_OP", "quantity": 1, "unit_price": 5000.0}], "freight": 375.0, "total": 6000.0},
      "quote_2": {"line_items": [{"product_code": "A_CL", "quantity": 2}]}}


def test_python_repr_is_parsed_without_eval_and_nested_quote_result_found():
    repr_text = repr({"session_id": "168", "reply": "### Sales Estimate", "estimate_number": "EST-9", "total_tokens": 321, "quote_result": QR, "flag": None, "ok": True})
    assert repr_text.startswith("{'session_id'")  # single quotes: not JSON
    qr, source, _ = lp.extract_quote({"quoteAgentResponse": repr_text})
    assert source == "quote_result" and qr["quote_1"]["line_items"][0]["product_code"] == "A_OP"
    assert lp.loads_lenient("__import__('os').system('x')") is None  # code is never evaluated


def test_quote_result_held_as_a_string_or_in_agent_response():
    qr, source, _ = lp.extract_quote({"quoteAgentResponse": {"quote_result": repr(QR)}})
    assert source == "quote_result" and "quote_2" in qr
    qr, source, note = lp.extract_quote({"quoteAgentResponse": "", "agentResponse": '{"x": {"quote_result": ' + __import__("json").dumps(QR) + "}}"})
    assert source == "quote_result" and "agentresponse" in note


def test_form_data_with_label_keys_maps_alt_and_opt_to_quote_2_and_3():
    fd = {"Line Item": [{"product_code": "A", "quantity": 1}], "Total": "100", "Freight": 10, "ALT Line Item": '[{"product_code": "B", "quantity": 2}]', "OPT Line Item": [], "ALT Total": 5, "Company": "x"}
    qr, source, _ = lp.extract_quote({"quoteAgentResponse": "{'reply': 'no table'}", "formData": __import__("json").dumps(fd)})
    assert source == "form_data" and set(qr) == {"quote_1", "quote_2"} and qr["quote_2"]["total"] == 5 and qr["quote_1"]["freight"] == 10


MD = """### 📋 Sales Estimate: EST-900001

**Project:** 11 Example St

| Item | Description | Qty | Unit Price | Total |
|---|---|---|---|---|
| A_OP | operator | 1 | $5,000.00 | $5,000.00 |
| A_CL | clutch | 2 | $1,000.00 | $2,000.00 |

**Subtotal:** $7,000.00
**Freight:** $375.00
**HST (13%):** $958.75
**Total:** $8,333.75

### Quote 2 (alternative)
| Item | Qty | Unit Price |
|---|---|---|
| GOV | 1 | $2,000.00 |

Total: $2,260.00

### Items on hold
| Item | Reason |
|---|---|
| ZZ-9 | not in price book |
"""


def test_markdown_reply_is_the_last_resort_and_says_so():
    qr, source, note = lp.extract_quote({"quoteAgentResponse": repr({"session_id": "1", "reply": MD})})
    assert source == "markdown_reply" and "best effort" in note
    q1 = qr["quote_1"]
    assert [l["product_code"] for l in q1["line_items"]] == ["A_OP", "A_CL"] and q1["line_items"][1]["quantity"] == 2.0 and q1["line_items"][1]["unit_price"] == 1000.0
    assert q1["subtotal"] == 7000.0 and q1["freight"] == 375.0 and q1["hst"] == 958.75 and q1["total"] == 8333.75
    assert qr["quote_2"]["line_items"][0]["product_code"] == "GOV" and qr["quote_2"]["total"] == 2260.0
    assert qr["hold_items"] == [{"item": "ZZ-9"}]


def test_nothing_usable_gives_none():
    qr, source, _ = lp.extract_quote({"quoteAgentResponse": "{'reply': 'Sorry, no quote'}"})
    assert qr is None and source == "none"


def test_parsed_markdown_scores_through_the_adapter_shape():
    from app.agent_builder.evaluation import quote_adapter as qa

    qr, _, _ = lp.extract_quote({"quoteAgentResponse": repr({"reply": MD})})
    book = qa.PriceBook.load.__func__ if False else qa.PriceBook()
    c = qa.canon_output(qr, book)
    assert sorted(c["variants"]) == [1, 2] and c["variants"][1]["total"] == 833375 and c["holds"] == ["ZZ-9"]


HELD = {"Line Item": [], "Line Traceability": [], "Held Items": [{"item": "ZZ-9", "reason": "not in price book"}, {"item": "YY-1", "reason": "no price"}], "Release Reasons": ["a", "b"],
        "Release Status": "HOLD", "Subtotal": 0.0, "Freight": 0.0, "Hst": 0.0, "Total": 0.0, "quote_2": {}, "quote_3": {}, "compare": {}}


def test_a_quote_result_with_no_lines_is_a_valid_held_result():
    qr, source, note = lp.extract_quote({"quoteAgentResponse": repr({"session_id": "1", "reply": MD, "quote_result": HELD})})
    assert source == "quote_result" and "no priced lines" in note and qr["Held Items"][0]["item"] == "ZZ-9"  # MD is not consulted


def test_held_result_scores_and_compares_without_crashing(tmp_path):
    import json

    from app.agent_builder.evaluation import quote_adapter as qa
    from app.agent_builder.evaluation import run_compare as rc

    book = qa.PriceBook()
    c = qa.canon_output(HELD, book)
    assert all(not v["lines"] for v in c["variants"].values()) and c["holds"] == ["ZZ-9", "YY-1"]
    side = rc._side({"case_id": "c", "expected_accepted": {"estimates": [{"estimate_number": "E1", "lines": [{"product_code": "A", "qty": 1, "unit_price": 1}], "total": 10}]}},
                    [{"output": HELD, "status": "succeeded", "tokens_in": 5}], book, qa.FreightTable())
    assert side["no_lines"] is True and side["line_set_exact"] is None or side["line_set_exact"] is False
    rep = {"summary": {"cases": 1, "compared": 1, "waiting_hard_coded": [], "waiting_generic": [], "line_set_exact": {"hard_coded": 0, "generic": 0}, "critical_pass": {"hard_coded": 0, "generic": 0},
                       "variants_match": {"hard_coded": 0, "generic": 0}, "match_issued": {"both": 0, "hard-coded": 0, "generic": 0, "neither": 1}, "differing_cases": [], "tokens": {"hard_coded": 5, "generic": 5}},
           "cases": [{"case_id": "c", "hard_hard": None, "hard_coded": side, "generic": side, "matches_issued": "neither", "flags": []}]}
    md = rc.render_markdown(rep)
    assert "no lines (held)" in md and "no quote lines (held)" in md
    json.dumps(rep)
