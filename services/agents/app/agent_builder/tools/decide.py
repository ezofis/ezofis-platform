"""``ez_decide``: ask EZOFIS Decide (our typed-decisions server) a short question about some text and get a score per answer.

For classification agents: "is this an invoice?", "which email type is this?". The model passes the text as ``state`` (named fields,
for example subject, sender, body, attachment_text) and the ``questions``; the answer is ``{"answers": {"invoice": {"noul": 0.93}}}``.
The agent's instructions say how to read the scores (for example "invoice when noul >= 0.556").

When Decide is off, not configured or failing, the model gets a ``ToolError`` and the run goes on: the instructions should say what to
do then (usually: decide from the text yourself). Nothing is written; nothing leaves the platform except to our own GPU box.
"""
from __future__ import annotations

from typing import Any

from app.agent_builder.tools.base import Tool, ToolContext, ToolError
from app.integrations.decide import DecideInputError, DecideUnavailable, decide


async def ez_decide(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    try:
        result = await decide(args.get("state") or {}, args.get("questions") or {},
                              tenant_id=getattr(ctx.repo, "tenant_id", None), caller="agent_builder")
    except DecideInputError as exc:
        raise ToolError(str(exc)) from None
    except DecideUnavailable as exc:
        raise ToolError(f"{exc} ({exc.reason}); decide from the text yourself") from None
    out = result.as_dict()
    out.pop("model", None)
    return out


PARAMETERS = {
    "type": "object",
    "properties": {
        "state": {
            "type": "object",
            "description": "The text to decide on, as named fields, e.g. {\"subject\": \"...\", \"sender\": \"...\", \"body\": \"...\", "
                           "\"attachment_text\": \"...\"}. Text or numbers only.",
            "additionalProperties": {"type": ["string", "number"]},
        },
        "questions": {
            "type": "object",
            "description": "One entry per question, e.g. {\"invoice\": {\"type\": \"noul\", \"instructions\": \"Is this an invoice?\"}}.",
            "additionalProperties": {
                "type": "object",
                "properties": {"type": {"type": "string"}, "instructions": {"type": "string"}},
                "required": ["type", "instructions"],
            },
        },
    },
    "required": ["state", "questions"],
    "additionalProperties": False,
}

DECIDE_TOOLS = [
    Tool("ez_decide", "Ask EZOFIS Decide a short classification question about some text. Returns a score per answer for each question.",
         PARAMETERS, ez_decide, 30, label="EZOFIS Decide"),
]
