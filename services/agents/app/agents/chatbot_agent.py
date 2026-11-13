"""Chatbot agent — search, talk about the found document, and confirm-gated actions.

Each message is routed by one LLM call (app/chatbot/router.py): search, a
question about the active document, general chat, an action, a catalog list,
confirm, help or clarify. The route can change on every message. When the
router is off or fails, the keyword rules below decide instead.

A search shows only the top hit, which becomes the active document for the
conversation (app/chatbot/session_state.py).
"""
from __future__ import annotations

import asyncio
import difflib
import base64
import binascii
import logging
import re
import time
from dataclasses import dataclass, field, replace
from datetime import date
from typing import Any, Awaitable, Callable, Optional

from app.chatbot.actions import validate_propose_action
from app.chatbot.agent_catalog import get_agent, router_catalog
from app.chatbot.builders import count_reply, find_source, plan_builder
from app.chatbot.counts import (
    Period,
    asks_pending_with_me,
    cannot_count_reply,
    parse_period,
    unsupported_filter,
)
from app.chatbot import run_mode as modes
from app.chatbot.report_wizard import auto_save_turn, wizard_turn
from app.chatbot.safety import fix_typos, security_refusal
from app.chatbot.help_center import HELP_CENTER_REPLY, help_center_blocks
from app.chatbot.hide_request_no import hide_request_numbers
from app.chatbot.step_answer import choose_option
from app.chatbot.answer import answer_blocks, ask_blocks, compose_ask_answer, compose_records_answer
from app.chatbot.focus import focus_from_records, resolve_followup
from app.chatbot.question_plan import plan_from_rules, plan_question
from app.chatbot.failures import failure_reply
from app.chatbot.json_text import flatten_fields, looks_like_json
from app.chatbot import dashboard_flow as dash
from app.chatbot.dashboard_flow import DASHBOARD_EVENTS, details_from_request
from app.chatbot.upload_flow import (
    UPLOAD_OR_WORKFLOW,
    detect_type,
    fields_summary,
    is_yes,
    parse_field_changes,
    upload_or_workflow_question,
    wants_other_repository,
    wants_ai_to_pick,
    find_repository,
    folder_from_text,
    is_cancel,
    classified_options,
    classified_question,
    pick_classified,
    repository_question,
    type_question,
    wants_upload,
)
from app.chatbot.document_qa import answer_about_document, attachment_insight, chat_reply
from app.chatbot.format_blocks import format_search_blocks
from app.chatbot.intent_gate import classify_chatbot_intent
from app.chatbot.nl_actions import (
    extract_action_with_llm,
    looks_like_action,
    looks_like_confirm,
)
from app.chatbot.query_rewrite import (
    CatalogKind,
    catalog_label,
    catalog_tool_name,
    detect_catalog_list,
)
from app.chatbot.router import RouteDecision, route_message
from app.chatbot.search_scope import classify_search_scope
from app.chatbot.session_state import (
    ChatbotStateStore,
    active_document_from_hit,
    normalize_active_document,
)
from app.chatbot.search_plan import (
    SearchPlan,
    continue_from_history,
    friendly_search_reply,
    merge_usage,
    plan_document_ticket_search,
    search_llm_enabled,
    tools_for_plan,
)
from app.core.dispatcher import Dispatcher, ToolExecutionError, ToolNotFoundError
from app.core.pending_actions import PendingActionStore
from app.global_search.merge import build_result
from app.global_search.runner import run_global_search
from app.global_search.sql_search import normalize_query
from app.global_search.types import GlobalSearchResult, SearchHit
from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot_agent")

_NO_ACTIVE_DOCUMENT_REPLY = (
    "Which document do you mean? Search for it first, for example: find invoice INV-1001."
)
_NO_PENDING_ACTION_REPLY = "There is no action waiting for confirmation."
# Files read when counting one supplier's documents.
_SUPPLIER_COUNT_LIMIT = 200
_COUNT_WORDS_RE = re.compile(r"\b(how many|count|number of|total number)\b", re.I)
# "Any other documents like this?", "same PO no", "more files with the same supplier".
_MORE_LIKE_RE = re.compile(
    r"\b(other|another|more|similar|any\s+else|anything\s+else)\b.{0,40}"
    r"\b(documents?|docs?|files?|invoices?|ones?|like\s+(this|that|it)|same)\b"
    r"|\bsame\s+(po|p\.o\.?|purchase\s+order|supplier|vendor|invoice|number|no)\b"
    r"|\b(like|similar\s+to)\s+(this|that|it)\b"
    r"|\b(the\s+)?(others|rest)\b|\b(show|list|see)\b.{0,15}\b(them|all|other\s+ones)\b",
    re.I,
)
_INSIGHT_WORDS_RE = re.compile(
    r"\b(insights?|insite|insigt|insgiht|inisght|key points|takeaways?|analy[sz]e|analysis)\b", re.I
)
_GENERIC_SEARCH_WORDS = frozenset(
    "the and for from with invoice invoices file files document documents doc docs pdf bill "
    "bills receipt find show get this that one any our all latest".split()
)
_QUESTION_START_RE = re.compile(
    r"^\s*(what(?:'s| is| are| was)?|who(?:'s| is)?|when(?:'s| is| was)?|which|where|how much|is|are|does|did|has)\b",
    re.I,
)


def _exact_name_first(hits: list, query: str) -> list:
    """INV-2026-7003.pdf before INV-2026-7003_Bundle 1.pdf when the user typed INV-2026-7003."""
    wanted = (query or "").strip().casefold()
    if not wanted:
        return list(hits)

    def rank(hit: Any) -> int:
        if str(getattr(hit, "type", "") or getattr(hit, "entity_type", "") or "").lower() not in {
            "document", "documents",
        }:
            return 1
        name = str(getattr(hit, "ifileName", "") or getattr(hit, "name", "") or "").strip().casefold()
        stem = name.rsplit(".", 1)[0] if "." in name else name
        if stem == wanted or name == wanted:
            return 0
        return 1

    return sorted(hits, key=rank)


_SAME_PO_RE = re.compile(r"\b(po|p\.o\.?|purchase\s+order)\b", re.I)
_PO_CODE_RE = re.compile(r"\bPO[-\s]?\d{3,}\b", re.I)


def _fact_kind(field_name: str) -> str:
    """'supplier' or 'po' for a field name such as 'Supplier Name' / 'PO Number'; '' otherwise."""
    # Field names come as "Supplier Name", "SupplierName", "supplier_name" or "suppliername".
    split = re.sub(r"([a-z])([A-Z])", r"\1 \2", re.sub(r"(PO)([A-Z][a-z])", r"\1 \2", field_name))
    words = set(re.findall(r"[a-z]+", split.lower()))
    flat = re.sub(r"[^a-z]", "", field_name.lower())
    not_a_name = ("address", "gst", "tax", "email", "phone", "code", "number", "vat", "bank", "account")
    if any(x in flat for x in ("supplier", "vendor", "seller")) and not any(x in flat for x in not_a_name) and not (
        flat.endswith(("id", "no")) or words & {"id", "no"}
    ):
        return "supplier"
    is_po = (
        "po" in words
        or "purchaseorder" in flat
        or re.fullmatch(r"po(number|no|num|ref|reference|id)?", flat) is not None
    )
    if is_po and not any(x in flat for x in ("date", "amount", "total", "line", "qty", "quantity")):
        return "po"
    return ""


_SAME_SUPPLIER_RE = re.compile(r"\b(supplier|vendor|company)\b", re.I)
_SUPPLIER_FIELD_HINTS = ("supplier", "vendor", "seller", "from")
_STAGE_IN_TEXT_RE = re.compile(r"\b(?:in|at)\s+(?:the\s+)?([A-Za-z0-9][A-Za-z0-9 ]{0,40}?)\s+(?:stage|step)\b", re.I)


def _stage_from_text(text: str) -> str:
    m = _STAGE_IN_TEXT_RE.search(text or "")
    return m.group(1).strip() if m else ""


_WORKFLOW_KIND_RE = re.compile(r"\bworkflows?\b", re.I)
_REPOSITORY_KIND_RE = re.compile(r"\b(repository|repositories|repo|repos|folder|folders)\b", re.I)


# "i need a file with Laptop Bundle", "find the document about APEX": a file search.
_FILE_REQUEST_RE = re.compile(
    r"\b(?:need|want|find|get|show|give|looking for|look for|search(?: for)?|open|fetch|where(?:'s| is| are))\b"
    r".*?\b(?:files?|documents?|docs?|pdfs?|attachments?)\b\s+"
    r"(?:with|about|named|called|containing|contains|for|on|of|regarding|mentioning|related to|"
    r"that (?:has|have|contains?|mentions?|says?))\s+(.+)$",
    re.I,
)
# Words that really mean upload, a workflow or another action (then the router decides).
_ACTION_WORDS_RE = re.compile(
    r"\b(upload|uplod|upalod|attach|store|save|put|workflow|ticket|start|create|add|user|dashboard|"
    r"report|repository|repo|folder|insight|summar\w*|how many|count|hi|hello|hey|thanks|thank you)\b",
    re.I,
)


# A new request rather than an answer to "Which workflow should I count?".
_NOT_AN_ANSWER_RE = re.compile(
    r"\b(start|upload|create|dashboard|report|insight|summar\w*|find|search|show|open|how do|how can|how to)\b",
    re.I,
)

# Routes the model sometimes picks for a plain name ("Quote Request Process" -> how_to).
_MISREAD_ROUTES = ("how_to", "chat", "help")


def _file_search_query(text: str, *, has_attachment: bool) -> str:
    """The value to look for when the message asks for a file ("i need a file with X").
    '' when it is something else, or a file is attached."""
    if has_attachment:
        return ""
    match = _FILE_REQUEST_RE.search(" ".join((text or "").split()))
    return match.group(1).strip(" \"'“”‘’.?!") if match else ""


def _is_bare_name(text: str) -> bool:
    """A short name on its own, no question and no action word (a title or product name)."""
    raw = " ".join((text or "").split()).strip(" .!")
    words = raw.split()
    return (
        2 <= len(words) <= 8
        and "?" not in raw
        and not _ACTION_WORDS_RE.search(raw)
        and any(ch.isalpha() for ch in raw)
    )


def _source_kind_from_text(text: str) -> str:
    wf = bool(_WORKFLOW_KIND_RE.search(text or ""))
    repo = bool(_REPOSITORY_KIND_RE.search(text or ""))
    if wf == repo:
        return ""
    return "workflow" if wf else "repository"


def _catalog_sources(hits: list[dict]) -> list[dict]:
    """Workflows and repositories as {kind, id, name}, each once (one per name, too, so a
    list never shows the same name twice)."""
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for hit in hits:
        source = find_source([hit], "", str(hit.get("name") or hit.get("entity_name") or ""))
        if not source or source["kind"] not in ("workflow", "repository"):
            continue
        by_id = (source["kind"], "id:" + source["id"].lower())
        by_name = (source["kind"], "name:" + " ".join(source["name"].lower().split()))
        if by_id in seen or by_name in seen:
            continue
        seen.update({by_id, by_name})
        out.append(source)
    return out


def _match_sources(text: str, sources: list[dict], kind: str = "") -> list[dict]:
    """Sources the text names: the whole answer first, then names inside it (longest first)."""
    lowered = " ".join((text or "").lower().split())
    pool = [src for src in sources if not kind or src["kind"] == kind]
    exact = [src for src in pool if src["name"].lower() == lowered]
    if exact:
        return exact
    found = [
        src
        for src in sorted(pool, key=lambda item: len(item["name"]), reverse=True)
        if re.search(rf"(?<![\w]){re.escape(src['name'].lower())}(?![\w])", lowered)
    ]
    if found:
        longest = len(found[0]["name"])
        return [src for src in found if len(src["name"]) == longest]
    # Close spelling of a whole name (acounts payable -> Accounts Payable).
    close = difflib.get_close_matches(lowered, [src["name"].lower() for src in pool], n=1, cutoff=0.85)
    if close:
        return [src for src in pool if src["name"].lower() == close[0]]
    # A misspelt name inside a sentence ("start the workflow accounst payable").
    words = re.findall(r"[a-z0-9]+", lowered)
    scored: list[tuple[float, dict]] = []
    for src in pool:
        target = " ".join(re.findall(r"[a-z0-9]+", src["name"].lower()))
        size = len(target.split())
        if len(target) < 6 or not size:
            continue
        best = max(
            (
                difflib.SequenceMatcher(None, " ".join(words[i:i + size]), target).ratio()
                for i in range(0, max(len(words) - size + 1, 0))
            ),
            default=0.0,
        )
        if best >= 0.85:
            scored.append((best, src))
    if not scored:
        return []
    top = max(score for score, _ in scored)
    return [src for score, src in scored if score == top]


# The AP agent's own step ("AP AGENT 1"): said in plain words, not by its step name.
_AP_AGENT_STAGE_RE = re.compile(r"\bap[\s_-]*agent\b", re.I)
# A document number inside a file name (INV-2026-7002_Laptop_v3.pdf -> INV-2026-7002).
_DOC_NUMBER_RE = re.compile(r"[A-Z]{2,5}-\d{2,}(?:-\d+)*", re.I)
# Several invoices or bills (a list or a question across them), not one named file.
_PLURAL_INVOICES_RE = re.compile(r"\b(invoices|bills)\b", re.I)
# A data question about invoices or bills (not purchase orders).
_INVOICE_WORD_RE = re.compile(r"\binvoices?\b|\bbills?\b", re.I)
# What the web app sends when the user attaches a file and presses Send without typing.
_ATTACHED_ONLY_TEXT = "(attached a file)"
# "How many workflows are there?" / "number of repositories": the workflows or repositories
# themselves, not the tickets or files inside them.
_CATALOG_COUNT_RE = re.compile(
    r"\b(?:how many|number of|count of|count the|total number of|total)\s+"
    r"(?:the\s+|our\s+|my\s+|all\s+)?(workflows?|repositor(?:y|ies)|repos?)\b"
    r"(?!\s+(?:tickets?|requests?|files?|documents?|items?|invoices?|records?)\b)",
    re.I,
)
# "Upload my file to a workflow" / "attach this to a new request": start a workflow with it.
_FILE_TO_WORKFLOW_RE = re.compile(
    r"\b(?:upload|attach|add|put|send|submit|use)\s+(?:my\s+|the\s+|this\s+|that\s+|a\s+|an\s+)?"
    r"(?:files?|documents?|docs?|attachments?|invoices?|pdfs?|it|this|that)\s+"
    r"(?:to|into|in|with|for|on)\s+(?:a\s+|an\s+|the\s+|my\s+|new\s+)*(?:[a-z]+\s+){0,3}?"
    r"(?:workflows?|requests?|tickets?)\b",
    re.I,
)
_REQUEST_EVENTS = frozenset({"request_form_ready", "request_submitted", "request_submit_failed"})
_START_WORKFLOW_RE = re.compile(r"\b(workflow|ticket|request|start|initiate|raise|submit)\b", re.I)
_STATUS_RE = re.compile(
    r"\b(check status|status|what happened|what'?s happening|where is (it|my|the)|progress|"
    r"what'?s next|what next|current stage|which stage|update on)\b",
    re.I,
)
_REQUEST_NO_RE = re.compile(r"\b[A-Za-z]{2,6}-\d{1,8}\b(?!-)")
_START_WORKFLOW_INTENT_RE = re.compile(
    r"\b(start|initiate|raise|launch|begin|create|submit|new|need)\b[^.?!]{0,30}\b(workflows?|requests?|tickets?)\b",
    re.I,
)
_CREATE_USER_RE = re.compile(r"\b(create|add|invite)\s+(a\s+)?(new\s+)?user\b", re.I)
_UPLOAD_EVENTS = frozenset({"upload_done", "upload_classified", "upload_fields_ready", "upload_index_failed"})
_WORKFLOW_WORDS_RE = re.compile(r"\b(workflow|ticket|request|start|initiate|raise)\b", re.I)


def _is_repository_upload(text: str) -> bool:
    """An upload of the attached file to a repository (not starting a workflow with it)."""
    return wants_upload(text) and not _WORKFLOW_WORDS_RE.search(fix_typos(text or ""))


_SEARCH_VERB_RE = re.compile(r"\b(find|search|show|open|get|look|pull|fetch)\b", re.I)
# Repositories checked for an exact supplier count.
_SUPPLIER_REPO_LIMIT = 15
_STAGE_FILLER = frozenset({"in", "the", "stage", "step", "please", "and", "what", "about", "how", "many"})


def _asked_about_stage(history: list[dict]) -> bool:
    """The last bot message was about stages (listed or asked for one)."""
    for item in reversed(history or []):
        if isinstance(item, dict) and item.get("role") == "assistant":
            return "stage" in str(item.get("content") or "").lower()
    return False


def _stage_words(text: str) -> str:
    words = [w for w in re.findall(r"[A-Za-z0-9]+", text or "") if w.lower() not in _STAGE_FILLER]
    return " ".join(words)[:80]
_SUMMARY_WORDS_RE = re.compile(r"\b(summar\w*|overview|ai summary)\b", re.I)
_HOW_TO_RE = re.compile(r"^\s*(how (do|can|should) (i|we|you)|how to)\b", re.I)
_BARE_TYPE_WORDS = frozenset(
    {
        "invoice", "invoices", "file", "files", "document", "documents", "doc",
        "docs", "po", "pos", "purchase order", "receipt", "receipts", "ticket",
        "tickets", "request", "requests", "report", "bill", "bills", "contract",
        "contracts", "it", "that", "this",
    }
)


def _which_one_reply(word: str) -> str:
    kind = (word or "file").strip().lower().rstrip("s") or "file"
    if kind in {"it", "that", "this", "doc"}:
        kind = "file"
    article = "an" if kind[:1] in "aeiou" else "a"
    return (
        f"Which {kind} do you mean? Give me {article} {kind} number, supplier, amount or date, "
        "for example INV-2026-6001."
    )
_CLARIFY_DEFAULT_REPLY = (
    "Could you tell me a bit more? For example, a file name, an invoice number or a supplier."
)


@dataclass
class _TurnContext:
    session_id: str
    tenant_id: str
    specific_id: str
    workspace_id: str
    history: list[dict[str, str]]
    recent_hits: list[dict]
    upload_file: Optional[dict]
    pending_action_id: str
    active: Optional[dict]
    state: dict = field(default_factory=dict)
    # True when the file came with this message (not one remembered from earlier).
    attachment_is_new: bool = False
    # Signed-in user's token, for read-only calls as that user. Never stored.
    user_token: str = ""
    # Manual (ask before each step) or Auto (run the steps without asking). See run_mode.py.
    run_mode: str = "manual"

    @property
    def auto(self) -> bool:
        return self.run_mode == modes.AUTO


def _public_active(active: Optional[dict]) -> Optional[dict]:
    """Active document as returned to the UI (camelCase, ids and name only)."""
    if not active:
        return None
    return {
        "itemId": active.get("item_id") or None,
        "repositoryId": active.get("repository_id") or None,
        "name": active.get("name") or "",
        "type": active.get("type") or "",
        "requestNo": active.get("request_no") or None,
    }


def _hit_from_active(active: dict) -> dict:
    """Active document in recent_hits shape, so actions can resolve 'it'."""
    return {
        "type": active.get("type") or "document",
        "name": active.get("name") or "",
        "requestNo": active.get("request_no") or None,
        "id": {
            "itemId": active.get("item_id") or None,
            "repositoryId": active.get("repository_id") or None,
            "workflowId": active.get("workflow_id") or None,
            "instanceId": active.get("instance_id") or None,
            "requestNo": active.get("request_no") or None,
        },
    }


def _guid_key(value: Any) -> str:
    return str(value or "").replace("-", "").strip().lower()


def _names_from_hits(hits: list[dict]) -> dict[str, str]:
    """workflow / repository id → display name, for friendly confirm text."""
    names: dict[str, str] = {}
    for hit in hits or []:
        if not isinstance(hit, dict):
            continue
        id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
        for id_key, name_key in (("workflowId", "workflowName"), ("repositoryId", "repositoryName")):
            key = _guid_key(id_obj.get(id_key))
            name = str(id_obj.get(name_key) or "").strip()
            if key and name:
                names.setdefault(key, name)
    return names


def _proposal_text(tool: str, args: dict, names: dict[str, str]) -> tuple[str, str]:
    """(card title, reply) for a drafted action, with names instead of ids."""
    workflow = names.get(_guid_key(args.get("workflow_id"))) or "selected"
    repository = names.get(_guid_key(args.get("repository_id"))) or "the selected repository"
    if tool == "chatbot_start_workflow":
        file_name = str(args.get("attachment_file_name") or "").strip()
        with_file = f" with {file_name}" if file_name else ""
        return (
            f"Start {workflow} workflow",
            f"I'm ready to start the {workflow} workflow{with_file}. Press Confirm to start it.",
        )
    if tool == "chatbot_start_ticket_with_attachments":
        file_name = str(args.get("file_name") or "").strip()
        with_file = f" with {file_name} attached" if file_name else ""
        return (
            f"Start {workflow} ticket",
            f"I'm ready to start a {workflow} ticket{with_file}. Press Confirm to start it.",
        )
    if tool == "chatbot_upload_repository_file":
        file_name = str(args.get("file_name") or "the file").strip()
        return (
            f"Upload to {repository}",
            f"I'm ready to upload {file_name} to {repository}. Press Confirm to upload it.",
        )
    if tool == "chatbot_create_user":
        who = str(args.get("display_name") or "").strip()
        email = str(args.get("email") or "").strip()
        return (
            f"Create user {who or email}",
            f"I'm ready to create a user for {who} ({email}). Press Confirm to create it.",
        )
    return "Confirm action", "I'm ready to do this. Press Confirm to go ahead."


def _found_reply(hit: dict, more_count: int = 0) -> str:
    """Plain fallback for a search reply: file name and repository, never request numbers."""
    id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
    name = str(hit.get("ifileName") or hit.get("name") or hit.get("entity_name") or "").strip()
    repository = str(id_obj.get("repositoryName") or "").strip()
    if not name:
        return "I found a match. Would you like any detail from it?"
    where = f" in {repository}" if repository else ""
    if more_count:
        files = "file" if more_count == 1 else "files"
        return (
            f"I found {name}{where}, plus {more_count} more {files}. Ask me about this one, "
            "or say show the others."
        )
    return f"I found {name}{where}. Would you like a summary, or any detail from it?"


# Files shown for one search: the best match plus the next ones, so the user can pick.
_SEARCH_SHOW = 5
_FACT_HINTS = (
    "po", "purchase", "order", "supplier", "vendor", "invoice", "amount", "total", "date",
    "due", "number", "customer", "currency", "type", "title",
)


def _key_facts(details: Optional[dict]) -> dict[str, str]:
    """A few values of the active file (PO, supplier, amount, date) for follow-ups like 'this supplier'."""
    facts: dict[str, str] = {}
    for name, value in ((details or {}).get("fields") or {}).items():
        words = set(re.findall(r"[a-z]+", str(name).lower()))
        if (words & set(_FACT_HINTS) or _fact_kind(str(name))) and str(value).strip():
            facts[str(name)] = str(value).strip()[:120]
        if len(facts) >= 12:
            break
    return facts


