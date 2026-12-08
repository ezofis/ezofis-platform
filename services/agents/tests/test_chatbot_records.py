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
    assert text.startswith("0 invoices are due exactly 12 days from now")
    assert "No matches found" not in text


def test_chatbot_endpoint_answers_due_question_from_records(client):
    dispatcher = client.app.state.dispatcher
    seen = {}

    async def fake_records(**kwargs):
        seen.update(kwargs)
        return {
            "records": [{"form": "Accounts Payable", "number": "INV-2026-6001", "vendor": "APEX INDUSTRIES",
                         "status": "", "amount": 5203.65, "due_date": "2026-10-17",
                         "link": {"workflowId": "7", "instanceId": "i9", "requestNo": "REQ-1"}}],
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
    assert "1 invoice is due exactly 12 days from now" in body["reply"]
    blocks = body["chatbot_result"]["text"]["blocks"]
    cards = [b for b in blocks if b["type"] == "result_list"]
    assert cards[0]["items"][0]["title"] == "INV-2026-6001"
    assert "APEX INDUSTRIES" in cards[0]["items"][0]["subtitle"]
    assert cards[0]["items"][0]["type"] == "ticket"  # clicking opens the workflow request
    assert any(b["type"] == "suggestions" and b["items"] for b in blocks)
    # history keeps the real question, not a stripped keyword
    assert body["chatbot_result"]["conversation"][0]["content"] == "how many invoices are due in 12 days?"


def test_no_window_means_any_due_date_not_within_zero_days():
    plan = plan_from_rules("how many invoices are due")
    assert plan.filters == (RecordFilter("due_date", "any", ""),)
    matched = apply_filters(RECS, plan.filters, TODAY)
    assert len(matched) == 3  # the record without a due date is excluded
    computed = summarize(matched, RECS, list(plan.filters), TODAY)
    assert computed["overdue"] == 1 and computed["not_yet_due"] == 2
    text = fallback_text({"computed": computed, "scanned": 4, "with_due_date": 3, "forms": ["AP"]}, "count", {"any"})
    assert "3 items have a due date. 1 is overdue and 2 not due yet" in text
    assert "within the next 0" not in text


def test_record_cards_open_the_request_and_suggestions_skip_the_question():
    from app.chatbot.answer import record_card, record_suggestions

    rec = {"number": "INV-1", "vendor": "APEX", "amount": 5.0, "due_date": "2026-11-18", "form": "AP",
           "link": {"formId": "f1", "formEntryId": "e1", "workflowId": "7", "instanceId": "i9", "requestNo": "REQ-1"}}
    card = record_card(rec)
    assert card["type"] == "ticket" and card["id"] == {"workflowId": "7", "instanceId": "i9", "requestNo": "REQ-1"}
    form_only = record_card({**rec, "link": {"formId": "f1", "formEntryId": "e1"}})
    assert form_only["type"] == "form"
    q = "What is the total amount due in the next 30 days?"
    assert q not in record_suggestions({"records": [rec]}, {"within_days"}, q)


def test_record_details_carry_labelled_fields_for_the_answer():
    rec = _inv("INV-9", "APEX", "2026-11-01")
    rec.fields["Invoice Date"] = "2026-10-01"
    assert rec.brief()["details"]["Invoice Date"] == "2026-10-01"


def test_followup_pronoun_uses_session_focus_and_drops_invented_values():
    from app.chatbot.focus import focus_from_records, resolve_followup
    from app.chatbot.question_plan import QuestionPlan

    focus = focus_from_records([{"number": "INV-2026-6001", "vendor": "APEX INDUSTRIAL COMPONENTS LTD"}])
    assert focus["text"] == "APEX INDUSTRIAL COMPONENTS LTD"
    # model invented a filter value from nowhere -> replaced by the focus
    bad = QuestionPlan("records", "list", (RecordFilter("text", "contains", "zzz"),), source="model")
    plan = resolve_followup(bad, "when did they sent?", [], focus)
    assert plan.filters == (RecordFilter("text", "contains", "APEX INDUSTRIAL COMPONENTS LTD"),)
    # no plan at all (model off) + pronoun -> focus
    assert resolve_followup(None, "when did they send it?", [], focus).source == "focus"
    # an explicit target in the message wins; chat is left alone; no focus -> unchanged
    own = QuestionPlan("records", "list", (RecordFilter("text", "contains", "Acme"),), source="model")
    assert resolve_followup(own, "when did they ship Acme?", [], focus) is own
    assert resolve_followup(None, "when did they send it?", [], None) is None
    assert focus_from_records([{"vendor": "A"}, {"vendor": "B"}]) is None


def test_text_match_zero_result_does_not_talk_about_date_ranges():
    data = {"computed": {"count": 0}, "scanned": 23, "forms": ["Accounts Payable Form"]}
    text = fallback_text(data, "list", {"contains"}, ["Apex"])
    assert "couldn't find anything matching \"Apex\"" in text and "date range" not in text


async def test_focus_store_roundtrip_and_no_redis():
    import fakeredis.aioredis

    from app.chatbot.focus import FocusStore

    store = FocusStore(fakeredis.aioredis.FakeRedis(decode_responses=True))
    await store.set("s1", {"text": "APEX", "label": "INV-1"})
    assert (await store.get("s1"))["text"] == "APEX"
    assert await FocusStore(None).get("s1") is None


def test_unknown_status_word_never_answers_zero_without_the_real_statuses():
    recs = [_inv("INV-1", "A", "2026-11-18"), _inv("INV-2", "B", "2026-11-20")]
    recs[0].status, recs[1].status = "Partially Matched", "Matched"
    flt = [RecordFilter("status", "contains", "pending")]
    matched = apply_filters(recs, flt, TODAY)
    computed = summarize(matched, recs, flt, TODAY)
    assert computed["count"] == 0
    assert computed["status_breakdown"] == {"Partially Matched": 1, "Matched": 1}
    text = fallback_text({"computed": computed, "scanned": 2, "forms": ["AP"]}, "count", {"contains"}, [], ["pending"])
    assert 'status "pending"' in text and "Partially Matched (1)" in text and "Matched (1)" in text


def test_rules_pending_means_any_due_date():
    plan = plan_from_rules("how many invoices are pending in total?")
    assert plan.filters == (RecordFilter("due_date", "any", ""),) and plan.aggregate == "count"


class _RepoDb:
    """Two folders: one workflow-style (statuses like Partially Matched), one of contracts."""

    async def fetch(self, sql, *args):
        if "information_schema.tables" in sql:
            if "ezfb_" in sql:
                return []
            if "items_" in sql or "$1" in sql:
                return [{"table_schema": "repository", "table_name": "items_aaaa1111"},
                        {"table_schema": "repository", "table_name": "items_bbbb2222"}]
            return []
        if "information_schema.columns" in sql:
            table = args[1]
            cols = ["item_id", "name", "is_deleted"] + (
                ["contractstatus", "contracttype", "responsiblelawyer"] if table == "items_bbbb2222" else ["status"]
            )
            return [{"column_name": c, "data_type": "text", "udt_name": "text"} for c in cols]
        if sql.startswith("SELECT * FROM"):
            if "items_bbbb2222" in sql:
                return [{"item_id": "i2", "name": "Active.pdf", "is_deleted": False, "contractstatus": "Active",
                         "contracttype": "PARTNER AGREEMENT-TIER1 PARTNER", "responsiblelawyer": "T.SHANMUGAM"}]
            return [{"item_id": "i1", "name": "INV.pdf", "is_deleted": False, "status": "Partially Matched"}]
        return []

    async def fetchrow(self, sql, *args):
        return None


async def test_documents_in_other_folders_answer_status_questions():
    from app.global_search.records import query_records

    flt = [RecordFilter("text", "contains", "partner agreement"), RecordFilter("status", "contains", "active")]
    res = await query_records(_RepoDb(), filters=flt, today=TODAY)
    assert [r.number for r in res.records] == ["Active.pdf"]
    assert res.records[0].status == "Active"
    assert res.records[0].link["itemId"] == "i2"
    # unrelated folders' statuses never leak into the breakdown for this question
    assert "Partially Matched" not in res.computed["status_breakdown"]


async def test_unmatched_status_lists_only_statuses_of_matching_records():
    from app.global_search.records import query_records

    flt = [RecordFilter("text", "contains", "partner agreement"), RecordFilter("status", "contains", "expired")]
    res = await query_records(_RepoDb(), filters=flt, today=TODAY)
    assert res.computed["count"] == 0
    assert res.computed["status_breakdown"] == {"Active": 1}


def test_document_records_open_in_folders_and_due_questions_skip_documents():
    from app.chatbot.answer import record_card

    card = record_card({"number": "Active.pdf", "form": "Legal Contracts",
                        "details": {"Contract Status": "Active"},
                        "link": {"itemId": "i2", "repositoryId": "r1", "repositoryName": "Legal Contracts"}})
    assert card["type"] == "document" and card["id"]["itemId"] == "i2"


async def test_history_tables_are_not_records_and_late_fields_are_kept():
    from app.global_search.doc_text import is_primary_items_table
    from app.global_search.records import build_record

    assert is_primary_items_table("items_0ec3c79f")
    assert not is_primary_items_table("items_0ec3c79f_history")
    fields = {f"Col{i}": f"v{i}" for i in range(15)}
    fields["Responsible Lawyer"] = "T.SHANMUGAM"
    assert build_record("Legal", "i1", fields).brief()["details"]["Responsible Lawyer"] == "T.SHANMUGAM"


def test_contract_answers_do_not_get_invoice_chips():
    from app.chatbot.answer import answer_blocks

    data = {"records": [{"number": "Active.pdf", "form": "Legal Contracts", "link": {"itemId": "i2"}}]}
    blocks = answer_blocks("Yes.", data, {"contains"}, "any active partner agreement?")
    assert not any(b["type"] == "suggestions" for b in blocks)
    with_ups = answer_blocks("Yes.", data, {"contains"}, "q", ["Who signed it?"])
    assert any(b["type"] == "suggestions" and b["items"] == ["Who signed it?"] for b in with_ups)


def test_high_volume_results_show_five_rows_and_a_view_all_link():
    from app.chatbot.answer import answer_blocks, browse_action

    recs = [{"number": f"F{i}.pdf", "form": "Legal Contracts", "status": "Active", "status_label": "Contract Status",
             "details": {"Contract Type": "Partner"},
             "link": {"itemId": f"i{i}", "repositoryId": "r1", "repositoryName": "Legal Contracts"}}
            for i in range(25)]
    data = {"records": recs, "computed": {"count": 140}}
    blocks = answer_blocks("There are 140.", data, {"contains"}, "how many contracts?")
    rl = next(b for b in blocks if b["type"] == "result_list")
    assert len(rl["items"]) == 5 and rl["total"] == 140 and rl["viewAll"] is True
    assert rl["items"][0]["subtitle"] == "Legal Contracts · Active"
    act = browse_action(recs, [RecordFilter("text", "contains", "partner"), RecordFilter("status", "contains", "active")])
    assert act["browse_request"]["repositoryId"] == "r1"
    assert act["browse_request"]["filterBy"] == {"contract_status": "Active"}
    assert act["browse_request"]["contentSearchValue"] == "partner"


def test_metadata_hides_json_blobs_and_system_timestamps():
    from app.global_search.doc_text import document_metadata

    meta = document_metadata({"summary_json": '{"a": 1}', "SummaryJson": '{"confidence": 94}',
                              "created_at_utc": "2026-11-06", "modified_at": "x",
                              "effective_date": "2022-09-02"})
    assert meta == {"Effective Date": "2022-09-02"}


async def test_form_entries_resolve_to_their_workflow_request():
    from app.global_search.records import resolve_request_links

    rec = build_record("Accounts Payable Form", "E1", {"Invoice No": "INV-1"},
                       {"formId": "f1", "formEntryId": "e1", "formName": "AP"})

    class Db:
        async def fetch(self, sql, *args):
            if "information_schema.tables" in sql:
                return [{"table_schema": "workflow", "table_name": "Inbox_abcd1234"}]
            if "information_schema.columns" in sql:
                return [{"column_name": c, "data_type": "text", "udt_name": "text"}
                        for c in ("workflowId", "workflowInstanceId", "referenceNumber", "formId", "formEntryId")]
            assert args == (["e1"],)
            return [{"entry": "E1", "inst": "i-9", "wf": "7", "ref": "REQ-5"}]

    await resolve_request_links(Db(), [rec])
    assert rec.link["instanceId"] == "i-9" and rec.link["workflowId"] == "7" and rec.link["requestNo"] == "REQ-5"
    from app.chatbot.answer import record_card
    card = record_card({**rec.brief(), "number": "INV-1"})
    assert card["type"] == "ticket" and card["id"]["workflowId"] == "7"


async def test_document_link_takes_repository_id_from_the_row_when_present():
    from app.global_search.records import fetch_repository_records

    class Db(_RepoDb):
        async def fetch(self, sql, *args):
            if "information_schema.columns" in sql and args[1] == "items_bbbb2222":
                rows = await super().fetch(sql, *args)
                return rows + [{"column_name": "repository_id", "data_type": "text", "udt_name": "text"}]
            if sql.startswith("SELECT * FROM") and "items_bbbb2222" in sql:
                return [{"item_id": "i2", "name": "Active.pdf", "is_deleted": False, "repository_id": "REPO-FULL-ID",
                         "contractstatus": "Active"}]
            return await super().fetch(sql, *args)

    recs, _f, _c = await fetch_repository_records(Db())
    doc = next(r for r in recs if r.number == "Active.pdf")
    assert doc.link["repositoryId"] == "REPO-FULL-ID"


async def test_form_entry_resolves_through_process_form_table():
    from app.global_search.records import resolve_request_links

    rec = build_record("Accounts Payable Form", "E1", {"Invoice No": "INV-1"},
                       {"formId": "f1", "formEntryId": "e1", "formName": "AP"})

    class Db:
        async def fetch(self, sql, *args):
            if "information_schema.tables" in sql:
                if "process_form_" in sql:
                    return [{"table_schema": "workflow", "table_name": "process_form_abcd1234"}]
                if "inbox_" in sql:
                    return []
                return []  # no instance/workflow tables in this fake
            if "information_schema.columns" in sql:
                return [{"column_name": c, "data_type": "text", "udt_name": "text"}
                        for c in ("w_form_id", "form_entry_id", "workflow_instance_id", "is_deleted")]
            assert "process_form_abcd1234" in sql and args == (["e1"],)
            return [{"entry": "E1", "inst": "inst-9"}]

        async def fetchrow(self, sql, *args):
            return {"workflow_id": "wf-7"}

    await resolve_request_links(Db(), [rec])
    assert rec.link["instanceId"] == "inst-9"


def test_how_many_invoices_without_the_model_counts_invoices_not_a_keyword():
    plan = plan_from_rules("how many invoices are there?")
    assert plan.mode == "records" and plan.aggregate == "count"
    assert plan.filters == (RecordFilter("due_date", "any", ""),)


async def test_planner_retries_on_the_default_model_when_the_keyword_preset_fails(monkeypatch):
    from app.chatbot import search_plan as sp

    monkeypatch.setattr(sp, "resolve_preset_overrides", lambda _id: {"model": "azure/gpt-5.4-mini"})
    calls = []

    class Llm:
        async def chat_completion(self, messages, **kw):
            calls.append(kw.get("model"))
            if kw.get("model"):
                raise RuntimeError("DeploymentNotFound")
            return {"content": "{}", "usage": None}

    out = await sp.chat_with_keyword_preset(Llm(), [{"role": "user", "content": "x"}], event="t")
    assert out["content"] == "{}" and calls == ["azure/gpt-5.4-mini", None]


async def test_planner_retries_on_the_default_model_when_the_preset_reply_is_not_json(monkeypatch):
    # Nonprod 7 Dec: the preset was missing, the gateway answered from a backup model in prose,
    # and "list the 4 Verifier invoices" became a keyword search that found RFQ tickets.
    from app.chatbot import search_plan as sp

    monkeypatch.setattr(sp, "resolve_preset_overrides", lambda _id: {"model": "azure/gpt-5.4-mini"})
    calls = []

    class Llm:
        async def chat_completion(self, messages, **kw):
            calls.append(kw.get("model"))
            if kw.get("model"):
                return {"content": "Sure, here are the invoices you asked about.", "usage": None}
            return {"content": '{"mode": "records"}', "usage": None}

    out = await sp.chat_with_keyword_preset(Llm(), [{"role": "user", "content": "x"}], event="t")
    assert out["content"] == '{"mode": "records"}' and calls == ["azure/gpt-5.4-mini", None]


async def test_planner_keeps_a_json_preset_reply_without_a_second_call(monkeypatch):
    from app.chatbot import search_plan as sp

    monkeypatch.setattr(sp, "resolve_preset_overrides", lambda _id: {"model": "azure/gpt-5.4-mini"})
    calls = []

    class Llm:
        async def chat_completion(self, messages, **kw):
            calls.append(kw.get("model"))
            return {"content": '```json\n{"mode": "chat"}\n```', "usage": None}

    out = await sp.chat_with_keyword_preset(Llm(), [], event="t")
    assert "chat" in out["content"] and calls == ["azure/gpt-5.4-mini"]


def test_keyword_preset_defaults_to_gpt_5_4_mini(monkeypatch):
    import importlib

    from app.chatbot import search_plan as sp

    monkeypatch.delenv("CHATBOT_KEYWORD_PRESET", raising=False)
    try:
        assert importlib.reload(sp).KEYWORD_PRESET_ID == "gpt-5.4-mini"
    finally:
        importlib.reload(sp)


async def test_planner_raises_only_when_the_default_model_fails_too(monkeypatch):
    import pytest

    from app.chatbot import search_plan as sp

    monkeypatch.setattr(sp, "resolve_preset_overrides", lambda _id: {})

    class Llm:
        async def chat_completion(self, messages, **kw):
            raise RuntimeError("down")

    with pytest.raises(RuntimeError):
        await sp.chat_with_keyword_preset(Llm(), [], event="t")


class _WfDb:
    """Two workflows: RFQ Process (3 requests, 2 loaded) and Expense Reimbursement (1)."""

    TABLES = {"workflow_instances_aaaa1111": ("RFQ Process (generic)", 3), "workflow_instances_bbbb2222": ("Expense Reimbursement", 1)}

    async def fetch(self, sql, *args):
        if "information_schema.tables" in sql:
            if "workflow_instances_" in sql or "workflowinstances_" in sql:
                return [{"table_schema": "workflow", "table_name": t} for t in self.TABLES]
            return []
        if "information_schema.columns" in sql:
            cols = ["id", "reference_number", "status", "created_at", "is_deleted", "name"]
            return [{"column_name": c, "data_type": "text", "udt_name": "text"} for c in cols]
        if sql.startswith("SELECT * FROM"):
            t = next(t for t in self.TABLES if t in sql)
            n = self.TABLES[t][1]
            return [{"id": f"{t}-{i}", "reference_number": f"REQ-{i}", "status": "Qualify" if i % 2 else "Done",
                     "created_at": f"2026-11-1{i}", "is_deleted": False, "name": f"Job {i}"} for i in range(min(n, 2))]
        return []

    async def fetchrow(self, sql, *args):
        if "COUNT(*)" in sql:
            t = next(t for t in self.TABLES if t in sql)
            return {"n": self.TABLES[t][1]}
        if "FROM" in sql and "LIKE $1" in sql and "wworkflow" in sql.lower():
            return None
        return {"workflow_id": "wf-" + str(args[0]) if args else "wf"}


async def test_any_workflow_is_countable_by_name(monkeypatch):
    from app.global_search import records as rec

    async def fake_name(db, *, table_candidates, entity_id, prefer_schemas, cache):
        return {"wf-aaaa1111": "RFQ Process (generic)", "wf-bbbb2222": "Expense Reimbursement"}.get(entity_id, "")

    async def fake_wf_id(db, suffix):
        return f"wf-{suffix}"

    monkeypatch.setattr(rec, "_lookup_name", fake_name)
    monkeypatch.setattr(rec, "_lookup_workflow_id_by_suffix", fake_wf_id)
    res = await rec.query_records(_WfDb(), filters=[RecordFilter("workflow", "contains", "RFQ")], today=TODAY)
    assert res.computed["count"] == 3            # exact total, even though only 2 rows were loaded
    assert res.forms == ["RFQ Process (generic)"]  # the other workflow was not read
    assert res.records[0].workflow == "RFQ Process (generic)"
    assert res.records[0].link["workflowId"] == "wf-aaaa1111"
    assert res.computed["status_breakdown"]


def test_plain_nouns_map_to_a_workflow_by_catalog_rules_and_text_is_generic():
    from app.chatbot.answer import fallback_text, not_found_blocks
    from app.chatbot.question_plan import plan_from_rules

    catalog = {"workflows": ["Accounts Payable", "RFQ Process (generic)", "RFQ Process"], "folders": ["Legal Contracts"]}
    plan = plan_from_rules("how many enquiries are in the RFQ Process workflow?", catalog)
    assert plan.filters == (RecordFilter("workflow", "contains", "RFQ Process (generic)".replace(" (generic)", "")),) or \
        plan.filters[0].field == "workflow"
    assert plan.aggregate == "count"
    assert plan_from_rules("how many enquiries are there?", catalog) is None  # noun alone: the model maps it
    data = {"computed": {"count": 14, "by_workflow": {"RFQ Process": 14}, "status_breakdown": {"Qualify": 9, "Done": 5}},
            "forms": ["RFQ Process"], "scanned": 14}
    text = fallback_text(data, "count", {"contains"}, [], [], ["RFQ Process"])
    assert text.startswith("There are 14 requests in RFQ Process.") and "9 Qualify" in text
    assert "invoice" not in text.lower()
    nf, _b = not_found_blocks("enquiries", "how many enquiries are there?")
    assert "invoice" not in nf.lower() and "vendor" not in nf.lower()


async def test_planner_receives_the_workflow_catalog_and_skill_explains_the_mapping(monkeypatch):
    import json as _j

    from app.chatbot import question_plan as qp

    monkeypatch.setattr(qp, "search_llm_enabled", lambda: True)
    seen = {}

    class Llm:
        async def chat_completion(self, messages, **kw):
            seen["system"] = messages[0]["content"]
            seen["payload"] = _j.loads(messages[-1]["content"])
            return {"content": '{"mode":"records","aggregate":"count","filters":[{"field":"workflow","op":"contains","value":"RFQ Process"}]}', "usage": None}

    catalog = {"workflows": ["RFQ Process", "Expense Reimbursement"], "folders": ["Legal Contracts"]}
    plan = await qp.plan_question(Llm(), message="how many enquiries are there?", catalog=catalog)
    assert seen["payload"]["catalog"] == catalog
    assert "enquiries" in seen["system"] and "catalog" in seen["system"]
    assert plan.mode == "records" and plan.filters == (RecordFilter("workflow", "contains", "RFQ Process"),)


def test_pick_highlights_finds_title_party_amount_due_in_any_form():
    from app.global_search.records import pick_highlights

    h = pick_highlights({"Project Name": "285-295 Coventry Rd, Ottawa", "Customer": "ATTA Elevators",
                         "Estimated Value": "$12,000", "Required By": "2026-12-01", "Internal Id": "9f1c2a7e-1111-2222-3333-444455556666"})
    assert h == {"title": "285-295 Coventry Rd, Ottawa", "party": "ATTA Elevators", "amount": "$12,000", "due": "2026-12-01"}
    assert pick_highlights({"x": "", "id": "9f1c2a7e-1111-2222-3333-444455556666"}) == {}


def test_request_rows_show_what_it_is_where_it_is_and_who_not_raw_codes():
    from app.chatbot.answer import result_row
    from app.global_search.records import INSTANCE_STATUS, FormRecord, _apply_highlights

    assert INSTANCE_STATUS["1"] == "In progress" and INSTANCE_STATUS["3"] == "Completed"
    rec = FormRecord(form="RFQ Process", record_id="i1", fields={"Stage": "Qualify", "Status": "In progress", "Created": "2026-11-15"},
                     number="REQ-138", status="Qualify", workflow="RFQ Process",
                     link={"workflowId": "w1", "instanceId": "i1", "requestNo": "REQ-138"})
    _apply_highlights(rec, {"title": "285-295 Coventry Rd elevator modernization", "party": "ATTA Elevators"})
    row = result_row(rec.brief())
    assert row["title"] == "REQ-138"
    assert row["subtitle"] == "285-295 Coventry Rd elevator modernization · Qualify · ATTA Elevators"
    assert row["type"] == "ticket"
    assert rec.brief()["details"]["Stage"] == "Qualify"
    # a request with no form details still reads sensibly (no "1", no workflow name repeated)
    bare = FormRecord(form="RFQ", record_id="i2", fields={"Status": "In progress"}, number="REQ-2", status="In progress",
                      workflow="RFQ", link={"workflowId": "w1", "instanceId": "i2"})
    assert result_row(bare.brief())["subtitle"] == "In progress"


async def test_stage_and_note_come_from_the_workflow_mailbox_tables():
    from app.global_search.records import FormRecord, _add_stages

    class Db:
        async def fetch(self, sql, *args):
            if "information_schema.tables" in sql:
                return [{"table_schema": "workflow", "table_name": "Inbox_abcd1234"}] if "inbox_abcd1234" in sql.lower() or True else []
            if "information_schema.columns" in sql:
                return [{"column_name": c, "data_type": "text", "udt_name": "text"}
                        for c in ("workflowInstanceId", "stage", "review", "createdByName", "transaction_createdAt")]
            assert args == (["i1"],)
            return [{"inst": "I1", "stage": "Qualify", "review": "Needs engineering review", "by_name": "Admin"}]

    rec = FormRecord(form="RFQ", record_id="i1", fields={"Status": "In progress"}, status="In progress", workflow="RFQ")
    await _add_stages(Db(), "abcd1234", [rec])
    assert rec.status == "Qualify" and rec.fields["Stage"] == "Qualify"
    assert rec.fields["AI note"] == "Needs engineering review" and rec.fields["Started by"] == "Admin"


async def test_request_details_are_read_from_the_requests_own_form():
    from app.global_search.records import FormRecord, enrich_request_details

    class Db:
        async def fetch(self, sql, *args):
            if "information_schema.tables" in sql:
                if "process_form_" in (sql + str(args)).lower():
                    return [{"table_schema": "workflow", "table_name": "process_form_abcd1234"}]
                return [{"table_schema": "dbo", "table_name": "ezfb_9f1c2a7e_items"}]
            if "information_schema.columns" in sql:
                table = args[1]
                cols = ["w_form_id", "form_entry_id", "workflow_instance_id", "is_deleted"] if table.startswith("process_form") \
                    else ["item_id", "project_name", "customer"]
                return [{"column_name": c, "data_type": "text", "udt_name": "text"} for c in cols]
            if "wFormControl" in sql:
                return [{"col": "project_name", "label": "Project Name"}, {"col": "customer", "label": "Customer"}]
            if "process_form_abcd1234" in sql:
                return [{"inst": "I1", "form": "9f1c2a7e-0000-0000-0000-000000000000", "entry": "E1"}]
            if "ezfb_9f1c2a7e_items" in sql:
                return [{"item_id": "E1", "project_name": "82 Lorne St, Sudbury", "customer": "ATTA Elevators"}]
            return []

        async def fetchrow(self, sql, *args):
            return None

    rec = FormRecord(form="RFQ", record_id="i1", fields={"Stage": "Qualify"}, status="Qualify", workflow="RFQ", suffix="abcd1234")
    await enrich_request_details(Db(), [rec])
    assert rec.fields["Title"] == "82 Lorne St, Sudbury" and rec.vendor == "ATTA Elevators"
    assert list(rec.fields)[:3] == ["Title", "Stage", "Party"]


async def test_supplier_is_found_on_the_form_even_when_the_wrong_workflow_was_guessed(monkeypatch):
    from app.global_search import records as rec

    def make(workflow, number, supplier):
        r = rec.FormRecord(form=workflow, record_id=number, fields={}, number=number, workflow=workflow, suffix="s")
        r._supplier = supplier
        return r

    async def fake_fetch(db, *, name_filter="", row_cap=500, table_limit=60):
        rows = [make("Invoice Process", "REQ-1", "Acme"),
                make("Accounts Payable (Generic)", "REQ-2", "EVEREST INDUSTRIAL SUPPLY LTD")]
        rows = [r for r in rows if name_filter.casefold() in r.workflow.casefold()]
        return rows, {r.workflow: 1 for r in rows}, False

    async def fake_enrich(db, records):
        for r in records:
            r.search_text = r._supplier  # the supplier only exists on the request's form

    monkeypatch.setattr(rec, "fetch_request_records", fake_fetch)
    monkeypatch.setattr(rec, "enrich_request_details", fake_enrich)
    flt = [RecordFilter("workflow", "contains", "Invoice Process"), RecordFilter("text", "contains", "everest")]
    res = await rec.query_records(None, filters=flt, today=TODAY)
    assert [r.number for r in res.records] == ["REQ-2"]
    assert res.computed["searched_all_workflows"] is True
    assert res.forms == ["Accounts Payable (Generic)"]
    # a right guess stays inside that workflow
    ok = [RecordFilter("workflow", "contains", "Accounts Payable"), RecordFilter("text", "contains", "everest")]
    res = await rec.query_records(None, filters=ok, today=TODAY)
    assert [r.number for r in res.records] == ["REQ-2"] and "searched_all_workflows" not in res.computed


class _LeftoverDb:
    """One workflow form (ezfb_6e45749f) and one master form (ezfb_aaaa1111); one ticket link table."""

    def __init__(self, workflow_cols=("FormId",)):
        self.workflow_cols = workflow_cols
        self.form_reads: dict[str, str] = {}

    async def fetch(self, sql, *args):
        if "information_schema.columns" in sql and "Workflows" in sql:
            return [{"column_name": c} for c in self.workflow_cols]
        if 'FROM workflow."Workflows"' in sql:
            return [{"fid": "6e45749f00000000000000000000aaaa"}]
        if "information_schema.tables" in sql:
            if "process_form_" in sql.lower():
                return [{"table_schema": "workflow", "table_name": "process_form_4d70140a"}]
            return [{"table_schema": "dbo", "table_name": "ezfb_6e45749f_items"},
                    {"table_schema": "dbo", "table_name": "ezfb_aaaa1111_items"}]
        if "information_schema.columns" in sql:
            cols = ["form_entry_id", "workflow_instance_id"] if args[1].startswith("process_form") \
                else ["item_id", "invoice_no", "created_at", "is_deleted"]
            return [{"column_name": c, "data_type": "text", "udt_name": "text"} for c in cols]
        for table in ("ezfb_6e45749f_items", "ezfb_aaaa1111_items"):
            if f'"{table}"' in sql and sql.lstrip().upper().startswith("SELECT *"):
                self.form_reads[table] = sql
                return []
        return []

    async def fetchrow(self, sql, *args):
        return None


async def test_workflow_form_entries_without_a_ticket_are_not_read():
    # 8 Dec 2026: a ticket wipe left INV-2026-6001 form entries without tickets; the chat kept listing them.
    from app.global_search.records import fetch_form_records

    db = _LeftoverDb()
    await fetch_form_records(db)
    workflow_form = db.form_reads["ezfb_6e45749f_items"]
    assert 'IN (SELECT e FROM (SELECT lower(replace(CAST("form_entry_id" AS text)' in workflow_form
    assert '"workflow"."process_form_4d70140a"' in workflow_form
    assert "interval '15 minutes'" in workflow_form  # an entry saved just before its ticket still shows
    # A master form (no workflow uses it) has no tickets by design: read as before.
    assert "SELECT e FROM" not in db.form_reads["ezfb_aaaa1111_items"]


async def test_without_ticket_link_information_every_row_is_read_as_before():
    from app.global_search.records import fetch_form_records

    db = _LeftoverDb(workflow_cols=())
    await fetch_form_records(db)
    assert all("SELECT e FROM" not in sql for sql in db.form_reads.values())
