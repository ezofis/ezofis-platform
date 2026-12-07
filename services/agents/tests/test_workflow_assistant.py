"""EZOFIS AI (workflow builder): one agent, three windows. No real LLM and no real EZOFIS API."""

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

TOKEN_A = "x.eyJzdWIiOiJ1c2VyLWEifQ.sig"  # {"sub":"user-a"}
TOKEN_B = "x.eyJzdWIiOiJ1c2VyLWIifQ.sig"  # {"sub":"user-b"}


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

    client.app.state.workflow_assistant_design_loader = loader
    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_chat_completion)
    yield client, seen, replies
    client.app.state.workflow_assistant_design_loader = None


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
