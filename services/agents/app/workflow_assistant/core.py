"""EZOFIS AI (workflow builder): memory keys, prompt and answer blocks.

One agent, three windows. Every window sends the same request (workflow, window, optional step, message); the
window only changes what the agent looks at and which chat history it continues:

* top / bottom: the whole workflow, one chat each per workflow
* step: one step, one chat per step

Context (design and issues) is loaded fresh on every message, so an answer always matches the saved workflow.
Only the conversation is kept, in Redis, under a key that holds the tenant and the user.
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional

WINDOWS = ("top", "bottom", "step")
HISTORY_TURNS = 6  # turns the model sees; the store keeps the full chat until the TTL ends
_KEY_PART = re.compile(r"[^A-Za-z0-9_.-]")

BLOCK_TYPES = ("chips", "title", "text", "steps", "fix", "ok", "tag")


def session_key(tenant_id: str, user_id: str, workflow_id: str, window: str, step_id: Optional[str]) -> str:
    parts = [tenant_id, user_id, workflow_id, window] + ([step_id] if window == "step" and step_id else [])
    safe = [_KEY_PART.sub("_", p.strip()) for p in parts]
    return "ezai:" + ":".join(safe)


def _steps(design: dict[str, Any]) -> list[dict[str, Any]]:
    steps = design.get("steps") if isinstance(design, dict) else None
    return [s for s in steps or [] if isinstance(s, dict)]


def step_id_of(step: dict[str, Any]) -> str:
    return str(step.get("id") or step.get("step_id") or "")


def find_step(design: dict[str, Any], step_id: str) -> Optional[dict[str, Any]]:
    return next((s for s in _steps(design) if step_id_of(s) == step_id), None)


def issues_of(validation: Any) -> list[dict[str, Any]]:
    if isinstance(validation, list):
        items = validation
    elif isinstance(validation, dict):
        items = validation.get("issues") or validation.get("errors") or []
    else:
        items = []
    out = []
    for item in items:
        if isinstance(item, dict):
            out.append({
                "stepId": item.get("stepId") or item.get("step_id"),
                "code": item.get("code"),
                "text": item.get("text") or item.get("message"),
                "fix": item.get("fix"),
                "severity": item.get("severity") or "error",
            })
    return out


def scoped_context(design: dict[str, Any], issues: list[dict[str, Any]], window: str, step_id: Optional[str]) -> dict[str, Any]:
    """What the agent may look at for this window."""
    if window == "step" and step_id:
        step = find_step(design, step_id) or {}
        return {
            "workflow": {"id": design.get("workflow_id"), "name": design.get("name"), "state": design.get("state")},
            "step": step,
            "issues": [i for i in issues if i.get("stepId") == step_id],
            # Names only, so routes like "on failure -> <id>" can be told by name; not their settings.
            "all_step_names": {step_id_of(s): s.get("name") for s in _steps(design)},
            "issues_elsewhere": sum(1 for i in issues if i.get("stepId") != step_id),
        }
    return {"workflow": design, "issues": issues}


SYSTEM_PROMPT = """You are EZOFIS AI inside the EZOFIS workflow builder. You help an admin understand and fix one workflow.

Window: {window}. {scope}
Use only the CONTEXT below. Never invent steps, settings or issues. The issues in CONTEXT come from the workflow checker:
report exactly those, no others. You only suggest changes; you never save anything.

Answer with JSON only: {{"blocks": [ ... ]}}. Block types:
- {{"type":"chips","items":["Read 9 steps","1 to fix"]}}
- {{"type":"tag","text":"AP Invoice · Guardrails"}}
- {{"type":"title","text":"..."}}
- {{"type":"text","text":"..."}}
- {{"type":"steps","items":[{{"no":1,"name":"...","note":"...","stepId":"...","issues":0}}]}}
- {{"type":"fix","name":"...","why":"...","stepId":"...","setting":"...","from":"...","to":"..."}}
- {{"type":"ok","text":"..."}}
Use a fix block only for an issue in CONTEXT, with its real stepId. Keep text short and plain.
Never show a step id or any other technical id in text, titles or notes: always say the step's name.

CONTEXT:
{context}"""

_SCOPES = {
    "top": "The user opened the AI popup from the toolbar: answer about the whole workflow.",
    "bottom": "The user typed in the bar under the canvas: explain the workflow, or answer about the whole workflow.",
    "step": "The user is in one step's settings panel: answer about this step only. If the step is fine but other steps have issues, say so in one line.",
}


def build_messages(window: str, context: dict[str, Any], history: list[dict[str, str]], message: str) -> list[dict[str, str]]:
    system = SYSTEM_PROMPT.format(window=window, scope=_SCOPES[window], context=json.dumps(context, ensure_ascii=False, default=str))
    recent = [h for h in history if h.get("role") in ("user", "assistant")][-HISTORY_TURNS:]
    return [{"role": "system", "content": system}, *recent, {"role": "user", "content": message}]


def parse_blocks(raw: str, valid_step_ids: set[str]) -> list[dict[str, Any]]:
    """The model's JSON as safe blocks. Unknown block types and fixes for unknown steps are dropped."""
    text = (raw or "").strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    try:
        start, end = text.index("{"), text.rindex("}")
        data = json.loads(text[start : end + 1])
    except (ValueError, json.JSONDecodeError):
        return [{"type": "text", "text": (raw or "").strip()}] if (raw or "").strip() else []
    blocks = data.get("blocks") if isinstance(data, dict) else None
    out = []
    for block in blocks or []:
        if not isinstance(block, dict) or block.get("type") not in BLOCK_TYPES:
            continue
        if block["type"] == "fix" and str(block.get("stepId") or "") not in valid_step_ids:
            continue
        out.append(block)
    return out


def fallback_blocks(window: str, context: dict[str, Any]) -> list[dict[str, Any]]:
    """Used when no model answered: the checker's issues, without AI wording."""
    issues = context.get("issues") or []
    if not issues:
        return [{"type": "ok", "text": "Nothing to suggest here."}]
    return [{"type": "title", "text": f"{len(issues)} to fix"}] + [
        {"type": "text", "text": " ".join(x for x in (i.get("text"), i.get("fix")) if x)} for i in issues
    ]