def _recent_files(hits: list[dict], blocks: list[dict]) -> list[dict]:
    """The files just shown, in order, with their card, so 'the second one' can be opened."""
    cards: list[dict] = []
    for block in blocks:
        if block.get("type") == "cards":
            cards.extend(item for item in block.get("items") or [] if isinstance(item, dict))
    out: list[dict] = []
    for index, hit in enumerate(hits):
        record = active_document_from_hit(hit)
        if not record:
            continue
        id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
        record["repository"] = str(id_obj.get("repositoryName") or "")
        if index < len(cards):
            record["card"] = cards[index]
        out.append(record)
    return out


def _match_recent(name: str, recent: Any) -> Optional[dict]:
    """The recent file the router named: exact, then contained, then a close spelling."""
    files = [item for item in (recent or []) if isinstance(item, dict) and item.get("name")]
    wanted = " ".join((name or "").split()).casefold()
    if not wanted or not files:
        return None
    if wanted.isdigit() and 1 <= int(wanted) <= len(files):
        return files[int(wanted) - 1]
    for item in files:
        if str(item["name"]).casefold() == wanted:
            return item
    for item in files:
        current = str(item["name"]).casefold()
        if wanted in current or current in wanted:
            return item
    close = difflib.get_close_matches(wanted, [str(i["name"]).casefold() for i in files], n=1, cutoff=0.8)
    if close:
        return next(item for item in files if str(item["name"]).casefold() == close[0])
    return None


# Field names that would expose request numbers or workflow internals in a reply.
_PRIVATE_FIELD_HINTS = ("request", "ticket", "instance", "workflow", "process", "guid")
_GUID_VALUE_RE = re.compile(r"^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$", re.I)
_REPLY_FIELD_LIMIT = 25
_REPLY_TEXT_CHARS = 1500


def _reply_details(content: Optional[dict]) -> Optional[dict]:
    """Key fields and the start of the text, so the search reply can say what the file is."""
    if not content:
        return None
    fields: dict[str, str] = {}
    for key, value in (content.get("fields") or {}).items():
        lowered = str(key).lower()
        text_value = str(value).strip()
        if any(hint in lowered for hint in _PRIVATE_FIELD_HINTS) or _GUID_VALUE_RE.match(text_value):
            continue
        # A field holding JSON (the AI summary): its amount, date, supplier... as separate fields.
        for name, item in flatten_fields(str(key), text_value).items():
            if any(hint in name.lower() for hint in _PRIVATE_FIELD_HINTS) or _GUID_VALUE_RE.match(item):
                continue
            fields.setdefault(name, item)
        if len(fields) >= _REPLY_FIELD_LIMIT:
            break
    text = str(content.get("text") or "") or "\n\n".join(content.get("chunks") or [])
    details: dict[str, Any] = {}
    if fields:
        details["fields"] = fields
    if text.strip():
        details["text_start"] = text.strip()[:_REPLY_TEXT_CHARS]
    return details or None


_MORE_LIKE_FILLER = frozenset(
    "is are there any other another more similar same like this that it documents document docs doc "
    "files file invoices invoice ones one with the a an of in for show me find give get list do we you "
    "have has can could please pls i need want to po p o no number purchase order supplier vendor "
    "company else anything also too ok okay and or by from others rest them all see ones what "
    "about yes sure".split()
)


def _wants_more_like_this(user_text: str, state: dict) -> bool:
    """A follow-up about the last search, with no new thing to search for."""
    if not str(state.get("last_query") or "").strip():
        return False
    text = fix_typos(user_text or "")
    if not _MORE_LIKE_RE.search(text) or _COUNT_WORDS_RE.search(text):
        return False
    if re.search(r"\b(summar|upload|start|report|dashboard|status)", text, re.I):
        return False
    words = re.findall(r"[a-z0-9]+", text.lower())
    # Misspelt "documnents" / "fiels" / "invocies" still count as filler.
    return not [
        w for w in words if w not in _MORE_LIKE_FILLER and not w.startswith(("doc", "fil", "fie", "inv"))
    ]


def _search_hit_key(hit: Any) -> tuple[str, str]:
    id_obj = hit.id if isinstance(getattr(hit, "id", None), dict) else {}
    item_id = str(id_obj.get("itemId") or getattr(hit, "entity_id", "") or "").strip()
    name = str(getattr(hit, "ifileName", "") or getattr(hit, "name", "") or getattr(hit, "entity_name", "") or "")
    return item_id, name.strip().casefold()


def _same_file(a: tuple[str, str], b: tuple[str, str]) -> bool:
    if a[0] and b[0]:
        return a[0] == b[0]
    return bool(a[1]) and a[1] == b[1]


def _with_description_fields(details: Optional[dict], hit: Any) -> Optional[dict]:
    """Add the values from a JSON description (the AI summary) that the fields don't have yet."""
    raw = getattr(hit, "description", None) if hit is not None else None
    if not raw or not looks_like_json(raw):
        return details
    extra = flatten_fields("Description", raw)
    if not extra:
        return details
    merged = dict(details or {})
    fields = dict(merged.get("fields") or {})
    for name, item in extra.items():
        if any(hint in name.lower() for hint in _PRIVATE_FIELD_HINTS) or _GUID_VALUE_RE.match(item):
            continue
        fields.setdefault(name, item)
    merged["fields"] = fields
    return merged


def _hide_match_labels(blocks: list[dict]) -> None:
    """Drop the 'Document · Deep Hit' / 'Field Hit' subtitles from chatbot cards,
    and a description that only repeats the title."""
    for block in blocks:
        if block.get("type") != "cards":
            continue
        for item in block.get("items") or []:
            if not isinstance(item, dict):
                continue
            item.pop("subtitle", None)
            title = str(item.get("title") or "").strip().casefold()
            if str(item.get("description") or "").strip().casefold() == title:
                item["description"] = ""


_AMOUNT_RE = re.compile(r"^\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^\d{4,}(?:\.\d+)?$")


_NAME_TITLES = frozenset(
    {"mr", "mrs", "ms", "miss", "dr", "prof", "shri", "sri", "smt", "kumari", "m/s", "messrs"}
)


def _name_variant(query: str) -> str:
    """MR.SEENIVASAN / Dr. A. Kumar -> SEENIVASAN / A Kumar. Empty when nothing changes."""
    words = re.sub(r"[^\w\s-]", " ", query or "").split()
    kept = [w for w in words if w.lower() not in _NAME_TITLES]
    variant = " ".join(kept)
    return variant if kept and variant.lower() != " ".join((query or "").split()).lower() else ""


def _amount_variant(query: str) -> str:
    """5,203.65 ↔ 5203.65, so an amount matches however the file stores it. Empty if not an amount."""
    text = (query or "").strip()
    if not _AMOUNT_RE.match(text) or text.startswith("0"):
        return ""
    if "," not in text and "." not in text:
        return ""  # a bare whole number (6001) is more likely an id than an amount
    if "," in text:
        return text.replace(",", "")
    whole, _, fraction = text.partition(".")
    grouped = f"{int(whole):,}"
    return f"{grouped}.{fraction}" if fraction else grouped


_CATALOG_SINGULAR = {"repositories": "repository", "workflows": "workflow", "forms": "form"}


def _our_blocks(blocks: list[dict]) -> list[dict]:
    """The records answer's blocks in the shapes our chat window shows:
    follow-up suggestions become buttons, the record list becomes cards, and the
    "From the document" list becomes one sentence (bullets show as filter chips)."""
    out: list[dict] = []
    for block in blocks or []:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == "suggestions":
            items = [str(i) for i in block.get("items") or [] if str(i).strip()][:3]
            if items:
                out.append({"type": "choices", "items": [{"label": i} for i in items]})
        elif kind == "result_list":
            cards = [
                {
                    "title": str(row.get("title") or ""),
                    "description": str(row.get("subtitle") or ""),
                    "type": str(row.get("type") or "record"),
                    "id": row.get("id") or None,
                }
                for row in block.get("items") or []
                if isinstance(row, dict) and row.get("title")
            ]
            if cards:
                out.append({"type": "cards", "items": cards})
            total = int(block.get("total") or 0)
            if total > len(cards):
                out.append({"type": "paragraph", "text": f"Showing {len(cards)} of {total}."})
        elif kind == "bullets":
            names = [str(i.get("value") or "") for i in block.get("items") or [] if isinstance(i, dict)]
            names = [n for n in names if n]
            if names:
                out.append({"type": "paragraph", "text": "From: " + ", ".join(names[:5]) + "."})
        else:
            out.append(block)
    return out


def _missing_required(fields: list[dict]) -> list[str]:
    """Labels of required fields that are still empty."""
    return [
        str(f.get("label") or f.get("key"))
        for f in fields
        if isinstance(f, dict) and f.get("required") and not str(f.get("value") or "").strip()
    ]


def _catalog_name_reply(kind: str, name: str, hits: list[dict]) -> str:
    """Yes/no answer for 'do we have a repository called X?'."""
    singular = _CATALOG_SINGULAR.get(kind, "item")
    titles = [
        str(h.get("name") or h.get("entity_name") or h.get("matched_value") or "").strip()
        for h in hits
    ]
    titles = [t for t in titles if t]
    if not titles:
        return f'No, there is no {singular} called "{name}" in this tenant.'
    exact = next((t for t in titles if t.casefold() == name.casefold()), "")
    if exact:
        return f'Yes, there is a {singular} called "{exact}".'
    if len(titles) == 1:
        return f'There is no {singular} called exactly "{name}", but I found "{titles[0]}".'
    shown = ", ".join(f'"{t}"' for t in titles[:5])
    return f'There is no {singular} called exactly "{name}". Close matches: {shown}.'


