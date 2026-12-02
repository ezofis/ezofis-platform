"""Field Map Agent (intent=field_map): name match first, one model call for the rest."""
import asyncio
import json

from app.agents.field_map_agent import (
    FieldMapAgent,
    accept_llm_pairs,
    name_match,
    parse_llm_json,
)
from app.llm.adapter import LLMAdapterError


def _fields(*names, data_type="SHORT_TEXT"):
    return [{"name": n, "dataType": data_type} for n in names]


class _FakeLlm:
    def __init__(self, content=None, error=None):
        self.content = content
        self.error = error
        self.calls: list[tuple[list[dict], dict]] = []

    async def chat_completion(self, messages, **overrides):
        self.calls.append((messages, overrides))
        if self.error:
            raise self.error
        return {"content": self.content, "usage": {"prompt_tokens": 5, "completion_tokens": 5, "total_tokens": 10}}


def _run(coro):
    return asyncio.run(coro)


# --- name match -------------------------------------------------------------


def test_name_match_ignores_case_spaces_and_punctuation():
    pairs = name_match(_fields("PO Number", "Supplier"), ["po_number", "SUPPLIER "])
    assert [(p["masterField"], p["excelField"]) for p in pairs] == [
        ("PO Number", "po_number"),
        ("Supplier", "SUPPLIER "),
    ]
    assert all(p["matchedBy"] == "name" for p in pairs)


def test_name_match_expands_common_abbreviations():
    pairs = name_match(
        _fields("Invoice Number", "Quantity", "Unit Cost", "Supplier"),
        ["Inv No", "Qty", "Unit Costs", "Vendor"],
    )
    assert {p["masterField"]: p["excelField"] for p in pairs} == {
        "Invoice Number": "Inv No",
        "Quantity": "Qty",
        "Unit Cost": "Unit Costs",
        "Supplier": "Vendor",
    }


def test_name_match_splits_camel_case():
    pairs = name_match(_fields("Invoice Date"), ["invoiceDate"])
    assert pairs[0]["excelField"] == "invoiceDate"


def test_name_match_exact_wins_over_loose_and_uses_each_column_once():
    # "PO No" loosely equals "PO Number", but the exact column must win it.
    pairs = name_match(_fields("PO Number"), ["PO No", "PO Number"])
    assert pairs[0]["excelField"] == "PO Number"


def test_name_match_leaves_ambiguous_names_for_the_model():
    assert name_match(_fields("Amount"), ["amount", "Amount "]) == []


def test_name_match_keeps_target_data_type():
    pairs = name_match(_fields("PO Date", data_type="DATE"), ["PO Date"])
    assert pairs[0]["dataType"] == "DATE"


# --- model answer check -----------------------------------------------------


def test_accept_llm_pairs_drops_invented_names_and_repeats():
    fields = _fields("Invoice Date", "Supplier", "Total")
    pairs = accept_llm_pairs(
        [
            {"masterField": "invoice date", "excelField": "bill date"},  # case differs: kept, original names
            {"masterField": "Supplier", "excelField": "Made Up Column"},  # column not sent
            {"masterField": "Ghost", "excelField": "Party"},  # field not sent
            {"masterField": "Total", "excelField": "Bill Date"},  # column already used
        ],
        fields,
        ["Bill Date", "Party"],
    )
    assert pairs == [
        {"masterField": "Invoice Date", "excelField": "Bill Date", "dataType": "SHORT_TEXT", "matchedBy": "ai"}
    ]


def test_parse_llm_json_reads_fenced_reply():
    assert parse_llm_json('Here:\n```json\n{"headerFields": []}\n```') == {"headerFields": []}


# --- whole flow -------------------------------------------------------------


def _request(columns, header=(), lines=()):
    return {
        "excelSheets": [{"sheetName": "Sheet1", "columns": list(columns)}],
        "headerFields": [{"name": n, "dataType": "SHORT_TEXT"} for n in header],
        "lineItemFields": [{"name": n, "dataType": "NUMBER"} for n in lines],
    }


def test_no_model_call_when_names_match_everything():
    llm = _FakeLlm(content="{}")
    result, usage = _run(
        FieldMapAgent(llm).map_fields(_request(["PO Number", "Qty"], header=["PO Number"], lines=["Quantity"]))
    )
    assert llm.calls == []
    assert usage is None
    assert result["aiCalled"] is False
    assert result["headerFields"][0]["excelField"] == "PO Number"
    assert result["lineItemFields"][0] == {
        "masterField": "Quantity",
        "excelField": "Qty",
        "dataType": "NUMBER",
        "matchedBy": "name",
    }


