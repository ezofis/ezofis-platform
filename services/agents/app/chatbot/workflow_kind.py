"""Ticket (file) workflows and form workflows.

- ticket: the workflow has an AP Agent step. Its New request screen is the
  "Intelligent AP Agent" drop area: a ticket starts from a file (an invoice you
  attach, or one of the preview files on that screen).
- form: every other workflow. Its New request screen is the workflow's own
  form; a file is optional.

Same rule as the web app (isAccountsPayableWorkflow: any block of type AP_AGENT).
The design is read with GET /workflows/{id}; nothing is written.
"""
from __future__ import annotations

import json
from typing import Any, Optional

TICKET = "ticket"
FORM = "form"


def _as_obj(value: Any) -> Any:
    if isinstance(value, str) and value.strip()[:1] in ("{", "["):
        try:
            return json.loads(value)
        except (TypeError, ValueError):
            return None
    return value


def _blocks(value: Any, depth: int = 0) -> list:
    """The designer blocks, wherever the response keeps them."""
    value = _as_obj(value)
    if depth > 4 or not isinstance(value, dict):
        return []
    for key in ("blocks", "Blocks"):
        if isinstance(value.get(key), list):
            return value[key]
    for key in ("workflowJson", "workflow_json", "WorkflowJson", "flowJson", "FlowJson", "data"):
        if value.get(key) not in (None, ""):
            found = _blocks(value.get(key), depth + 1)
            if found:
                return found
    return []


def workflow_kind(definition: Optional[dict]) -> str:
    """'ticket', 'form', or '' when the design could not be read."""
    if not isinstance(definition, dict) or definition.get("ok") is False or definition.get("mock"):
        return ""
    blocks = _blocks(definition)
    if not blocks:
        return ""
    for block in blocks:
        if not isinstance(block, dict):
            continue
        kind = str(block.get("type") or block.get("Type") or "").strip().upper()
        settings = block.get("settings") if isinstance(block.get("settings"), dict) else {}
        if kind in ("AP_AGENT", "APAGENT") or isinstance(settings.get("apAgent"), dict):
            return TICKET
    return FORM
