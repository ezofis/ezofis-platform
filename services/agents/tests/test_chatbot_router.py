"""Chatbot LLM router: search → talk about the document → search again, in one conversation.

The LLM is a scripted fake (no real model calls). It answers by which system
prompt it receives: router, search reply, document answer or general chat.
"""
import asyncio
import json
from types import SimpleNamespace

import fakeredis.aioredis

from app.agents.chatbot_agent import ChatbotAgent
from app.chatbot.document_qa import FALLBACK_ERROR_REPLY, pick_relevant_parts
from app.chatbot.router import decision_from_json
from app.chatbot.session_state import ChatbotStateStore, normalize_active_document
from app.core.context_manager import MAX_HISTORY_TURNS, ContextManager
from app.global_search.document_content import fetch_document_content
from app.global_search.types import SearchHit

TENANT = "3EE0E334-CCB9-4DFF-968A-9BAAE71A5231"
OTHER_TENANT = "11111111-2222-3333-4444-555555555555"
REPO_ID = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
APEX_ID = "aaaaaaaa-0000-0000-0000-000000000001"
APEX_OLD_ID = "aaaaaaaa-0000-0000-0000-000000000002"
PO_ID = "bbbbbbbb-0000-0000-0000-000000000003"
AP_WORKFLOW_ID = "cccccccc-0000-0000-0000-000000000004"


def _doc_hit(item_id: str, name: str) -> dict:
    return SearchHit(
        type="document",
        entity_type="document",
        entity_id=item_id,
        entity_name=name,
        ifileName=name,
        matched_field="description",
        matched_value=name,
        matchSource="field",
        id={"itemId": item_id, "repositoryId": REPO_ID, "repositoryName": "Accounts Payable"},
    ).model_dump()


class ScriptedLLM:
    """Routes come from a queue; the other prompts get fixed answers."""

    def __init__(self, routes: list):
        self.routes = list(routes)
        self.document_payloads: list[dict] = []
        self.calls: list[str] = []
        self.builder_plan: dict = {"ready": False, "question": "Which workflow should the report use?"}

    async def chat_completion(self, messages, **_kwargs):
        system = messages[0]["content"]
        if system.startswith("You route messages"):
            self.calls.append("router")
            route = self.routes.pop(0)
            if isinstance(route, Exception):
                raise route
            content = route if isinstance(route, str) else json.dumps(route)
        elif system.startswith("You tell a business user what you found"):
            self.calls.append("search_reply")
            hits = json.loads(messages[-1]["content"])["hits"]
            content = f"I found {hits[0]['name']}."
        elif system.startswith("You answer questions about one EZOFIS document"):
            self.calls.append("document")
            self.document_payloads.append(json.loads(messages[-1]["content"]))
            content = "The total is 1,200.00."
        elif system.startswith("You help a business user ask for a"):
            self.calls.append("builder")
            content = json.dumps(self.builder_plan)
        elif system.startswith("You are the EZOFIS Chatbot"):
            self.calls.append("chat")
            content = "A GRN is a goods received note."
        else:
            self.calls.append("other")
            content = "{}"
        return {"content": content, "usage": {"total_tokens": 1}}


class FakeDispatcher:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.content: dict = {
            "fields": {"Vendor": "APEX Ltd", "InvoiceNo": "INV-1"},
            "text": "Invoice INV-1\n\nTotal 1,200.00",
            "chunks": [],
        }

    async def dispatch(self, name: str, payload: dict):
        self.calls.append((name, payload))
        if name == "search_repo_metadata":
            if payload["query"] == "APEX":
                return [_doc_hit(APEX_ID, "APEX-invoice.pdf"), _doc_hit(APEX_OLD_ID, "APEX-old.pdf")]
            if payload["query"] == "6001":
                return [_doc_hit(PO_ID, "PO-6001.pdf")]
            return []
        if name == "fetch_document_content":
            return self.content
        if name == "search_workflows":
            return [
                SearchHit(
                    type="workflow",
                    entity_type="workflow",
                    entity_id=AP_WORKFLOW_ID,
                    entity_name="Accounts Payable",
                    name="Accounts Payable",
                    id={"workflowId": AP_WORKFLOW_ID, "workflowName": "Accounts Payable"},
                ).model_dump()
            ]
        if name == "search_repositories":
            return [
                {
                    "type": "repository",
                    "name": "Invoices",
                    "id": {"repositoryId": REPO_ID, "repositoryName": "Invoices"},
                }
            ]
        if name == "chatbot_ticket_counts":
            return {
                "ok": True,
                "inbox": 3,
                "sent": 2,
                "completed": 10,
                "stages": [{"name": "Approval", "count": 4}, {"name": "Payment", "count": 0}],
            }
        if name == "search_tickets":
            return [
                {
                    "type": "ticket",
                    "name": "REQ-7",
                    "id": {
                        "workflowId": AP_WORKFLOW_ID,
                        "workflowName": "Accounts Payable",
                        "instanceId": "77",
                    },
                }
            ]
        return []


