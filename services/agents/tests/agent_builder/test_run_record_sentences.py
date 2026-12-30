"""P4-7 (d): every step of a run reads as one plain sentence, written by the platform (no model call). Synthetic run records only."""
import pytest

from app.agent_builder import step_sentences as ss
from app.agent_builder.api import build_trace


def tool(name, args=None, ok=True, seq=1, **resp):
    return {"seq": seq, "kind": "tool_call", "request": {"name": name, "arguments": args or {}}, "response": {"ok": ok, **resp}}


def validator(accepted, issues=(), seq=1):
    return {"seq": seq, "kind": "validator", "request": None, "response": {"accepted": accepted, "issues": list(issues)}}


def repair(n, mx=2, seq=1):
    return {"seq": seq, "kind": "repair", "request": {"round": n, "max_repairs": mx}, "response": {"errors": []}}


def model(forced=False, failed=False, seq=1):
    resp = {"status": "failed", "kind": "model_error"} if failed else {"content": "x", "tool_calls": []}
    return {"seq": seq, "kind": "model_call", "request": {"forced_final": forced}, "response": resp}


def event(name, seq=1, **resp):
    return {"seq": seq, "kind": "tool_call", "request": {"event": name}, "response": resp}


ERR = {"id": "RT-009", "message": "shipping not allowed", "severity": "error", "path": "lines.0"}

# one case per built-in tool kind and bookkeeping event
CASES = [
    (tool("read_document", {"doc_id": "doc-1", "page": 3}), "Read doc-1 (page 3)"),
    (tool("read_attachment", {"name": "spec.pdf"}), "Read spec.pdf"),
    (tool("read_document", {"doc_id": "doc-1", "page_start": 10, "page_end": 26}, pages=[10, 16], next_page=17),
     "Read doc-1 (page 10-16 only; page 17 onwards was too much for one read)"),
    (tool("read_email"), "Read the email"),
    (tool("list_attachments"), "Listed the attachments"),
    (tool("detect_headings"), "Found the sections of the document"),
    (tool("read_form_fields"), "Read the form fields"),
    (tool("lookup", {"table": "price_list", "key": "ITEM_1"}, found=True), "Looked up ITEM_1 in price_list"),
    (tool("lookup", {"table": "price_list", "key": "NOPE"}, found=False), "Looked up NOPE in price_list: not found"),
    (tool("lookup_many", {"table": "price_list", "keys": ["a", "b", "c"]}, missing=["c"]), "Looked up 3 values in price_list (1 not found)"),
    (tool("search_table", {"table": "shipping", "query": "ontario"}), "Searched shipping for 'ontario'"),
    (tool("search_rules", {"query": "door count"}), "Searched the rules for 'door count'"),
    (tool("get_rule", {"rule_key": "RT-014"}), "Looked up rule RT-014"),
    (tool("load_rule", {"name": "example-x"}), "Read the rule example-x"),
    (tool("load_skill", {"name": "shipping"}), "Read the guidance shipping"),
    (tool("search_memory", {"query": "warranty"}), "Searched the uploaded documents for 'warranty'"),
    (tool("calculate", {"expression": "a*b"}), "Calculated a*b"),
    (tool("derive_variant", {"variant": 2}, status="generated"), "Worked out option 2"),
    (tool("derive_variant", {"variant": 3}, status="no_valid_option"), "Worked out option 3: no valid option"),
    (tool("submit_output", {"output": {}}, ok=True, accepted=True), "Submitted the answer"),
    (tool("submit_output", {"output": {}}, ok=True, accepted=False), "Submitted the answer: not accepted yet"),
    (tool("some_future_tool", {"x": 1}), "Used some future tool"),
    (tool("lookup", {"table": "t", "key": "k"}, ok=False, error="unknown table"), "Looked up k in t (did not work: unknown table)"),
    (tool("get_rule", {"rule_key": "R1"}, duplicate_of_earlier_call=True), "Looked up rule R1 (same answer as before)"),
    (event("required_tools", missing=["lookup"]), "Answer not accepted yet: lookup must be used first"),
    (event("computed_fields_ignored", ignored=["a", "b"], count=2), "Ignored 2 calculated fields (the platform fills them in)"),
    (event("input_notes"), "Noted what could not be read from the inputs"),
    (validator(True), "Checks passed"),
    (validator(True, [{"id": "W1", "message": "m", "severity": "warn"}]), "Checks passed, with 1 warning"),
    (validator(False, [ERR]), "Check failed: shipping not allowed (rule RT-009)"),
    (validator(False, [ERR, dict(ERR, id="RT-010")]), "Check failed: shipping not allowed (rule RT-009) and 1 more"),
    (repair(1), "Asked the agent to fix its answer (repair 1 of 2)"),
    (model(forced=True), "Last round: the agent had to submit its answer"),
    ({"seq": 1, "kind": "model_call", "request": {"forced_final": True, "forced_by": "repeated_calls"}, "response": {"tool_calls": []}},
     "The agent kept repeating the same calls, so it had to submit what it had"),
    (model(failed=True), "The model did not answer; trying again"),
    (model(), "Thought about the next step"),
]


