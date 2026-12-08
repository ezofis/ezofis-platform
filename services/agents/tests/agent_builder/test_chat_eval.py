"""Evaluating chat agents: a case is judged on the form fields filled. Offline: in-memory repository, scripted model."""
import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder import chat  # noqa: E402
from app.agent_builder.evaluation.scoring import evaluate_chat  # noqa: E402
from tests.agent_builder.eval_support import tool_turn  # noqa: E402
from tests.agent_builder.test_eval_api import AGENT, H, run_eval  # noqa: E402
from tests.agent_builder.test_try_api import EDITOR, tryc  # noqa: E402,F401

FORM = [
    {"id": "title", "label": "Title", "type": "text", "required": True},
    {"id": "why", "label": "Why", "type": "long_text"},
    {"id": "category", "label": "Category", "type": "choice", "options": ["Hardware", "Software"]},
    {"id": "qty", "label": "Quantity", "type": "number"},
    {"id": "tags", "label": "Tags", "type": "multi_choice"},
    {"id": "items", "label": "Items", "type": "table", "columns": [{"id": "code", "label": "Code"}, {"id": "n", "label": "Count", "type": "number"}]},
]
EXPECTED = {"title": "5 laptops for the design team", "why": "Old ones are slow.", "category": "Hardware", "qty": 5,
            "tags": ["a", "b"], "items": [{"code": "L-1", "n": 2}, {"code": "L-2", "n": 3}]}


def _wrong(**changed):
    ev = evaluate_chat({"values": EXPECTED}, {"values": {**EXPECTED, **changed}}, FORM)
    return [f["field"] for f in ev.details.get("fields", [])]


def test_free_text_may_be_worded_differently_but_facts_must_match():
    assert _wrong(title="Laptops for design team", why="They cannot run the software.", qty=5.0, category="hardware",
                  tags=["b", "a"], items=[{"code": "l-2", "n": 3}, {"code": "L-1", "n": 2}]) == []
    assert _wrong(title="Office chairs", why="", category="Software", qty=6, tags=["a"], items=[{"code": "L-1", "n": 2}]) == [
        "Title", "Why", "Category", "Quantity", "Tags", "Items"]


def test_only_expected_fields_are_scored_and_no_values_cannot_be_judged():
    assert evaluate_chat({"values": {"qty": 5}}, {"values": {"qty": 5, "title": "anything"}}, FORM).metrics["fields_match"]
    assert evaluate_chat({"decision": "x"}, {"values": {}}, FORM).metrics == {}


def _fill(**values):
    return tool_turn(("submit_output", {"output": {"reply": "Ready.", "values": values}}))


def _chat_world(tryc, answers):
    c = tryc(plans={"alpha": answers})
    for v in c.repo.versions.values():
        v["definition"] = {"agent": "toy-qualifier", "kind": "chat", "instructions": "Help buy things.", "tools": ["submit_output"]}
    for a in c.repo.agents.values():
        a["kind"] = "chat"
    return c


def test_a_case_saved_from_try_it_is_evaluated_on_the_fields(tryc):  # noqa: F811
    filled = {"title": "Laptops", "category": "Hardware", "qty": 5}
    changed = {**filled, "qty": 6}
    c = _chat_world(tryc, [_fill(**filled), _fill(**changed), _fill(**changed), _fill(**filled)])
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request", "form": FORM}, headers=EDITOR).json()["try"]
    c.post(f"{AGENT}/draft/try/{t['session']}/turns", json={"message": "alpha request make it 6"}, headers=EDITOR)
    saved = c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "six", "turn": 2}, headers=EDITOR)
    assert saved.status_code == 201, saved.text
    case = saved.json()["case"]
    assert case["expected"] == {"values": changed}
    assert case["inputs"]["form"] and case["inputs"]["today"] and case["inputs"]["conversation"][0]["message"] == "alpha request"

    right = run_eval(c)
    assert right["state"] == "completed" and [r["result"] for r in right["cases"]] == ["right"], right

    wrong = run_eval(c)  # the model now fills 5
    assert wrong["cases"][0]["result"] == "different" and wrong["cases"][0]["why_short"] == "Filled differently: Quantity."


def test_a_chat_case_without_expected_fields_says_what_is_missing(tryc):  # noqa: F811
    c = _chat_world(tryc, [_fill()])
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request", "form": FORM}, headers=EDITOR).json()["try"]
    assert c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "empty"}, headers=EDITOR).status_code == 201
    r = c.post(AGENT + "/evaluations", json={}, headers=H)
    assert r.status_code == 422 and "which form fields" in r.json()["detail"]["detail"]


