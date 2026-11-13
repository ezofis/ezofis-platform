"""Report and dashboard requests: the chat collects what is needed, the builder does the work.

The chat never builds a report or a dashboard itself. One model call reads the
conversation and either asks the next short question or, once it knows the
source (one workflow or repository) and what to show, writes the prompt. The
web app then opens the real Report Builder or Dashboard Designer with that
source and prompt filled in, and the builder generates it there.
"""
from __future__ import annotations

import difflib
import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Literal, Optional

from app.chatbot.search_plan import KEYWORD_PRESET_ID, _parse_json_object
from app.llm.adapter import LLMAdapter
from app.llm.model_presets import resolve_preset_overrides

logger = logging.getLogger("orchestrator.chatbot.builders")

BuilderKind = Literal["report", "dashboard"]

_MAX_SOURCES = 60
_HISTORY_TURNS = 10

_SYSTEM = (
    "You help a business user ask for a {kind} in EZOFIS. A {kind} is built from exactly one "
    "source: a workflow or a repository from the list in sources. You need two things: the "
    "source, and what the {kind} should show (for a report also the period if the user cares "
    "about one; if they say nothing about a period, do not ask). A report lists the source's "
    "records: a workflow's requests or tickets, or a repository's files, with their columns "
    "(vendor, amount, status, stage, dates). It never describes the workflow's design, steps, "
    "approvers or transition rules. A dashboard shows KPIs and charts over those records. If "
    "the user only names a source, ask what it should show and suggest typical columns. Read "
    "the message with the history. Reply with ONLY JSON, no markdown: "
    '{{"ready":false,"source_kind":null,"source_name":null,"prompt":null,"question":null}}.\n'
    "- When something is missing, ready is false and question is ONE short, friendly question "
    "for the missing part. When asking for the source, name up to four sources from the list "
    "as examples.\n"
    "- When you have both, ready is true, source_kind is workflow or repository, source_name is "
    "the exact name from sources, and prompt is one or two plain sentences describing the "
    "{kind} for the builder, for example: Show all Accounts Payable requests from last month "
    "with vendor, amount, stage and status.\n"
    "Never invent a source that is not in the list. Never mention ids."
)


@dataclass(frozen=True)
class BuilderPlan:
    ready: bool
    source_kind: str = ""
    source_name: str = ""
    prompt: str = ""
    question: str = ""
    usage: Optional[dict] = None


def _sources(hits: list[dict]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for hit in hits:
        kind = str(hit.get("type") or hit.get("entity_type") or "").lower()
        name = str(hit.get("name") or hit.get("entity_name") or "").strip()
        if kind in {"workflow", "repository"} and name:
            out.append({"kind": kind, "name": name})
    return out[:_MAX_SOURCES]


async def plan_builder(
    llm: LLMAdapter,
    *,
    kind: BuilderKind,
    message: str,
    history: list[dict[str, str]],
    catalog_hits: list[dict],
) -> Optional[BuilderPlan]:
    """Next question, or the finished source + prompt. None when the model fails."""
    payload = {
        "message": message,
        "history": [
            {"role": str(h.get("role") or ""), "content": str(h.get("content") or "")[:300]}
            for h in (history or [])[-_HISTORY_TURNS:]
            if isinstance(h, dict)
        ],
        "sources": _sources(catalog_hits),
    }
    overrides = resolve_preset_overrides(KEYWORD_PRESET_ID) or {}
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": _SYSTEM.format(kind=kind)},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            **overrides,
        )
    except Exception:
        logger.warning("chatbot_builder_plan_failed", extra={"kind": kind})
        return None
    data = _parse_json_object(str(result.get("content") or "")) or {}
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    if not data:
        return None
    return BuilderPlan(
        ready=bool(data.get("ready")),
        source_kind=str(data.get("source_kind") or "").strip().lower(),
        source_name=str(data.get("source_name") or "").strip(),
        prompt=" ".join(str(data.get("prompt") or "").split())[:600],
        question=str(data.get("question") or "").strip()[:400],
        usage=usage,
    )