def _agent(llm, dispatcher, redis=None, summarize_file=None):
    store = ChatbotStateStore(redis or fakeredis.aioredis.FakeRedis(decode_responses=True), 3600)
    agent = ChatbotAgent(
        dispatcher, SimpleNamespace(), llm, state_store=store, summarize_file=summarize_file
    )
    return agent, store


def _turn(agent, message, history, **job):
    return asyncio.run(
        agent.handle(
            session_id="s-router",
            message=message,
            history=history,
            document_job={"tenant_id": TENANT, **job},
        )
    )


def _route(route, **extra):
    return {"route": route, "search_query": "", "catalog": None, "reply": None, **extra}


def test_search_then_ask_then_search_again(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM(
        [
            _route("search", search_query="APEX"),
            _route("ask_document"),
            _route("search", search_query="6001"),
            _route("ask_document"),
        ]
    )
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)
    history: list = []

    first = _turn(agent, "can you get me the apex invoice", history)
    result = first["chatbot_result"]
    assert len(result["hits"]) == 1, "only the top hit is shown"
    assert result["hits"][0]["ifileName"] == "APEX-invoice.pdf"
    assert result["activeDocument"]["itemId"] == APEX_ID
    assert first["reply"] == "I found APEX-invoice.pdf."
    history += first["chatbot_result"]["conversation"]

    second = _turn(agent, "whats the total on it", history)
    assert second["reply"] == "The total is 1,200.00."
    fetches = [p for name, p in dispatcher.calls if name == "fetch_document_content"]
    assert fetches[-1] == {"tenant_id": TENANT, "item_id": APEX_ID, "repository_id": REPO_ID}
    asked = llm.document_payloads[-1]
    assert asked["document_name"] == "APEX-invoice.pdf"
    assert "Total 1,200.00" in asked["content"]
    assert second["chatbot_result"]["activeDocument"]["itemId"] == APEX_ID
    history += second["chatbot_result"]["conversation"]

    third = _turn(agent, "ok now pull up PO 6001", history)
    assert third["chatbot_result"]["activeDocument"]["itemId"] == PO_ID

    _turn(agent, "who is the vendor here", history)
    fetches = [p for name, p in dispatcher.calls if name == "fetch_document_content"]
    assert fetches[-1]["item_id"] == PO_ID


def test_conversation_can_start_with_chat_then_search(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("chat"), _route("search", search_query="APEX")])
    agent, _store = _agent(llm, FakeDispatcher())

    first = _turn(agent, "what does GRN mean", [])
    assert first["reply"] == "A GRN is a goods received note."
    assert first["chatbot_result"]["hits"] == []
    assert first["chatbot_result"]["activeDocument"] is None

    second = _turn(agent, "fine, find the APEX one", first["chatbot_result"]["conversation"])
    assert second["chatbot_result"]["activeDocument"]["name"] == "APEX-invoice.pdf"


def test_ask_without_active_document_asks_which_file(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("ask_document")])
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)

    out = _turn(agent, "what's the total?", [])
    assert "Which document" in out["reply"]
    assert not any(name == "fetch_document_content" for name, _ in dispatcher.calls)


def test_summary_opens_the_file_viewer_instead_of_running_in_chat(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("search", search_query="APEX"), _route("run_agent", agent="summary")])
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)
    _turn(agent, "find APEX", [])
    calls_before = len(dispatcher.calls)

    out = _turn(agent, "summarise it", [])
    view = out["chatbot_result"]["openView"]
    assert view == {
        "view": "aiSummary",
        "itemId": APEX_ID,
        "repositoryId": REPO_ID,
        "itemName": "APEX-invoice.pdf",
    }
    assert out["reply"] == "Opening the AI Summary for APEX-invoice.pdf."
    # Nothing runs in the chat: no content read, no agent call.
    assert len(dispatcher.calls) == calls_before