@pytest.mark.parametrize("step,expected", CASES)
def test_every_built_in_step_kind_has_its_sentence(step, expected):
    assert ss.sentence_for_step(step) == expected


def test_arguments_are_clipped_and_stripped_of_control_characters():
    s = ss.sentence_for_step(tool("search_rules", {"query": "a\nb" + "x" * 200}))
    assert "\n" not in s and len(s) < 100 and s.endswith("…'")


def test_a_broken_template_never_breaks_the_record():
    ss.register_tool_sentence("boom_tool", lambda f: 1 / 0)
    assert ss.sentence_for_step(tool("boom_tool")) == "Used boom tool"
    ss._TOOLS.pop("boom_tool")


def test_a_new_tool_kind_registers_its_own_sentence():
    ss.register_tool_sentence("budget_check", lambda f: f"Checked the budget for {f.arg('category')}")
    try:
        assert ss.sentence_for_step(tool("budget_check", {"category": "travel"})) == "Checked the budget for travel"
        assert "budget_check" in ss.registered_tools()
    finally:
        ss._TOOLS.pop("budget_check")


# ------------------------------------------------------------------ ten recorded-run shapes
def run_clean():
    return [model(), tool("get_rule", {"rule_key": "RT-014"}, seq=2), model(seq=3), tool("submit_output", ok=True, accepted=True, seq=4), validator(True, seq=5)]


def run_fixed_on_repair_1():
    return [tool("lookup", {"table": "p", "key": "K"}, seq=1), validator(False, [ERR], seq=2), repair(1, seq=3), validator(True, seq=4)]


def run_never_fixed():
    return [validator(False, [ERR], seq=1), repair(1, seq=2), validator(False, [ERR], seq=3), repair(2, seq=4), validator(False, [ERR], seq=5)]


def run_forced_final():
    return [model(seq=1), model(forced=True, seq=2), tool("submit_output", ok=True, accepted=True, seq=3), validator(True, seq=4)]


def run_gate_then_ok():
    return [event("required_tools", missing=["lookup"], seq=1), tool("lookup", {"table": "t", "key": "1"}, seq=2), validator(True, seq=3)]


def run_computed_ignored():
    return [event("computed_fields_ignored", ignored=["total"], count=1, seq=1), validator(True, seq=2)]


def run_model_retry():
    return [model(failed=True, seq=1), model(seq=2), tool("read_email", seq=3)]


def run_tool_failure():
    return [tool("lookup", {"table": "gone", "key": "1"}, ok=False, error="unknown table", seq=1)]


def run_documents():
    return [tool("list_attachments", seq=1), tool("read_attachment", {"name": "a.pdf", "page": 2}, seq=2), tool("detect_headings", seq=3)]


def run_unknown_tool():
    return [tool("registered_later", {"q": 1}, seq=1), validator(True, [{"id": "W", "message": "m", "severity": "warn"}], seq=2)]


RUNS = [run_clean, run_fixed_on_repair_1, run_never_fixed, run_forced_final, run_gate_then_ok, run_computed_ignored, run_model_retry,
        run_tool_failure, run_documents, run_unknown_tool]


@pytest.mark.parametrize("make", RUNS)
def test_every_step_of_a_recorded_run_gets_a_sentence(make):
    steps = [dict(s, ms=1, tokens_in=0, tokens_out=0, created_at=None) for s in make()]
    trace = build_trace(steps, "summary", "succeeded")
    assert all(isinstance(r["sentence"], str) and r["sentence"] for r in trace["steps"])
    for row in trace["narrative"]:
        assert row["text"] and set(row) == {"seq", "kind", "text", "tone"}


def test_a_failed_check_says_how_it_ended():
    texts = [r["text"] for r in ss.narrate(run_fixed_on_repair_1(), final_status="succeeded")]
    assert "Check failed: shipping not allowed (rule RT-009), fixed on repair 1" in texts
    texts = [r["text"] for r in ss.narrate(run_never_fixed(), final_status="review")]
    assert texts[0].endswith(", not fixed") and texts[-1].endswith(", not fixed")


def test_a_running_run_does_not_claim_a_check_is_unfixed():
    texts = [r["text"] for r in ss.narrate(run_fixed_on_repair_1()[:3], final_status="running")]
    assert texts[1] == "Check failed: shipping not allowed (rule RT-009)"


def test_plain_thinking_rounds_are_left_out_of_the_narrative():
    texts = [r["text"] for r in ss.narrate(run_clean())]
    assert "Thought about the next step" not in texts and texts[0] == "Looked up rule RT-014"


def test_no_sentence_leaks_model_text_or_raw_json():
    steps = [tool("lookup", {"table": "t", "key": "k"}, found=True, row={"secret": "ROWDATA"}), model()]
    steps[1]["response"]["content"] = "MODELTEXT"
    blob = " ".join(r["text"] for r in ss.narrate(steps)) + " ".join(ss.sentence_for_step(s) or "" for s in steps)
    assert "ROWDATA" not in blob and "MODELTEXT" not in blob and "{" not in blob


def test_a_long_check_message_is_not_cut():
    message = "look up the PO number in the PO master. " * 8
    s = ss.sentence_for_step(validator(False, [dict(ERR, msg=message, message=message)]))
    assert "…" not in s and message.strip() in s
