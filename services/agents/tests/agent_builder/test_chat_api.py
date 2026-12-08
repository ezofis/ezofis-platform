"""Chat form conversations (contracts/agent-builder/chat-api.md) offline: in-memory repository and store, scripted model."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

import pytest

pytest.importorskip("cel_expr_python")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import chat_api  # noqa: E402
from app.agent_builder.runner import AgentRunner, ModelConfig, ResolvedModel, StaticModelResolver, tool_turn  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.eval_support import CaseClient  # noqa: E402
from tests.agent_builder.test_eval_api import TENANT, ApiRepo, H  # noqa: E402

BASE = "/internal/agent-builder/tenants/{}/chat-forms"
FORM = [
    {"id": "department", "label": "Department", "type": "choice", "required": True, "options": ["Engineering", "Design"]},
    {"id": "summary", "label": "Summary", "type": "text", "required": True},
    {"id": "needed_by", "label": "Needed by", "type": "date", "required": True},
]


class Chats:
    """The conversation store, in memory."""

    def __init__(self):
        self.rows: dict[str, dict] = {}

    async def count_today(self, actor):
        return sum(1 for r in self.rows.values() if r["actor"] == actor)

    async def create(self, *, workflow_id, actor, agent_id, version_id, form):
        row = {"id": str(uuid.uuid4()), "workflow_id": workflow_id, "actor": actor, "version_id": version_id, "form": form,
               "turns": [], "answer": None, "running_since": None}
        self.rows[row["id"]] = row
        return {**row}

    async def get(self, conversation_id, actor):
        row = self.rows.get(conversation_id)
        return None if row is None or row["actor"] != actor else {**row, "turns": list(row["turns"])}

    async def claim(self, conversation_id, stale_after_s):
        if self.rows[conversation_id]["running_since"] is not None:
            return False
        self.rows[conversation_id]["running_since"] = datetime.now(timezone.utc)
        return True

    async def finish(self, conversation_id, turn, answer):
        row = self.rows[conversation_id]
        row["turns"].append(turn)
        row["answer"], row["running_since"] = answer, None

    async def release(self, conversation_id):
        self.rows[conversation_id]["running_since"] = None


def answer(values, reply="ok", matches=None):
    out = {"reply": reply, "values": values, **({"matches": matches} if matches else {})}
    return tool_turn(("submit_output", {"output": out}))


CHAT_AGENT = {"agent": "buyer", "kind": "chat", "instructions": "Help buy things.", "tools": ["submit_output"],
              "model": {"source": "tenant_default", "params": {"max_tool_rounds": 3, "timeout_s": 5}}, "chat": {"max_follow_ups": 1},
              "validators": [{"id": "DESIGN", "name": "Design only", "severity": "error", "when": "has(values.department)",
                              "expect": "values.department == 'Design'", "message": "Not the design team."}],
              "on_failure": {"max_repairs": 1, "outcome": "needs_review", "reason": "validator_errors"}}


@pytest.fixture
def chatc(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    holder = {}

    def build(plan):
        repo = ApiRepo()
        vid = repo.add_agent_version(CHAT_AGENT)
        agent = repo.agents[repo.versions[vid]["agent_id"]]
        agent.update(kind="chat", status="active")

        async def find_agent_by_slug(slug):
            return agent if slug == agent["slug"] else None

        repo.find_agent_by_slug = find_agent_by_slug
        model = CaseClient({"alpha": plan})
        resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model="fake-model", api_key="not-a-key"))
        runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: model, validator_factory=cel_validator_factory())
        app = FastAPI()
        app.include_router(chat_api.router)
        app.state.agent_builder_runner_factory = lambda request, r: runner
        app.state.agent_builder_chat_store = Chats()

        async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
            return repo

        app.dependency_overrides[run_api.get_repo] = get_repo
        c = TestClient(app)
        c.__enter__()
        holder["c"] = c
        c.model, c.agent, c.chats = model, agent, app.state.agent_builder_chat_store
        return c

    yield build
    if "c" in holder:
        holder["c"].__exit__(None, None, None)


BASE = BASE.format(TENANT)
ENGINE = {**H, "X-Actor-Role": "workflow_engine", "X-Actor": "requester-1"}


def start(c, headers=ENGINE, **over):
    body = {"agent": "buyer", "form": FORM, "message": "alpha request: a laptop for engineering", **over}
    return c.post(f"{BASE}/wf-1/conversations", json=body, headers=headers)


def test_a_conversation_fills_the_form_keeps_the_persons_edits_and_stops_at_the_follow_up_limit(chatc):
    c = chatc([answer({"department": "Engineering", "summary": "Laptop"}, "When do you need it?"),
               answer({"department": "Engineering", "summary": "Rewritten", "needed_by": "2027-01-11"}, "Ready to review.")])
    r = start(c)
    assert r.status_code == 201, r.text
    first = r.json()["chat"]
    assert first["status"] == "done" and first["turn"] == 1 and first["follow_ups_left"] == 1
    assert first["values"] == {"department": "Engineering", "summary": "Laptop"}
    assert [m["field"] for m in first["missing"]] == ["needed_by"]
    # a failed business check is reported, and neither retried nor blocking
    assert first["checks"] == [{"id": "DESIGN", "name": "Design only", "outcome": "failed", "message": "Not the design team."}]
    assert c.model.calls_by_case["alpha"] == 1

    cid = first["conversation"]
    second = c.post(f"{BASE}/conversations/{cid}/turns", headers=ENGINE, json={
        "message": "alpha request: in January", "values": {"summary": "My laptop", "department": "Engineering"}, "edited": ["summary"]}).json()["chat"]
    assert second["values"] == {"department": "Engineering", "needed_by": "2027-01-11"}  # the edited field is the person's
    assert second["missing"] == [] and second["follow_ups_left"] == 0
    assert "When do you need it?" in str(c.model.requests[-1][1].messages)  # the earlier turn reaches the agent
    assert c.get(f"{BASE}/conversations/{cid}", headers=ENGINE).json()["chat"] == second

    over = c.post(f"{BASE}/conversations/{cid}/turns", headers=ENGINE, json={"message": "alpha request: more"})
    assert over.status_code == 409 and over.json()["detail"]["error"] == "follow_up_limit"


def test_conversations_belong_to_their_starter_and_need_a_published_chat_agent(chatc):
    c = chatc([answer({"summary": "Laptop"})])
    cid = start(c).json()["chat"]["conversation"]
    other = {**ENGINE, "X-Actor": "someone-else"}
    assert c.get(f"{BASE}/conversations/{cid}", headers=other).status_code == 404
    assert c.post(f"{BASE}/conversations/{cid}/turns", json={"message": "x"}, headers=other).status_code == 404
    assert start(c, message="  ").status_code == 422
    assert start(c, agent="nobody").json()["detail"]["error"] == "agent_unavailable"
    c.agent["current_version_id"] = None
    assert start(c).json()["detail"]["error"] == "agent_unavailable"
    assert start(c, headers={**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view"}).status_code == 403