def test_one_model_call_with_only_the_leftovers():
    llm = _FakeLlm(content=json.dumps({"headerFields": [{"masterField": "Supplier", "excelField": "Party Name"}]}))
    result, usage = _run(
        FieldMapAgent(llm).map_fields(
            _request(["PO Number", "Party Name"], header=["PO Number", "Supplier"]),
            llm_overrides={"model": "m1"},
        )
    )
    assert len(llm.calls) == 1
    messages, overrides = llm.calls[0]
    assert overrides == {"model": "m1"}
    sent = json.loads(messages[1]["content"].split("\n", 1)[1])
    assert sent["headerFields"] == [{"name": "Supplier", "dataType": "SHORT_TEXT"}]
    assert sent["headerColumns"] == ["Party Name"]
    assert "lineItemFields" not in sent
    assert [(p["masterField"], p["excelField"], p["matchedBy"]) for p in result["headerFields"]] == [
        ("PO Number", "PO Number", "name"),
        ("Supplier", "Party Name", "ai"),
    ]
    assert usage["total_tokens"] == 10


def test_two_sheets_header_uses_first_sheet_and_lines_the_rest():
    # AP template: "Tax" sits only on the line-item sheet, so the header Tax
    # field must not take it; line items must not take header-sheet columns.
    llm = _FakeLlm(content="{}")
    request = {
        "excelSheets": [
            {"sheetName": "Fields", "columns": ["PO Number", "Supplier"]},
            {"sheetName": "PO Line Item", "columns": ["PO Number", "Tax", "Quantity"]},
        ],
        "headerFields": _fields("PO Number", "Supplier", "Tax"),
        "lineItemFields": _fields("PO Number", "Quantity", "Supplier"),
    }
    result, _ = _run(FieldMapAgent(llm).map_fields(request))
    assert {p["masterField"]: p["excelField"] for p in result["headerFields"]} == {
        "PO Number": "PO Number",
        "Supplier": "Supplier",
    }
    assert {p["masterField"]: p["excelField"] for p in result["lineItemFields"]} == {
        "PO Number": "PO Number",
        "Quantity": "Quantity",
    }
    # Leftovers go to the model with each group's own free columns only: the
    # header sheet has none left, so header Tax is not sent at all.
    sent = json.loads(llm.calls[0][0][1]["content"].split("\n", 1)[1])
    assert "headerFields" not in sent
    assert sent["lineItemFields"] == [{"name": "Supplier", "dataType": "SHORT_TEXT"}]
    assert sent["lineItemColumns"] == ["Tax"]


def test_model_failure_still_returns_name_matches():
    llm = _FakeLlm(error=LLMAdapterError("down"))
    result, _ = _run(
        FieldMapAgent(llm).map_fields(_request(["PO Number", "Party"], header=["PO Number", "Supplier"]))
    )
    assert [p["masterField"] for p in result["headerFields"]] == ["PO Number"]
    assert result["aiError"].startswith("AI matching failed")


def test_model_fallback_is_tried_after_primary_fails():
    class _FailFirst(_FakeLlm):
        async def chat_completion(self, messages, **overrides):
            self.calls.append((messages, overrides))
            if overrides.get("model") == "primary":
                raise LLMAdapterError("primary down")
            return {"content": '{"headerFields": [{"masterField": "Supplier", "excelField": "Party"}]}', "usage": None}

    llm = _FailFirst()
    result, _ = _run(
        FieldMapAgent(llm).map_fields(
            _request(["Party"], header=["Supplier"]),
            llm_overrides={"model": "primary"},
            fallback_chain=[{"model": "backup"}],
        )
    )
    assert [o["model"] for _, o in llm.calls] == ["primary", "backup"]
    assert result["headerFields"][0]["excelField"] == "Party"


def test_bad_request_is_a_value_error():
    import pytest

    with pytest.raises(ValueError):
        _run(FieldMapAgent(_FakeLlm()).map_fields({"excelSheets": [], "headerFields": _fields("A")}))
    with pytest.raises(ValueError):
        _run(FieldMapAgent(_FakeLlm()).map_fields(_request(["A"])))


# --- /chat ------------------------------------------------------------------


def test_chat_endpoint_routes_field_map_intent(client, monkeypatch):
    calls = []

    async def fake_chat_completion(self, messages, **overrides):
        calls.append(messages)
        return {
            "content": '{"headerFields": [{"masterField": "Supplier", "excelField": "Party Name"}]}',
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        }

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_chat_completion)

    response = client.post(
        "/chat",
        json={
            "session_id": "field-map-test",
            "intent": "field_map",
            "message": "Map fields",
            "payload": {"form_payload": _request(["Inv No", "Party Name"], header=["Invoice Number", "Supplier"])},
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert len(calls) == 1
    assert body["field_map_result"]["headerFields"] == [
        {"masterField": "Invoice Number", "excelField": "Inv No", "dataType": "SHORT_TEXT", "matchedBy": "name"},
        {"masterField": "Supplier", "excelField": "Party Name", "dataType": "SHORT_TEXT", "matchedBy": "ai"},
    ]


def test_chat_endpoint_field_map_bad_payload_is_400(client):
    response = client.post(
        "/chat",
        json={"session_id": "field-map-bad", "intent": "field_map", "message": "Map fields", "payload": {}},
    )
    assert response.status_code == 400, response.text
