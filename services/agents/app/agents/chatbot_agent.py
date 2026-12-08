"""Chatbot agent — search + confirm-gated NL/structured actions (Phases 4–5)."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Optional

from app.chatbot.actions import proposal_blocks, validate_propose_action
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
from app.chatbot.answer import (
    answer_blocks,
    ask_blocks,
    browse_action,
    compose_ask_answer,
    compose_records_answer,
    not_found_blocks,
    search_result_blocks,
)
from app.global_search.records import RecordFilter
from app.chatbot.focus import FocusStore, focus_from_records, resolve_followup
from app.chatbot.question_plan import plan_question
from app.chatbot.search_scope import classify_search_scope
from app.chatbot.search_plan import (
    SearchPlan,
    continue_from_history,
    friendly_search_reply,
    merge_usage,
    plan_document_ticket_search,
    tools_for_plan,
)
from app.core.dispatcher import Dispatcher, ToolExecutionError, ToolNotFoundError
from app.core.pending_actions import PendingActionStore
from app.global_search.merge import build_result
from app.global_search.runner import run_global_search
from app.global_search.sql_search import normalize_query
from app.global_search.types import SearchHit
from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot_agent")


class ChatbotAgent:
    def __init__(
        self,
        dispatcher: Dispatcher,
        pending_action_store: PendingActionStore,
        llm_adapter: LLMAdapter,
        *,
        limit: int = 20,
        rag_limit: int = 10,
        redis_client: Any = None,
    ):
        self._focus = FocusStore(redis_client)
        self._catalog_cache: dict[str, tuple[float, dict[str, list[str]]]] = {}
        self._dispatcher = dispatcher
        self._pending_actions = pending_action_store
        self._llm = llm_adapter
        self._limit = limit
        self._rag_limit = rag_limit

    async def handle(
        self,
        *,
        session_id: str,
        message: str,
        history: list[dict[str, str]],
        document_job: Optional[dict[str, Any]] = None,
        **_: Any,
    ) -> dict:
        job = document_job or {}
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

        if pending_action_id and looks_like_confirm(user_text):
            return self._pack(
                user_text=user_text,
                reply=(
                    f"Confirm this action with POST /actions/{pending_action_id}/confirm"
                    f"?session_id={session_id} (Console Confirm button also works)."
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
                tenant_id=tenant_id,
                specific_id=specific_id or None,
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
            )

        if looks_like_action(user_text):
            return await self._nl_action(
                session_id=session_id,
                tenant_id=tenant_id,
                message=user_text,
                recent_hits=recent_hits,
                upload_file=upload_file,
            )

        gate = classify_chatbot_intent(user_text)
        if gate.kind != "database_question":
            return self._pack(
                user_text=user_text,
                reply=gate.reply,
                blocks=gate.blocks,
                hits=[],
                tenant_id=tenant_id,
                specific_id=specific_id or None,
                action=None,
                action_to="Repository" if gate.kind in {"greeting", "help"} else None,
                action_context=None,
            )

        catalog = detect_catalog_list(user_text)
        if catalog:
            return await self._list_catalog(
                user_text=user_text,
                kind=catalog,
                tenant_id=tenant_id,
                specific_id=specific_id,
                workspace_id=workspace_id,
            )

        focus = await self._focus.get(session_id)
        catalog = await self._catalog(tenant_id)
        question = await plan_question(
            self._llm, message=user_text, history=history, focus=focus, catalog=catalog
        )
        question = resolve_followup(question, user_text, history, focus)
        ask_text = ""
        if question is not None and question.mode == "records":
            texts = [f.value for f in question.filters if f.field == "text" and f.value]
            if texts and all(f.field == "text" for f in question.filters):
                ask_text = texts[0]
        elif question is not None and question.mode == "documents":
            ask_text = question.keyword
        if ask_text:
            answered = await self._answer_ask(
                session_id=session_id,
                user_text=user_text,
                tenant_id=tenant_id,
                text=ask_text,
                usage=question.usage,
                strict=question.mode == "documents",
            )
            if answered is not None:
                return answered
        if question is not None and question.mode == "records" and not ask_text:
            return await self._answer_records(
                session_id=session_id, user_text=user_text, tenant_id=tenant_id, question=question
            )

        # Search uses this message, tenantId, and earlier messages.
        # A payload repository id does not lock the search.
        search_text = (
            question.keyword
            if question is not None and question.mode == "lookup" and question.keyword
            else user_text
        )
        plan = await plan_document_ticket_search(
            self._llm,
            message=search_text,
            specific_id="",
            history=history,
        )
        plan = continue_from_history(plan, user_text, history)
        if plan.target == "ask_repository":
            plan = SearchPlan(target="ask_term", query="", source=plan.source, usage=plan.usage)
        logger.info(
            "chatbot_search_plan",
            extra={
                "target": plan.target,
                "source": plan.source,
                "tenant_id": tenant_id,
            },
        )
        if plan.target == "ask_term" or not plan.query:
            return self._ask_lookup_suggestion(
                user_text=user_text,
                tenant_id=tenant_id,
                documents=classify_search_scope(user_text) == "repository",
            )
        query = plan.query or normalize_query(user_text)
        result = await run_global_search(
            self._dispatcher,
            query=query,
            tenant_id=tenant_id,
            specific_id="",
            limit=self._limit,
            rag_limit=self._rag_limit,
            tools=tools_for_plan(plan),
            hydrate_tickets=False,
        )
        formatted = format_search_blocks(
            result,
            workspace_id=workspace_id,
            specific_id="",
        )
        follow_ups: list[str] = []
        if formatted["hits"]:
            reply, reply_usage, follow_ups = await friendly_search_reply(
                self._llm,
                query=query,
                hits=formatted["hits"],
                fallback=formatted["reply"],
            )
        else:
            reply, reply_usage = formatted["reply"], None
        doc_hits = [h for h in formatted["hits"] if str(h.get("type") or "") == "document"]
        if doc_hits:
            name = str(doc_hits[0].get("ifileName") or doc_hits[0].get("name") or "")
            if name:
                await self._focus.set(session_id, {"text": name, "label": name})
        if formatted["hits"]:
            blocks = search_result_blocks(
                reply,
                formatted["text"]["blocks"],
                bool(formatted.get("action")),
                follow_ups,
                user_text,
            )
        else:
            reply, blocks = not_found_blocks(query, user_text)
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=blocks,
            hits=formatted["hits"],
            tenant_id=tenant_id,
            specific_id=None,
            action=formatted.get("action"),
            action_to=formatted.get("actionTo"),
            action_context=formatted.get("actionContext"),
            usage=merge_usage(plan.usage, reply_usage),
        )

    async def _catalog(self, tenant_id: str) -> dict[str, list[str]]:
        """The tenant's workflow and folder names, so a noun like "enquiries" can be tied to a workflow.

        Cached for five minutes per tenant; empty when the lookup fails.
        """
        cached = self._catalog_cache.get(tenant_id)
        now = time.monotonic()
        if cached and now - cached[0] < 300:
            return cached[1]
        out: dict[str, list[str]] = {"workflows": [], "folders": []}
        try:
            raw = await self._dispatcher.dispatch("catalog_names", {"tenant_id": tenant_id, "limit": 60})
        except (ToolExecutionError, ToolNotFoundError):
            raw = None
        if isinstance(raw, dict):
            out = {
                "workflows": [str(n) for n in raw.get("workflows") or []],
                "folders": [str(n) for n in raw.get("folders") or []],
            }
        if out["workflows"] or out["folders"]:
            self._catalog_cache[tenant_id] = (now, out)
        return out

    async def _answer_records(
        self, *, session_id: str, user_text: str, tenant_id: str, question: Any
    ) -> dict:
        """Filter/count workflow and form records in code, then word the answer."""
        try:
            data = await self._dispatcher.dispatch(
                "query_records",
                {
                    "tenant_id": tenant_id,
                    "filters": [
                        {"field": f.field, "op": f.op, "value": f.value} for f in question.filters
                    ],
                    "limit": 25,
                },
            )
        except (ToolExecutionError, ToolNotFoundError):
            logger.warning("chatbot_records_failed")
            reply = "I could not read your workflow data just now. Please try again in a moment."
            return self._pack(
                user_text=user_text,
                reply=reply,
                blocks=[{"type": "paragraph", "text": reply}],
                hits=[],
                tenant_id=tenant_id,
                specific_id=None,
                action=None,
                action_to=None,
                action_context=None,
            )
        reply, usage, follow_ups = await compose_records_answer(
            self._llm,
            question=user_text,
            data=data,
            aggregate=question.aggregate,
            ops={f.op for f in question.filters},
            terms=[f.value for f in question.filters if f.field == "text" and f.value],
            statuses=[f.value for f in question.filters if f.field == "status" and f.value],
            workflows=[f.value for f in question.filters if f.field == "workflow" and f.value],
        )
        await self._focus.set(session_id, focus_from_records(data.get("records") or []))
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=answer_blocks(
                reply, data, {f.op for f in question.filters}, user_text, follow_ups
            ),
            hits=[],
            tenant_id=tenant_id,
            specific_id=None,
            action=browse_action(data.get("records") or [], question.filters),
            action_to="Repository" if browse_action(data.get("records") or []) else None,
            action_context=None,
            usage=merge_usage(question.usage, usage),
        )

    async def _answer_ask(
        self,
        *,
        session_id: str,
        user_text: str,
        tenant_id: str,
        text: str,
        usage: Optional[dict],
        strict: bool,
    ) -> Optional[dict]:
        """Answer about a named party/document from records AND stored document text.

        Structured form fields answer amounts/dates/status; the OCR text (read
        through the vector index and the stored text) answers everything else.
        Returns None when strict and nothing was found, so keyword search runs.
        """

        total_box = [0]

        async def records() -> list[dict]:
            try:
                data = await self._dispatcher.dispatch(
                    "query_records",
                    {
                        "tenant_id": tenant_id,
                        "filters": [{"field": "text", "op": "contains", "value": text}],
                        "limit": 8,
                    },
                )
            except (ToolExecutionError, ToolNotFoundError):
                logger.warning("chatbot_ask_records_failed")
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
                    tenant_id=tenant_id,
                    specific_id="",
                    limit=self._limit,
                    rag_limit=self._rag_limit,
                    tools=("search_repo_metadata", "search_repo_rag"),
                    hydrate_tickets=False,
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
                        {"tenant_id": tenant_id, "documents": found, "question": user_text},
                    )
                    or []
                )
            except (ToolExecutionError, ToolNotFoundError):
                logger.warning("chatbot_read_documents_failed")
                return []

        recs, docs = await asyncio.gather(records(), documents())
        total = total_box[0]
        if strict and not recs and not docs:
            return None
        reply, follow_ups, ask_usage = await compose_ask_answer(
            self._llm, question=user_text, records=recs, docs=docs, terms=text
        )
        focus = focus_from_records(recs) or {"text": text, "label": text}
        await self._focus.set(session_id, focus)
        return self._pack(
            user_text=user_text,
            reply=reply,
            blocks=ask_blocks(reply, recs, docs, follow_ups, user_text, total),
            hits=[],
            tenant_id=tenant_id,
            specific_id=None,
            action=browse_action(recs, [RecordFilter("text", "contains", text)]),
            action_to="Repository" if browse_action(recs) else None,
            action_context=None,
            usage=merge_usage(usage, ask_usage),
        )

    def _ask_lookup_suggestion(
        self, *, user_text: str, tenant_id: str, documents: bool = False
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
        )

    async def _list_catalog(
        self,
        *,
        user_text: str,
        kind: CatalogKind,
        tenant_id: str,
        specific_id: str,
        workspace_id: str,
    ) -> dict:
        """List repositories/workflows/forms with an empty ILIKE (%%) catalog query."""
        tool = catalog_tool_name(kind)
        label = catalog_label(kind)
        payload: dict[str, Any] = {
            "query": "",
            "tenant_id": tenant_id,
            "limit": self._limit,
        }
        if tool == "search_repositories" and specific_id:
            payload["specific_id"] = specific_id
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
        result = build_result(f"(all {kind})", hits)
        formatted = format_search_blocks(
            result,
            workspace_id=workspace_id,
            specific_id=specific_id,
            catalog_list=label,
        )
        return self._pack(
            user_text=normalize_query(user_text),
            reply=formatted["reply"],
            blocks=formatted["text"]["blocks"],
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
        extracted = await extract_action_with_llm(
            self._llm,
            message=message,
            hits=recent_hits,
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
        reply = (
            f"Draft ready for {tool_name} (action_id={pending.action_id}). "
            "Confirm in Console or POST /actions/{action_id}/confirm?session_id=… — nothing executed yet."
        )
        blocks = proposal_blocks(
            tool_name=tool_name,
            action_id=pending.action_id,
            arguments=arguments,
        )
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
