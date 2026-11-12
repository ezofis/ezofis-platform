"""LLM router: one model call decides what a Chatbot message needs.

Users phrase things in endless ways, so the route comes from the model, not
from keyword lists. The route can change on every message: search, then talk
about the file, then search again, all in one conversation.

`route_message` returns None when the model is off, fails, or answers with
something unusable. The agent then falls back to the keyword rules.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, Optional

from app.chatbot.query_rewrite import CatalogKind
from app.chatbot.search_plan import KEYWORD_PRESET_ID, _parse_json_object
from app.llm.adapter import LLMAdapter
from app.llm.model_presets import resolve_preset_overrides

logger = logging.getLogger("orchestrator.chatbot.router")

ROUTES = frozenset(
    {
        "search",
        "ask_document",
        "chat",
        "how_to",
        "run_agent",
        "action",
        "list_catalog",
        "confirm",
        "help",
        "clarify",
        "count",
        "insight",
        "report",
        "dashboard",
        "upload",
        "pick",
        "records",
    }
)
_CATALOGS: dict[str, CatalogKind] = {
    "repositories": "repositories",
    "repository": "repositories",
    "workflows": "workflows",
    "workflow": "workflows",
    "forms": "forms",
    "form": "forms",
}
_HISTORY_TURNS = 10
_HISTORY_CHARS = 300

_SYSTEM = (
    "You route messages for the EZOFIS Chatbot, which searches one company's documents, "
    "workflow tickets and comments, answers questions about a document it found, and "
    "proposes actions. Read the message with the recent history and the active document. "
    "Reply with ONLY JSON, no markdown: "
    '{"route":"search|ask_document|chat|how_to|run_agent|action|list_catalog|confirm|help|clarify|'
    'count|insight|report|dashboard|upload|records",'
    '"search_query":"","catalog":null,"agent":null,"workflow":null,"stage":null,"supplier":null,"repository":null,"upload_type":null,'
    '"file":null,"question":null,"start_workflow":false,"how_many":false,"reply":null}.\n'
    "start_workflow: true when the user wants to start, raise or submit a workflow, ticket or "
    "request, in any wording or spelling, also when they want to put, upload or attach a file "
    "into a workflow (upload my file to workflow, start a workflow with it, raise a ticket "
    "with this, submit this invoice to AP), with route action. Never ask which workflow in "
    "reply: the assistant asks that itself. Uploading a file to a repository or folder is "
    "not start_workflow. "
    "workflow is the workflow name when given.\n"
    "how_many: true when the user asks how many or the number of something.\n"
    "Conversation about files:\n"
    "- recent_files are the files the assistant showed last, numbered from 1; active_document "
    "is the one being talked about, and its facts are values read from it (PO number, "
    "supplier, invoice number, amount, date).\n"
    "- file: when the message refers to one of recent_files that is not the active one (the "
    "second one, number 3, the other one, the Bluepeak one, open INV-2026-7003.pdf), its exact "
    "name from recent_files. Otherwise null. With a question about it the route is "
    "ask_document; with only a choice (the second one, open the other one, switch to it) the "
    "route is pick.\n"
    "- previous_file is the file talked about before the active one. Go back, the previous "
    "one, the one before, the earlier file → file is previous_file (pick, or ask_document with "
    "a question). The first one / the second one count from recent_files.\n"
    "- Values of this file: resolve this supplier, its PO, the same amount, the invoice number "
    "from active_document.facts and put that value in search_query (find the PO for this "
    "invoice → search with the PO number from facts; other invoices from this supplier → "
    "search with the supplier name).\n"
    "- question: when a search message also asks something about the file to find (what is "
    "the amount on INV-2026-7003, when is the PO-70002 invoice due, who is the supplier of "
    "INV-1001), the question in the user's words; otherwise null.\n"
    "Routes:\n"
    "- pick: the user chooses one of recent_files to talk about next, with no question yet. "
    "file is its exact name.\n"
    "- search: the user wants to find or open a file, document, invoice, PO, ticket, request "
    "or comment. search_query is only the value to look for (a name, number or keyword such "
    "as APEX, INV-2026-6001, REQ-12), without words like find, search, document, file, the, "
    "from. Resolve references from history. A request for a different file than the active "
    "one is a search, unless it is one of recent_files (then pick or ask_document with file). "
    "Search whenever the message contains any specific value: a name, "
    "number, amount, date, code or keyword. An amount on its own (5,203.65 or the invoice "
    "with total 5,203.65) is a search with search_query 5,203.65. A date on its own is a "
    "search. Only a bare type word with no value at all (the invoice, a file, my documents, "
    "find it, that request, invoice amount) is clarify, not search.\n"
    "- ask_document: a question about the content or details of the active document "
    "(amount, date, vendor, who approved it, what it says), or of the recent file named in "
    "file. Follow-up questions (and the total?, what about the due date, who sent it) stay "
    "ask_document. A request to summarise or classify the file is run_agent when that agent "
    "is listed. Use it only when active_document is not null or file is set.\n"
    "- chat: greetings, thanks, goodbyes (bye, see you), small talk, and general questions "
    "about business terms (what is a GRN). Also anything off-topic, such as weather, jokes "
    "or writing code.\n"
    "- how_to: how to do something in EZOFIS, what the process is, or what an AI agent "
    "does and how it works (how do I generate a report, how does the AP agent work, how "
    "do I upload a ticket, what does the OCR agent do). Not a question about the content "
    "of a specific file. Any question starting with how do I, how can I or how to is "
    "how_to, also about passwords, login or settings.\n"
    "- run_agent: run one of the agents listed in agents on the active document, only "
    "when the user asks for it by name (summarise it, give me a summary). A question such "
    "as what is this document about or what is its date is ask_document. agent is that "
    "agent's name. Use it when active_document is not "
    "null or has_attachment is true; otherwise clarify.\n"
    "- upload: the user wants to store, upload, put, save or file a document in a repository "
    "or folder, in any wording or spelling (upalod this, put it in AP, save to the right "
    "repo). repository is the repository name if given. upload_type is index (fill the "
    "fields / with index), intelligent (classify, auto, let the AI pick the repository, the "
    "relevant repository) or quick (just upload, no fields) when they say so, otherwise null.\n"
    "- action: start a workflow or ticket (start_workflow true; also with an attached file, "
    "has_attachment is true, or when the file is still to come), or create a user. Any "
    "message that says workflow, ticket or request with a file (start a workflow using this, "
    "strat workflow with this file) is start_workflow true, typos included. Only a name alone "
    "(Accounts Payable) with a file is clarify with reply asking whether to upload it to a "
    "repository or start a workflow.\n"
    "- list_catalog: list or count all repositories, workflows or forms, or check whether one "
    "exists by name. How many workflows or repositories there are (how many workflows are "
    "available, number of repositories) is list_catalog with how_many true: it is about the "
    "workflows or repositories themselves, never their tickets or files. "
    'catalog is "repositories", "workflows" or "forms". search_query is the name '
    "when the user asks about a specific one, otherwise empty. Example: do we have a "
    'repository called Accounts Payable → {"route":"list_catalog","catalog":"repositories",'
    '"search_query":"Accounts Payable"}. This is never a file search.\n'
    "- count: how many tickets, requests or files (not how many workflows or repositories "
    "exist: that is list_catalog), in total or in a stage (how many tickets in the AP "
    "workflow, how many are in Approval, how many are pending). workflow is the workflow name "
    "the user gives or that history makes clear, otherwise null. stage is the stage name, "
    "otherwise null; pending approvals, waiting for approval or awaiting review mean the stage "
    "Approval / Review (not the user's own inbox, which is only pending with me or my inbox). supplier: when they count invoices or documents of a supplier or "
    "vendor (how many invoices from APEX), its name; when they mean the active document's "
    "supplier (how many invoices from this supplier), ACTIVE. repository: when they count "
    "files in a repository or folder (how many files in Invoices), its name. Tickets pending "
    "with me or in my inbox are a count too. A count is never a search, and a stage name "
    "that may not exist is still a count.\n"
    "- records: a data question over many invoices, records or documents with a condition or a "
    "sum: due dates (due in 12 days, due this week, overdue, past due), amounts (above 5000, "
    "below 1000, more than), totals (total amount of Apex invoices, how much is due this "
    "month), lists with such a condition (show unpaid invoices from Bluepeak), any list of "
    "several invoices or bills of a supplier (show invoices from Bluepeak, list all Apex "
    "invoices, all bills from Nexus; plural = a list, while find the Bluepeak invoice = one "
    "file = search), or what the "
    "documents of a named party say (what do Apex's invoices say about payment terms). Not a "
    "count of tickets per workflow or stage (that is count), not finding one file (search).\n"
    "- insight: the user wants the AI insight of a ticket or request. search_query is the "
    "ticket's request number or value if given, otherwise empty. workflow as for count.\n"
    "- report: the user wants a report built (generate a report of AP invoices last month).\n"
    "- dashboard: the user wants a dashboard built (make a dashboard for Accounts Payable).\n"
    "Follow-ups: when the assistant's last message asked a question for a count, insight, "
    "report, dashboard or upload, an answer to it (a workflow name, a period, yes) continues "
    "that same route.\n"
    "- confirm: the user agrees to run the pending action. Only when has_pending_action is true.\n"
    "- help: the user asks what the bot can do.\n"
    "- clarify: the message is unclear or random text, it names a kind of document without "
    "saying which one, it says yes/ok when has_pending_action is false, or it refers to a "
    "document when active_document is null and has_attachment is false. reply is one short, friendly question that says "
    "what would help, with an example. Examples: the invoice → Which invoice do you mean? You "
    "can give me an invoice number, supplier, amount or date, for example INV-2026-6001. "
    "find it (nothing found yet) → What should I look for? Give me a file name, number or "
    "keyword. asdf 123 → Sorry, I didn't get that. Could you tell me what you're looking for? "
    "Never mention request numbers or ids in reply.\n"
    "The message may have spelling mistakes (invioce, waht, hellow): read it as meant, but "
    "keep names, numbers and codes in search_query exactly as typed. "
    "Never invent ids or file names. Do not answer the question yourself."
)


def router_instructions() -> str:
    """The router's instructions: skills/chatbot-router/SKILL.md (+ rules/*.mdc) when present,
    so they can be changed without touching code; otherwise the copy above."""
    try:
        from app.agent_skills.loader import get_skill

        text = get_skill("chatbot-router").system_prompt.strip()
        if text:
            return text
    except Exception:
        logger.info("chatbot_router_skill_missing")
    return _SYSTEM


@dataclass(frozen=True)
class RouteDecision:
    route: str
    search_query: str = ""
    catalog: Optional[CatalogKind] = None
    agent: str = ""
    reply: str = ""
    usage: Optional[dict] = None
    workflow: str = ""
    stage: str = ""
    supplier: str = ""
    repository: str = ""
    upload_type: str = ""
    file: str = ""
    question: str = ""
    # The user wants to start a workflow (also: put a file into one).
    start_workflow: bool = False
    # The user asks how many (of the workflows, repositories, tickets, files...).
    how_many: bool = False


def _history_snippet(history: list[dict[str, str]]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for item in (history or [])[-_HISTORY_TURNS:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        content = str(item.get("content") or "").strip()
        if role and content:
            out.append({"role": role, "content": content[:_HISTORY_CHARS]})
    return out


def _active_summary(active_document: Optional[dict[str, Any]]) -> Optional[dict[str, str]]:
    if not active_document:
        return None
    summary: dict[str, Any] = {
        "name": str(active_document.get("name") or ""),
        "type": str(active_document.get("type") or ""),
        "request_no": str(active_document.get("request_no") or ""),
    }
    facts = active_document.get("facts")
    if isinstance(facts, dict) and facts:
        summary["facts"] = {str(k): str(v)[:120] for k, v in list(facts.items())[:12]}
    return summary


def _recent_summary(recent_files: Optional[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for number, item in enumerate(recent_files or [], start=1):
        if not isinstance(item, dict) or not item.get("name"):
            continue
        out.append(
            {
                "number": number,
                "name": str(item.get("name") or ""),
                "repository": str(item.get("repository") or ""),
            }
        )
        if len(out) >= 10:
            break
    return out


def decision_from_json(
    data: dict[str, Any],
    *,
    usage: Optional[dict] = None,
    agents: Optional[set[str]] = None,
) -> Optional[RouteDecision]:
    route = str(data.get("route") or "").strip().lower()
    if route not in ROUTES:
        return None
    query = " ".join(str(data.get("search_query") or "").split())[:200]
    catalog = _CATALOGS.get(str(data.get("catalog") or "").strip().lower())
    reply = str(data.get("reply") or "").strip()[:500]
    agent = str(data.get("agent") or "").strip().lower()
    if route == "list_catalog" and catalog is None:
        return None
    if route == "run_agent" and (not agent or (agents is not None and agent not in agents)):
        return None
    workflow = " ".join(str(data.get("workflow") or "").split())[:120]
    stage = " ".join(str(data.get("stage") or "").split())[:120]
    supplier = " ".join(str(data.get("supplier") or "").split())[:120]
    repository = " ".join(str(data.get("repository") or "").split())[:120]
    upload_type = str(data.get("upload_type") or "").strip().lower()
    if upload_type not in ("index", "intelligent", "quick"):
        upload_type = ""
    file = " ".join(str(data.get("file") or "").split())[:255]
    question = " ".join(str(data.get("question") or "").split())[:500]
    if route == "pick" and not file:
        return None
    return RouteDecision(
        start_workflow=data.get("start_workflow") is True,
        how_many=data.get("how_many") is True,
        file=file,
        question=question,
        route=route,
        search_query=query,
        catalog=catalog,
        agent=agent,
        reply=reply,
        usage=usage,
        workflow=workflow,
        stage=stage,
        supplier=supplier,
        repository=repository,
        upload_type=upload_type,
    )


async def route_message(
    llm: LLMAdapter,
    *,
    message: str,
    history: list[dict[str, str]],
    active_document: Optional[dict[str, Any]],
    has_pending_action: bool,
    agents: Optional[list[dict[str, str]]] = None,
    has_attachment: bool = False,
    recent_files: Optional[list[dict[str, Any]]] = None,
    previous_file: str = "",
) -> Optional[RouteDecision]:
    payload = {
        "message": message,
        "history": _history_snippet(history),
        "active_document": _active_summary(active_document),
        "recent_files": _recent_summary(recent_files),
        "previous_file": previous_file or None,
        "has_pending_action": has_pending_action,
        "has_attachment": has_attachment,
        "agents": agents or [],
    }
    overrides = resolve_preset_overrides(KEYWORD_PRESET_ID) or {}
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": router_instructions()},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            **overrides,
        )
    except Exception:
        logger.warning("chatbot_router_failed")
        return None
    data = _parse_json_object(str(result.get("content") or ""))
    if not data:
        logger.warning("chatbot_router_unparsed")
        return None
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    decision = decision_from_json(
        data, usage=usage, agents={a["agent"] for a in agents or []}
    )
    if decision is None:
        logger.warning("chatbot_router_invalid_route")
    return decision
