"""EZOFIS AI (workflow builder): one agent, three windows. No real LLM and no real EZOFIS API."""

import base64
import json

import pytest
from fastapi import HTTPException

from app.workflow_assistant import core

DESIGN = {
    "workflow_id": "wf-1",
    "name": "Invoices process",
    "state": "draft",
    "steps": [
        {"step_id": "start", "type": "start", "name": "Initiate Invoice Process", "settings": {}},
        {"step_id": "ap", "type": "agent", "name": "AP Invoice", "settings": {"agent_slug": "ap"}},
    ],
    "issues": [{"step_id": "ap", "code": "no_threshold", "text": "Confidence threshold is not set.", "fix": "Set it.", "severity": "error"}],
}



def _fake_bearer(sub: str) -> str:
    """An unsigned test token whose payload is {"sub": sub}; built here so no token text sits in the file."""
    payload = base64.urlsafe_b64encode(json.dumps({"sub": sub}, separators=(",", ":")).encode()).decode().rstrip("=")
    return f"x.{payload}.sig"


TOKEN_A = _fake_bearer("user-a")
TOKEN_B = _fake_bearer("user-b")


def _headers(token=TOKEN_A, tenant="t-1"):
    return {"Authorization": f"Bearer {token}", "X-Tenant-Id": tenant}


@pytest.fixture
def wa(client, monkeypatch):
    seen = {"messages": [], "loads": []}
    replies = []

    async def loader(token, tenant, workflow_id):
        seen["loads"].append((token, tenant, workflow_id))
        if workflow_id == "forbidden":
            raise HTTPException(status_code=403, detail="The workflow could not be loaded.")
        return DESIGN

    async def fake_chat_completion(self, messages, **kwargs):
        seen["messages"].append(messages)
        return {"content": replies.pop(0) if replies else '{"blocks":[{"type":"ok","text":"Fine."}]}'}

    async def validator(token, tenant, workflow_id, changes):
        seen.setdefault("validated", []).append(changes)
        if any(c.get("op") == "step_remove" for c in changes):
            return {"ok": True, "issues": [{"stepId": "start", "code": "dead_end", "text": "No way out.", "severity": "error"}]}
        if any(c.get("op") == "step_move" for c in changes):
            return {"ok": False, "message": "Change 1 cannot be applied: the start step cannot move."}
        return {"ok": True, "issues": []}

    client.app.state.workflow_assistant_design_loader = loader
    client.app.state.workflow_assistant_validator = validator
    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_chat_completion)
    yield client, seen, replies
    client.app.state.workflow_assistant_design_loader = None
    client.app.state.workflow_assistant_validator = None


def _post(client, body, **kw):
    return client.post("/api/workflow-assistant/chat", json=body, headers=kw.get("headers") or _headers(), auth=None)


def test_bottom_window_sees_whole_workflow_and_returns_blocks(wa):
    client, seen, replies = wa
    replies.append('```json\n{"blocks":[{"type":"chips","items":["Read 2 steps","1 to fix"]},{"type":"bogus"}]}\n```')
    r = _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "Explain this workflow"})
    assert r.status_code == 200
    assert r.json()["blocks"] == [{"type": "chips", "items": ["Read 2 steps", "1 to fix"]}]
    system = seen["messages"][0][0]["content"]
    assert "Initiate Invoice Process" in system and "AP Invoice" in system
    assert seen["loads"][0] == (TOKEN_A, "t-1", "wf-1")


def test_step_window_sees_only_its_step(wa):
    client, seen, _ = wa
    r = _post(client, {"workflowId": "wf-1", "from": "step", "stepId": "start", "message": "Is this OK?"})
    assert r.status_code == 200
    system = seen["messages"][0][0]["content"]
    assert '"name": "Initiate Invoice Process"' in system and '"name": "AP Invoice"' not in system
    assert '"issues_elsewhere": 1' in system
    assert '"all_step_names": {"start": "Initiate Invoice Process", "ap": "AP Invoice"}' in system
    assert '"agent_slug"' not in system  # other steps' settings stay out