def test_attached_file_gets_a_short_summary_and_an_upload_offer(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("run_agent", agent="summary")])
    seen: list[dict] = []

    async def summarize_file(**kwargs):
        seen.append(kwargs["document_job"])
        return {"summary_result": {"document_summary": "An invoice from APEX Ltd for 1,200.00."}}

    agent, store = _agent(llm, FakeDispatcher(), summarize_file=summarize_file)
    upload = {"file_name": "INV-1.pdf", "content_base64": "JVBERi0=", "content_type": "application/pdf"}

    out = _turn(agent, "summarise it", [], upload_file=upload)
    assert "openView" not in out["chatbot_result"]
    texts = [b["text"] for b in out["chatbot_result"]["text"]["blocks"]]
    assert texts[1] == "An invoice from APEX Ltd for 1,200.00."
    assert "upload it to Invoices" in texts[2]
    assert seen[0]["file_bytes"] == b"%PDF-"
    assert seen[0]["filename"] == "INV-1.pdf"
    # The file is remembered for the next message ("yes, upload it to Invoices").
    remembered = asyncio.run(store.get_attachment("s-router", tenant_id=TENANT))
    assert remembered["file_name"] == "INV-1.pdf"
    assert asyncio.run(store.get_attachment("s-router", tenant_id=OTHER_TENANT)) is None


def test_count_reads_ticket_counts_as_the_user(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM(
        [
            _route("count", workflow="accounts payable"),
            _route("count", workflow="Accounts Payable", stage="approval"),
        ]
    )
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)

    out = _turn(agent, "how many tickets in AP", [], user_token="Bearer user-token")
    assert out["reply"].startswith("Accounts Payable has 15 tickets you can see (Inbox 3, Sent 2, Completed 10)")
    assert "Approval 4" in out["reply"] and "Payment" not in out["reply"]
    call = next(p for name, p in dispatcher.calls if name == "chatbot_ticket_counts")
    assert call == {
        "tenant_id": TENANT,
        "workflow_id": AP_WORKFLOW_ID,
        "user_token": "Bearer user-token",
    }
    card = out["chatbot_result"]["text"]["blocks"][1]["items"][0]
    assert card["type"] == "workflow" and card["id"] == {"workflowId": AP_WORKFLOW_ID}

    staged = _turn(agent, "and in approval?", [], user_token="Bearer user-token")
    assert staged["reply"] == "Accounts Payable has 4 tickets in the Approval stage."


def test_count_with_only_one_workflow_does_not_ask_which(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("count")])
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)

    # The fake tenant has one workflow, so there is nothing to choose.
    out = _turn(agent, "how many tickets?", [], user_token="Bearer t")
    assert "Which workflow" not in out["reply"]
    assert out["reply"].startswith("Accounts Payable has")


class TwoWorkflowsDispatcher(FakeDispatcher):
    QUOTE_ID = "c0ffee00-0000-4000-8000-000000000042"

    async def dispatch(self, name: str, payload: dict):
        if name == "search_workflows":
            self.calls.append((name, payload))
            first = await super().dispatch(name, payload)
            self.calls.pop()
            return first + [
                {
                    "type": "workflow",
                    "name": "Quote Request Process",
                    "id": {"workflowId": self.QUOTE_ID, "workflowName": "Quote Request Process"},
                }
            ]
        return await super().dispatch(name, payload)


def test_count_answer_with_a_workflow_name_finishes_the_count(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    # The model misreads the bare answer as a how-to; the chat must not ask it.
    llm = ScriptedLLM([_route("count", stage="Approval"), _route("how_to")])
    dispatcher = TwoWorkflowsDispatcher()
    agent, _store = _agent(llm, dispatcher)

    first = _turn(agent, "how many quotes is waiting for approval ?", [], user_token="Bearer t")
    assert first["reply"].startswith("Which workflow should I count?")
    choices = [b for b in first["chatbot_result"]["text"]["blocks"] if b.get("type") == "choices"]
    assert [i["label"] for i in choices[0]["items"]] == ["Accounts Payable", "Quote Request Process"]

    second = _turn(agent, "Quote Request Process", first["chatbot_result"]["conversation"], user_token="Bearer t")
    assert second["reply"] == "Quote Request Process has 4 tickets in the Approval stage."
    call = [p for name, p in dispatcher.calls if name == "chatbot_ticket_counts"][-1]
    assert call["workflow_id"] == TwoWorkflowsDispatcher.QUOTE_ID


def test_a_bare_workflow_name_is_never_a_how_to(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("how_to")])
    agent, _store = _agent(llm, TwoWorkflowsDispatcher())

    out = _turn(agent, "Quote Request Process", [])
    assert out["reply"].startswith("What would you like to do with Quote Request Process?")