class ChatbotAgent:
    def __init__(
        self,
        dispatcher: Dispatcher,
        pending_action_store: PendingActionStore,
        llm_adapter: LLMAdapter,
        *,
        limit: int = 20,
        rag_limit: int = 10,
        state_store: Optional[ChatbotStateStore] = None,
        summarize_file: Optional[Callable[..., Awaitable[dict]]] = None,
    ):
        self._dispatcher = dispatcher
        self._pending_actions = pending_action_store
        self._llm = llm_adapter
        self._limit = limit
        self._rag_limit = rag_limit
        self._state = state_store
        self._summarize_file = summarize_file
        # (tenant, workflow id) -> (kind, read at): ticket or form, from the workflow's design.
        self._workflow_kind_cache: dict[tuple[str, str], tuple[str, float]] = {}

    async def handle(
        self,
        *,
        session_id: str,
        message: str,
        history: list[dict[str, str]],
        document_job: Optional[dict[str, Any]] = None,
        **kwargs: Any,
    ) -> dict:
        job = dict(document_job or {})
        packed = await self._handle_turn(
            session_id=session_id, message=message, history=history, document_job=job, **kwargs
        )
        # Tell the web app the mode (its switch follows a typed "just do it"), and in Auto
        # mode let it run a drafted action without the Confirm click.
        mode = str(job.get("_run_mode") or "")
        result = packed.get("chatbot_result") if isinstance(packed, dict) else None
        if mode and isinstance(result, dict):
            result["runMode"] = mode
            pending = result.get("pending_action")
            if (
                mode == modes.AUTO
                and isinstance(pending, dict)
                and pending.get("tool_name") in modes.AUTO_CONFIRM_TOOLS
            ):
                result["autoConfirm"] = True
        # Request numbers are never shown in the chat, whatever produced the answer.
        return hide_request_numbers(packed, job.get("_request_nos") or ())

    async def _handle_turn(
        self,
        *,
        session_id: str,
        message: str,
        history: list[dict[str, str]],
        document_job: dict[str, Any],
        **_: Any,
    ) -> dict:
        job = document_job
        tenant_id = str(job.get("tenant_id") or "").strip()
        if not tenant_id:
            raise ValueError("tenantId is required for intent=chatbot.")

        propose = job.get("propose_action")
        if propose is not None:
            return await self._propose(
                session_id=session_id,
                tenant_id=tenant_id,
                propose=propose,
                message=message,
            )

        user_text = (message or job.get("query") or "").strip() or "help"
        specific_id = str(job.get("specific_id") or job.get("repository_id") or "").strip()
        workspace_id = str(job.get("workspace_id") or "").strip()
        recent_hits = job.get("recent_hits") if isinstance(job.get("recent_hits"), list) else []
        upload_file = job.get("upload_file") if isinstance(job.get("upload_file"), dict) else None
        pending_action_id = str(job.get("pending_action_id") or "").strip()

        state = await self._load_state(session_id, tenant_id)
        # Manual or Auto: typed in this message ("just do it") > the app's switch > last turn.
        run_mode, mode_typed = modes.resolve(
            "" if job.get("client_event") else user_text, job.get("run_mode"), state.get("run_mode")
        )
        job["_run_mode"] = run_mode
        job["_request_nos"] = [
            str((state.get("last_ticket") or {}).get("requestNo") or "")
            if isinstance(state.get("last_ticket"), dict) else "",
            str((state.get("active_document") or {}).get("request_no") or "")
            if isinstance(state.get("active_document"), dict) else "",
            *[
                str(f.get("request_no") or "")
                for f in (state.get("recent_files") or [])
                if isinstance(f, dict)
            ],
            str((job.get("report_draft") or {}).get("requestNo") or "")
            if isinstance(job.get("report_draft"), dict) else "",
        ]
        if state.get("run_mode") != run_mode:
            state = {**state, "run_mode": run_mode}
            await self._save_state(session_id, tenant_id, state)
        attachment_is_new = bool(upload_file and upload_file.get("content_base64"))
        if attachment_is_new and self._state is not None:
            await self._state.save_attachment(session_id, tenant_id=tenant_id, upload_file=upload_file)
        elif not upload_file and self._state is not None:
            # A file attached a few messages ago ("yes, upload it to Accounts Payable").
            upload_file = await self._state.get_attachment(session_id, tenant_id=tenant_id)
        active = normalize_active_document(job.get("active_document"))
        if active is not None:
            # The user picked a file in the UI: it wins over the stored one. When it is the
            # same file, keep what we already know about it (its facts).
            stored = state.get("active_document") if isinstance(state.get("active_document"), dict) else {}
            if stored and _same_file(
                (str(stored.get("item_id") or ""), str(stored.get("name") or "").casefold()),
                (str(active.get("item_id") or ""), str(active.get("name") or "").casefold()),
            ):
                active = {**stored, **{k: v for k, v in active.items() if v}}
            state = {**state, "active_document": active}
            await self._save_state(session_id, tenant_id, state)
        else:
            stored = state.get("active_document")
            active = stored if isinstance(stored, dict) else None
        if not recent_hits and active:
            recent_hits = [_hit_from_active(active)]

        ctx = _TurnContext(
            session_id=session_id,
            tenant_id=tenant_id,
            specific_id=specific_id,
            workspace_id=workspace_id,
            history=history,
            recent_hits=recent_hits,
            upload_file=upload_file,
            pending_action_id=pending_action_id,
            active=active,
            state=state,
            attachment_is_new=attachment_is_new,
            user_token=str(job.get("user_token") or "").strip(),
            run_mode=run_mode,
        )

        # Secrets, the bot's instructions, other companies' data, injection: refuse first.
        refusal = security_refusal(user_text)
        if refusal:
            logger.info("chatbot_security_refusal", extra={"tenant_id": tenant_id})
            return self._reply(user_text, refusal, ctx, usage=None)

        # "Just do it" / "ask me first": switch the mode. In Auto, a task waiting for a yes
        # carries on at once; a message that only switches gets a short confirmation.
        if mode_typed:
            if ctx.auto:
                resumed = await self._auto_resume(user_text, ctx, job)
                if resumed is not None:
                    return resumed
            if modes.only_switch(user_text):
                logger.info("chatbot_run_mode", extra={"mode": run_mode, "tenant_id": tenant_id})
                return self._reply(user_text, modes.switched_reply(run_mode), ctx, usage=None)

        client_event = str(job.get("client_event") or "").strip().lower()
        # Upload of an attached file: the screen finished, or the user is answering a step.
        if client_event in _UPLOAD_EVENTS:
            event_draft = job.get("report_draft") if isinstance(job.get("report_draft"), dict) else {}
            if client_event == "upload_done":
                return await self._upload_done(user_text, ctx, event_draft)
            return await self._upload_event(client_event, user_text, ctx, event_draft)
        upload_flow = state.get("upload_flow") if isinstance(state.get("upload_flow"), dict) else None
        waiting_flow = state.get("workflow_flow") if isinstance(state.get("workflow_flow"), dict) else None
        # A file sent with no words: ask what to do with it (unless a task waits for it).
        if (
            not client_event
            and user_text.strip().lower() == _ATTACHED_ONLY_TEXT
            and not (upload_flow and upload_flow.get("step") == "file")
            and not (waiting_flow and waiting_flow.get("step") in ("file", "confirm"))
        ):
            return await self._attached_only_reply(user_text, ctx)
        # One of the buttons offered for that file was clicked: do exactly that.
        if state.get("file_choices") and not client_event:
            picked = self._file_choice(user_text)
            if picked:
                state = {k: v for k, v in state.items() if k != "file_choices"}
                await self._save_state(session_id, tenant_id, state)
                ctx.state = state
                if picked == "upload":
                    return await self._start_upload(user_text, ctx, usage=None, confirmed=True)
                if picked == "workflow":
                    return await self._start_workflow_flow(user_text, ctx, usage=None)
                if picked == "insight":
                    return await self._attachment_insight(user_text, ctx, usage=None)
                return await self._summarise_attachment("Summary", user_text, ctx, usage=None)
        if upload_flow is not None and not client_event:
            packed = await self._upload_flow_turn(upload_flow, user_text, ctx)
            if packed is not None:
                return packed

        if client_event in _REQUEST_EVENTS:
            event_draft = job.get("report_draft") if isinstance(job.get("report_draft"), dict) else {}
            return await self._request_event(client_event, user_text, ctx, event_draft)
        # Dashboard Designer: the screen finished a step, or the user answers the chat's question.
        if client_event in DASHBOARD_EVENTS:
            event_draft = job.get("report_draft") if isinstance(job.get("report_draft"), dict) else {}
            return await self._dashboard_event(client_event, user_text, ctx, event_draft)
        dashboard_wizard = state.get("dashboard_wizard") if isinstance(state.get("dashboard_wizard"), dict) else None
        if dashboard_wizard is not None and not client_event:
            packed = await self._dashboard_turn(dashboard_wizard, user_text, ctx)
            if packed is not None:
                return packed
        if not client_event and _STATUS_RE.search(fix_typos(user_text)) and not _COUNT_WORDS_RE.search(user_text):
            packed = await self._ticket_status(user_text, ctx)
            if packed is not None:
                return packed
        workflow_flow = state.get("workflow_flow") if isinstance(state.get("workflow_flow"), dict) else None
        if workflow_flow is not None and not client_event:
            packed = await self._workflow_flow_turn(workflow_flow, user_text, ctx)
            if packed is not None:
                return packed
        builder_flow = state.get("builder_flow") if isinstance(state.get("builder_flow"), dict) else None
        if builder_flow is not None and not client_event:
            packed = await self._builder_turn(builder_flow, user_text, ctx)
            if packed is not None:
                return packed
        # The chat asked "Which workflow should I count?": the answer is that workflow.
        count_flow = state.get("count_flow") if isinstance(state.get("count_flow"), dict) else None
        if count_flow is not None and not client_event:
            packed = await self._count_flow_turn(count_flow, user_text, ctx)
            if packed is not None:
                return packed

        # Guided Report Builder in progress, or an event from the builder screen.
        wizard = state.get("report_wizard") if isinstance(state.get("report_wizard"), dict) else None
        if wizard is not None or client_event.startswith("report_"):
            report_draft = job.get("report_draft") if isinstance(job.get("report_draft"), dict) else {}
            packed = await self._report_wizard(wizard or {}, user_text, ctx, report_draft, client_event)
            if packed is not None:
                return packed

        # "Any other documents like this?" / "same PO no": search again, list the other files.
        if not client_event and _wants_more_like_this(user_text, ctx.state):
            packed = await self._more_like_this(user_text, ctx)
            if packed is not None:
                return packed

        if search_llm_enabled():
            decision = await route_message(
                self._llm,
                message=user_text,
                history=history,
                active_document=active,
                has_pending_action=bool(pending_action_id),
                agents=router_catalog(),
                has_attachment=bool(upload_file and upload_file.get("content_base64")),
                recent_files=state.get("recent_files") if isinstance(state.get("recent_files"), list) else None,
                previous_file=str((state.get("previous_document") or {}).get("name") or "")
                if isinstance(state.get("previous_document"), dict)
                else "",
            )
            if decision is not None:
                attached = bool(upload_file and upload_file.get("content_base64"))
                wanted = _file_search_query(user_text, has_attachment=attached)
                bare = " ".join(user_text.split()).strip(" .!?").lower()
                if decision.route in _MISREAD_ROUTES and bare:
                    # Exactly a workflow or repository name is never a how-to or small talk.
                    named = [
                        s for s in _catalog_sources(await self._catalog_hits(tenant_id))
                        if " ".join(s["name"].lower().split()) == bare
                    ]
                    if named:
                        name = named[0]["name"]
                        decision = replace(
                            decision,
                            route="clarify",
                            reply=(
                                f"What would you like to do with {name}? For example: how many "
                                f"tickets are in {name}, or start {name}."
                                if named[0]["kind"] == "workflow"
                                else f"What would you like to do with {name}? For example: how many "
                                f"files are in {name}, or upload a file to it."
                            ),
                        )
                if wanted and decision.route in _MISREAD_ROUTES + ("clarify", "action", "upload"):
                    # "i need a file with X": a file search, never upload or workflow.
                    decision = replace(decision, route="search", search_query=wanted)
                elif (
                    not attached
                    and decision.route in ("clarify", "action", "upload")
                    and not decision.start_workflow
                    and _is_bare_name(user_text)
                    # A workflow or repository name ("Accounts Payable") keeps the router's question.
                    and not _match_sources(
                        fix_typos(user_text), _catalog_sources(await self._catalog_hits(tenant_id))
                    )
                ):
                    # A name on its own and no file: look for it, don't ask about uploads.
                    query = " ".join(user_text.split()).strip(" .!")
                    decision = replace(decision, route="search", search_query=query)
                logger.info(
                    "chatbot_route",
                    extra={"route": decision.route, "tenant_id": tenant_id, "source": "model"},
                )
                return await self._run_route(decision, user_text, ctx)
        return await self._keyword_flow(user_text, ctx)

    async def _catalog_summary(self, user_text: str, kind: str, ctx: "_TurnContext") -> dict:
        """How many workflows (or repositories) there are, and their names, in one sentence."""
        sources = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == kind]
        names = [s["name"] for s in sources]
        plural = "workflows" if kind == "workflow" else "repositories"
        if not names:
            reply = f"There are no {plural} you can see yet."
            return self._reply(user_text, reply, ctx, usage=None)
        if len(names) == 1:
            reply = f"There is 1 {kind}: {names[0]}."
        else:
            listed = ", ".join(names[:-1]) + f" and {names[-1]}" if len(names) <= 10 else (
                ", ".join(names[:10]) + f" and {len(names) - 10} more"
            )
            reply = f"There are {len(names)} {plural}: {listed}."
        blocks: list[dict] = [{"type": "paragraph", "text": reply}]
        if kind == "workflow":
            # One click to start one of them.
            blocks.append({"type": "choices", "items": [{"label": f"Start {n}"} for n in names[:6]]})
        logger.info("chatbot_catalog_summary", extra={"kind": kind, "tenant_id": ctx.tenant_id})
        return self._blocks_reply(user_text, reply, blocks, ctx, None)

    # The buttons offered for a file sent without words, and what each one does.
    _FILE_CHOICES = {
        "upload it to a repository": "upload",
        "start a workflow with it": "workflow",
        "give me an insight": "insight",
        "summarise it": "summary",
    }

    def _file_choice(self, user_text: str) -> str:
        """The action of the button clicked ('' when the message is not one of them)."""
        label = " ".join(re.sub(r"[^a-z ]+", " ", (user_text or "").lower()).split())
        return self._FILE_CHOICES.get(label, "")

    async def _attached_only_reply(self, user_text: str, ctx: "_TurnContext") -> dict:
        """The user sent a file without saying anything: offer what can be done with it."""
        name = str((ctx.upload_file or {}).get("file_name") or "")
        if not name:
            return self._reply(
                user_text, "I don't see a file yet. Please attach it (+ → Attach a file) and send it again.",
                ctx, usage=None,
            )
        # Remember the offer, so a click on one of these buttons does exactly that.
        state = {**ctx.state, "file_choices": True}
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state
        reply = f"I've got {name}. What would you like me to do with it?"
        blocks = [
            {"type": "paragraph", "text": reply},
            {
                "type": "choices",
                "items": [
                    {"label": "Upload it to a repository"},
                    {"label": "Start a workflow with it"},
                    {"label": "Give me an insight"},
                    {"label": "Summarise it"},
                ],
            },
        ]
        return self._blocks_reply(user_text, reply, blocks, ctx, None)

    def _remembered_source(
        self, ctx: "_TurnContext", sources: list[dict], kind: str = "", *, only_one: bool = True
    ) -> Optional[dict]:
        """A workflow or repository the user already named in this chat, or the only one
        there is, so the chat never asks for it again. None when it really has to ask."""
        options = [s for s in sources if isinstance(s, dict) and (not kind or s.get("kind") == kind)]
        if not options:
            return None
        # Named in the last few messages ("upload it to Accounts Payable", then "ok do it").
        recent = [
            str(m.get("content") or "")
            for m in reversed(ctx.history or [])
            if isinstance(m, dict) and m.get("role") == "user"
        ][:4]
        for text in recent:
            found = _match_sources(fix_typos(text), options, kind)
            if len(found) == 1:
                return found[0]
        # Picked earlier in this chat (by name or from a list).
        last = ctx.state.get("last_source") if isinstance(ctx.state.get("last_source"), dict) else None
        if last:
            same = [s for s in options if str(s.get("id")) == str(last.get("id"))]
            if same:
                return same[0]
        if only_one and len(options) == 1:
            return options[0]
        return None

    async def _remember_source(self, ctx: "_TurnContext", source: Optional[dict]) -> None:
        """Keep the workflow or repository the user chose, for the rest of the chat."""
        if not isinstance(source, dict) or not source.get("id"):
            return
        last = ctx.state.get("last_source") if isinstance(ctx.state.get("last_source"), dict) else {}
        if str(last.get("id")) == str(source.get("id")):
            return
        state = {
            **ctx.state,
            "last_source": {"id": source.get("id"), "name": source.get("name"), "kind": source.get("kind")},
        }
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    async def _auto_resume(self, user_text: str, ctx: "_TurnContext", job: dict) -> Optional[dict]:
        """The user just switched to Auto ("just do it") while a task waits for their yes:
        run that step now. None when no task is waiting on a yes."""
        state = ctx.state
        lead = "Okay, Auto mode is on."

        def led(packed: dict) -> dict:
            packed["reply"] = f"{lead} {packed.get('reply') or ''}".strip()
            blocks = ((packed.get("chatbot_result") or {}).get("text") or {}).get("blocks")
            if isinstance(blocks, list):
                blocks.insert(0, {"type": "paragraph", "text": lead})
            return packed

        flow = state.get("workflow_flow") if isinstance(state.get("workflow_flow"), dict) else None
        if flow and flow.get("step") == "confirm" and flow.get("workflow"):
            return led(await self._open_workflow(flow, user_text, ctx, usage=None))
        if flow and flow.get("step") == "fields":
            name = str((flow.get("workflow") or {}).get("name") or "the request")
            packed = self._reply(user_text, f"Submitting the {name} request…", ctx, usage=None)
            packed["chatbot_result"]["uploadCommand"] = {"type": "submit"}
            return led(packed)

        upload = state.get("upload_flow") if isinstance(state.get("upload_flow"), dict) else None
        if upload and upload.get("step") == "type":
            repos = await self._repositories(ctx.tenant_id)
            return led(await self._advance_upload({**upload, "type": "intelligent"}, user_text, ctx, repos, usage=None))
        if upload and upload.get("step") == "classified":
            return led(
                await self._upload_command(
                    upload, user_text, ctx, {"type": "proceed"},
                    f"Proceeding to indexing in {upload.get('suggested') or 'the suggested repository'}…",
                )
            )
        if upload and upload.get("step") == "fields":
            fields = [f for f in upload.get("fields") or [] if isinstance(f, dict)]
            missing = _missing_required(fields)
            if missing:
                reply = f"Before I save it, please give: {', '.join(missing)}. For example: {missing[0]} is ..."
                return led(self._reply(user_text, reply, ctx, usage=None))
            repo_name = str(upload.get("index_repository") or "")
            where = f" in {repo_name}" if repo_name else ""
            return led(
                await self._upload_command(
                    upload, user_text, ctx, {"type": "index"},
                    f"Saving {upload.get('file_name') or 'the file'}{where}…",
                )
            )

        wizard = state.get("dashboard_wizard") if isinstance(state.get("dashboard_wizard"), dict) else None
        if wizard and wizard.get("step") in ("schema", "preview"):
            source = str(wizard.get("source") or "the dashboard")
            if wizard.get("step") == "schema":
                widgets = [w for w in wizard.get("widgets") or [] if isinstance(w, dict)]
                if not any(w.get("enabled") for w in widgets):
                    return None
                await self._set_dashboard_wizard(ctx, {**wizard, "step": "previewing"})
                packed = self._reply(
                    user_text, f"Building the preview for {source} with live data. I'll save it when it's ready.",
                    ctx, usage=None,
                )
                return led(self._dashboard_command(packed, {"type": "apply"}))
            await self._set_dashboard_wizard(ctx, {**wizard, "step": "saving"})
            packed = self._reply(user_text, f"Saving the dashboard for {source}.", ctx, usage=None)
            return led(self._dashboard_command(packed, {"type": "save"}))

        report = state.get("report_wizard") if isinstance(state.get("report_wizard"), dict) else None
        if report and report.get("step") in ("details", "fields", "filters", "schedule", "save"):
            draft = job.get("report_draft") if isinstance(job.get("report_draft"), dict) else {}
            turn = auto_save_turn(draft, str(report.get("request") or ""))
            new_state = dict(state)
            if turn.next_step:
                new_state["report_wizard"] = {**report, "step": turn.next_step}
            else:
                new_state.pop("report_wizard", None)
            await self._save_state(ctx.session_id, ctx.tenant_id, new_state)
            ctx.state = new_state
            packed = self._reply(user_text, turn.reply, ctx, usage=None)
            if turn.builder:
                packed["chatbot_result"]["reportBuilder"] = turn.builder
            return led(packed)
        return None

    async def _run_route(self, decision: RouteDecision, user_text: str, ctx: "_TurnContext") -> dict:
        route = decision.route
        usage = decision.usage
        # "The second one", "the Bluepeak one": switch to that file from the last list first.
        if decision.file and route in ("pick", "ask_document", "run_agent", "search"):
            previous = ctx.state.get("previous_document") if isinstance(ctx.state.get("previous_document"), dict) else None
            picked = _match_recent(decision.file, ctx.state.get("recent_files"))
            if picked is None and previous and _match_recent(decision.file, [previous]):
                picked = previous
            if picked is not None and (route != "search" or not decision.search_query):
                await self._switch_active(ctx, picked)
                if route == "search":
                    route = "pick"
            elif route == "pick":
                # Not in the list: look for it.
                decision = replace(decision, route="search", search_query=decision.search_query or decision.file)
                route = "search"
        if route == "pick":
            return await self._picked_reply(user_text, ctx, usage=usage)
        # "How many files have the same PO / PO-70002?": a real count from the search, never a guess.
        if _COUNT_WORDS_RE.search(user_text) and (
            _PO_CODE_RE.search(user_text)
            or (_SAME_PO_RE.search(user_text) and re.search(r"\b(same|this|its|that|the)\b", user_text, re.I))
        ):
            return await self._count_po(user_text, ctx, usage=usage)
        # "Give me insight on this" with an attached file: a short insight in the chat, nothing else.
        if self._wants_attachment_insight(route, decision, user_text, ctx):
            return await self._attachment_insight(user_text, ctx, usage=usage)
        last_count = ctx.state.get("last_count") if isinstance(ctx.state.get("last_count"), dict) else {}
        if last_count.get("workflow") and route in ("search", "clarify", "count") and _asked_about_stage(ctx.history):
            stage = _stage_words(user_text)
            short_answer = len(user_text.split()) <= 2 and not _SEARCH_VERB_RE.search(user_text)
            if stage and (route in ("count", "clarify") or short_answer):
                decision = replace(
                    decision,
                    route="count",
                    workflow=decision.workflow or last_count["workflow"],
                    stage=decision.stage or stage,
                )
                route = "count"
        if route == "count" and not decision.workflow and last_count.get("workflow") and not (
            decision.supplier or decision.repository
        ):
            decision = replace(decision, workflow=last_count["workflow"])
        # Data questions over the records: due in 12 days, overdue, above 5000, total of Apex
        # invoices, what Apex's documents say about payment terms. Amount / status counts that
        # used to get "I can't count that yet" go here too.
        blocked = unsupported_filter(fix_typos(user_text)) if _COUNT_WORDS_RE.search(user_text) else ""
        # Backup when the model picks search for a question about several invoices
        # ("what do the Bluepeak invoices say about payment terms"): records answer first.
        if (
            route in ("search", "ask_document")
            and not decision.file
            and _PLURAL_INVOICES_RE.search(fix_typos(user_text))
        ):
            route = "records"
        if route == "records" or blocked:
            packed = await self._records_route(user_text, ctx, usage=usage)
            if packed is not None:
                return packed
            if blocked:
                return self._reply(user_text, cannot_count_reply(blocked, "invoices"), ctx, usage=usage)
            if route == "records":
                route = "search"
                if not decision.search_query:
                    decision = replace(decision, search_query=normalize_query(user_text))
        # "How do I ..." is a how-to question, never a file search.
        if route in ("search", "clarify") and _HOW_TO_RE.match(user_text):
            route = "how_to"
        # A bare type word (find invoice) names no file: ask which one.
        if route == "search" and decision.search_query.strip().lower() in _BARE_TYPE_WORDS:
            return self._reply(user_text, _which_one_reply(decision.search_query), ctx, usage=usage)
        if route == "confirm":
            if ctx.pending_action_id:
                return self._confirm_hint(user_text, ctx)
            return self._reply(user_text, _NO_PENDING_ACTION_REPLY, ctx, usage=usage)
        if route == "upload" or (route in ("action", "clarify", "search", "chat") and _is_repository_upload(user_text)):
            return await self._start_upload(
                user_text,
                ctx,
                usage=usage,
                upload_type=decision.upload_type,
                repository=decision.repository,
            )
        # A file and a name that could be a repository or a workflow: ask, never guess.
        if (
            (route == "action" or (route == "clarify" and ctx.attachment_is_new))
            and ctx.upload_file
            and not decision.start_workflow
            and not _CREATE_USER_RE.search(user_text)
        ):
            # With a file, an action is starting a workflow (the only other action, creating a
            # user, is excluded above). Ask "upload or workflow?" only when the message gives
            # no sign of a workflow at all (e.g. just a name, "Accounts Payable").
            if route == "action" or _WORKFLOW_WORDS_RE.search(fix_typos(user_text)):
                return await self._start_workflow_flow(user_text, ctx, usage=usage, named=decision.workflow)
            if wants_upload(user_text):
                # "Upload this" with no word about a workflow: it is an upload.
                return await self._start_upload(user_text, ctx, usage=usage, confirmed=True)
            return await self._ask_upload_or_workflow(user_text, ctx, usage=usage)
        # The model says the user wants to start a workflow (also "upload my file to a
        # workflow"): always the guided flow (which workflow, the file, Start).
        if decision.start_workflow:
            return await self._start_workflow_flow(user_text, ctx, usage=usage, named=decision.workflow)
        if route == "action":
            packed = await self._nl_action(
                session_id=ctx.session_id,
                tenant_id=ctx.tenant_id,
                message=user_text,
                recent_hits=ctx.recent_hits,
                upload_file=ctx.upload_file,
            )
            packed["usage"] = merge_usage(usage, packed.get("usage"))
            packed["chatbot_result"]["activeDocument"] = _public_active(ctx.active)
            return packed
        if route == "help":
            gate = classify_chatbot_intent("help")
            return self._pack(
                user_text=user_text,
                reply=gate.reply,
                blocks=gate.blocks,
                hits=[],
                tenant_id=ctx.tenant_id,
                specific_id=ctx.specific_id or None,
                action=None,
                action_to="Repository",
                action_context=None,
                usage=usage,
                active_document=ctx.active,
            )
        if route == "chat":
            reply, reply_usage = await chat_reply(self._llm, message=user_text, history=ctx.history)
            return self._reply(user_text, reply, ctx, usage=merge_usage(usage, reply_usage))
        if route == "how_to":
            return self._help_center(user_text, ctx, usage=usage)
        if route == "clarify":
            reply = decision.reply or _CLARIFY_DEFAULT_REPLY
            return self._reply(user_text, reply, ctx, usage=usage)
        if (
            route == "list_catalog"
            and decision.catalog in ("workflows", "repositories")
            and decision.how_many
            and not (decision.search_query or "").strip()
        ):
            # "How many workflows / repositories are there?": the number and the names.
            kind = "workflow" if decision.catalog == "workflows" else "repository"
            packed = await self._catalog_summary(user_text, kind, ctx)
            packed["usage"] = usage
            return packed
        if route == "list_catalog" and decision.catalog == "workflows" and not (
            decision.search_query or ""
        ).strip():
            # "Which workflows do we have?": one plain sentence with the names and Start buttons.
            # (Repositories keep their cards, which open the repository.)
            packed = await self._catalog_summary(user_text, "workflow", ctx)
            packed["usage"] = usage
            return packed
        if route == "list_catalog" and decision.catalog:
            packed = await self._list_catalog(
                user_text=user_text,
                kind=decision.catalog,
                tenant_id=ctx.tenant_id,
                specific_id=ctx.specific_id,
                workspace_id=ctx.workspace_id,
                name=decision.search_query,
            )
            packed["usage"] = usage
            packed["chatbot_result"]["activeDocument"] = _public_active(ctx.active)
            return packed
        # Only an explicit summary request opens the agent; "what is it about?" is a question.
        if route == "run_agent" and ctx.active and not ctx.upload_file and not _SUMMARY_WORDS_RE.search(
            fix_typos(user_text)
        ):
            route = "ask_document"
        if route == "run_agent":
            return await self._run_on_demand(decision.agent, user_text, ctx, usage=usage)
        if route == "count":
            return await self._count(decision, user_text, ctx, usage=usage)
        if route == "insight":
            return await self._insight(decision, user_text, ctx, usage=usage)
        if route in ("report", "dashboard"):
            return await self._builder(route, user_text, ctx, usage=usage)
        if route == "ask_document":
            if not ctx.active:
                return self._reply(user_text, _NO_ACTIVE_DOCUMENT_REPLY, ctx, usage=usage)
            return await self._ask_document(user_text, ctx, usage=usage)
        # search
        if not decision.search_query:
            return self._ask_lookup_suggestion(
                user_text=user_text, tenant_id=ctx.tenant_id, active_document=ctx.active
            )
        # "What is the due date on INV-2026-7002?": find it and answer, also when the model
        # didn't split out the question.
        question = decision.question
        if not question and _QUESTION_START_RE.match(fix_typos(user_text)) and not _COUNT_WORDS_RE.search(user_text):
            question = user_text
        return await self._search(decision.search_query, ctx, usage=usage, question=question)

    async def _switch_active(self, ctx: "_TurnContext", picked: dict) -> None:
        """Make a file from the last list the one we're talking about."""
        active = {k: v for k, v in picked.items() if k != "card"}
        previous = ctx.active
        ctx.active = active
        ctx.state = {**ctx.state, "active_document": active}
        if previous and not _same_file(
            (str(previous.get("item_id") or ""), str(previous.get("name") or "").casefold()),
            (str(active.get("item_id") or ""), str(active.get("name") or "").casefold()),
        ):
            ctx.state["previous_document"] = previous
        await self._save_state(ctx.session_id, ctx.tenant_id, ctx.state)

    async def _picked_reply(self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        """The user chose a file from the list: say what it is, and show its card."""
        active = ctx.active or {}
        name = str(active.get("name") or "that file")
        content = None
        if (active.get("type") or "").lower() in {"document", "documents"}:
            content = await self._fetch_content(ctx.tenant_id, active)
        details = _reply_details(content)
        facts = _key_facts(details)
        if facts:
            active = {**active, "facts": facts}
            await self._switch_active(ctx, active)
        hit = _hit_from_active(active)
        hit["id"]["repositoryName"] = str(active.get("repository") or "")
        reply, reply_usage = await friendly_search_reply(
            self._llm,
            query=name,
            hits=[hit],
            fallback=f"Okay, let's look at {name}. What would you like to know about it?",
            details=details,
            picked=True,
        )
        blocks: list[dict] = [{"type": "paragraph", "text": reply}]
        recent = next(
            (
                item
                for item in ctx.state.get("recent_files") or []
                if isinstance(item, dict) and item.get("name") == active.get("name") and item.get("card")
            ),
            None,
        )
        if recent is not None:
            blocks.append({"type": "cards", "items": [recent["card"]]})
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=blocks,
            hits=[hit],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=merge_usage(usage, reply_usage),
            active_document=active,
        )

    async def _keyword_flow(self, user_text: str, ctx: "_TurnContext") -> dict:
        """Keyword rules, used when the router is off or fails."""
        # The rules match exact words, so common spelling mistakes are fixed first.
        user_text = fix_typos(user_text)
        # Backup only (the model decides these when it is on).
        catalog_count = _CATALOG_COUNT_RE.search(user_text)
        if catalog_count:
            word = catalog_count.group(1).lower()
            return await self._catalog_summary(
                user_text, "workflow" if word.startswith("workflow") else "repository", ctx
            )
        if _FILE_TO_WORKFLOW_RE.search(user_text):
            return await self._start_workflow_flow(user_text, ctx, usage=None)
        if plan_from_rules(user_text) is not None:
            # Due in 12 days / overdue / due this week: answered from the records.
            packed = await self._records_route(user_text, ctx, usage=None)
            if packed is not None:
                return packed
        if _HOW_TO_RE.match(user_text):
            return self._help_center(user_text, ctx, usage=None)
        if ctx.pending_action_id and looks_like_confirm(user_text):
            return self._confirm_hint(user_text, ctx)

        if looks_like_action(user_text) and _is_repository_upload(user_text):
            return await self._start_upload(user_text, ctx, usage=None)
        if looks_like_action(user_text):
            packed = await self._nl_action(
                session_id=ctx.session_id,
                tenant_id=ctx.tenant_id,
                message=user_text,
                recent_hits=ctx.recent_hits,
                upload_file=ctx.upload_file,
            )
            packed["chatbot_result"]["activeDocument"] = _public_active(ctx.active)
            return packed

        gate = classify_chatbot_intent(user_text)
        if gate.kind != "database_question":
            return self._pack(
                user_text=user_text,
                reply=gate.reply,
                blocks=gate.blocks,
                hits=[],
                tenant_id=ctx.tenant_id,
                specific_id=ctx.specific_id or None,
                action=None,
                action_to="Repository" if gate.kind in {"greeting", "help"} else None,
                action_context=None,
                active_document=ctx.active,
            )

        catalog = detect_catalog_list(user_text)
        if catalog == "workflows":
            return await self._catalog_summary(user_text, "workflow", ctx)
        if catalog:
            packed = await self._list_catalog(
                user_text=user_text,
                kind=catalog,
                tenant_id=ctx.tenant_id,
                specific_id=ctx.specific_id,
                workspace_id=ctx.workspace_id,
            )
            packed["chatbot_result"]["activeDocument"] = _public_active(ctx.active)
            return packed

        # Search uses this message, tenantId, and earlier messages.
        # A payload repository id does not lock the search.
        plan = await plan_document_ticket_search(
            self._llm,
            message=user_text,
            specific_id="",
            history=ctx.history,
        )
        plan = continue_from_history(plan, user_text, ctx.history)
        if plan.target == "ask_repository":
            plan = SearchPlan(target="ask_term", query="", source=plan.source, usage=plan.usage)
        logger.info(
            "chatbot_search_plan",
            extra={
                "target": plan.target,
                "source": plan.source,
                "tenant_id": ctx.tenant_id,
            },
        )
        if plan.target == "ask_term" or not plan.query:
            return self._ask_lookup_suggestion(
                user_text=user_text,
                tenant_id=ctx.tenant_id,
                documents=classify_search_scope(user_text) == "repository",
                active_document=ctx.active,
            )
        return await self._search(plan.query or normalize_query(user_text), ctx, usage=plan.usage)

    # --- Records: due dates, amounts, totals, and answers from fields + document text ----------
    # (from ezofis-platform's chatbot; numbers are computed in code, the model only words them)

    async def _records_route(self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> Optional[dict]:
        """Plan the data question and answer it from the records (and the documents' text).
        None when it is not a records question, so the caller searches instead."""
        focus = ctx.state.get("records_focus") if isinstance(ctx.state.get("records_focus"), dict) else None
        plan = await plan_question(self._llm, message=user_text, history=ctx.history, focus=focus)
        plan = resolve_followup(plan, user_text, ctx.history, focus)
        if plan is None or plan.mode not in ("records", "documents"):
            return None
        ask_text = ""
        if plan.mode == "records":
            texts = [f.value for f in plan.filters if f.field == "text" and f.value]
            if texts and all(f.field == "text" for f in plan.filters):
                ask_text = texts[0]
        else:
            ask_text = plan.keyword
        if ask_text:
            answered = await self._answer_ask(
                user_text, ctx, text=ask_text, usage=merge_usage(usage, plan.usage), strict=plan.mode == "documents"
            )
            if answered is not None:
                return answered
            if plan.mode == "documents":
                return None
        return await self._answer_records(user_text, ctx, plan, usage=merge_usage(usage, plan.usage))

    async def _record_fields_for(self, file_name: str, ctx: "_TurnContext") -> dict[str, Any]:
        """The workflow record of this file's invoice (by its number, e.g. INV-2026-7002):
        due date, status, amount, supplier and a few labelled fields. Empty when none."""
        number = _DOC_NUMBER_RE.search(file_name or "")
        key = number.group(0) if number else re.split(r"[_.]", file_name or "")[0].strip()
        if len(key) < 4:
            return {}
        try:
            data = await self._dispatcher.dispatch(
                "query_records",
                {
                    "tenant_id": ctx.tenant_id,
                    "filters": [{"field": "text", "op": "contains", "value": key}],
                    "today": date.today().isoformat(),
                    "limit": 3,
                    "invoices_only": True,
                },
            )
        except (ToolExecutionError, ToolNotFoundError):
            return {}
        records = list((data or {}).get("records") or []) if isinstance(data, dict) else []
        if not records:
            return {}
        rec = next(
            (r for r in records if str(r.get("number") or "").strip().lower() == key.lower()), records[0]
        )
        out: dict[str, Any] = {}
        for label, value in (
            ("Due date", rec.get("due_date")),
            ("Status", rec.get("status")),
            ("Amount", rec.get("amount")),
            ("Supplier", rec.get("vendor")),
        ):
            if value not in (None, ""):
                out[label] = value
        for label, value in list((rec.get("details") or {}).items())[:12]:
            out.setdefault(str(label), value)
        return out

    async def _set_records_focus(self, ctx: "_TurnContext", focus: Optional[dict]) -> None:
        """Remember who the last data answer was about, for "and when are they due?"."""
        if not focus:
            return
        state = {**ctx.state, "records_focus": focus}
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    async def _answer_records(
        self, user_text: str, ctx: "_TurnContext", plan: Any, *, usage: Optional[dict]
    ) -> dict:
        """Filter / count / total the records in code, then word the answer."""
        filters = [{"field": f.field, "op": f.op, "value": f.value} for f in plan.filters]
        try:
            data = await self._dispatcher.dispatch(
                "query_records",
                {
                    "tenant_id": ctx.tenant_id,
                    "filters": filters,
                    "today": date.today().isoformat(),
                    "limit": 25,
                    # "invoices above 5000": leave purchase orders / PO master entries out.
                    "invoices_only": bool(_INVOICE_WORD_RE.search(fix_typos(user_text))),
                },
            )
        except (ToolExecutionError, ToolNotFoundError):
            logger.warning("chatbot_records_failed", extra={"tenant_id": ctx.tenant_id})
            data = None
        if not isinstance(data, dict):
            reply = "I couldn't read your workflow data just now. Please try again in a moment."
            return self._reply(user_text, reply, ctx, usage=usage)
        ops = {f.op for f in plan.filters}
        reply, answer_usage, follow_ups = await compose_records_answer(
            self._llm,
            question=user_text,
            data=data,
            aggregate=plan.aggregate,
            ops=ops,
            terms=[f.value for f in plan.filters if f.field == "text" and f.value],
            statuses=[f.value for f in plan.filters if f.field == "status" and f.value],
        )
        await self._set_records_focus(ctx, focus_from_records(data.get("records") or []))
        blocks = _our_blocks(answer_blocks(reply, data, ops, user_text, follow_ups))
        logger.info("chatbot_records_answer", extra={"tenant_id": ctx.tenant_id, "aggregate": plan.aggregate})
        return self._blocks_reply(user_text, reply, blocks, ctx, merge_usage(usage, answer_usage))

    async def _answer_ask(
        self, user_text: str, ctx: "_TurnContext", *, text: str, usage: Optional[dict], strict: bool
    ) -> Optional[dict]:
        """Answer about a named party or document from its records AND its documents' stored text
        (form fields give amounts / dates / status; the text answers everything else).
        None when strict and nothing was found."""
        total_box = [0]

        async def records() -> list[dict]:
            try:
                data = await self._dispatcher.dispatch(
                    "query_records",
                    {
                        "tenant_id": ctx.tenant_id,
                        "filters": [{"field": "text", "op": "contains", "value": text}],
                        "today": date.today().isoformat(),
                        "limit": 8,
                    },
                )
            except (ToolExecutionError, ToolNotFoundError):
                return []
            if isinstance(data, dict):
                total_box[0] = int((data.get("computed") or {}).get("count") or 0)
                return list(data.get("records") or [])
            return []

        async def documents() -> list[dict]:
            try:
                found_hits = await run_global_search(
                    self._dispatcher,
                    query=text,
                    tenant_id=ctx.tenant_id,
                    specific_id="",
                    limit=self._limit,
                    rag_limit=self._rag_limit,
                    tools=("search_repo_metadata", "search_repo_rag"),
                )
            except ValueError:
                return []
            found, seen = [], set()
            for hit in found_hits.hits:
                if hit.type != "document" or not isinstance(hit.id, dict):
                    continue
                item_id = str(hit.id.get("itemId") or hit.entity_id or "")
                if not item_id or item_id in seen:
                    continue
                seen.add(item_id)
                found.append(
                    {
                        "itemId": item_id,
                        "repositoryId": str(hit.id.get("repositoryId") or ""),
                        "name": hit.ifileName or hit.entity_name or "",
                    }
                )
            if not found:
                return []
            try:
                return list(
                    await self._dispatcher.dispatch(
                        "read_documents",
                        {"tenant_id": ctx.tenant_id, "documents": found, "question": user_text},
                    )
                    or []
                )
            except (ToolExecutionError, ToolNotFoundError):
                return []

        recs, docs = await asyncio.gather(records(), documents())
        if strict and not recs and not docs:
            return None
        if not recs and not docs:
            return None
        reply, follow_ups, ask_usage = await compose_ask_answer(
            self._llm, question=user_text, records=recs, docs=docs, terms=text
        )
        await self._set_records_focus(ctx, focus_from_records(recs) or {"text": text, "label": text})
        blocks = _our_blocks(ask_blocks(reply, recs, docs, follow_ups, user_text, total_box[0]))
        logger.info("chatbot_records_ask", extra={"tenant_id": ctx.tenant_id})
        return self._blocks_reply(user_text, reply, blocks, ctx, merge_usage(usage, ask_usage))

    async def _search_by_words(self, query: str, ctx: "_TurnContext", tools: Any) -> list:
        """Search each meaningful word; files matching the most words come first."""
        words = [
            w for w in re.findall(r"[\w.-]+", query or "")
            if len(w) > 2 and w.lower() not in _GENERIC_SEARCH_WORDS
        ][:4]
        if len(words) < 2:
            return []
        # File details only (fast): the content search is far slower and runs once per word here.
        fast = tuple(t for t in (tools or ()) if "rag" not in t and "comment" not in t) or ("search_repo_metadata",)
        tools = fast
        results = await asyncio.gather(
            *(
                run_global_search(
                    self._dispatcher,
                    query=word,
                    tenant_id=ctx.tenant_id,
                    specific_id="",
                    limit=self._limit,
                    rag_limit=self._rag_limit,
                    tools=tools,
                )
                for word in words
            ),
            return_exceptions=True,
        )
        score: dict[tuple[str, str], int] = {}
        first: dict[tuple[str, str], Any] = {}
        for res in results:
            if isinstance(res, BaseException):
                continue
            keys_here: set[tuple[str, str]] = set()
            for hit in res.hits:
                key = _search_hit_key(hit)
                if key in keys_here:
                    continue
                keys_here.add(key)
                first.setdefault(key, hit)
                score[key] = score.get(key, 0) + 1
        if not score:
            return []
        best = max(score.values())
        # With several words, a file must match at least two of them (or all, when only one word hit).
        needed = 2 if best >= 2 else 1
        ranked = sorted((k for k, s in score.items() if s >= needed), key=lambda k: -score[k])
        return [first[k] for k in ranked]

    async def _active_fact(self, ctx: "_TurnContext", kind: str) -> str:
        """The supplier or PO number of the file we're talking about (remembered facts first)."""
        active = ctx.active or {}
        sources: list[dict] = []
        if isinstance(active.get("facts"), dict):
            sources.append(active["facts"])
        if (active.get("type") or "document").lower() in {"document", "documents"} and active.get("item_id"):
            details = _reply_details(await self._fetch_content(ctx.tenant_id, active)) or {}
            sources.append(details.get("fields") or {})
        for fields in sources:
            for name, value in fields.items():
                text = str(value).strip()
                if text and _fact_kind(str(name)) == kind:
                    return text.rstrip(".")[:120]
        return ""

    async def _active_supplier(self, ctx: "_TurnContext") -> str:
        return await self._active_fact(ctx, "supplier")

    async def _count_po(self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        """Files that carry one PO number: the one named, or the current file's own PO."""
        named = _PO_CODE_RE.search(user_text)
        po = named.group(0).upper().replace(" ", "-") if named else await self._active_fact(ctx, "po")
        last_query = str(ctx.state.get("last_query") or "").strip()
        if not po and _PO_CODE_RE.fullmatch(last_query):
            # The current file was found by this PO number.
            po = last_query.upper()
        if not po:
            reply = "Which PO should I count? Give me the PO number, for example: how many files have PO-70002."
            return self._reply(user_text, reply, ctx, usage=usage)
        result = await run_global_search(
            self._dispatcher,
            query=po,
            tenant_id=ctx.tenant_id,
            specific_id="",
            limit=self._limit,
            rag_limit=self._rag_limit,
            tools=tools_for_plan(SearchPlan(target="documents", query=po, source="agent")),
        )
        seen: set[tuple[str, str]] = set()
        files = []
        for hit in result.hits:
            if str(getattr(hit, "type", "") or getattr(hit, "entity_type", "") or "document").lower() not in {
                "document", "documents",
            }:
                continue
            key = _search_hit_key(hit)
            if key in seen:
                continue
            seen.add(key)
            files.append(hit)
        if not files:
            return self._reply(user_text, f"I couldn't find any files with {po}.", ctx, usage=usage)
        formatted = format_search_blocks(
            GlobalSearchResult(query=po, hits=files), workspace_id=ctx.workspace_id, specific_id=""
        )
        names = [str(h.get("ifileName") or h.get("name") or "") for h in formatted["hits"]]
        count = len(names)
        shown = ", ".join(n for n in names[:3] if n)
        rest = f", and {count - 3} more" if count > 3 else ""
        noun = "file has" if count == 1 else "files have"
        reply = f"{count} {noun} {po}: {shown}{rest}. Say show them to see the list."
        await self._save_state(
            ctx.session_id,
            ctx.tenant_id,
            {
                **ctx.state,
                "last_query": po,
                "recent_files": _recent_files(formatted["hits"], formatted["text"]["blocks"]),
            },
        )
        logger.info("chatbot_po_count", extra={"tenant_id": ctx.tenant_id})
        return self._reply(user_text, reply, ctx, usage=usage)

    async def _more_like_this(self, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """Search again with the last search, or the file's own PO / supplier, and list the other files."""
        query = label = str(ctx.state.get("last_query") or "").strip()
        by_supplier = bool(_SAME_SUPPLIER_RE.search(user_text))
        by_po = bool(_SAME_PO_RE.search(user_text))
        if by_po:
            po = await self._active_fact(ctx, "po")
            if po:
                query = label = po
                by_supplier = False
        elif by_supplier:
            supplier = await self._active_supplier(ctx)
            if supplier:
                query = label = supplier
        if not query:
            return None
        label = label.rstrip(".")
        active = ctx.active or {}
        current = (str(active.get("item_id") or ""), str(active.get("name") or "").strip().casefold())
        if query == str(ctx.state.get("last_query") or "").strip():
            # The other files of the last search are remembered: show them without searching again.
            remembered = [
                item
                for item in ctx.state.get("recent_files") or []
                if isinstance(item, dict)
                and item.get("card")
                and not _same_file(
                    (str(item.get("item_id") or ""), str(item.get("name") or "").casefold()), current
                )
            ]
            if remembered:
                count = len(remembered)
                reply = (
                    f"Here {'is' if count == 1 else 'are'} the other {count} "
                    f"{'file' if count == 1 else 'files'} for {label}. "
                    "Tell me which one you'd like, for example the first one, or ask me about it."
                )
                blocks = [
                    {"type": "paragraph", "text": reply},
                    {"type": "cards", "items": [item["card"] for item in remembered]},
                ]
                # Numbered as shown, so "the first one" means the first card here.
                current_entry = [
                    item
                    for item in ctx.state.get("recent_files") or []
                    if isinstance(item, dict) and item not in remembered
                ]
                await self._save_state(
                    ctx.session_id, ctx.tenant_id, {**ctx.state, "recent_files": remembered + current_entry}
                )
                return self._pack(
                    user_text=user_text,
                    reply=reply,
                    blocks=blocks,
                    hits=[_hit_from_active(item) for item in remembered],
                    tenant_id=ctx.tenant_id,
                    specific_id=None,
                    action=None,
                    action_to=None,
                    action_context=None,
                    usage=None,
                    active_document=ctx.active,
                )
        result = await run_global_search(
            self._dispatcher,
            query=query,
            tenant_id=ctx.tenant_id,
            specific_id="",
            limit=self._limit,
            rag_limit=self._rag_limit,
            tools=tools_for_plan(SearchPlan(target="both", query=query, source="agent")),
        )
        seen: set[tuple[str, str]] = set()
        others = []
        for hit in result.hits:
            key = _search_hit_key(hit)
            if key in seen or _same_file(key, current):
                continue
            seen.add(key)
            others.append(hit)
        label = label.rstrip(".")
        joiner = "from" if by_supplier and query != str(ctx.state.get("last_query") or "") else "with"
        name = str(active.get("name") or "").strip()
        if not others:
            reply = (
                f"No, {name} is the only file I can find {joiner} {label}."
                if name
                else f"I couldn't find any other files {joiner} {label}."
            )
            return self._reply(user_text, reply, ctx, usage=None)
        formatted = format_search_blocks(
            GlobalSearchResult(query=query, hits=others),
            workspace_id=ctx.workspace_id,
            specific_id="",
        )
        count = len(formatted["hits"])
        more = "more " if name else ""
        reply = (
            f"Yes, I found {count} {more}{'file' if count == 1 else 'files'} {joiner} {label}. "
            "Pick one to open it, or ask me about it."
        )
        blocks = formatted["text"]["blocks"]
        if blocks and blocks[0].get("type") == "paragraph":
            blocks[0]["text"] = reply
        else:
            blocks.insert(0, {"type": "paragraph", "text": reply})
        _hide_match_labels(blocks)
        await self._save_state(
            ctx.session_id,
            ctx.tenant_id,
            {**ctx.state, "last_query": query, "recent_files": _recent_files(formatted["hits"], blocks)},
        )
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=blocks,
            hits=formatted["hits"],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=formatted.get("action"),
            action_to=formatted.get("actionTo"),
            action_context=formatted.get("actionContext"),
            usage=None,
            active_document=ctx.active,
        )

    async def _search(
        self, query: str, ctx: "_TurnContext", *, usage: Optional[dict], question: str = ""
    ) -> dict:
        """Run the search, show the matching files (best first) and make the best one active.

        With a question ("what is the amount on INV-7003"), the reply answers it from that file.
        """
        tools = tools_for_plan(SearchPlan(target="both", query=query, source="agent"))
        result = await run_global_search(
            self._dispatcher,
            query=query,
            tenant_id=ctx.tenant_id,
            specific_id="",
            limit=self._limit,
            rag_limit=self._rag_limit,
            tools=tools,
        )
        alternate = _amount_variant(query) or _name_variant(query)
        if not result.hits and alternate:
            # Fields often store 5203.65 while the text says 5,203.65 (or the reverse).
            retry = await run_global_search(
                self._dispatcher,
                query=alternate,
                tenant_id=ctx.tenant_id,
                specific_id="",
                limit=self._limit,
                rag_limit=self._rag_limit,
                tools=tools,
            )
            if retry.hits:
                result = GlobalSearchResult(query=query, hits=retry.hits)
        if not result.hits:
            # "the bluepeak laptop invoice": no file has that exact phrase; look for its words.
            words_hits = await self._search_by_words(query, ctx, tools)
            if words_hits:
                result = GlobalSearchResult(query=query, hits=words_hits)
        # The best match first, then the other files that matched (each file once).
        distinct = []
        seen: set[tuple[str, str]] = set()
        for hit in _exact_name_first(result.hits, query):
            key = _search_hit_key(hit)
            if key in seen:
                continue
            seen.add(key)
            distinct.append(hit)
            if len(distinct) >= _SEARCH_SHOW:
                break
        # Only the best match is shown; the others are remembered for "show the others",
        # "the second one" and "any other documents like this".
        all_formatted = format_search_blocks(
            GlobalSearchResult(query=result.query, hits=distinct),
            workspace_id=ctx.workspace_id,
            specific_id="",
        )
        formatted = format_search_blocks(
            GlobalSearchResult(query=result.query, hits=distinct[:1]),
            workspace_id=ctx.workspace_id,
            specific_id="",
        )
        more_count = max(0, len(all_formatted["hits"]) - 1)
        active = ctx.active
        blocks = formatted["text"]["blocks"]
        if formatted["hits"]:
            active = active_document_from_hit(formatted["hits"][0]) or active
            content = None
            if active and (active.get("type") or "").lower() in {"document", "documents"}:
                content = await self._fetch_content(ctx.tenant_id, active)
            details = _with_description_fields(_reply_details(content), distinct[0] if distinct else None)
            if active is not None:
                active = {**active, "facts": _key_facts(details)}
            await self._save_state(
                ctx.session_id,
                ctx.tenant_id,
                {
                    **ctx.state,
                    "previous_document": ctx.active if ctx.active and ctx.active.get("name") != (active or {}).get("name") else ctx.state.get("previous_document"),
                    "active_document": active,
                    "last_query": result.query,
                    "recent_files": _recent_files(all_formatted["hits"], all_formatted["text"]["blocks"]),
                },
            )
            ctx.active = active
            if question and content is not None:
                # "What is the amount on INV-7003?": find it and answer in one reply.
                answer, reply_usage = await answer_about_document(
                    self._llm,
                    # This file was found with the value in the question: answer about this file.
                    question=f"{question} (Answer about this file; it was found by searching for {query}.)",
                    history=ctx.history,
                    document_name=str(active.get("name") or ""),
                    fields=(details or {}).get("fields") or {},
                    text=str(content.get("text") or ""),
                    chunks=list(content.get("chunks") or []),
                )
                more = (
                    f" I also found {more_count} other {'file' if more_count == 1 else 'files'}; "
                    "say show the others to see them."
                    if more_count
                    else ""
                )
                reply = f"From {active.get('name')}: {answer}{more}"
            else:
                reply, reply_usage = await friendly_search_reply(
                    self._llm,
                    query=query,
                    hits=formatted["hits"],
                    fallback=_found_reply(formatted["hits"][0], more_count),
                    details=details,
                    more_count=more_count,
                )
            if blocks and blocks[0].get("type") == "paragraph":
                blocks[0]["text"] = reply
        else:
            reply_usage = None
            still = str((ctx.active or {}).get("name") or "").strip()
            on = f" We're still on {still}." if still else ""
            reply = (
                f"I couldn't find {query}.{on} Try a file name, number or another spelling."
            )
            blocks = [{"type": "paragraph", "text": reply}]
        _hide_match_labels(blocks)
        return self._pack(
            user_text=query,
            reply=reply,
            blocks=blocks,
            hits=formatted["hits"],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=formatted.get("action"),
            action_to=formatted.get("actionTo"),
            action_context=formatted.get("actionContext"),
            usage=merge_usage(usage, reply_usage),
            active_document=active,
        )

    async def _ask_document(self, question: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        """Answer from the active document's fields and text, read fresh for this question."""
        active = ctx.active or {}
        name = str(active.get("name") or "this document")
        if (active.get("type") or "document").lower() in {"document", "documents"}:
            content = await self._fetch_content(ctx.tenant_id, active)
            if content is None:
                await self._save_state(
                    ctx.session_id, ctx.tenant_id, {**ctx.state, "active_document": None}
                )
                reply = (
                    f"I can't open {name} any more. It may have been deleted or moved. "
                    "Search for it again."
                )
                return self._pack(
                    user_text=question,
                    reply=reply,
                    blocks=[{"type": "paragraph", "text": reply}],
                    hits=[],
                    tenant_id=ctx.tenant_id,
                    specific_id=None,
                    action=None,
                    action_to=None,
                    action_context=None,
                    usage=usage,
                    active_document=None,
                )
        else:
            # Tickets and comments: answer from what the search returned.
            content = {
                "fields": {
                    key: active.get(key)
                    for key in ("name", "type", "request_no", "description", "matched_value")
                    if active.get(key)
                },
                "text": "",
                "chunks": [],
            }
        plain_fields: dict[str, Any] = {}
        for key, value in (content.get("fields") or {}).items():
            if isinstance(value, str) and looks_like_json(value):
                for sub, item in flatten_fields(str(key), value).items():
                    plain_fields.setdefault(sub, item)
            else:
                plain_fields.setdefault(str(key), value)
        # Values read when the file was found (from its AI summary), if the fields lack them.
        for key, value in (active.get("facts") or {}).items() if isinstance(active.get("facts"), dict) else []:
            plain_fields.setdefault(str(key), value)
        last_query = str(ctx.state.get("last_query") or "").strip()
        if last_query and _PO_CODE_RE.fullmatch(last_query) and not any(
            _fact_kind(str(k)) == "po" for k in plain_fields
        ):
            # The file came up when searching this PO number, so the PO appears in it.
            plain_fields["Found by searching for"] = last_query
        # The invoice's workflow record often holds the due date, status and amount that the
        # file's own fields lack: add them, so both sources give the same answer.
        for key, value in (await self._record_fields_for(name, ctx)).items():
            plain_fields.setdefault(f"Workflow record – {key}", value)
        reply, answer_usage = await answer_about_document(
            self._llm,
            question=question,
            history=ctx.history,
            document_name=name,
            fields=plain_fields,
            text=str(content.get("text") or ""),
            chunks=list(content.get("chunks") or []),
        )
        # Text only: the file was already shown with the search, and activeDocument
        # in the result says which file this answer is about.
        return self._pack(
            user_text=question,
            reply=reply,
            blocks=[{"type": "paragraph", "text": reply}],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=merge_usage(usage, answer_usage),
            active_document=active,
        )

    async def _run_on_demand(
        self, agent_id: str, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]
    ) -> dict:
        """Run an agent for the user's file.

        A file attached in the chat gets a short summary here, with an offer to upload
        it. A file in a repository opens on the agent's own screen in the file viewer
        (chatbot_result.openView), and that screen runs the agent, exactly as when the
        user clicks its button there.
        """
        agent = get_agent(agent_id)
        active = ctx.active or {}
        if agent is None:
            return self._reply(user_text, "That isn't available from the chat yet.", ctx, usage=usage)
        is_document = (active.get("type") or "document").lower() in {"document", "documents"}
        has_file = bool(ctx.upload_file and ctx.upload_file.get("content_base64"))
        if has_file and (ctx.attachment_is_new or not active):
            return await self._summarise_attachment(agent.title, user_text, ctx, usage=usage)
        if not (active and is_document and active.get("item_id") and active.get("repository_id")):
            reply = (
                f"Which file would you like the {agent.title} for? Attach it here, or tell me "
                "which file and repository, for example: find INV-1001."
            )
            return self._reply(user_text, reply, ctx, usage=usage)
        name = str(active.get("name") or "this document")
        reply = f"Opening the {agent.title} for {name}."
        packed = self._pack(
            user_text=user_text,
            reply=reply,
            blocks=[{"type": "paragraph", "text": reply}],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=usage,
            active_document=active,
        )
        packed["chatbot_result"]["openView"] = {
            "view": agent.ui_view,
            "itemId": str(active.get("item_id")),
            "repositoryId": str(active.get("repository_id")),
            "itemName": name,
        }
        logger.info("chatbot_open_agent_view", extra={"agent": agent_id, "tenant_id": ctx.tenant_id})
        return packed

    def _wants_attachment_insight(
        self, route: str, decision: RouteDecision, user_text: str, ctx: "_TurnContext"
    ) -> bool:
        """Insight about the attached file (not a ticket's AI Insights)."""
        upload = ctx.upload_file or {}
        if not upload.get("content_base64"):
            return False
        if route != "insight" and not _INSIGHT_WORDS_RE.search(fix_typos(user_text)):
            return False
        if ctx.attachment_is_new:
            return True
        # A file attached a few messages ago: only when no ticket is named or being talked about.
        return not decision.search_query and not (ctx.active or {}).get("instance_id")

    async def _attachment_insight(self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        """Read the attached file (OCR + summary agent), then give three short insight points."""
        upload = ctx.upload_file or {}
        name = str(upload.get("file_name") or "the file").strip()
        if self._summarize_file is None:
            return self._reply(user_text, f"I can't read {name} here right now.", ctx, usage=usage)
        try:
            raw = base64.b64decode(str(upload.get("content_base64") or ""), validate=False)
        except (binascii.Error, ValueError):
            raw = b""
        if not raw:
            return self._reply(user_text, f"I couldn't read {name}. Please attach it again.", ctx, usage=usage)
        try:
            result = await self._summarize_file(
                session_id=ctx.session_id,
                message=user_text,
                history=[],
                document_job={
                    "file_bytes": raw,
                    "filename": name,
                    "content_type": str(upload.get("content_type") or "") or None,
                    "tenant_id": ctx.tenant_id,
                },
            )
        except Exception:
            logger.warning("chatbot_attachment_insight_read_failed", extra={"tenant_id": ctx.tenant_id})
            result = {}
        body = (result.get("summary_result") if isinstance(result, dict) else None) or {}
        summary = str(body.get("document_summary") or "").strip()
        text = str(body.get("ocr_text") or "")
        if not summary and not text.strip():
            return self._reply(user_text, f"I couldn't read enough text from {name} to give an insight.", ctx, usage=usage)
        points, insight_usage = await attachment_insight(
            self._llm,
            document_name=name,
            document_type=str(body.get("document_type") or ""),
            summary=summary,
            key_facts=list(body.get("key_facts_extracted") or []),
            text=text,
        )
        if not points:
            # The model is off or failed: the summary's own key facts, as they are.
            points = [str(f).strip() for f in body.get("key_facts_extracted") or [] if str(f).strip()][:3]
        if not points:
            points = [summary[:300]]
        intro = f"Insight for {name}:"
        packed = self._pack(
            user_text=user_text,
            reply=f"{intro} " + " ".join(points),
            blocks=[
                {"type": "paragraph", "text": intro},
                *({"type": "paragraph", "text": f"• {p}"} for p in points),
            ],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=merge_usage(
                merge_usage(usage, result.get("usage") if isinstance(result, dict) else None), insight_usage
            ),
            active_document=ctx.active,
        )
        logger.info("chatbot_attachment_insight", extra={"tenant_id": ctx.tenant_id})
        return packed

    async def _summarise_attachment(
        self, title: str, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]
    ) -> dict:
        """A short summary of the attached file (OCR + summary agent), then offer to upload it."""
        upload = ctx.upload_file or {}
        name = str(upload.get("file_name") or "the file").strip()
        if self._summarize_file is None:
            return self._reply(user_text, f"I can't summarise {name} here right now.", ctx, usage=usage)
        try:
            raw = base64.b64decode(str(upload.get("content_base64") or ""), validate=False)
        except (binascii.Error, ValueError):
            raw = b""
        if not raw:
            return self._reply(user_text, f"I couldn't read {name}. Please attach it again.", ctx, usage=usage)
        try:
            result = await self._summarize_file(
                session_id=ctx.session_id,
                message=user_text,
                history=[],
                document_job={
                    "file_bytes": raw,
                    "filename": name,
                    "content_type": str(upload.get("content_type") or "") or None,
                    "tenant_id": ctx.tenant_id,
                },
            )
        except Exception:
            logger.warning("chatbot_attachment_summary_failed", extra={"tenant_id": ctx.tenant_id})
            result = {}
        body = result.get("summary_result") if isinstance(result, dict) else None
        summary = str((body or {}).get("document_summary") or "").strip()
        if not summary:
            reply = f"I couldn't read enough text from {name} to summarise it."
            return self._reply(user_text, reply, ctx, usage=usage)
        if len(summary) > 700:
            summary = summary[:700].rsplit(" ", 1)[0].rstrip(",.;: ") + "…"
        repos = [
            str(h.get("name") or "")
            for h in await self._catalog_hits(ctx.tenant_id)
            if str(h.get("type") or h.get("entity_type") or "").lower() == "repository"
        ]
        example = next((r for r in repos if r), "Accounts Payable")
        intro = f"Here's a short summary of {name}:"
        offer = (
            f"Would you like me to upload it to a repository, so you can open it there with the "
            f"full {title}? Tell me which one, for example: upload it to {example}."
        )
        packed = self._pack(
            user_text=user_text,
            reply=f"{intro} {summary} {offer}",
            blocks=[
                {"type": "paragraph", "text": intro},
                {"type": "paragraph", "text": summary},
                {"type": "paragraph", "text": offer},
            ],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=merge_usage(usage, result.get("usage") if isinstance(result, dict) else None),
            active_document=ctx.active,
        )
        logger.info("chatbot_attachment_summary", extra={"tenant_id": ctx.tenant_id})
        return packed

    async def _workflow_hits(self, tenant_id: str) -> list[dict]:
        return [
            h
            for h in await self._catalog_hits(tenant_id)
            if str(h.get("type") or h.get("entity_type") or "").lower() == "workflow"
        ]

    def _which_workflow(self, user_text: str, ctx: "_TurnContext", hits: list[dict], what: str,
                        usage: Optional[dict], asked: str = "") -> dict:
        names = [s["name"] for s in _catalog_sources(hits) if s["kind"] == "workflow"]
        examples = f" For example: {', '.join(names[:4])}." if names else ""
        lead = f'I couldn\'t find a workflow called "{asked}".' if asked else ""
        reply = " ".join(x for x in (lead, f"Which workflow should I {what}?{examples}") if x)
        if not names:
            return self._reply(user_text, reply, ctx, usage=usage)
        # The names as buttons, so a click answers it (no typing, no misreading).
        question = " ".join(x for x in (lead, f"Which workflow should I {what}?") if x)
        blocks = [
            {"type": "paragraph", "text": question},
            {"type": "choices", "items": [{"label": n} for n in names[:8]]},
        ]
        return self._blocks_reply(user_text, reply, blocks, ctx, usage)

    async def _set_count_flow(self, ctx: "_TurnContext", flow: Optional[dict]) -> None:
        state = dict(ctx.state)
        if flow is None:
            state.pop("count_flow", None)
        else:
            state["count_flow"] = flow
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    async def _count_flow_turn(self, flow: dict, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """The answer to "Which workflow should I count?". None when it is about something else."""
        if is_cancel(user_text):
            await self._set_count_flow(ctx, None)
            return self._reply(user_text, "Okay, I've stopped.", ctx, usage=None)
        await self._set_count_flow(ctx, None)
        if len(user_text.split()) > 8 or _NOT_AN_ANSWER_RE.search(user_text):
            # "start Accounts Payable", "upload this...": a new request, not the answer.
            return None
        workflows = [s for s in _catalog_sources(await self._workflow_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
        matches = _match_sources(fix_typos(user_text), workflows, "workflow")
        if not matches:
            # Not a workflow name: a new question, so the router takes it.
            return None
        question = str(flow.get("question") or user_text)
        decision = RouteDecision(route="count", workflow=matches[0]["name"], stage=str(flow.get("stage") or ""))
        return await self._count(decision, user_text, ctx, usage=None, question=question)

    async def _count(
        self,
        decision: RouteDecision,
        user_text: str,
        ctx: "_TurnContext",
        *,
        usage: Optional[dict],
        question: str = "",
    ) -> dict:
        """Ticket, inbox, repository or supplier counts, read as the signed-in user.
        question: the original count question, when user_text only answers "which workflow?"."""
        if decision.catalog in ("workflows", "repositories") and not (decision.workflow or decision.repository):
            # How many workflows / repositories exist, not the tickets or files in them.
            kind = "workflow" if decision.catalog == "workflows" else "repository"
            return await self._catalog_summary(user_text, kind, ctx)
        text = fix_typos(question or user_text)
        if asks_pending_with_me(text):
            return await self._count_inbox(decision.workflow, user_text, ctx, usage=usage)
        period = parse_period(text)
        blocked = unsupported_filter(text)
        if decision.repository:
            if blocked:
                return self._reply(user_text, cannot_count_reply(blocked, "files"), ctx, usage=usage)
            return await self._count_repository(
                decision.repository, user_text, ctx, usage=usage, period=period, supplier=decision.supplier
            )
        if decision.stage and decision.stage.lower() not in text.lower():
            # Keep the model's stage when its main word is in the message ("pending approvals"
            # -> Approval, also with typos around it); otherwise read it from the text.
            words = [w for w in re.findall(r"[a-z]{4,}", decision.stage.lower()) if w not in ("pending", "stage")]
            if not any(w.rstrip("s") in text.lower() for w in words):
                decision = replace(decision, stage=_stage_from_text(text) or "")
        if decision.supplier:
            if blocked:
                return self._reply(user_text, cannot_count_reply(blocked, "invoices"), ctx, usage=usage)
            return await self._count_supplier(decision.supplier, user_text, ctx, usage=usage, period=period)
        if period or blocked:
            what = f"{decision.workflow} tickets" if decision.workflow else "workflow tickets"
            kind = blocked or "period"
            return self._reply(user_text, cannot_count_reply(kind, what), ctx, usage=usage)
        hits = await self._workflow_hits(ctx.tenant_id)
        source = find_source(hits, "workflow", decision.workflow)
        if source is None and not decision.workflow:
            # Named earlier in the chat, or the only workflow there is.
            source = self._remembered_source(ctx, _catalog_sources(hits), "workflow")
        if source is None:
            # Remember the question, so the next answer (a workflow name) finishes this count.
            await self._set_count_flow(ctx, {"question": question or user_text, "stage": decision.stage})
            # "how many quotes...": "quotes" is what is counted, not a workflow name, so
            # say "couldn't find" only when the user really named a workflow.
            asked = decision.workflow
            if asked and len(asked.split()) < 2 and not _WORKFLOW_KIND_RE.search(text):
                asked = ""
            return self._which_workflow(user_text, ctx, hits, "count", usage, asked)
        counts: dict = {}
        if ctx.user_token:
            try:
                counts = await self._dispatcher.dispatch(
                    "chatbot_ticket_counts",
                    {
                        "tenant_id": ctx.tenant_id,
                        "workflow_id": source["id"],
                        "user_token": ctx.user_token,
                    },
                )
            except (ToolExecutionError, ToolNotFoundError):
                counts = {}
        if not isinstance(counts, dict) or not counts.get("ok"):
            reply = f"I couldn't get the ticket counts for {source['name']} right now. Please try again."
            return self._reply(user_text, reply, ctx, usage=usage)
        reply = count_reply(source["name"], counts, decision.stage)
        logger.info("chatbot_ticket_counts", extra={"tenant_id": ctx.tenant_id})
        state = {**ctx.state, "last_count": {"workflow": source["name"]}}
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=[
                {"type": "paragraph", "text": reply},
                {
                    "type": "cards",
                    "items": [
                        {
                            "title": source["name"],
                            "description": "Open its requests",
                            "type": "workflow",
                            "id": {"workflowId": source["id"]},
                        }
                    ],
                },
            ],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=usage,
            active_document=ctx.active,
        )

    async def _count_supplier(
        self,
        supplier: str,
        user_text: str,
        ctx: "_TurnContext",
        *,
        usage: Optional[dict],
        period: Optional[Period] = None,
    ) -> dict:
        """Files of one supplier: exact from each repository's supplier field, else a search."""
        name = supplier.strip().rstrip(".")
        if name.upper() == "ACTIVE" or name.lower() in {"this", "this supplier", "this vendor"}:
            name = await self._active_supplier(ctx)
            name = name.rstrip(".")
            if not name:
                reply = "Which supplier should I count? For example: how many invoices from APEX."
                return self._reply(user_text, reply, ctx, usage=usage)
        exact = await self._exact_supplier_count(name, ctx, period)
        lead = ""
        if exact is not None and not exact.startswith("I found no files"):
            return self._reply(user_text, exact, ctx, usage=usage)
        if exact is not None and period:
            return self._reply(user_text, exact, ctx, usage=usage)
        if exact is not None:
            lead = f"No file has {name} in its supplier field. "
        if period:
            return self._reply(
                user_text, cannot_count_reply("period", f"invoices from {name}"), ctx, usage=usage
            )
        try:
            raw = await self._dispatcher.dispatch(
                "search_repo_metadata",
                {"query": name, "tenant_id": ctx.tenant_id, "limit": _SUPPLIER_COUNT_LIMIT},
            )
        except (ToolExecutionError, ToolNotFoundError):
            raw = []
        seen: set[str] = set()
        names: list[str] = []
        wanted = name.lower()
        for item in raw or []:
            hit = item.model_dump() if isinstance(item, SearchHit) else item
            if not isinstance(hit, dict):
                continue
            if str(hit.get("type") or hit.get("entity_type") or "document").lower() != "document":
                continue
            text = " ".join(
                str(hit.get(k) or "") for k in ("matched_value", "description", "name", "ifileName")
            ).lower()
            if wanted not in text:
                continue
            id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
            key = str(id_obj.get("itemId") or hit.get("entity_id") or hit.get("name") or "")
            if not key or key in seen:
                continue
            seen.add(key)
            names.append(str(hit.get("ifileName") or hit.get("name") or "").strip())
        count = len(seen)
        if count == 0:
            reply = f"I couldn't find any documents from {name}."
        else:
            noun = "document" if count == 1 else "documents"
            more = " or more" if len(raw or []) >= _SUPPLIER_COUNT_LIMIT else ""
            copies: dict[str, int] = {}
            for n in names:
                if n:
                    copies[n] = copies.get(n, 0) + 1
            shown = ", ".join(
                f"{n} ({c} copies)" if c > 1 else n for n, c in list(copies.items())[:3]
            )
            examples = f" For example: {shown}." if shown else ""
            reply = f"{lead}I found {count}{more} {noun} that mention {name}.{examples}" if lead else (
                f"I found {count}{more} {noun} from {name}.{examples}"
            )
        logger.info("chatbot_supplier_count", extra={"tenant_id": ctx.tenant_id})
        return self._reply(user_text, reply, ctx, usage=usage)

    # --- starting a workflow through the real New request screen ---------------------

    async def _set_workflow_flow(self, ctx: "_TurnContext", flow: Optional[dict]) -> None:
        state = dict(ctx.state)
        if flow is None:
            state.pop("workflow_flow", None)
        else:
            state["workflow_flow"] = flow
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    async def _start_workflow_flow(
        self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict], named: str = ""
    ) -> dict:
        """Which workflow (asked unless known), the file if it needs one, confirm, then open
        its New request screen."""
        sources = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
        # The name the model read from the message first, then the message itself.
        matches = _match_sources(fix_typos(named), sources, "workflow") if named else []
        if not matches:
            matches = _match_sources(fix_typos(user_text), sources, "workflow")
        upload = ctx.upload_file or {}
        has_file = bool(upload.get("content_base64"))
        workflow = matches[0] if len(matches) == 1 else None
        if workflow is None and not matches and has_file:
            # A file to start with: only ticket workflows start from a file. Just one? Use it.
            kinds = await self._workflow_kinds(ctx, sources)
            tickets = [s for s in sources if kinds.get(str(s["id"])) == "ticket"]
            if len(tickets) == 1:
                workflow = tickets[0]
        if workflow is None and not matches:
            # Named earlier in the chat, or the only workflow there is: never ask again.
            workflow = self._remembered_source(ctx, sources, "workflow")
        flow = {"file_name": str(upload.get("file_name") or "") if has_file else "", "workflow": workflow}
        return await self._advance_workflow(flow, user_text, ctx, sources, usage=usage)

    async def _advance_workflow(
        self,
        flow: dict,
        user_text: str,
        ctx: "_TurnContext",
        sources: list[dict],
        *,
        usage: Optional[dict],
        lead: str = "",
    ) -> dict:
        workflows = [s for s in sources if s.get("kind") == "workflow"]
        if not flow.get("workflow"):
            options = workflows
            if flow.get("file_name"):
                # With a file, offer the workflows that start from a file (if there are any).
                kinds = await self._workflow_kinds(ctx, workflows)
                tickets = [s for s in workflows if kinds.get(str(s["id"])) == "ticket"]
                options = tickets or workflows
            if len(options) == 1:
                # Only one to choose from: use it.
                return await self._advance_workflow(
                    {**flow, "workflow": options[0]}, user_text, ctx, sources, usage=usage, lead=lead
                )
            if not options:
                await self._set_workflow_flow(ctx, None)
                return self._reply(user_text, "I couldn't find a workflow you can start.", ctx, usage=usage)
            await self._set_workflow_flow(ctx, {**flow, "step": "workflow"})
            with_file = f" with {flow['file_name']}" if flow.get("file_name") else ""
            reply = f"{lead} Which workflow would you like to start{with_file}?".strip()
            blocks = [
                {"type": "paragraph", "text": reply},
                {"type": "choices", "items": [{"label": src["name"]} for src in options[:10]]},
            ]
            return self._blocks_reply(user_text, reply, blocks, ctx, usage)
        name = flow["workflow"]["name"]
        kind = flow.get("kind")
        if not kind:
            kind = (await self._workflow_kinds(ctx, [flow["workflow"]])).get(str(flow["workflow"]["id"])) or ""
            flow = {**flow, "kind": kind}
        if kind != "form" and not flow.get("file_name") and not flow.get("no_file"):
            # A ticket workflow starts from a file: ask for one here, or let the user pick one
            # of the preview files on its screen. (The previews are never shown in the chat.)
            await self._set_workflow_flow(ctx, {**flow, "step": "file"})
            reply = (
                f"{lead} {name} starts from a file. Attach it here (+ → Attach a file) and send it, "
                "or choose Pick a preview file to open its screen and pick one there."
            ).strip()
            blocks = [
                {"type": "paragraph", "text": reply},
                {"type": "choices", "items": [{"label": "Pick a preview file"}, {"label": "Cancel"}]},
            ]
            return self._blocks_reply(user_text, reply, blocks, ctx, usage)
        if ctx.auto:
            return await self._open_workflow(flow, user_text, ctx, usage=usage)
        file_name = flow.get("file_name") or ""
        with_file = f" with {file_name}" if file_name else ""
        await self._set_workflow_flow(ctx, {**flow, "step": "confirm"})
        if kind == "form":
            screen = "its form"
            note = "" if file_name else " If you have a file for it, attach it and I'll add it."
        else:
            screen = "its New request screen"
            note = ""
        reply = f"{lead} Start a new {name} request{with_file}? I'll open {screen}.{note}".strip()
        blocks = [
            {"type": "paragraph", "text": reply},
            {"type": "choices", "kind": "confirm", "items": [{"label": "Start"}, {"label": "Cancel"}]},
        ]
        return self._blocks_reply(user_text, reply, blocks, ctx, usage)

    async def _workflow_kinds(self, ctx: "_TurnContext", workflows: list[dict]) -> dict[str, str]:
        """workflow id -> 'ticket' (starts from a file) or 'form' ('' when unknown). Read-only,
        kept for 10 minutes."""
        now = time.monotonic()
        out: dict[str, str] = {}
        missing: list[str] = []
        for wf in workflows:
            key = (ctx.tenant_id.lower(), str(wf.get("id")).lower())
            cached = self._workflow_kind_cache.get(key)
            if cached and now - cached[1] < 600:
                out[str(wf.get("id"))] = cached[0]
            else:
                missing.append(str(wf.get("id")))

        async def read(workflow_id: str) -> tuple[str, str]:
            try:
                result = await self._dispatcher.dispatch(
                    "chatbot_workflow_kind", {"tenant_id": ctx.tenant_id, "workflow_id": workflow_id}
                )
            except (ToolExecutionError, ToolNotFoundError):
                return workflow_id, ""
            return workflow_id, str((result or {}).get("kind") or "") if isinstance(result, dict) else ""

        for workflow_id, kind in await asyncio.gather(*(read(w) for w in missing[:20])):
            out[workflow_id] = kind
            if kind:
                self._workflow_kind_cache[(ctx.tenant_id.lower(), workflow_id.lower())] = (kind, now)
        return out

    async def _open_workflow(
        self, flow: dict, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]
    ) -> dict:
        """Open the workflow's New request screen (after Start, or straight away in Auto)."""
        workflow = flow["workflow"]
        await self._remember_source(ctx, {**workflow, "kind": "workflow"})
        await self._set_workflow_flow(ctx, {**flow, "step": "open"})
        reply = f"Opening a new {workflow['name']} request."
        if flow.get("file_name"):
            reply += f" {flow['file_name']} is added, and I'll tell you what it fills in."
        if ctx.auto:
            reply += " I'll submit it as soon as the form is filled."
        packed = self._reply(user_text, reply, ctx, usage=usage)
        packed["chatbot_result"]["openView"] = {
            "view": "newRequest",
            "workflowId": workflow["id"],
            "workflowName": workflow["name"],
        }
        return packed

    async def _workflow_flow_turn(self, flow: dict, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """An answer to a workflow-start step. None when the message is about something else."""
        step = flow.get("step")
        short = len(user_text.split()) <= 6
        if is_cancel(user_text):
            await self._set_workflow_flow(ctx, None)
            packed = self._reply(user_text, "Okay, nothing was started.", ctx, usage=None)
            if step in ("open", "fields"):
                packed["chatbot_result"]["uploadCommand"] = {"type": "cancel"}
            return packed
        if step == "file":
            # Waiting for the file to start the workflow with.
            upload = ctx.upload_file or {}
            if ctx.attachment_is_new and upload.get("content_base64"):
                sources = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
                workflow = flow.get("workflow")
                if not workflow:
                    matches = _match_sources(fix_typos(user_text), sources, "workflow")
                    workflow = matches[0] if len(matches) == 1 else self._remembered_source(ctx, sources, "workflow")
                updated = {"file_name": str(upload.get("file_name") or ""), "workflow": workflow}
                return await self._advance_workflow(updated, user_text, ctx, sources, usage=None)
            picked = await choose_option(
                self._llm,
                question="This workflow starts from a file. Attach it here, or open the screen and "
                "pick one of the preview files there.",
                options=["Pick a preview file", "Cancel"],
                message=user_text,
            )
            if picked == "Cancel":
                await self._set_workflow_flow(ctx, None)
                return self._reply(user_text, "Okay, nothing was started.", ctx, usage=None)
            if picked == "Pick a preview file":
                # The user picks a preview file on the screen instead.
                workflow = flow.get("workflow")
                if not workflow:
                    sources = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
                    return await self._advance_workflow(
                        {**flow, "no_file": True, "workflow": None}, user_text, ctx, sources, usage=None
                    )
                packed = await self._open_workflow({**flow, "no_file": True}, user_text, ctx, usage=None)
                note = "Pick one of the preview files there, or drop your own file, and I'll take it from there."
                packed["reply"] = f"{packed['reply']} {note}"
                blocks = packed["chatbot_result"]["text"]["blocks"]
                blocks.append({"type": "paragraph", "text": note})
                return packed
            if not short:
                await self._set_workflow_flow(ctx, None)
                return None
            reply = (
                "I don't see a file yet. Attach it here (+ → Attach a file) and send it, or choose "
                "Pick a preview file to open its screen and pick one there."
            )
            blocks = [
                {"type": "paragraph", "text": reply},
                {"type": "choices", "items": [{"label": "Pick a preview file"}, {"label": "Cancel"}]},
            ]
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if step == "workflow":
            sources = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
            matches = _match_sources(fix_typos(user_text), sources, "workflow")
            if matches:
                return await self._advance_workflow({**flow, "workflow": matches[0]}, user_text, ctx, sources, usage=None)
            if not short:
                await self._set_workflow_flow(ctx, None)
                return None
            return await self._advance_workflow(
                flow, user_text, ctx, sources, usage=None, lead=f'I couldn\'t find "{user_text.strip()}".'
            )
        if step == "confirm" and ctx.attachment_is_new and (ctx.upload_file or {}).get("content_base64"):
            # A file arrived while we ask Start?: start with it.
            sources = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
            updated = {**flow, "file_name": str((ctx.upload_file or {}).get("file_name") or "")}
            return await self._advance_workflow(updated, user_text, ctx, sources, usage=None)
        if step == "confirm":
            if not is_yes(user_text):
                if not short:
                    await self._set_workflow_flow(ctx, None)
                    return None
                return self._reply(user_text, "Please choose Start or Cancel.", ctx, usage=None)
            return await self._open_workflow(flow, user_text, ctx, usage=None)
        if step == "fields":
            fields = [f for f in flow.get("fields") or [] if isinstance(f, dict)]
            name = str((flow.get("workflow") or {}).get("name") or "the request")
            if is_yes(user_text):
                await self._set_workflow_flow(ctx, {**flow, "step": "fields"})
                packed = self._reply(user_text, f"Submitting the {name} request…", ctx, usage=None)
                packed["chatbot_result"]["uploadCommand"] = {"type": "submit"}
                return packed
            changes = parse_field_changes(user_text, fields)
            if changes:
                updated = [{**f, "value": changes[f["key"]]} if f.get("key") in changes else f for f in fields]
                await self._set_workflow_flow(ctx, {**flow, "fields": updated})
                if ctx.auto and not _missing_required(updated):
                    # Auto mode: the last missing value is in, so submit straight away.
                    packed = self._reply(
                        user_text, f"Got it. Submitting the {name} request…", ctx, usage=None
                    )
                    packed["chatbot_result"]["uploadCommand"] = {
                        "type": "set_fields", "values": changes, "then": "submit",
                    }
                    return packed
                reply, blocks = self._request_fields_reply(name, updated)
                packed = self._blocks_reply(
                    user_text, "Updated. " + reply, [{"type": "paragraph", "text": "Updated."}, *blocks], ctx, None
                )
                packed["chatbot_result"]["uploadCommand"] = {"type": "set_fields", "values": changes}
                return packed
            if not short:
                return None
            reply, blocks = self._request_fields_reply(name, fields)
            return self._blocks_reply(user_text, "Sorry, I didn't get that. " + reply, blocks, ctx, None)
        return None

    async def _find_ticket(self, request_no: str, ctx: "_TurnContext") -> dict:
        """The ticket's current stage and workflow, read from the tenant's ticket tables."""
        if not request_no:
            return {}
        try:
            raw = await self._dispatcher.dispatch(
                "search_tickets", {"query": request_no, "tenant_id": ctx.tenant_id, "limit": 10}
            )
        except (ToolExecutionError, ToolNotFoundError):
            return {}
        wanted = request_no.strip().lower()
        for item in raw or []:
            hit = item.model_dump() if isinstance(item, SearchHit) else item
            if not isinstance(hit, dict):
                continue
            id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
            number = str(id_obj.get("requestNo") or hit.get("requestNo") or hit.get("name") or "").strip()
            if number.lower() == wanted:
                meta = hit.get("metadata") if isinstance(hit.get("metadata"), dict) else {}
                found = {
                    "requestNo": number,
                    "stage": str(id_obj.get("stage") or meta.get("stage") or "").strip(),
                    "workflowName": str(id_obj.get("workflowName") or "").strip(),
                    "workflowId": str(id_obj.get("workflowId") or "").strip(),
                    "instanceId": str(id_obj.get("instanceId") or "").strip(),
                }
                return await self._with_live_stage(found, ctx)
        return {}

    async def _with_live_stage(self, ticket: dict, ctx: "_TurnContext") -> dict:
        """Add the stage and list (Inbox / Sent / Completed) from the API, as the user."""
        if not (ctx.user_token and ticket.get("workflowId") and ticket.get("instanceId")):
            return ticket
        try:
            live = await self._dispatcher.dispatch(
                "chatbot_ticket_stage",
                {
                    "tenant_id": ctx.tenant_id,
                    "workflow_id": ticket["workflowId"],
                    "instance_id": ticket["instanceId"],
                    "user_token": ctx.user_token,
                },
            )
        except (ToolExecutionError, ToolNotFoundError):
            return ticket
        if not isinstance(live, dict) or not live.get("ok"):
            return ticket
        return {**ticket, "stage": live.get("stage") or ticket.get("stage") or "", "box": live.get("box") or ""}

    async def _ticket_stage_text(self, ticket: dict, ctx: "_TurnContext") -> str:
        found = await self._with_live_stage(ticket, ctx) if ticket.get("instanceId") else {}
        if not found.get("stage"):
            found = await self._find_ticket(str(ticket.get("requestNo") or ""), ctx)
        stage = str(found.get("stage") or "").strip()
        if stage and isinstance(ctx.state.get("last_ticket"), dict):
            # Remember it, so "check status" right after says the same thing.
            state = {**ctx.state, "last_ticket": {**ctx.state["last_ticket"], "stage": stage}}
            await self._save_state(ctx.session_id, ctx.tenant_id, state)
            ctx.state = state
        if not stage:
            return ""
        if _AP_AGENT_STAGE_RE.search(stage):
            return " The AP agent is reading the invoice now."
        return f" It's now in the {stage} stage."

    async def _ticket_status(self, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """Where a ticket is now: the one named (REQ-12) or the last one started here."""
        named = _REQUEST_NO_RE.search(user_text or "")
        last = ctx.state.get("last_ticket") if isinstance(ctx.state.get("last_ticket"), dict) else {}
        request_no = named.group(0).upper() if named else str(last.get("requestNo") or "")
        if not request_no:
            return None
        is_last = bool(last.get("instanceId")) and str(last.get("requestNo") or "").lower() == request_no.lower()
        found: dict = {}
        if is_last:
            # Started here: its ids are known, so read its live stage first (search lags behind).
            found = await self._with_live_stage(dict(last), ctx)
            if not found.get("stage") and last.get("stage"):
                found = {**found, "stage": last["stage"]}
        if not found.get("stage"):
            searched = await self._find_ticket(request_no, ctx)
            found = {**found, **{k: v for k, v in searched.items() if v}} if searched else found
        if not found:
            reply = "I couldn't find that request yet. If it was just started, ask me again in a moment."
            return self._reply(user_text, reply, ctx, usage=None)
        # Never the request number: the request is named by its workflow.
        workflow = found.get("workflowName") or last.get("workflowName") or ""
        label = f"Your {workflow} request" if workflow else "Your request"
        stage = found.get("stage")
        box = found.get("box")
        if box == "Completed":
            reply = f"{label} is completed."
        elif stage and _AP_AGENT_STAGE_RE.search(stage):
            reply = f"{label} is with the AP agent, which is reading the invoice. Ask me again in a moment."
        elif stage:
            where = {"Inbox": " It's waiting in your inbox.", "Sent": " You've sent it on; it's with the next person."}.get(box or "", "")
            reply = f"{label} is in the {stage} stage.{where}"
        else:
            reply = (
                f"{label} has started. Its first step is still running (for an invoice, the AP "
                "agent is reading it), so there's no stage yet. Ask me again in a moment."
            )
        blocks: list[dict] = [{"type": "paragraph", "text": reply}]
        workflow_id = found.get("workflowId") or last.get("workflowId")
        instance_id = found.get("instanceId") or last.get("instanceId")
        if workflow_id and instance_id:
            blocks.append(
                {
                    "type": "cards",
                    "items": [
                        {
                            "title": f"{workflow} request" if workflow else "Request",
                            "description": "Open the request",
                            "type": "ticket",
                            "id": {"instanceId": instance_id, "workflowId": workflow_id},
                        }
                    ],
                }
            )
        blocks.append({"type": "choices", "items": [{"label": "Check status"}]})
        return self._blocks_reply(user_text, reply, blocks, ctx, None)

    @staticmethod
    def _request_fields_reply(
        workflow_name: str, fields: list[dict], auto_note: str = ""
    ) -> tuple[str, list[dict]]:
        return fields_summary(
            workflow_name,
            fields,
            action="Submit",
            action_text="start the request",
            head=f"The {workflow_name} request form has these values:",
            auto_note=auto_note,
        )

    async def _request_event(self, name: str, user_text: str, ctx: "_TurnContext", event: dict) -> dict:
        """The New request screen reached a step: fields filled, submitted, or blocked."""
        flow = ctx.state.get("workflow_flow") if isinstance(ctx.state.get("workflow_flow"), dict) else {}
        workflow_name = str(event.get("workflowName") or (flow.get("workflow") or {}).get("name") or "the workflow")
        if name == "request_form_ready":
            fields = [f for f in event.get("fields") or [] if isinstance(f, dict) and f.get("key")][:60]
            await self._set_workflow_flow(ctx, {**flow, "step": "fields", "fields": fields})
            if ctx.auto:
                # Auto mode: submit now. The screen checks the form (form settings, then stage
                # settings) and tells the chat what is missing, if anything.
                reply, blocks = self._request_fields_reply(
                    workflow_name, fields, auto_note=f"Submitting the {workflow_name} request now."
                )
                packed = self._blocks_reply(user_text, reply, blocks, ctx, None)
                packed["chatbot_result"]["uploadCommand"] = {"type": "submit"}
                return packed
            reply, blocks = self._request_fields_reply(workflow_name, fields)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if name == "request_submit_failed":
            missing = [str(m) for m in event.get("missing") or [] if str(m).strip()]
            await self._set_workflow_flow(ctx, {**flow, "step": "fields"})
            if missing:
                reply = (
                    f"The request still needs: {', '.join(missing)}. "
                    f"Tell me the values, for example: {missing[0]} is ..."
                )
                return self._reply(user_text, reply, ctx, usage=None)
            has_fields = bool(flow.get("fields"))
            reply, blocks = failure_reply(
                "start the request",
                str(event.get("error") or ""),
                changed="No request was created.",
                can_retry=has_fields,
            )
            if not has_fields:
                await self._set_workflow_flow(ctx, None)
                note = "Attach the file again and ask me to start the workflow, or start it on the screen."
                reply = f"{reply} {note}"
                blocks.insert(1, {"type": "paragraph", "text": note})
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        # request_submitted
        await self._set_workflow_flow(ctx, None)
        # The number is kept (to look the ticket up later) but never shown.
        request_no = str(event.get("requestNo") or "").strip()
        process_id = str(event.get("processId") or "").strip()
        workflow_id = str(event.get("workflowId") or (flow.get("workflow") or {}).get("id") or "").strip()
        ticket = {"requestNo": request_no, "workflowId": workflow_id, "instanceId": process_id, "workflowName": workflow_name}
        state = {**ctx.state, "last_ticket": ticket}
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state
        where = await self._ticket_stage_text(ticket, ctx)
        named = workflow_name if workflow_name != "the workflow" else ""
        reply = f"Done. Your {named} request is started.{where}".replace("Your  request", "Your request")
        blocks: list[dict] = [
            {"type": "paragraph", "text": reply},
            {"type": "paragraph", "text": "Ask me for its status any time, for example: what's the status?"},
            {"type": "choices", "items": [{"label": "Check status"}]},
        ]
        if process_id and workflow_id:
            blocks.append(
                {
                    "type": "cards",
                    "items": [
                        {
                            "title": f"{named} request" if named else "Request",
                            "description": "Open the request",
                            "type": "ticket",
                            "id": {"instanceId": process_id, "workflowId": workflow_id},
                        }
                    ],
                }
            )
        return self._blocks_reply(user_text, reply, blocks, ctx, None)

    # --- uploading an attached file ------------------------------------------------------

    async def _repositories(self, tenant_id: str) -> list[dict]:
        out: list[dict] = []
        for hit in await self._repository_hits(tenant_id):
            source = find_source([hit], "repository", str(hit.get("name") or ""))
            if source:
                out.append(source)
        return out

    async def _set_upload_flow(self, ctx: "_TurnContext", flow: Optional[dict]) -> None:
        state = dict(ctx.state)
        if flow is None:
            state.pop("upload_flow", None)
        else:
            state["upload_flow"] = flow
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    def _blocks_reply(
        self, user_text: str, reply: str, blocks: list[dict], ctx: "_TurnContext", usage: Optional[dict]
    ) -> dict:
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=blocks,
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=usage,
            active_document=ctx.active,
        )

    async def _start_upload(
        self,
        user_text: str,
        ctx: "_TurnContext",
        *,
        usage: Optional[dict],
        upload_type: str = "",
        repository: str = "",
        confirmed: bool = False,
    ) -> dict:
        """Upload the attached file: ask the type (unless named), then the repository."""
        upload = ctx.upload_file or {}
        repos = await self._repositories(ctx.tenant_id)
        flow = {
            # Only a type the user actually said; otherwise the chat always asks.
            "type": detect_type(fix_typos(user_text)),
            "repository": find_repository(repository, repos) if repository else find_repository(user_text, repos),
            "folder": folder_from_text(user_text),
            "file_name": str(upload.get("file_name") or "the file"),
            "ai_pick": wants_ai_to_pick(user_text),
        }
        # The user named the repository in this request (not one remembered from earlier).
        flow["named_repository"] = bool(flow["repository"])
        if (
            not confirmed
            and upload.get("content_base64")
            and not flow["repository"]
            and not flow["type"]
            and not upload_type
            and not _REPOSITORY_KIND_RE.search(fix_typos(user_text))
            and not _WORKFLOW_WORDS_RE.search(fix_typos(user_text))
        ):
            # "need to upload the file" names no repository, type or workflow: "upload" can
            # also mean into a workflow, so ask what to do with it (repository, workflow,
            # insight or summary) instead of deciding.
            return await self._attached_only_reply(user_text, ctx)
        if not flow["repository"]:
            # Named earlier in the chat ("I want to upload to Accounts Payable"): don't ask again.
            flow["repository"] = self._remembered_source(ctx, repos, "repository", only_one=False)
        # The message names a workflow but no repository ("send this to Accounts Payable"):
        # it could be either, so ask. A plain "upload this" is an upload.
        if not confirmed and not flow["repository"] and not _REPOSITORY_KIND_RE.search(fix_typos(user_text)):
            workflows = [s for s in _catalog_sources(await self._catalog_hits(ctx.tenant_id)) if s["kind"] == "workflow"]
            if _match_sources(fix_typos(user_text), workflows, "workflow"):
                return await self._ask_upload_or_workflow(user_text, ctx, usage=usage)
        if not upload.get("content_base64"):
            await self._set_upload_flow(ctx, {**flow, "step": "file"})
            reply = "Please attach the file first (+ → Attach a file), then send it here and I'll upload it."
            return self._reply(user_text, reply, ctx, usage=usage)
        return await self._advance_upload(flow, user_text, ctx, repos, usage=usage)

    async def _advance_upload(
        self,
        flow: dict,
        user_text: str,
        ctx: "_TurnContext",
        repos: list[dict],
        *,
        usage: Optional[dict],
        lead: str = "",
    ) -> dict:
        name = flow["file_name"]
        named = flow.get("named_repository", bool(flow.get("repository")))
        if not flow.get("type") and (ctx.auto or not named):
            # No type said and no repository named (Auto mode, or "upload it to a
            # repository"): Intelligent upload, so the AI classifies it and suggests where.
            flow = {**flow, "type": "intelligent"}
            if not named:
                # Not one remembered from earlier: the AI suggests the repository.
                flow["repository"] = None
        if not flow.get("type"):
            await self._set_upload_flow(ctx, {**flow, "step": "type"})
            reply, blocks = type_question(name, ai_pick=bool(flow.get("ai_pick")))
            return self._blocks_reply(user_text, reply, blocks, ctx, usage)
        repo = flow.get("repository") or None
        if not repo and not (flow["type"] == "intelligent" and not named):
            # Named earlier, or the only repository there is: use it, nothing to choose.
            repo = self._remembered_source(ctx, repos, "repository")
            if repo:
                flow = {**flow, "repository": repo}
        if repo:
            await self._remember_source(ctx, {**repo, "kind": "repository"})
        if flow["type"] == "intelligent":
            await self._set_upload_flow(ctx, {**flow, "step": "open"})
            reply = (
                f"Opening Intelligent Upload with {name}. The AI will classify it and fill the "
                "fields; check them and confirm there."
            )
            if ctx.auto:
                reply = (
                    f"Opening Intelligent Upload with {name}. The AI will classify it and fill the "
                    "fields, and I'll index it and tell you when it's done."
                )
            packed = self._reply(user_text, reply, ctx, usage=usage)
            packed["chatbot_result"]["openView"] = {
                "view": "upload",
                "mode": "intelligent",
                "repositoryId": (repo or {}).get("id", ""),
                "repositoryName": (repo or {}).get("name", ""),
            }
            return packed
        if not repo:
            await self._set_upload_flow(ctx, {**flow, "step": "repository"})
            reply, blocks = repository_question(repos, lead)
            return self._blocks_reply(user_text, reply, blocks, ctx, usage)
        if flow["type"] == "index":
            await self._set_upload_flow(ctx, {**flow, "step": "open"})
            folder = flow.get("folder") or ""
            where = f"{repo['name']} › {folder}" if folder else repo["name"]
            reply = (
                f"Opening Upload for {where} with {name}. Check or fill the index fields there "
                "(OCR helps), then save."
            )
            if ctx.auto:
                reply = (
                    f"Opening Upload for {where} with {name}. Once the index fields are filled "
                    "(OCR helps), I'll save it and tell you."
                )
            packed = self._reply(user_text, reply, ctx, usage=usage)
            packed["chatbot_result"]["openView"] = {
                "view": "upload",
                "mode": "index",
                "repositoryId": repo["id"],
                "repositoryName": repo["name"],
                "folderName": folder,
            }
            return packed
        # Quick upload: straight in after Confirm.
        await self._set_upload_flow(ctx, None)
        upload = ctx.upload_file or {}
        propose = {
            "tool": "chatbot_upload_repository_file",
            "arguments": {
                "tenant_id": ctx.tenant_id,
                "repository_id": repo["id"],
                "file_name": str(upload.get("file_name") or name),
                "content_base64": str(upload.get("content_base64") or ""),
                "content_type": str(upload.get("content_type") or "application/octet-stream"),
            },
        }
        return await self._propose(
            session_id=ctx.session_id,
            tenant_id=ctx.tenant_id,
            propose=propose,
            message=user_text,
            names={_guid_key(repo["id"]): repo["name"]},
        )

    async def _upload_flow_turn(self, flow: dict, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """The user's answer to an upload step. None when the message is about something else."""
        step = flow.get("step")
        if is_cancel(user_text):
            await self._set_upload_flow(ctx, None)
            packed = self._reply(user_text, "Okay, I won't upload it.", ctx, usage=None)
            if step in ("open", "classified", "classified_pick", "fields"):
                packed["chatbot_result"]["uploadCommand"] = {"type": "cancel"}
            return packed
        short = len(user_text.split()) <= 5
        if step == "file":
            upload = ctx.upload_file or {}
            if upload.get("content_base64"):
                repos = await self._repositories(ctx.tenant_id)
                updated = {
                    **flow,
                    "file_name": str(upload.get("file_name") or "the file"),
                    "type": flow.get("type") or detect_type(fix_typos(user_text)),
                    "repository": flow.get("repository") or find_repository(user_text, repos),
                }
                return await self._advance_upload(updated, user_text, ctx, repos, usage=None)
            if not short:
                await self._set_upload_flow(ctx, None)
                return None
            reply = "I don't see a file yet. Please attach it (+ → Attach a file) and send it here."
            return self._reply(user_text, reply, ctx, usage=None)
        if step == "classified":
            options = [o for o in flow.get("options") or [] if isinstance(o, dict) and o.get("name")]
            picked = pick_classified(user_text, options)
            if picked:
                await self._remember_source(ctx, {"id": picked["id"], "name": picked["name"], "kind": "repository"})
                command: dict = {"type": "proceed"}
                if picked.get("id"):
                    command["repositoryId"] = picked["id"]
                return await self._upload_command(
                    {**flow, "suggested": picked["name"]}, user_text, ctx, command,
                    f"Proceeding to indexing in {picked['name']}…",
                )
            if wants_other_repository(user_text):
                repos = await self._repositories(ctx.tenant_id)
                await self._set_upload_flow(ctx, {**flow, "step": "classified_pick"})
                reply, blocks = repository_question(repos)
                return self._blocks_reply(user_text, reply, blocks, ctx, None)
            repos = await self._repositories(ctx.tenant_id)
            other = find_repository(user_text, repos)
            if other:
                await self._remember_source(ctx, {**other, "kind": "repository"})
                return await self._upload_command(
                    {**flow, "suggested": other["name"]}, user_text, ctx,
                    {"type": "proceed", "repositoryId": other["id"]},
                    f"Proceeding to indexing in {other['name']}…",
                )
            if not short:
                return None
            names = " or ".join(o["name"] for o in options) or "the suggested repository"
            return self._reply(
                user_text, f"Please choose {names}, Choose another repository, or Cancel.", ctx, usage=None
            )
        if step == "classified_pick":
            repos = await self._repositories(ctx.tenant_id)
            repo = find_repository(user_text, repos)
            if repo:
                await self._remember_source(ctx, {**repo, "kind": "repository"})
                return await self._upload_command(
                    {**flow, "suggested": repo["name"]}, user_text, ctx,
                    {"type": "proceed", "repositoryId": repo["id"]},
                    f"Proceeding to indexing in {repo['name']}…",
                )
            if not short:
                return None
            reply, blocks = repository_question(repos, f'I couldn\'t find a repository called "{user_text.strip()}".')
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if step == "fields":
            fields = [f for f in flow.get("fields") or [] if isinstance(f, dict)]
            name = str(flow.get("file_name") or "the file")
            repo_name = str(flow.get("index_repository") or "")
            if is_yes(user_text):
                missing = [f for f in fields if f.get("required") and not str(f.get("value") or "").strip()]
                if missing:
                    labels = ", ".join(str(f.get("label")) for f in missing)
                    reply = f"Before I save it, please give: {labels}. For example: {missing[0].get('label')} is ..."
                    return self._reply(user_text, reply, ctx, usage=None)
                where = f" in {repo_name}" if repo_name else ""
                return await self._upload_command(
                    flow, user_text, ctx, {"type": "index"}, f"Indexing {name}{where}…"
                )
            changes = parse_field_changes(user_text, fields)
            if changes:
                updated = [
                    {**f, "value": changes[f["key"]]} if f.get("key") in changes else f for f in fields
                ]
                await self._set_upload_flow(ctx, {**flow, "fields": updated})
                if ctx.auto and not _missing_required(updated):
                    # Auto mode: the last missing value is in, so save straight away.
                    where = f" in {repo_name}" if repo_name else ""
                    return await self._upload_command(
                        {**flow, "fields": updated}, user_text, ctx,
                        {"type": "set_fields", "values": changes, "then": "index"},
                        f"Got it. Saving {name}{where}…",
                    )
                reply, blocks = fields_summary(name, updated, repo_name)
                packed = self._blocks_reply(user_text, "Updated. " + reply, [{"type": "paragraph", "text": "Updated."}, *blocks], ctx, None)
                packed["chatbot_result"]["uploadCommand"] = {"type": "set_fields", "values": changes}
                return packed
            if not short:
                return None
            reply, blocks = fields_summary(name, fields, repo_name)
            return self._blocks_reply(user_text, "Sorry, I didn't get that. " + reply, blocks, ctx, None)
        if step == "choose":
            answer = user_text.strip().lower()
            original = str(flow.get("message") or "")
            if "upload" in answer or "repositor" in answer:
                await self._set_upload_flow(ctx, None)
                return await self._start_upload(original or user_text, ctx, usage=None, confirmed=True)
            if "workflow" in answer or "start" in answer:
                await self._set_upload_flow(ctx, None)
                return await self._start_workflow_flow(original or user_text, ctx, usage=None)
            if not short:
                await self._set_upload_flow(ctx, None)
                return None
            reply, blocks = upload_or_workflow_question(str(flow.get("file_name") or "the file"))
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if step == "type":
            kind = detect_type(user_text)
            if not kind:
                if not short:
                    await self._set_upload_flow(ctx, None)
                    return None
                reply, blocks = type_question(flow.get("file_name") or "the file")
                return self._blocks_reply(user_text, "Please pick one. " + reply, blocks, ctx, None)
            repos = await self._repositories(ctx.tenant_id)
            updated = {**flow, "type": kind}
            updated["repository"] = flow.get("repository") or find_repository(user_text, repos)
            updated["folder"] = flow.get("folder") or folder_from_text(user_text)
            return await self._advance_upload(updated, user_text, ctx, repos, usage=None)
        if step == "repository":
            repos = await self._repositories(ctx.tenant_id)
            repo = find_repository(user_text, repos)
            if repo:
                updated = {**flow, "repository": repo, "folder": flow.get("folder") or folder_from_text(user_text)}
                return await self._advance_upload(updated, user_text, ctx, repos, usage=None)
            if not short:
                await self._set_upload_flow(ctx, None)
                return None
            lead = f'I couldn\'t find a repository called "{user_text.strip()}".'
            reply, blocks = repository_question(repos, lead)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        return None

    async def _ask_upload_or_workflow(self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        """A file and a name that is a repository and a workflow: ask which one."""
        name = str((ctx.upload_file or {}).get("file_name") or "the file")
        await self._set_upload_flow(ctx, {"step": "choose", "message": user_text, "file_name": name})
        reply, blocks = upload_or_workflow_question(name)
        return self._blocks_reply(user_text, reply, blocks, ctx, usage)

    async def _upload_command(
        self, flow: dict, user_text: str, ctx: "_TurnContext", command: dict, reply: str
    ) -> dict:
        """Tell the open upload screen to do a step (proceed, set fields, index, cancel)."""
        await self._set_upload_flow(ctx, {**flow, "step": "open"})
        packed = self._reply(user_text, reply, ctx, usage=None)
        packed["chatbot_result"]["uploadCommand"] = command
        return packed

    async def _upload_event(self, name: str, user_text: str, ctx: "_TurnContext", event: dict) -> dict:
        """The upload screen reached a step: ask the user what to do next."""
        flow = ctx.state.get("upload_flow") if isinstance(ctx.state.get("upload_flow"), dict) else {}
        file_name = str(event.get("fileName") or flow.get("file_name") or "the file")
        flow = {**flow, "file_name": file_name}
        if name == "upload_classified":
            suggested = str(event.get("repositoryName") or "").strip()
            doc = str(event.get("documentType") or "").strip()
            read_as = f" as {doc}" if doc else ""
            # The user named the repository in this upload request: go there, don't ask.
            chosen = flow.get("repository") if isinstance(flow.get("repository"), dict) else None
            if not flow.get("named_repository", True):
                chosen = None
            if chosen and chosen.get("id"):
                return await self._upload_command(
                    {**flow, "suggested": chosen["name"]}, user_text, ctx,
                    {"type": "proceed", "repositoryId": chosen["id"]},
                    f"The AI read {file_name}{read_as}. Proceeding to indexing in {chosen['name']}…",
                )
            options = classified_options(event, suggested)
            if not options:
                await self._set_upload_flow(ctx, {**flow, "step": "classified_pick"})
                repos = await self._repositories(ctx.tenant_id)
                reply, blocks = repository_question(repos, f"The AI read {file_name}{read_as} but couldn't pick a repository.")
                return self._blocks_reply(user_text, reply, blocks, ctx, None)
            # Always ask, in Auto mode too: show the suggested and the relevant repository.
            await self._set_upload_flow(
                ctx, {**flow, "step": "classified", "suggested": options[0]["name"], "options": options}
            )
            reply, blocks = classified_question(file_name, read_as, options)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if name == "upload_fields_ready":
            fields = [f for f in event.get("fields") or [] if isinstance(f, dict) and f.get("key")][:60]
            repo_name = str(event.get("repositoryName") or flow.get("suggested") or (flow.get("repository") or {}).get("name") or "")
            await self._set_upload_flow(ctx, {**flow, "step": "fields", "fields": fields, "index_repository": repo_name})
            if ctx.auto:
                missing = _missing_required(fields)
                if missing:
                    note = (
                        f"Tell me the missing values and I'll save it, for example: {missing[0]} is ..."
                    )
                    reply, blocks = fields_summary(file_name, fields, repo_name, auto_note=note)
                    return self._blocks_reply(user_text, reply, blocks, ctx, None)
                where = f" in {repo_name}" if repo_name else ""
                reply, blocks = fields_summary(
                    file_name, fields, repo_name, auto_note=f"Saving {file_name}{where} now."
                )
                await self._set_upload_flow(
                    ctx, {**flow, "step": "open", "fields": fields, "index_repository": repo_name}
                )
                packed = self._blocks_reply(user_text, reply, blocks, ctx, None)
                packed["chatbot_result"]["uploadCommand"] = {"type": "index"}
                return packed
            reply, blocks = fields_summary(file_name, fields, repo_name)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        # upload_index_failed
        error = str(event.get("error") or "").strip()
        has_fields = bool(flow.get("fields"))
        await self._set_upload_flow(ctx, {**flow, "step": "fields"} if has_fields else {**flow, "step": "open"})
        reply, blocks = failure_reply(
            f"upload {file_name}", error, changed="Nothing was saved.", can_retry=has_fields
        )
        if not has_fields:
            note = "You can finish it on the upload screen, or attach the file again and ask me to upload it."
            reply = f"{reply} {note}"
            blocks.insert(1, {"type": "paragraph", "text": note})
        return self._blocks_reply(user_text, reply, blocks, ctx, None)

    async def _upload_done(self, user_text: str, ctx: "_TurnContext", event: dict) -> dict:
        """The Upload / Intelligent Upload screen saved the file."""
        flow = ctx.state.get("upload_flow") if isinstance(ctx.state.get("upload_flow"), dict) else {}
        await self._set_upload_flow(ctx, None)
        name = str(flow.get("file_name") or "Your file")
        repo = str(event.get("repositoryName") or (flow.get("repository") or {}).get("name") or "").strip()
        where = f" to {repo}" if repo else ""
        return self._reply(user_text, f"Done. {name} is uploaded{where}.", ctx, usage=None)

    async def _repository_hits(self, tenant_id: str) -> list[dict]:
        return [
            h
            for h in await self._catalog_hits(tenant_id)
            if str(h.get("type") or h.get("entity_type") or "").lower() == "repository"
        ]

    async def _repo_count(
        self, ctx: "_TurnContext", repository_id: str, *, supplier: str = "", period: Optional[Period] = None
    ) -> dict:
        args: dict[str, Any] = {
            "tenant_id": ctx.tenant_id,
            "repository_id": repository_id,
            "user_token": ctx.user_token,
        }
        if supplier:
            args["supplier"] = supplier
        if period:
            args["date_from"], args["date_to"] = period.iso()
        try:
            result = await self._dispatcher.dispatch("chatbot_repository_count", args)
        except (ToolExecutionError, ToolNotFoundError):
            return {}
        return result if isinstance(result, dict) else {}

    async def _exact_supplier_count(
        self, name: str, ctx: "_TurnContext", period: Optional[Period]
    ) -> Optional[str]:
        """Exact count from every repository's supplier field. None when it can't be read."""
        if not ctx.user_token:
            return None
        repos = [
            find_source([h], "repository", str(h.get("name") or ""))
            for h in (await self._repository_hits(ctx.tenant_id))[:_SUPPLIER_REPO_LIMIT]
        ]
        repos = [r for r in repos if r]
        if not repos:
            return None
        results = await asyncio.gather(
            *(self._repo_count(ctx, r["id"], supplier=name, period=period) for r in repos)
        )
        usable = [
            (repo, res) for repo, res in zip(repos, results) if res.get("ok") and not res.get("no_supplier_field")
        ]
        if not usable:
            return None
        found = [(repo["name"], int(res.get("total") or 0)) for repo, res in usable if int(res.get("total") or 0) > 0]
        when = f" {period.label}" if period else ""
        total = sum(n for _, n in found)
        if total == 0:
            return f"I found no files from {name}{when}."
        noun = "file" if total == 1 else "files"
        where = ", ".join(f"{repo} {n}" for repo, n in found[:5])
        return f"{name}{when}: {total} {noun} ({where})."

    async def _count_repository(
        self,
        repository: str,
        user_text: str,
        ctx: "_TurnContext",
        *,
        usage: Optional[dict],
        period: Optional[Period] = None,
        supplier: str = "",
    ) -> dict:
        """Exact file count in one repository, optionally by date and supplier."""
        hits = await self._repository_hits(ctx.tenant_id)
        source = find_source(hits, "repository", repository)
        if source is None:
            names = [str(h.get("name") or "") for h in hits if h.get("name")][:4]
            examples = f" For example: {', '.join(names)}." if names else ""
            reply = f'I couldn\'t find a repository called "{repository}". Which one should I count?{examples}'
            return self._reply(user_text, reply, ctx, usage=usage)
        result = await self._repo_count(ctx, source["id"], supplier=supplier, period=period) if ctx.user_token else {}
        if not result.get("ok"):
            reply = f"I couldn't count the files in {source['name']} right now. Please try again."
            return self._reply(user_text, reply, ctx, usage=usage)
        if supplier and result.get("no_supplier_field"):
            reply = f"{source['name']} has no supplier field, so I can't count its files by supplier."
            return self._reply(user_text, reply, ctx, usage=usage)
        total = int(result.get("total") or 0)
        noun = "file" if total == 1 else "files"
        parts = [f"{source['name']} has {total} {noun}"]
        if supplier:
            parts.append(f"from {supplier}")
        if period:
            parts.append(period.label)
        logger.info("chatbot_repository_count", extra={"tenant_id": ctx.tenant_id})
        return self._reply(user_text, " ".join(parts) + ".", ctx, usage=usage)

    async def _count_inbox(
        self, workflow: str, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]
    ) -> dict:
        """Tickets waiting for the signed-in user, per workflow."""
        result: dict = {}
        if ctx.user_token:
            try:
                result = await self._dispatcher.dispatch("chatbot_inbox_counts", {"tenant_id": ctx.tenant_id, "user_token": ctx.user_token})
            except (ToolExecutionError, ToolNotFoundError):
                result = {}
        if not isinstance(result, dict) or not result.get("ok"):
            return self._reply(user_text, "I couldn't check your inbox right now. Please try again.", ctx, usage=usage)
        items = [i for i in result.get("items") or [] if isinstance(i, dict)]
        wanted = (workflow or "").strip().lower()
        if wanted:
            match = next((i for i in items if str(i.get("workflowName") or "").lower() == wanted), None) or next(
                (i for i in items if wanted in str(i.get("workflowName") or "").lower()), None
            )
            if match is None:
                reply = f"You have no tickets waiting in {workflow}."
            else:
                n = int(match.get("inboxCount") or 0)
                noun = "ticket" if n == 1 else "tickets"
                reply = f"{n} {noun} in {match.get('workflowName')} are waiting for you."
            return self._reply(user_text, reply, ctx, usage=usage)
        busy = [i for i in items if int(i.get("inboxCount") or 0) > 0]
        total = sum(int(i.get("inboxCount") or 0) for i in busy)
        if total == 0:
            return self._reply(user_text, "Nothing is waiting for you right now.", ctx, usage=usage)
        noun = "ticket" if total == 1 else "tickets"
        by_wf = ", ".join(f"{i.get('workflowName')} {int(i.get('inboxCount') or 0)}" for i in busy[:8])
        return self._reply(user_text, f"You have {total} {noun} waiting for you: {by_wf}.", ctx, usage=usage)

    async def _insight(
        self, decision: RouteDecision, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]
    ) -> dict:
        """Open the ticket in the real request page, where its AI Insights are shown."""
        query = decision.search_query
        if not query:
            active = ctx.active or {}
            if active.get("instance_id") and active.get("workflow_id"):
                return self._open_ticket(
                    user_text, ctx, usage, active["workflow_id"], active["instance_id"],
                    str(active.get("name") or "this ticket"),
                )
            reply = (
                "Which ticket would you like the AI insight for? Tell me its request number "
                "and workflow, for example: insight for INV-2026-6001 in Accounts Payable."
            )
            return self._reply(user_text, reply, ctx, usage=usage)
        try:
            raw = await self._dispatcher.dispatch(
                "search_tickets", {"query": query, "tenant_id": ctx.tenant_id, "limit": 10}
            )
        except (ToolExecutionError, ToolNotFoundError):
            raw = []
        wanted_wf = (decision.workflow or "").strip().lower()
        for item in raw or []:
            hit = item.model_dump() if isinstance(item, SearchHit) else item
            if not isinstance(hit, dict):
                continue
            id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
            wf_id = str(id_obj.get("workflowId") or "").strip()
            inst = str(id_obj.get("instanceId") or "").strip()
            wf_name = str(id_obj.get("workflowName") or "")
            if not wf_id or wf_id == "0" or not inst:
                continue
            if wanted_wf and wanted_wf not in wf_name.lower():
                continue
            label = str(hit.get("name") or query)
            return self._open_ticket(user_text, ctx, usage, wf_id, inst, label, wf_name)
        reply = f"I couldn't find a ticket for {query}. Could you check the request number?"
        return self._reply(user_text, reply, ctx, usage=usage)

    def _open_ticket(self, user_text: str, ctx: "_TurnContext", usage: Optional[dict],
                     workflow_id: str, instance_id: str, label: str, workflow_name: str = "") -> dict:
        where = f" in {workflow_name}" if workflow_name else ""
        reply = f"Opening {label}{where}. Its AI Insights are at the top of the request."
        packed = self._reply(user_text, reply, ctx, usage=usage)
        packed["chatbot_result"]["openView"] = {
            "view": "ticket",
            "workflowId": str(workflow_id),
            "instanceId": str(instance_id),
        }
        return packed

    async def _builder(
        self, kind: str, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]
    ) -> dict:
        """Report or dashboard: workflow or repository, which one, what to show; then open it."""
        sources = _catalog_sources(await self._catalog_hits(ctx.tenant_id))
        text = fix_typos(user_text)
        flow: dict = {"kind": kind, "source_kind": _source_kind_from_text(text)}
        matches = _match_sources(text, sources, flow["source_kind"])
        if len(matches) > 1 and not flow["source_kind"] and len({m["name"].lower() for m in matches}) == 1:
            # The name is both a workflow and a repository (Accounts Payable): a report is one
            # row per request (the workflow); a dashboard reads the repository's files.
            preferred = "workflow" if kind == "report" else "repository"
            matches = [m for m in matches if m["kind"] == preferred] or matches[:1]
        if len(matches) == 1:
            flow["source"] = matches[0]
            flow["source_kind"] = matches[0]["kind"]
        elif not matches:
            # Named earlier in the chat: don't ask for it again.
            earlier = self._remembered_source(ctx, sources, flow["source_kind"], only_one=False)
            if earlier:
                flow["source"] = earlier
                flow["source_kind"] = earlier["kind"]
        # "...for Accounts Payable showing invoice count by supplier": keep what to show.
        details = details_from_request(user_text)
        if details and flow.get("source"):
            details = re.sub(re.escape(flow["source"]["name"]), " ", details, flags=re.I)
            details = re.sub(r"\b(repository|repo|workflow|folder)\b", " ", details, flags=re.I)
            details = " ".join(details.split()).strip(" ,.")
        if details and len(details.split()) >= 2:
            flow["details"] = details[:600]
        return await self._advance_builder(flow, user_text, ctx, sources, usage=usage)

    async def _set_builder_flow(self, ctx: "_TurnContext", flow: Optional[dict]) -> None:
        state = dict(ctx.state)
        if flow is None:
            state.pop("builder_flow", None)
        else:
            state["builder_flow"] = flow
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    async def _advance_builder(
        self,
        flow: dict,
        user_text: str,
        ctx: "_TurnContext",
        sources: list[dict],
        *,
        usage: Optional[dict],
        lead: str = "",
    ) -> dict:
        kind = flow["kind"]
        if not flow.get("source_kind"):
            kinds = {src["kind"] for src in sources}
            if len(sources) == 1:
                # Only one workflow or repository in total: use it.
                flow = {**flow, "source_kind": sources[0]["kind"], "source": sources[0]}
            elif len(kinds) == 1:
                flow = {**flow, "source_kind": next(iter(kinds))}
        if not flow.get("source_kind"):
            await self._set_builder_flow(ctx, {**flow, "step": "source_kind"})
            reply = f"{lead} Should the {kind} use a workflow or a repository?".strip()
            blocks = [
                {"type": "paragraph", "text": reply},
                {"type": "choices", "items": [{"label": "Workflow"}, {"label": "Repository"}]},
            ]
            return self._blocks_reply(user_text, reply, blocks, ctx, usage)
        source_kind = flow["source_kind"]
        if not flow.get("source"):
            options = [src for src in sources if src["kind"] == source_kind]
            if len(options) == 1:
                # Only one of that kind: use it, nothing to choose.
                return await self._advance_builder(
                    {**flow, "source": options[0]}, user_text, ctx, sources, usage=usage, lead=lead
                )
            if not options:
                await self._set_builder_flow(ctx, None)
                reply = f"I couldn't find any {source_kind} you can use for the {kind}."
                return self._reply(user_text, reply, ctx, usage=usage)
            await self._set_builder_flow(ctx, {**flow, "step": "source"})
            reply = f"{lead} Which {source_kind} should the {kind} use?".strip()
            blocks = [
                {"type": "paragraph", "text": reply},
                {"type": "choices", "items": [{"label": src["name"]} for src in options[:10]]},
            ]
            return self._blocks_reply(user_text, reply, blocks, ctx, usage)
        if not flow.get("details") and ctx.auto:
            # Auto mode: nothing said about what to show, so use the usual default.
            flow = {
                **flow,
                "details": "all records with the main columns" if kind == "report"
                else "the main KPIs and charts",
            }
        if not flow.get("details"):
            await self._set_builder_flow(ctx, {**flow, "step": "details"})
            if kind == "report":
                example = "invoices from last month with vendor, amount and status"
            elif source_kind == "workflow":
                example = "requests by stage, the monthly volume and the total amount by supplier"
            else:
                example = "invoice totals by vendor and status, and the monthly volume"
            reply = (
                f"{lead} What should the {kind} for {flow['source']['name']} show? "
                f"For example: {example}."
            ).strip()
            return self._reply(user_text, reply, ctx, usage=usage)
        await self._set_builder_flow(ctx, None)
        return await self._open_builder(kind, flow["source"], flow["details"], user_text, ctx, usage=usage)

    async def _builder_turn(self, flow: dict, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """An answer to a report or dashboard question. None when it is about something else."""
        if is_cancel(user_text):
            await self._set_builder_flow(ctx, None)
            return self._reply(user_text, "Okay, I've stopped. Nothing was created.", ctx, usage=None)
        step = flow.get("step")
        text = fix_typos(user_text)
        short = len(user_text.split()) <= 6
        sources = _catalog_sources(await self._catalog_hits(ctx.tenant_id))
        if step == "source_kind":
            source_kind = _source_kind_from_text(text)
            matches = _match_sources(text, sources, source_kind)
            if not source_kind and len({m["kind"] for m in matches}) == 1:
                source_kind = matches[0]["kind"]
            if not source_kind:
                if not short:
                    await self._set_builder_flow(ctx, None)
                    return None
                return await self._advance_builder(
                    {k: v for k, v in flow.items() if k != "step"}, user_text, ctx, sources,
                    usage=None, lead="Please choose one.",
                )
            updated = {**flow, "source_kind": source_kind}
            same_kind = [m for m in matches if m["kind"] == source_kind]
            if len(same_kind) == 1:
                updated["source"] = same_kind[0]
            return await self._advance_builder(updated, user_text, ctx, sources, usage=None)
        if step == "source":
            matches = _match_sources(text, sources, flow.get("source_kind", ""))
            if matches:
                return await self._advance_builder({**flow, "source": matches[0]}, user_text, ctx, sources, usage=None)
            if not short:
                await self._set_builder_flow(ctx, None)
                return None
            return await self._advance_builder(
                flow, user_text, ctx, sources, usage=None,
                lead=f'I couldn\'t find "{user_text.strip()}".',
            )
        if step == "details":
            details = " ".join(user_text.split())
            if len(details) < 3:
                return await self._advance_builder(flow, user_text, ctx, sources, usage=None)
            return await self._advance_builder({**flow, "details": details[:600]}, user_text, ctx, sources, usage=None)
        return None

    async def _open_builder(
        self,
        kind: str,
        source: dict,
        prompt: str,
        user_text: str,
        ctx: "_TurnContext",
        *,
        usage: Optional[dict],
    ) -> dict:
        """Open the real Report Builder or Dashboard Designer with the source and request."""
        await self._remember_source(ctx, source)
        title = "Report Builder" if kind == "report" else "Dashboard Designer"
        # "the Accounts Payable workflow" / "repository", so it's clear which one is used.
        where = f"the {source['name']} {source.get('kind') or ''}".strip()
        if kind == "report":
            reply = (
                f"Opening the Report Builder for {where} and generating your report. "
                "As soon as the preview is ready, I'll take you through the name, columns, "
                "filters, schedule and saving."
            )
            if ctx.auto:
                reply = (
                    f"Opening the Report Builder for {where} and generating your report. "
                    "I'll save it as soon as the preview is ready and tell you."
                )
            state = {
                **ctx.state,
                "report_wizard": {"step": "generating", "source": source["name"], "request": prompt[:600]},
            }
            await self._save_state(ctx.session_id, ctx.tenant_id, state)
            ctx.state = state
        else:
            reply = (
                f"Opening the {title} for {where} with your request. It's suggesting KPIs "
                "and charts now; I'll show you what it suggests, then we'll preview and save it here."
            )
            if ctx.auto:
                reply = (
                    f"Opening the {title} for {where} with your request. I'll build the "
                    "preview with the suggested KPIs and charts, save it, and tell you."
                )
            state = {
                **ctx.state,
                "dashboard_wizard": {"step": "generating", "source": source["name"], "widgets": []},
            }
            await self._save_state(ctx.session_id, ctx.tenant_id, state)
            ctx.state = state
        packed = self._blocks_reply(
            user_text,
            reply,
            [{"type": "paragraph", "text": reply}, {"type": "paragraph", "text": f"Request: {prompt}"}],
            ctx,
            usage,
        )
        packed["chatbot_result"]["openView"] = {
            "view": "reportBuilder" if kind == "report" else "dashboard",
            "sourceKind": source["kind"],
            "sourceId": source["id"],
            "sourceName": source["name"],
            "prompt": prompt,
        }
        logger.info("chatbot_open_builder", extra={"kind": kind, "tenant_id": ctx.tenant_id})
        return packed

    # -- Dashboard Designer, guided from the chat -----------------------------------------

    async def _set_dashboard_wizard(self, ctx: "_TurnContext", wizard: Optional[dict]) -> None:
        state = dict(ctx.state)
        if wizard is None:
            state.pop("dashboard_wizard", None)
        else:
            state["dashboard_wizard"] = wizard
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state

    def _dashboard_command(self, packed: dict, command: dict) -> dict:
        packed["chatbot_result"]["dashboardCommand"] = command
        return packed

    async def _dashboard_event(self, name: str, user_text: str, ctx: "_TurnContext", event: dict) -> dict:
        """The Designer finished a step: say what happened and what can be done next."""
        wizard = ctx.state.get("dashboard_wizard") if isinstance(ctx.state.get("dashboard_wizard"), dict) else {}
        source = str(event.get("sourceName") or wizard.get("source") or "this source")
        error = str(event.get("error") or "")
        if name == "dashboard_schema_ready":
            widgets = dash.widgets_of(event)
            if not widgets:
                await self._set_dashboard_wizard(ctx, None)
                reply = (
                    f"The Designer couldn't suggest any KPIs or charts for {source}. Try describing "
                    "it differently, for example: invoice count and total amount by supplier."
                )
                return self._reply(user_text, reply, ctx, usage=None)
            if ctx.auto and any(w.get("enabled") for w in widgets):
                # Auto mode: keep the suggestions and build the preview straight away.
                await self._set_dashboard_wizard(
                    ctx, {**wizard, "step": "previewing", "source": source, "widgets": widgets}
                )
                chosen = [str(w.get("label") or "") for w in widgets if w.get("enabled")]
                chosen = [c for c in chosen if c]
                listed = f": {', '.join(chosen[:8])}" if chosen else ""
                reply = (
                    f"The Designer suggests {len(chosen) or 'some'} KPIs and charts for {source}{listed}. "
                    "Building the preview with live data now."
                )
                packed = self._reply(user_text, reply, ctx, usage=None)
                return self._dashboard_command(packed, {"type": "apply"})
            await self._set_dashboard_wizard(ctx, {**wizard, "step": "schema", "source": source, "widgets": widgets})
            reply, blocks = dash.widgets_blocks(source, widgets, "Here's what the Designer suggests.")
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if name == "dashboard_schema_failed":
            if "repository_id was not found" in error or "repository_id or" in error:
                await self._set_dashboard_wizard(ctx, None)
                return self._reply(user_text, dash.no_repository_reply(source), ctx, usage=None)
            await self._set_dashboard_wizard(ctx, {**wizard, "step": "generating", "retry": {"type": "regenerate"}})
            reply, blocks = failure_reply("suggest KPIs and charts", error, changed="Nothing was saved.", can_retry=True)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if name == "dashboard_preview_ready":
            if ctx.auto:
                await self._set_dashboard_wizard(ctx, {**wizard, "step": "saving", "retry": None})
                reply = f"The preview for {source} is ready with live data. Saving the dashboard now."
                packed = self._reply(user_text, reply, ctx, usage=None)
                return self._dashboard_command(packed, {"type": "save"})
            await self._set_dashboard_wizard(ctx, {**wizard, "step": "preview", "retry": None})
            reply = (
                f"The preview for {source} is ready on the screen with live data. "
                "Shall I save it? You can also change the widgets first."
            )
            blocks = [
                {"type": "paragraph", "text": reply},
                {"type": "choices", "items": [{"label": "Save"}, {"label": "Change widgets"}, {"label": "Cancel"}]},
            ]
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if name == "dashboard_preview_failed":
            await self._set_dashboard_wizard(ctx, {**wizard, "step": "schema", "retry": {"type": "apply"}})
            reply, blocks = failure_reply("build the preview", error, changed="Nothing was saved.", can_retry=True)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        if name == "dashboard_saved":
            await self._set_dashboard_wizard(ctx, None)
            reply = f"Saved. The {source} dashboard now opens on the Dashboard page, and you can share or edit it there."
            return self._reply(user_text, reply, ctx, usage=None)
        if name == "dashboard_save_failed":
            await self._set_dashboard_wizard(ctx, {**wizard, "step": "preview", "retry": {"type": "save"}})
            reply, blocks = failure_reply("save the dashboard", error, changed="Nothing was saved.", can_retry=True)
            return self._blocks_reply(user_text, reply, blocks, ctx, None)
        # dashboard_unavailable
        await self._set_dashboard_wizard(ctx, None)
        return self._reply(user_text, dash.unavailable_reply(source, str(event.get("reason") or "")), ctx, usage=None)

    async def _dashboard_turn(self, wizard: dict, user_text: str, ctx: "_TurnContext") -> Optional[dict]:
        """The user's answer while the chat guides the Designer. None: about something else."""
        step = str(wizard.get("step") or "generating")
        source = str(wizard.get("source") or "the dashboard")
        text = fix_typos(user_text or "").strip()
        short = len(text.split()) <= 6
        widgets = [w for w in wizard.get("widgets") or [] if isinstance(w, dict)]
        if is_cancel(text):
            await self._set_dashboard_wizard(ctx, None)
            packed = self._reply(user_text, "Okay, I've stopped. Nothing was saved.", ctx, usage=None)
            return self._dashboard_command(packed, {"type": "cancel"})
        retry = wizard.get("retry") if isinstance(wizard.get("retry"), dict) else None
        if retry and dash.RETRY_RE.search(text):
            await self._set_dashboard_wizard(ctx, {**wizard, "retry": None})
            what = {"regenerate": "Trying the suggestions again.", "apply": "Building the preview again.",
                    "save": "Saving it again."}.get(str(retry.get("type")), "Trying again.")
            packed = self._reply(user_text, what, ctx, usage=None)
            return self._dashboard_command(packed, retry)
        if step in ("generating", "previewing", "saving"):
            doing = {"generating": "suggesting KPIs and charts", "previewing": "building the preview",
                     "saving": "saving the dashboard"}[step]
            if dash.STATUS_RE.search(text) or (short and (dash.APPLY_RE.search(text) or dash.SAVE_RE.search(text))):
                reply = f"The Designer is still {doing} for {source}. I'll tell you as soon as it's done."
                return self._reply(user_text, reply, ctx, usage=None)
            return None
        if step == "schema":
            enable, disable, missing = dash.widget_changes(text, widgets)
            if enable or disable:
                updated = dash.apply_changes(widgets, enable, disable)
                await self._set_dashboard_wizard(ctx, {**wizard, "widgets": updated})
                lead = "Done." if not missing else f"Done. I couldn't find {', '.join(missing)}."
                reply, blocks = dash.widgets_blocks(source, updated, lead)
                packed = self._blocks_reply(user_text, reply, blocks, ctx, None)
                return self._dashboard_command(packed, {"type": "set_widgets", "enable": enable, "disable": disable})
            if missing and not dash.APPLY_RE.search(text):
                reply, blocks = dash.widgets_blocks(source, widgets, f"I couldn't find {', '.join(missing)}.")
                return self._blocks_reply(user_text, reply, blocks, ctx, None)
            if dash.APPLY_RE.search(text) or dash.REFRESH_RE.search(text):
                if not any(w.get("enabled") for w in widgets):
                    reply, blocks = dash.widgets_blocks(source, widgets, "Nothing is selected yet.")
                    return self._blocks_reply(user_text, reply, blocks, ctx, None)
                await self._set_dashboard_wizard(ctx, {**wizard, "step": "previewing"})
                reply = f"Building the preview for {source} with live data. I'll tell you when it's ready."
                packed = self._reply(user_text, reply, ctx, usage=None)
                return self._dashboard_command(packed, {"type": "apply"})
            if short:
                reply, blocks = dash.widgets_blocks(source, widgets, "Sorry, I didn't get that.")
                return self._blocks_reply(user_text, reply, blocks, ctx, None)
            return None
        if step == "preview":
            enable, disable, missing = dash.widget_changes(text, widgets)
            if enable or disable or dash.BACK_RE.search(text):
                updated = dash.apply_changes(widgets, enable, disable)
                await self._set_dashboard_wizard(ctx, {**wizard, "step": "schema", "widgets": updated})
                lead = "Okay, back to the widgets." if not (enable or disable) else "Done."
                reply, blocks = dash.widgets_blocks(source, updated, lead)
                packed = self._blocks_reply(user_text, reply, blocks, ctx, None)
                command: dict = {"type": "back"}
                if enable or disable:
                    command = {"type": "set_widgets", "enable": enable, "disable": disable, "back": True}
                return self._dashboard_command(packed, command)
            if dash.REFRESH_RE.search(text):
                await self._set_dashboard_wizard(ctx, {**wizard, "step": "previewing"})
                packed = self._reply(user_text, "Refreshing the preview with live data.", ctx, usage=None)
                return self._dashboard_command(packed, {"type": "apply"})
            if dash.SAVE_RE.search(text):
                await self._set_dashboard_wizard(ctx, {**wizard, "step": "saving"})
                packed = self._reply(user_text, f"Saving the dashboard for {source}.", ctx, usage=None)
                return self._dashboard_command(packed, {"type": "save"})
            if short:
                reply = f"Shall I save the dashboard for {source}? Say Save, Change widgets or Cancel."
                blocks = [
                    {"type": "paragraph", "text": reply},
                    {"type": "choices", "items": [{"label": "Save"}, {"label": "Change widgets"}, {"label": "Cancel"}]},
                ]
                return self._blocks_reply(user_text, reply, blocks, ctx, None)
            return None
        return None

    async def _report_wizard(
        self,
        wizard: dict,
        user_text: str,
        ctx: "_TurnContext",
        report_draft: dict,
        client_event: str,
    ) -> Optional[dict]:
        """One step of the chat-guided Report Builder. None: not about the report."""
        if ctx.auto and client_event == "report_ready":
            # Auto mode: no questions about name, columns, filters or schedule; just save.
            turn = auto_save_turn(report_draft, str(wizard.get("request") or ""))
        else:
            turn = await wizard_turn(
                self._llm,
                step=str(wizard.get("step") or "generating"),
                message=user_text,
                draft=report_draft,
                event=client_event,
            )
        if turn.fall_through:
            return None
        state = dict(ctx.state)
        if turn.next_step:
            state["report_wizard"] = {**wizard, "step": turn.next_step}
        else:
            state.pop("report_wizard", None)
        await self._save_state(ctx.session_id, ctx.tenant_id, state)
        ctx.state = state
        if turn.choices and turn.next_step and not ctx.auto:
            # The step's buttons in the chat too (Keep this name, No filters, Publish…).
            blocks = [
                {"type": "paragraph", "text": turn.reply},
                {"type": "choices", "items": [{"label": c} for c in turn.choices]},
            ]
            packed = self._blocks_reply(user_text, turn.reply, blocks, ctx, turn.usage)
        else:
            packed = self._reply(user_text, turn.reply, ctx, usage=turn.usage)
        if turn.builder:
            packed["chatbot_result"]["reportBuilder"] = turn.builder
        logger.info(
            "chatbot_report_wizard",
            extra={"step": turn.next_step or "done", "tenant_id": ctx.tenant_id},
        )
        return packed

    async def _catalog_hits(self, tenant_id: str) -> list[dict]:
        """Every workflow and repository, so an action can name one ("start Accounts Payable")."""
        hits: list[dict] = []
        for tool in ("search_workflows", "search_repositories"):
            try:
                raw = await self._dispatcher.dispatch(
                    tool, {"query": "", "tenant_id": tenant_id, "limit": 50}
                )
            except (ToolExecutionError, ToolNotFoundError):
                logger.warning("chatbot_action_catalog_failed", extra={"tool": tool})
                continue
            for item in raw or []:
                if isinstance(item, SearchHit):
                    hits.append(item.model_dump())
                elif isinstance(item, dict):
                    hits.append(item)
        return hits

    async def _fetch_content(self, tenant_id: str, active: dict) -> Optional[dict]:
        try:
            content = await self._dispatcher.dispatch(
                "fetch_document_content",
                {
                    "tenant_id": tenant_id,
                    "item_id": str(active.get("item_id") or ""),
                    "repository_id": str(active.get("repository_id") or ""),
                },
            )
        except (ToolExecutionError, ToolNotFoundError):
            logger.warning("chatbot_document_fetch_failed", extra={"tenant_id": tenant_id})
            return None
        return content if isinstance(content, dict) else None

    async def _load_state(self, session_id: str, tenant_id: str) -> dict:
        if self._state is None:
            return {}
        return await self._state.get(session_id, tenant_id=tenant_id)

    async def _save_state(self, session_id: str, tenant_id: str, state: dict) -> None:
        if self._state is not None:
            await self._state.save(session_id, tenant_id=tenant_id, state=state)

    def _confirm_hint(self, user_text: str, ctx: "_TurnContext") -> dict:
        pending_action_id = ctx.pending_action_id
        return self._pack(
            user_text=user_text,
            reply=(
                f"Confirm this action with POST /actions/{pending_action_id}/confirm"
                f"?session_id={ctx.session_id} (Console Confirm button also works)."
            ),
            blocks=[
                {
                    "type": "paragraph",
                    "text": (
                        "Use the Confirm button or POST "
                        f"/actions/{pending_action_id}/confirm?session_id=…"
                    ),
                }
            ],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=ctx.specific_id or None,
            action={
                "confirm_request": {
                    "actionId": pending_action_id,
                    "path": f"/actions/{pending_action_id}/confirm",
                }
            },
            action_to=None,
            action_context=None,
            pending_action={
                "action_id": pending_action_id,
                "status": "awaiting_confirm",
            },
            active_document=ctx.active,
        )

    def _help_center(self, user_text: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        """How-to questions: a button to the Help Center, no answer of our own."""
        logger.info("chatbot_how_to", extra={"tenant_id": ctx.tenant_id})
        return self._pack(
            user_text=user_text,
            reply=HELP_CENTER_REPLY,
            blocks=help_center_blocks(),
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=usage,
            active_document=ctx.active,
        )

    def _reply(self, user_text: str, reply: str, ctx: "_TurnContext", *, usage: Optional[dict]) -> dict:
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=[{"type": "paragraph", "text": reply}],
            hits=[],
            tenant_id=ctx.tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            usage=usage,
            active_document=ctx.active,
        )

    def _ask_lookup_suggestion(
        self,
        *,
        user_text: str,
        tenant_id: str,
        documents: bool = False,
        active_document: Optional[dict] = None,
    ) -> dict:
        """No file or ticket keyword yet."""
        if documents:
            reply = (
                "Documents searches every repository. "
                "What file keyword should I look for? For example, APEX."
            )
        else:
            reply = (
                "What should I look for? Give me a file name, ticket number, or keyword "
                "such as APEX or 6001."
            )
        return self._pack(
            user_text=normalize_query(user_text),
            reply=reply,
            blocks=[{"type": "paragraph", "text": reply}],
            hits=[],
            tenant_id=tenant_id,
            specific_id=None,
            action=None,
            action_to=None,
            action_context=None,
            active_document=active_document,
        )

    async def _list_catalog(
        self,
        *,
        user_text: str,
        kind: CatalogKind,
        tenant_id: str,
        specific_id: str,
        workspace_id: str,
        name: str = "",
    ) -> dict:
        """List repositories/workflows/forms, or check whether one exists by name.

        An empty name lists everything (ILIKE %%). The page's repository does not
        narrow the list: "what repositories do we have" means all of them.
        """
        tool = catalog_tool_name(kind)
        label = catalog_label(kind)
        name = normalize_query(name)
        payload: dict[str, Any] = {
            "query": name,
            "tenant_id": tenant_id,
            "limit": self._limit,
        }
        try:
            raw = await self._dispatcher.dispatch(tool, payload)
        except (ToolExecutionError, ToolNotFoundError):
            logger.warning("chatbot_catalog_list_failed", extra={"tool": tool, "kind": kind})
            raw = []
        hits: list[SearchHit] = []
        if isinstance(raw, list):
            for item in raw:
                if isinstance(item, SearchHit):
                    hits.append(item)
                elif isinstance(item, dict):
                    hits.append(SearchHit.model_validate(item))
        result = build_result(name or f"(all {kind})", hits)
        formatted = format_search_blocks(
            result,
            workspace_id=workspace_id,
            specific_id=specific_id,
            catalog_list=label,
        )
        blocks = formatted["text"]["blocks"]
        _hide_match_labels(blocks)
        reply = _catalog_name_reply(kind, name, formatted["hits"]) if name else formatted["reply"]
        if name and blocks and blocks[0].get("type") == "paragraph":
            blocks[0]["text"] = reply
        return self._pack(
            user_text=normalize_query(user_text),
            reply=reply,
            blocks=blocks,
            hits=formatted["hits"],
            tenant_id=tenant_id,
            specific_id=specific_id or None,
            action=formatted.get("action"),
            action_to=formatted.get("actionTo") or "Repository",
            action_context=formatted.get("actionContext"),
        )

    async def _nl_action(
        self,
        *,
        session_id: str,
        tenant_id: str,
        message: str,
        recent_hits: list[dict],
        upload_file: Optional[dict],
    ) -> dict:
        hits = [*recent_hits, *await self._catalog_hits(tenant_id)]
        extracted = await extract_action_with_llm(
            self._llm,
            message=message,
            hits=hits,
            tenant_id=tenant_id,
            upload_file=upload_file,
        )
        usage = extracted.usage
        if extracted.clarification and not extracted.tool:
            return self._pack(
                user_text=message,
                reply=extracted.clarification,
                blocks=[{"type": "paragraph", "text": extracted.clarification}],
                hits=[],
                tenant_id=tenant_id,
                specific_id=None,
                action=None,
                action_to=None,
                action_context=None,
                usage=usage,
            )
        propose = {"tool": extracted.tool, "arguments": extracted.arguments}
        packed = await self._propose(
            session_id=session_id,
            tenant_id=tenant_id,
            propose=propose,
            message=message,
            names=_names_from_hits(hits),
        )
        if usage and isinstance(packed, dict):
            packed["usage"] = usage
        return packed

    async def _propose(
        self,
        *,
        session_id: str,
        tenant_id: str,
        propose: Any,
        message: str,
        names: Optional[dict[str, str]] = None,
    ) -> dict:
        tool_name, arguments, error = validate_propose_action(
            propose, default_tenant_id=tenant_id
        )
        if error or not tool_name or arguments is None:
            reply = error or "Invalid propose_action."
            return self._pack(
                user_text=(message or "").strip() or "propose_action",
                reply=reply,
                blocks=[{"type": "paragraph", "text": reply}],
                hits=[],
                tenant_id=tenant_id,
                specific_id=None,
                action=None,
                action_to=None,
                action_context=None,
                pending_action=None,
            )

        pending = await self._pending_actions.create(
            tool_name=tool_name,
            arguments=arguments,
            session_id=session_id,
        )
        logger.info(
            "chatbot_action_proposed",
            extra={
                "action_id": pending.action_id,
                "tool_name": tool_name,
                "tenant_id": tenant_id,
                "outcome": "drafted",
            },
        )
        title, reply = _proposal_text(tool_name, arguments, names or {})
        blocks = [
            {"type": "paragraph", "text": reply},
            {
                "type": "card",
                "title": title,
                "subtitle": "Waiting for your confirmation",
                "description": "Nothing has run yet.",
                "type_hint": "action_pending",
                "id": {"actionId": pending.action_id, "tool": tool_name},
            },
        ]
        pending_payload = {
            "action_id": pending.action_id,
            "tool_name": tool_name,
            "arguments": arguments,
            "status": "pending_confirmation",
        }
        return self._pack(
            user_text=(message or "").strip() or f"propose {tool_name}",
            reply=reply,
            blocks=blocks,
            hits=[],
            tenant_id=tenant_id,
            specific_id=None,
            action={
                "confirm_request": {
                    "actionId": pending.action_id,
                    "tool": tool_name,
                    "path": f"/actions/{pending.action_id}/confirm",
                }
            },
            action_to=None,
            action_context=None,
            pending_action=pending_payload,
        )

    @staticmethod
    def _pack(
        *,
        user_text: str,
        reply: str,
        blocks: list[dict],
        hits: list[dict],
        tenant_id: str,
        specific_id: Optional[str],
        action: Optional[dict],
        action_to: Optional[str],
        action_context: Optional[dict],
        pending_action: Optional[dict] = None,
        usage: Optional[dict] = None,
        active_document: Optional[dict] = None,
    ) -> dict:
        conversation = [
            {"role": "user", "content": user_text},
            {"role": "assistant", "content": reply},
        ]
        _ = action_context
        result: dict[str, Any] = {
            "conversation": conversation,
            "text": {"blocks": blocks},
            "hits": hits,
            "action": action,
            "actionTo": action_to,
            "tenantId": tenant_id,
            "specificId": specific_id,
            "activeDocument": _public_active(active_document),
        }
        if pending_action is not None:
            from app.chatbot.actions import redact_action_args

            safe = dict(pending_action)
            if isinstance(safe.get("arguments"), dict):
                safe["arguments"] = redact_action_args(safe["arguments"])
            result["pending_action"] = safe
        return {
            "reply": reply,
            "usage": usage,
            "chatbot_result": result,
        }