def test_fix_for_unknown_step_is_dropped(wa):
    client, _, replies = wa
    replies.append(json.dumps({"blocks": [
        {"type": "fix", "stepId": "ap", "setting": "confidenceThreshold", "from": "Not set", "to": 85},
        {"type": "fix", "stepId": "made-up", "setting": "x"},
    ]}))
    r = _post(client, {"workflowId": "wf-1", "from": "top", "message": "Fix the issue"})
    assert [b["stepId"] for b in r.json()["blocks"]] == ["ap"]


def test_each_window_and_step_has_its_own_history(wa):
    client, seen, _ = wa
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "first top"})
    _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "first bottom"})
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "second top"})
    _post(client, {"workflowId": "wf-1", "from": "step", "stepId": "ap", "message": "first step"})
    second_top = [m["content"] for m in seen["messages"][2]]
    assert "first top" in second_top and "first bottom" not in second_top
    assert [m["role"] for m in seen["messages"][3]] == ["system", "user"]


def test_other_user_and_other_tenant_do_not_see_the_history(wa):
    client, seen, _ = wa
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "secret question"})
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "hi"}, headers=_headers(token=TOKEN_B))
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "hi"}, headers=_headers(tenant="t-2"))
    for messages in seen["messages"][1:]:
        assert all("secret question" not in m["content"] for m in messages)


def test_new_question_clears_only_that_window(wa):
    client, seen, _ = wa
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "old top"})
    _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "old bottom"})
    r = client.delete("/api/workflow-assistant/chat", params={"workflowId": "wf-1", "from": "top"}, headers=_headers(), auth=None)
    assert r.status_code == 200
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "new"})
    _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "again"})
    assert all("old top" not in m["content"] for m in seen["messages"][2])
    assert any("old bottom" in m["content"] for m in seen["messages"][3])


def test_refused_or_missing_auth_reads_no_history(wa):
    client, seen, _ = wa
    assert _post(client, {"workflowId": "forbidden", "from": "top", "message": "hi"}).status_code == 403
    assert client.post("/api/workflow-assistant/chat", json={"workflowId": "wf-1", "from": "top", "message": "hi"}, auth=None).status_code == 401
    assert _post(client, {"workflowId": "wf-1", "from": "step", "message": "hi"}).status_code == 400
    assert _post(client, {"workflowId": "wf-1", "from": "step", "stepId": "nope", "message": "hi"}).status_code == 404
    assert seen["messages"] == []


def test_no_model_answer_falls_back_to_checker_issues(wa, monkeypatch):
    client, _, _ = wa
    from app.llm.adapter import LLMAdapterError

    async def failing(self, messages, **kwargs):
        raise LLMAdapterError("down")

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", failing)
    r = _post(client, {"workflowId": "wf-1", "from": "top", "message": "anything to fix?"})
    assert r.status_code == 200
    assert r.json()["blocks"][0] == {"type": "title", "text": "1 to fix"}


def test_session_key_holds_tenant_user_window_and_step():
    assert core.session_key("t", "u", "wf", "step", "ap") == "ezai:t:u:wf:step:ap"
    assert core.session_key("t", "u", "wf", "top", "ap") == "ezai:t:u:wf:top"
    assert core.session_key("t:x", "u", "wf", "top", None) == "ezai:t_x:u:wf:top"


def test_same_rules_for_every_window(wa):
    client, seen, _ = wa
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "a"})
    _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "b"})
    rules = [m[0]["content"].split("CONTEXT:")[0] for m in seen["messages"]]
    assert rules[0] == rules[1]
    assert "Window:" not in rules[0]


def test_secret_is_removed_and_never_sent_to_a_model(wa):
    client, seen, _ = wa
    r = _post(client, {"workflowId": "wf-1", "from": "top", "message": "connect ap@example.com, password is Hunter2!"})
    assert r.status_code == 200
    assert "don't share passwords" in r.json()["blocks"][0]["text"]
    assert seen["messages"] == []
    _post(client, {"workflowId": "wf-1", "from": "top", "message": "next"})
    history = " ".join(m["content"] for m in seen["messages"][0])
    assert "Hunter2" not in history and "password is [removed]" in history