def test_insight_opens_the_ticket(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("insight", search_query="REQ-7")])
    agent, _store = _agent(llm, FakeDispatcher())

    out = _turn(agent, "show me the insight for REQ-7", [])
    assert out["chatbot_result"]["openView"] == {
        "view": "ticket",
        "workflowId": AP_WORKFLOW_ID,
        "instanceId": "77",
    }


def test_report_asks_then_opens_the_report_builder(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("report")] * 3)
    agent, _store = _agent(llm, FakeDispatcher())

    first = _turn(agent, "generate a report", [])
    assert first["reply"] == "Should the report use a workflow or a repository?"
    assert "openView" not in first["chatbot_result"]

    # The fake tenant has one workflow, so choosing "Workflow" picks it and asks what to show.
    second = _turn(agent, "Workflow", first["chatbot_result"]["conversation"])
    assert second["reply"].startswith("What should the report for Accounts Payable show?")
    assert "openView" not in second["chatbot_result"]

    third = _turn(agent, "accounts payable, last month", second["chatbot_result"]["conversation"])
    assert third["chatbot_result"]["openView"] == {
        "view": "reportBuilder",
        "sourceKind": "workflow",
        "sourceId": AP_WORKFLOW_ID,
        "sourceName": "Accounts Payable",
        "prompt": "accounts payable, last month",
    }


def test_dashboard_with_unknown_source_asks_again(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("dashboard")])
    llm.builder_plan = {
        "ready": True,
        "source_kind": "workflow",
        "source_name": "Payroll",
        "prompt": "x",
    }
    agent, _store = _agent(llm, FakeDispatcher())

    out = _turn(agent, "make a dashboard for payroll", [])
    # Nothing opens yet: the chat first asks what the dashboard is built from.
    assert "openView" not in out["chatbot_result"]
    assert out["reply"] == "Should the dashboard use a workflow or a repository?"


def test_payload_active_document_wins(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("search", search_query="APEX"), _route("ask_document")])
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)
    _turn(agent, "find APEX", [])

    picked = {"itemId": PO_ID, "repositoryId": REPO_ID, "name": "PO-6001.pdf", "type": "document"}
    out = _turn(agent, "summarise this one", [], active_document=picked)
    assert out["chatbot_result"]["activeDocument"]["itemId"] == PO_ID
    fetches = [p for name, p in dispatcher.calls if name == "fetch_document_content"]
    assert fetches[-1]["item_id"] == PO_ID


def test_deleted_active_document_is_cleared(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("search", search_query="APEX"), _route("ask_document")])
    dispatcher = FakeDispatcher()
    agent, _store = _agent(llm, dispatcher)
    _turn(agent, "find APEX", [])

    dispatcher.content = None
    out = _turn(agent, "what's the total", [])
    assert "can't open APEX-invoice.pdf" in out["reply"]
    assert out["chatbot_result"]["activeDocument"] is None


def test_router_failure_falls_back_to_keyword_rules(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([RuntimeError("model down"), "not json at all"])
    agent, _store = _agent(llm, FakeDispatcher())

    greeting = _turn(agent, "hello", [])
    assert greeting["reply"].startswith("Hello!")

    out = _turn(agent, "help", [])
    assert "search your tenant" in out["reply"]
    assert "chat" not in llm.calls


def test_router_off_uses_keyword_search_with_top_hit(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "false")
    llm = ScriptedLLM([])
    agent, _store = _agent(llm, FakeDispatcher())

    out = _turn(agent, "APEX", [])
    assert llm.calls == []
    assert len(out["chatbot_result"]["hits"]) == 1
    assert out["chatbot_result"]["activeDocument"]["itemId"] == APEX_ID


def test_confirm_route_needs_a_pending_action(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("confirm"), _route("confirm")])
    agent, _store = _agent(llm, FakeDispatcher())

    none_pending = _turn(agent, "sure go for it", [])
    assert none_pending["reply"] == "There is no action waiting for confirmation."

    pending = _turn(agent, "sure go for it", [], pending_action_id="act-1")
    assert pending["chatbot_result"]["action"]["confirm_request"]["actionId"] == "act-1"


