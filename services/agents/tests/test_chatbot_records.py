"""Chatbot records path: 'how many invoices are due in 12 days?' is answered from data."""
from datetime import date

from app.chatbot.answer import fallback_text
from app.chatbot.question_plan import plan_from_model_json, plan_from_rules
from app.global_search.records import (
    RecordFilter,
    apply_filters,
    build_record,
    parse_date,
    summarize,
)

TODAY = date(2026, 10, 5)
TENANT = "3EE0E334-CCB9-4DFF-968A-9BAAE71A5231"


def _inv(number, vendor, due, amount="100"):
    return build_record(
        "Accounts Payable", number,
        {"Invoice No": number, "Supplier": vendor, "Due Date": due, "Invoice Amount": amount, "Status": "Open"},
    )


RECS = [
    _inv("INV-2026-6001", "APEX INDUSTRIES", "Oct 17, 2026", "$5,203.65"),
    _inv("INV-2026-6002", "ACME", "2026-10-10"),
    _inv("INV-2026-6003", "ACME", "2026-09-30"),
    _inv("INV-2026-6004", "ACME", ""),
]


def test_rules_in_days_is_records_count_not_keyword():
    plan = plan_from_rules("how many invoices are due in 12 days?")
    assert plan.mode == "records" and plan.aggregate == "count"
    assert plan.filters == (RecordFilter("due_date", "in_days", "12"),)


def test_rules_ignore_plain_lookup():
    assert plan_from_rules("find documents from APEX") is None
    assert plan_from_rules("INV-2026-6001") is None


def test_rules_overdue_and_within():
    assert plan_from_rules("any overdue invoices?").filters[0].op == "overdue"
    assert plan_from_rules("invoices due within 30 days").filters[0] == RecordFilter("due_date", "within_days", "30")


def test_in_days_matches_exact_day_and_reports_window():
    flt = [RecordFilter("due_date", "in_days", "12")]
    matched = apply_filters(RECS, flt, TODAY)
    assert [r.number for r in matched] == ["INV-2026-6001"]
    computed = summarize(matched, RECS, flt, TODAY)
    assert computed["count"] == 1
    assert computed["due_within_days"]["count"] == 2
    assert computed["total_amount"] == 5203.65


def test_overdue_and_status_and_vendor_filters():
    assert [r.number for r in apply_filters(RECS, [RecordFilter("due_date", "overdue")], TODAY)] == ["INV-2026-6003"]
    assert len(apply_filters(RECS, [RecordFilter("vendor", "contains", "acme")], TODAY)) == 3
    assert len(apply_filters(RECS, [RecordFilter("amount", "gt", "1000")], TODAY)) == 1


def test_parse_date_variants():
    assert parse_date("Oct 17, 2026") == date(2026, 10, 17)
    assert parse_date("2026-10-17T00:00:00") == date(2026, 10, 17)
    assert parse_date("not a date") is None


def test_model_json_validation():
    plan = plan_from_model_json(
        {"mode": "records", "aggregate": "count",
         "filters": [{"field": "due_date", "op": "within_days", "value": 7}, {"field": "bogus", "op": "x"}]}
    )
    assert plan.mode == "records" and len(plan.filters) == 1
    # records with no usable filter degrades to lookup
    assert plan_from_model_json({"mode": "records", "filters": []}).mode == "lookup"
    assert plan_from_model_json({"mode": "nope"}) is None


def test_fallback_text_zero_is_an_answer():
    data = {"computed": {"count": 0, "due_exactly_in_days": {"days": 12, "count": 0},
                         "due_within_days": {"days": 12, "count": 0}},
            "scanned": 4, "forms": ["Accounts Payable"], "capped": False}
    text = fallback_text(data, "count", {"in_days"})
    assert text.startswith("0 items are due exactly in 12 days")
    assert "No matches found" not in text


def test_chatbot_endpoint_answers_due_question_from_records(client):
    dispatcher = client.app.state.dispatcher
    seen = {}

    async def fake_records(**kwargs):
        seen.update(kwargs)
        return {
            "records": [{"form": "Accounts Payable", "number": "INV-2026-6001", "vendor": "APEX INDUSTRIES",
                         "status": "", "amount": 5203.65, "due_date": "2026-10-17"}],
            "scanned": 1, "with_due_date": 1, "forms": ["Accounts Payable"], "capped": False,
            "computed": {"count": 1, "total_amount": 5203.65,
                         "due_exactly_in_days": {"days": 12, "count": 1},
                         "due_within_days": {"days": 12, "count": 1}},
        }

    async def boom(**kwargs):
        raise AssertionError("keyword search must not run for a records question")

    dispatcher._implementations["query_records"] = fake_records
    for name in ("search_repo_metadata", "search_repo_rag", "search_tickets", "search_comments"):
        dispatcher._implementations[name] = boom

    response = client.post(
        "/chat",
        json={"session_id": "s-cb-records", "intent": "chatbot",
              "message": "how many invoices are due in 12 days?", "payload": {"tenantId": TENANT}},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert seen["filters"] == [{"field": "due_date", "op": "in_days", "value": "12"}]
    assert "1 item is due exactly in 12 days" in body["reply"]
    blocks = body["chatbot_result"]["text"]["blocks"]
    bullets = [b for b in blocks if b["type"] == "bullets"]
    assert bullets[0]["items"][0]["label"] == "INV-2026-6001"  # web expects {label, value}
    assert "APEX INDUSTRIES" in bullets[0]["items"][0]["value"]
    assert any(b["type"] == "suggestions" and b["items"] for b in blocks)
    # history keeps the real question, not a stripped keyword
    assert body["chatbot_result"]["conversation"][0]["content"] == "how many invoices are due in 12 days?"