def test_action_is_checked_with_validate(wa):
    client, seen, replies = wa
    replies.append(json.dumps({"blocks": [
        {"type": "action", "title": "Add Approver after AP Invoice", "why": "Someone signs off.",
         "changes": [{"op": "step_add", "type": "approval", "name": "Approver", "after_step_id": "ap", "junk": 1}]},
    ]}))
    r = _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "Add an approver after AP Invoice"})
    block = r.json()["blocks"][0]
    assert block["changes"] == [{"op": "step_add", "type": "approval", "name": "Approver", "after_step_id": "ap"}]
    assert block["check"]["canApply"] is True
    assert seen["validated"] == [block["changes"]]


def test_action_that_breaks_the_workflow_cannot_be_applied(wa):
    client, _, replies = wa
    replies.append(json.dumps({"blocks": [
        {"type": "action", "title": "Remove AP Invoice", "changes": [{"op": "step_remove", "step_id": "ap"}]},
        {"type": "action", "title": "Move start", "changes": [{"op": "step_move", "step_id": "start", "after_step_id": "ap"}]},
    ]}))
    blocks = _post(client, {"workflowId": "wf-1", "from": "top", "message": "change it"}).json()["blocks"]
    assert blocks[0]["check"]["canApply"] is False and blocks[0]["check"]["newIssues"][0]["code"] == "dead_end"
    assert blocks[1]["check"] == {"canApply": False, "message": "Change 1 cannot be applied: the start step cannot move.", "newIssues": []}


def test_invalid_actions_are_dropped(wa):
    client, seen, replies = wa
    replies.append(json.dumps({"blocks": [
        {"type": "action", "title": "made-up step", "changes": [{"op": "step_remove", "step_id": "nope"}]},
        {"type": "action", "title": "bad op", "changes": [{"op": "drop_table"}]},
        {"type": "action", "title": "start type", "changes": [{"op": "step_add", "type": "start", "after_step_id": "ap"}]},
        {"type": "action", "title": "no changes"},
        {"type": "text", "text": "kept"},
    ]}))
    blocks = _post(client, {"workflowId": "wf-1", "from": "top", "message": "x"}).json()["blocks"]
    assert blocks == [{"type": "text", "text": "kept"}]
    assert "validated" not in seen


def test_fix_with_changes_is_checked_and_etag_returned(wa):
    client, _, replies = wa
    replies.append(json.dumps({"blocks": [
        {"type": "fix", "name": "Confidence threshold", "stepId": "ap", "setting": "confidenceThreshold", "from": "Not set", "to": 85,
         "changes": [{"op": "step_update", "step_id": "ap", "settings": {"confidenceThreshold": 85}}]},
    ]}))
    r = _post(client, {"workflowId": "wf-1", "from": "step", "stepId": "ap", "message": "Fix it"}).json()
    assert r["blocks"][0]["check"] == {"canApply": True, "newIssues": [], "fixes": 1}
    assert "etag" in r


def test_connect_mailbox_card_keeps_only_a_valid_email(wa):
    client, _, replies = wa
    replies.append(json.dumps({"blocks": [
        {"type": "connect_mailbox", "email": "ap@example.com", "why": "Emails start requests.", "password": "x"},
        {"type": "connect_mailbox", "email": "not-an-email"},
    ]}))
    blocks = _post(client, {"workflowId": "wf-1", "from": "top", "message": "connect ap@example.com"}).json()["blocks"]
    assert blocks == [{"type": "connect_mailbox", "why": "Emails start requests.", "email": "ap@example.com"},
                      {"type": "connect_mailbox", "why": ""}]


@pytest.mark.parametrize("text,leaks", [
    ("my password is Abc123!", "Abc123!"),
    ("api_key: sk-abcdefghijklmnopqrstuv", "sk-abcdefghijklmnopqrstuv"),
    ("token eyJhbGciOiJIUzI1.eyJzdWIiOiJ1c2VyLWEi.c2lnbmF0dXJlLXRlc3Q", "eyJhbGciOiJIUzI1"),
    ("pwd='with space'", "with space"),
])
def test_redact_removes_secrets(text, leaks):
    from app.workflow_assistant.secrets_filter import redact
    cleaned, found = redact(text)
    assert found and leaks not in cleaned


def test_redact_leaves_normal_questions():
    from app.workflow_assistant.secrets_filter import redact
    assert redact("How do I reset a password for a user?") == ("How do I reset a password for a user?", False)