def test_five_right_cases_pass_the_publish_gate(tryc):  # noqa: F811
    c = _chat_world(tryc, [_fill(category="Hardware") for _ in range(6)])
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request", "form": FORM}, headers=EDITOR).json()["try"]
    for n in range(5):
        assert c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": f"case {n}", "important": n == 0}, headers=EDITOR).status_code == 201
    assert run_eval(c)["state"] == "completed"
    ready = c.get(AGENT + "/publish-readiness", headers=H)
    assert ready.status_code == 200, ready.text
    assert ready.json()["state"] == "passing" and ready.json()["can_publish"], ready.json()


QTY = "f9dc6ac3-d206-4df2-af6a-ac23a4342d1b"
TABLE = "8a47c2a0-78a3-4a28-838f-2081a8dfb9ae"
COL = "d0e9ac15-0cc1-4f3c-acc4-8802b9721d44"
ID_FORM = [
    {"id": QTY, "label": "Quantity", "type": "number", "required": True},
    {"id": "498fd46e-9d62-453c-a4e7-ac6c51665fdd", "label": "Quantity", "type": "number"},
    {"id": TABLE, "label": "Items needed", "type": "table", "columns": [{"id": COL, "label": "Code"}]},
]


def test_names_are_readable_unique_and_reversible():
    form = chat.parse_form(ID_FORM + [{"id": "note", "label": "Anything"}, {"id": "1-x", "label": "2nd Né date?"}])
    model = chat.model_names(form)
    assert list(model.fields.values()) == ["quantity", "quantity_2", "items_needed", "note", "field_2nd_ne_date"]
    assert list(chat.display_names(form).fields.values())[:3] == ["Quantity", "Quantity (2)", "Items needed"]
    answer = {"values": {QTY: 2, TABLE: [{COL: "L-1"}]}, "matches": [{"field": TABLE, "row": 0, "options": [{"label": "L", "values": {COL: "L-1"}}]}]}
    seen = model.answer(answer)
    assert seen["values"] == {"quantity": 2, "items_needed": [{"code": "L-1"}]} and seen["matches"][0]["options"][0]["values"] == {"code": "L-1"}
    assert model.answer(seen, back=True) == answer


def test_the_model_and_people_see_names_while_ids_are_stored(tryc):  # noqa: F811
    filled = {"quantity": 2, "items_needed": [{"code": "L-1"}]}
    c = _chat_world(tryc, [_fill(**filled), _fill(**filled), _fill(quantity=3)])
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request", "form": ID_FORM}, headers=EDITOR).json()["try"]
    assert t["output"]["values"] == {QTY: 2, TABLE: [{COL: "L-1"}]}
    assert t["chat"]["expected"] == {"values": {"Quantity": 2, "Items needed": [{"Code": "L-1"}]}}
    c.post(f"{AGENT}/draft/try/{t['session']}/turns", json={"message": "alpha request again"}, headers=EDITOR)
    edited = {"values": {"Quantity": 2}}
    case = c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "two", "turn": 2, "expected": edited}, headers=EDITOR).json()["case"]
    assert case["expected"] == {"values": {QTY: 2}} and case["inputs"]["conversation"]
    tenant = AGENT.split("/agents/")[0]
    changed = c.patch(f"{tenant}/test-cases/{case['id']}", json={"name": "renamed", "inputs": case["inputs"], "expected": case["expected"]}, headers=H)
    assert changed.status_code == 200, changed.text

    done = run_eval(c)  # the model answers 3 this time
    why = c.get(f"{AGENT}/evaluations/{done['id']}/cases/{case['id']}", headers=H).json()
    assert why["expected"] == {"values": {"Quantity": 2}} and why["got"] == {"values": {"Quantity": 3}}


def test_one_field_is_asked_at_a_time_and_tappable_ones_first():
    form = chat.parse_form([
        {"id": "t", "label": "Title", "required": True},
        {"id": "c", "label": "Category", "type": "choice", "options": ["A"], "required": True},
    ])
    missing = chat.missing_fields(form, {})
    assert [m["field"] for m in missing] == ["c", "t"]
    assert missing[0]["options"] == ["A"]
    assert chat.next_ask(missing, "t") == "t"
    assert chat.next_ask(missing, "gone") == "c"
    assert chat.next_ask([], "t") is None