def find_source(hits: list[dict], kind: str, name: str) -> Optional[dict[str, str]]:
    """The catalog entry the plan named: {kind, id, name}, matched by exact name first."""
    wanted = (name or "").strip().lower()
    if not wanted:
        return None
    candidates: list[dict[str, str]] = []
    for hit in hits:
        hit_kind = str(hit.get("type") or hit.get("entity_type") or "").lower()
        if kind and hit_kind != kind:
            continue
        id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
        hit_id = str(
            (id_obj.get("workflowId") if hit_kind == "workflow" else id_obj.get("repositoryId"))
            or hit.get("entity_id")
            or ""
        ).strip()
        hit_name = str(hit.get("name") or hit.get("entity_name") or "").strip()
        if hit_id and hit_id != "0" and hit_name:
            candidates.append({"kind": hit_kind, "id": hit_id, "name": hit_name})
    for c in candidates:
        if c["name"].lower() == wanted:
            return c
    for c in candidates:
        if wanted in c["name"].lower() or c["name"].lower() in wanted:
            return c
    return None


_STAGE_FILLER = frozenset(
    {"pending", "waiting", "open", "ticket", "tickets", "request", "requests", "stage", "stages",
     "step", "in", "the", "for", "of", "at", "are", "is", "on", "with", "all"}
)


def _stage_words(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    out = []
    for w in words:
        if w in _STAGE_FILLER:
            continue
        # approvals -> approval, reviews -> review
        out.append(w[:-1] if len(w) > 4 and w.endswith("s") and not w.endswith("ss") else w)
    return out


def _best_stage(wanted: str, stages: list[dict]) -> Optional[dict]:
    """The stage the user means: "pending approvals" -> Approval / Manager Approval."""
    names = [(s, " ".join(_stage_words(str(s.get("name") or "")))) for s in stages]
    target = " ".join(_stage_words(wanted))
    if not target:
        return None
    for s, name in names:
        if name == target:
            return s
    contained = [s for s, name in names if name and (target in name or name in target)]
    if not contained:
        # Same word stem: approval / approve / approver, review / reviewer.
        stems = {w[:6] for w in target.split() if len(w) >= 5}
        contained = [s for s, name in names if stems & {w[:6] for w in name.split() if len(w) >= 5}]
    if contained:
        # Several (Approval, Manager Approval): the one with the most tickets waiting.
        return max(contained, key=lambda s: int(s.get("count") or 0))
    scored = [(difflib.SequenceMatcher(None, target, name).ratio(), s) for s, name in names if name]
    best = max(scored, default=(0.0, None), key=lambda x: x[0])
    return best[1] if best[0] >= 0.75 else None


def count_reply(workflow_name: str, counts: dict[str, Any], stage: str = "") -> str:
    """Plain sentence(s) for ticket counts. Never ids or request numbers."""
    inbox = int(counts.get("inbox") or 0)
    sent = int(counts.get("sent") or 0)
    completed = int(counts.get("completed") or 0)
    from app.chatbot.counts import merge_stages

    stages = merge_stages([s for s in counts.get("stages") or [] if isinstance(s, dict)])
    wanted = (stage or "").strip().lower()
    if wanted:
        match = _best_stage(wanted, stages)
        if match is None:
            total = inbox + sent + completed
            parts = f"Inbox {inbox}, Sent {sent}, Completed {completed}"
            if stages:
                # Say what is there, with the counts, so the next question is easy.
                listed = ", ".join(f"{s.get('name')} {int(s.get('count') or 0)}" for s in stages[:8])
                return (
                    f"I couldn't find a stage called \"{stage}\" in {workflow_name}. "
                    f"Its stages are: {listed}. In total you can see {total} "
                    f"{'ticket' if total == 1 else 'tickets'} ({parts})."
                )
            # No stage list came back: don't claim the stage is missing. Inbox is what waits.
            noun = "ticket" if inbox == 1 else "tickets"
            return (
                f"{workflow_name} has {inbox} {noun} waiting in your inbox ({total} in total: {parts}). "
                "I can't see a per-stage count for it right now."
            )
        n = int(match.get("count") or 0)
        noun = "ticket" if n == 1 else "tickets"
        return f"{workflow_name} has {n} {noun} in the {match.get('name')} stage."
    total = inbox + sent + completed
    parts = [f"Inbox {inbox}", f"Sent {sent}", f"Completed {completed}"]
    reply = f"{workflow_name} has {total} tickets you can see ({', '.join(parts)})."
    busy = [s for s in stages if int(s.get("count") or 0) > 0]
    if busy:
        by_stage = ", ".join(f"{s.get('name')} {int(s.get('count') or 0)}" for s in busy[:8])
        reply += f" By stage: {by_stage}."
    return reply