def test_prompt_has_explain_shape_and_route_rule(wa):
    client, seen, _ = wa
    _post(client, {"workflowId": "wf-1", "from": "bottom", "message": "Explain this workflow"})
    system = seen["messages"][0][0]["content"]
    assert "always answer with: chips" in system and "more than one way out" in system


# ---- builder canvas actions -------------------------------------------------------------------------------------

def test_builder_block_keeps_actions_on_canvas_steps_and_refs():
    from app.workflow_assistant import core

    raw = json.dumps({"blocks": [{"type": "builder", "title": "Add review", "actions": [
        {"op": "add_step", "after": "n1", "tool": "manual_user", "name": "Review", "ref": "new1"},
        {"op": "set", "step": "new1", "values": {"partialApprove": "ALL"}},
        {"op": "connect", "from": "new1", "to": "n2", "route": "Reject"},
    ]}]})
    blocks = core.parse_blocks(raw, set(), set(), {"n1", "n2"})
    assert blocks[0]["type"] == "builder" and len(blocks[0]["actions"]) == 3


def test_builder_block_with_unknown_step_or_op_is_dropped():
    from app.workflow_assistant import core

    unknown_step = json.dumps({"blocks": [{"type": "builder", "actions": [{"op": "delete_step", "step": "ghost"}]}]})
    unknown_op = json.dumps({"blocks": [{"type": "builder", "actions": [{"op": "drop_table", "step": "n1"}]}]})
    bad_values = json.dumps({"blocks": [{"type": "builder", "actions": [{"op": "set", "step": "n1", "values": "x"}]}]})
    for raw in (unknown_step, unknown_op, bad_values):
        assert core.parse_blocks(raw, set(), set(), {"n1"}) == []


def test_builder_rules_are_added_only_when_the_canvas_is_sent():
    from app.workflow_assistant import core

    plain = core.build_messages("bottom", {"workflow": {}}, [], "hi")[0]["content"]
    with_canvas = core.build_messages("bottom", {"workflow": {}, "canvas": {"steps": [], "routes": []}}, [], "hi")[0]["content"]
    assert "BUILDER:" not in plain and "BUILDER:" in with_canvas


def test_with_canvas_the_saved_steps_are_left_out():
    from app.workflow_assistant import core

    design = {"workflow_id": "w", "name": "MJB", "steps": [{"step_id": "gone", "name": "Classification"}]}
    canvas = {"steps": [{"id": "g", "name": "Gmail"}], "routes": []}
    ctx = core.canvas_context(design, [], canvas, "step", "g")
    assert "Classification" not in json.dumps(ctx) and ctx["this_step_id"] == "g" and ctx["canvas"] is canvas


def test_a_dropped_change_is_reported():
    from app.workflow_assistant import core

    problems: list[str] = []
    raw = json.dumps({"blocks": [{"type": "builder", "actions": [{"op": "connect", "from": "g", "to": "gone"}]}]})
    assert core.parse_blocks(raw, set(), set(), {"g"}, problems) == []
    assert problems == ["a step it needs is not on the canvas"]


def test_step_box_change_to_another_steps_routes_needs_that_step_named():
    from app.workflow_assistant import core

    canvas = {"steps": [{"id": "g", "name": "Gmail"}, {"id": "c", "name": "Classification Agent"}, {"id": "o", "name": "OCR Agent"}]}
    wrong = [{"op": "disconnect", "from": "g", "to": "c"}, {"op": "connect", "from": "g", "to": "o"}]
    right = [{"op": "connect", "from": "c", "to": "o", "route": "SUCCEEDED"}]
    assert core.unasked_route_change(wrong, "c", canvas, "connect to the next node OCR Agent") == "Gmail"
    assert core.unasked_route_change(right, "c", canvas, "connect to the next node OCR Agent") is None
    assert core.unasked_route_change(wrong, "c", canvas, "remove Gmail to Classification, connect Gmail to OCR") is None


def test_step_rules_say_connect_starts_from_this_step():
    from app.workflow_assistant import core

    prompt = core.build_messages("step", {"canvas": {"steps": []}, "this_step_id": "c"}, [], "hi")[0]["content"]
    assert "start FROM this step" in prompt