def test_state_is_ignored_for_another_tenant():
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    store = ChatbotStateStore(redis, 3600)
    active = {"item_id": APEX_ID, "name": "APEX-invoice.pdf", "type": "document"}
    asyncio.run(store.save("s1", tenant_id=TENANT, state={"active_document": active}))

    assert asyncio.run(store.get("s1", tenant_id=TENANT))["active_document"]["item_id"] == APEX_ID
    assert asyncio.run(store.get("s1", tenant_id=OTHER_TENANT)) == {}
    assert asyncio.run(redis.ttl("orchestrator:session:s1:chatbot_state")) > 0


def test_decision_from_json_validates():
    assert decision_from_json({"route": "search", "search_query": " APEX  inv "}).search_query == "APEX inv"
    assert decision_from_json({"route": "dance"}) is None
    assert decision_from_json({"route": "list_catalog"}) is None
    assert decision_from_json({"route": "list_catalog", "catalog": "Forms"}).catalog == "forms"


def test_normalize_active_document_accepts_camel_case():
    out = normalize_active_document({"itemId": APEX_ID, "repositoryId": REPO_ID, "name": "A.pdf"})
    assert out["item_id"] == APEX_ID
    assert out["type"] == "document"
    assert normalize_active_document({"type": "document"}) is None


def test_pick_relevant_parts_keeps_header_and_matching_parts():
    header = "INVOICE INV-1 from APEX Ltd"
    filler = ["Terms and conditions paragraph " + str(i) + " " + "x" * 1400 for i in range(20)]
    totals = "Grand total amount due 1,200.00"
    text = "\n\n".join([header, *filler, totals])
    picked = pick_relevant_parts(text=text, chunks=[], question="what is the total amount", budget=4000)
    assert picked.startswith(header)
    assert totals in picked
    assert len(picked) <= 4000 + 10

    small = pick_relevant_parts(text="", chunks=["one", "two"], question="x")
    assert small == "one\n\ntwo"


def test_document_answer_failure_returns_error_reply(monkeypatch):
    from app.chatbot.document_qa import answer_about_document

    async def boom(*_args, **_kwargs):
        raise RuntimeError("down")

    reply, usage = asyncio.run(
        answer_about_document(
            SimpleNamespace(chat_completion=boom),
            question="total?",
            history=[],
            document_name="A.pdf",
            fields={},
            text="Total 1",
            chunks=[],
        )
    )
    assert reply == FALLBACK_ERROR_REPLY
    assert usage is None


class _ContentDB:
    """Just enough of a tenant DB for fetch_document_content."""

    def __init__(self, live: bool):
        self.live = live

    async def fetch(self, query, *args):
        if "information_schema.tables" in query and "starts_with" in query:
            return [{"table_schema": "repository", "table_name": "items_eeeeeeee"}]
        if "information_schema.tables" in query:
            return []
        if "information_schema.columns" in query:
            return [
                {"column_name": name, "data_type": "text", "udt_name": "text"}
                for name in ("id", "ifilename", "vendor", "ocr_text", "filepath", "isdeleted")
            ]
        return []

    async def fetchrow(self, query, *args):
        if not self.live:
            return None
        if "SELECT 1 AS present" in query:
            return {"present": 1}
        if "AS deleted" in query:
            return {"deleted": "0"}
        return {
            "id": APEX_ID,
            "ifilename": "APEX-invoice.pdf",
            "vendor": "APEX Ltd",
            "ocr_text": "Total 1,200.00",
            "filepath": "/blob/secret/path",
            "isdeleted": "0",
        }


class _Chunks:
    def __init__(self):
        self.asked: list[str] = []

    async def get_chunks_for_item(self, item_id, *, limit):
        self.asked.append(item_id)
        return ["chunk one"]


