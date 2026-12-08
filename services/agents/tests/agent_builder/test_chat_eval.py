"""Evaluating chat agents: a case is judged on the form fields filled. Offline: in-memory repository, scripted model."""
import pytest

pytest.importorskip("cel_expr_python")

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