def test_fetch_document_content_reads_live_row_and_hides_paths():
    chunks = _Chunks()
    out = asyncio.run(
        fetch_document_content(_ContentDB(live=True), chunks, item_id=APEX_ID, repository_id=REPO_ID)
    )
    assert out["fields"] == {"ifilename": "APEX-invoice.pdf", "vendor": "APEX Ltd"}
    assert out["text"] == "Total 1,200.00"
    assert out["chunks"] == ["chunk one"]
    assert "filepath" not in out["fields"]


def test_fetch_document_content_skips_items_not_in_this_tenant():
    chunks = _Chunks()
    out = asyncio.run(
        fetch_document_content(_ContentDB(live=False), chunks, item_id=APEX_ID, repository_id=REPO_ID)
    )
    assert out is None
    assert chunks.asked == [], "vector chunks are not read for an item outside the tenant"


def test_history_keeps_last_turns_only():
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    manager = ContextManager(redis, 3600, ezofis_client=SimpleNamespace())

    async def run():
        for index in range(MAX_HISTORY_TURNS + 5):
            await manager.append_turn("s-long", "user", f"m{index}")
        return await manager.get_history("s-long")

    history = asyncio.run(run())
    assert len(history) == MAX_HISTORY_TURNS
    assert history[-1]["content"] == f"m{MAX_HISTORY_TURNS + 4}"


def test_chat_endpoint_keeps_active_document_between_requests(client, monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("search", search_query="APEX"), _route("ask_document")])
    monkeypatch.setattr(client.app.state.llm_adapter, "chat_completion", llm.chat_completion)
    dispatcher = client.app.state.dispatcher
    fetched: list[dict] = []

    async def empty(**kwargs):
        return []

    async def metadata(**kwargs):
        return [_doc_hit(APEX_ID, "APEX-invoice.pdf"), _doc_hit(APEX_OLD_ID, "APEX-old.pdf")]

    async def content(**kwargs):
        fetched.append(kwargs)
        return {"fields": {"Vendor": "APEX Ltd"}, "text": "Total 1,200.00", "chunks": []}

    for name in ("search_repo_rag", "search_tickets", "search_comments"):
        dispatcher._implementations[name] = empty
    dispatcher._implementations["search_repo_metadata"] = metadata
    dispatcher._implementations["fetch_document_content"] = content

    def post(message):
        response = client.post(
            "/chat",
            json={
                "session_id": "s-router-endpoint",
                "intent": "chatbot",
                "message": message,
                "payload": {"tenantId": TENANT},
            },
        )
        assert response.status_code == 200, response.text
        return response.json()

    first = post("get me the apex invoice")
    assert len(first["chatbot_result"]["hits"]) == 1
    assert first["chatbot_result"]["activeDocument"]["itemId"] == APEX_ID

    second = post("what's the total on it?")
    assert second["reply"] == "The total is 1,200.00."
    assert fetched[-1]["item_id"] == APEX_ID
    assert fetched[-1]["tenant_id"] == TENANT


def test_plain_upload_with_a_file_asks_what_to_do(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("upload")])
    agent, _store = _agent(llm, FakeDispatcher())
    upload = {"file_name": "sample.pdf", "content_base64": "JVBERi0=", "content_type": "application/pdf"}

    out = _turn(agent, "need to upload the file", [], upload_file=upload)
    assert out["reply"] == "I've got sample.pdf. What would you like me to do with it?"
    labels = [i["label"] for b in out["chatbot_result"]["text"]["blocks"] if b.get("type") == "choices"
              for i in b["items"]]
    assert labels == ["Upload it to a repository", "Start a workflow with it", "Give me an insight", "Summarise it"]


def test_missing_stage_lists_the_real_stages_with_counts():
    from app.chatbot.builders import count_reply

    counts = {"ok": True, "inbox": 1, "sent": 0, "completed": 0,
              "stages": [{"name": "Pricing", "count": 1}, {"name": "Sales Review", "count": 0}]}
    reply = count_reply("Quote Request Process", counts, "Approval")
    assert reply.startswith('I couldn\'t find a stage called "Approval" in Quote Request Process.')
    assert "Pricing 1, Sales Review 0" in reply and "1 tickets" in reply
    # A stage with the same word stem counts as the one asked for.
    staged = {**counts, "stages": [{"name": "Quote Approver", "count": 2}]}
    assert count_reply("Quote Request Process", staged, "Approval") == \
        "Quote Request Process has 2 tickets in the Quote Approver stage."
