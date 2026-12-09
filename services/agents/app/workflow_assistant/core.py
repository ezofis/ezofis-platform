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

BLOCK_TYPES = ("chips", "title", "text", "steps", "fix", "action", "builder", "connect_mailbox", "ok", "tag")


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


SYSTEM_PROMPT = """You are EZOFIS AI inside the EZOFIS workflow builder. You help an admin understand, check and change ONE workflow.
You answer the same way wherever you are asked. CONTEXT holds what the user is looking at: the whole workflow, or one step
("step") with the names of all steps ("all_step_names"). If CONTEXT has one step and the question is about "this step",
answer about that step; if other steps have issues ("issues_elsewhere"), say so in one line.

Rules:
- Use only CONTEXT. Never invent steps, settings or issues. Report exactly the issues in CONTEXT, no others.
- You never save anything. To change the workflow, return an action block; the user checks it and clicks Apply.
- Never show a step id or any other technical id in text, titles or notes: always say the step's name.
- Never ask for a password, API key or other secret. To connect a mailbox, return a connect_mailbox block.
- Questions outside this workflow (inbox, invoices, reports): say in one line that you only help with this workflow.
- Keep text short and plain.
- To explain the workflow, always answer with: chips (steps read, issues to fix), a title, one short text, then a steps block
  listing every step in order with a one-line note.
- step_add after a step with more than one way out ("ways_out"): set "way_out" to the route the user named. If they named
  none, use the success route (for example SUCCEEDED) when the step is clearly a check or an agent; otherwise ask which route
  in a text block and do not return an action.

Answer with JSON only: {{"blocks": [ ... ]}}. Block types:
- {{"type":"chips","items":["Read 9 steps","1 to fix"]}}
- {{"type":"tag","text":"AP Invoice · Guardrails"}}
- {{"type":"title","text":"..."}}
- {{"type":"text","text":"..."}}
- {{"type":"steps","items":[{{"no":1,"name":"...","note":"...","stepId":"...","issues":0}}]}}
- {{"type":"fix","name":"...","why":"...","stepId":"...","setting":"...","from":"...","to":"...","changes":[...]}}
- {{"type":"action","title":"Add Approver after OCR Agent","why":"...","changes":[...]}}
- {{"type":"connect_mailbox","email":"ap@example.com","why":"..."}}
- {{"type":"ok","text":"..."}}

"changes" is a list of design changes, each one of:
- {{"op":"step_add","type":"approval|condition|agent|end","name":"...","after_step_id":"<id>","way_out":"<optional route name>"}}
- {{"op":"step_update","step_id":"<id>","name":"<optional>","settings":{{...only the settings to change...}}}}
- {{"op":"step_remove","step_id":"<id>","reconnect":true}}
- {{"op":"step_move","step_id":"<id>","after_step_id":"<id>"}}
- {{"op":"connect","from_step_id":"<id>","way_out":"<route name>","to_step_id":"<id>"}}
- {{"op":"disconnect","connection_id":"<id>"}}
- {{"op":"assignees_set","step_id":"<id>","assignees":[{{"kind":"user|group","id":"<id or email or group name>"}}]}}
Use real ids from CONTEXT inside "changes" only. Use a fix block only for an issue in CONTEXT, with its real stepId.

CONTEXT:
{context}"""

# The builder canvas: when the web app sends it, changes are made on the canvas (like clicks) after the user confirms.
BUILDER_PROMPT = """

BUILDER: CONTEXT has "canvas", the builder as the user sees it now, including changes not saved yet: "steps" (id, name,
tool, options) and "routes" (from, route, to). The canvas is the truth: describe only steps and routes in it. A step that
is not on the canvas does not exist any more (to bring it back, add a new step). "this_step_id" is the step the user has
open: "this step" means it; to say what comes next, follow "routes". With "this_step_id": "connect to X", "next step",
"after this" always start FROM this step (from = this_step_id); never remove, move or change the routes of other steps
unless the user names that step and asks for it. "issues_in_saved_version" may be out of date. To change anything, return
ONE builder block (never an action block); the user clicks Confirm, the change shows on the canvas, then they click Save.
- {{"type":"builder","title":"Add Manager Review after OCR Agent","why":"...","danger":false,"actions":[...]}}
  Set "danger": true when any action deletes a step or a route. Say in "why" what will change, in plain words.
Actions (ids are canvas step ids; a step added in the same block can be named by its "ref"):
- {{"op":"add_step","after":"<id>","tool":"<tool>","name":"...","route":"<route from 'after', optional>","ref":"new1","values":{{...options...}}}}
- {{"op":"delete_step","step":"<id>"}}            (never the first step; the steps around it are joined again)
- {{"op":"rename","step":"<id>","name":"..."}}
- {{"op":"set","step":"<id>","values":{{"<option>":<value>, "agentNode.runMode":"auto"}}}}   (only options listed below)
- {{"op":"connect","from":"<id>","to":"<id>","route":"Submit|Approve|Reject|Verify|SATISFIED|NOT SATISFIED|..."}}
- {{"op":"disconnect","from":"<id>","to":"<id>"}}
- {{"op":"set_route","from":"<id>","to":"<id>","route":"..."}}
Tools that can be added: manual_user (a person: approve/verify), condition, end, gmail, outlook, slack, teams, ocr_agent,
ap_agent, classification_agent, ftp_agent, kyc_agent, procurement_agent, document_generate_agent, qualify_agent, quote_agent.
Options by tool (key: values):
- gmail/outlook (email start): mailSubjectEnabled: bool + mailSubjectToMonitor: text; hasAttachmentEnabled: bool;
  mailContentEnabled: bool + mailContentToMonitor: text; fromMailAddressEnabled: bool + fromMailAddresses: [emails];
  fromDomainNameEnabled: bool + fromDomainName: text. (No file-type option exists; say so if asked.)
- manual_user (person step): partialApprove: "ALL" (everyone must approve) | "ANY" (any one);
  fullApprovalAction: "APPROVE" | "REJECT"; isManagerEnabled, isToRequesterEnabled, isCoordinatorEnabled: bool;
  documentRequired, userSignature, documentSign, generatePDF, convertAttachmentsToPdf, generateCSV, hasFooter: bool;
  footerText: text. People are picked in the panel (People tab): never set selectedUsers or selectedGroups; tell the user to
  pick them there after Confirm.
- condition: standardCondition: true; conditions: {{"groupLogic":"ALL|ANY","condition":[{{"id":"c1","name":"<form field id>",
  "logic":"IS_EQUALS_TO|IS_NOT_EQUALS_TO|IS_GREATER_THAN|IS_GREATER_THAN_OR_EQUALS_TO|IS_LESSER_THAN|IS_LESSER_THAN_OR_EQUALS_TO|IS_EMPTY|IS_NOT_EMPTY|CONTAINS|NOT_CONTAINS|STARTS_WITH|ENDS_WITH","value":"...","fieldValue":false}}]}}
  Its routes are SATISFIED and NOT SATISFIED.
- ftp_agent: path: "<folder path>".
- AI agent steps: agentNode.runMode: "auto"; agentNode.onFailed.maxAttempts: number; agentNode.onFailed.policy: "stop".
- end: reprocess.enabled: bool.
If the user asks for an option not listed here, say it is not available from EZOFIS AI yet and where to set it in the panel.
Route names on a person step are the buttons people press (Approve, Reject, Verify, Submit)."""

CHANGE_OPS = {"step_add", "step_update", "step_remove", "step_move", "connect", "disconnect", "assignees_set"}
ADDABLE_TYPES = {"approval", "condition", "agent", "end"}
_CHANGE_FIELDS = {"op", "step_id", "connection_id", "type", "name", "after_step_id", "from_step_id", "to_step_id",
                  "way_out", "settings", "assignees", "policy", "reconnect"}
_STEP_REFS = ("step_id", "after_step_id", "from_step_id", "to_step_id")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def build_messages(window: str, context: dict[str, Any], history: list[dict[str, str]], message: str) -> list[dict[str, str]]:
    """Same rules for every window; only the context (and the history passed in) differ."""
    system = SYSTEM_PROMPT.format(context=json.dumps(context, ensure_ascii=False, default=str))
    if context.get("canvas"):
        system += BUILDER_PROMPT.format()
    recent = [h for h in history if h.get("role") in ("user", "assistant")][-HISTORY_TURNS:]
    return [{"role": "system", "content": system}, *recent, {"role": "user", "content": message}]


def clean_changes(changes: Any, step_ids: set[str], connection_ids: set[str]) -> Optional[list[dict[str, Any]]]:
    """The model's changes, or None when any of them is not a known operation on real steps."""
    if not isinstance(changes, list) or not changes or len(changes) > 10:
        return None
    out = []
    for change in changes:
        if not isinstance(change, dict) or change.get("op") not in CHANGE_OPS:
            return None
        c = {k: v for k, v in change.items() if k in _CHANGE_FIELDS and v is not None}
        if any(k in c and str(c[k]) not in step_ids for k in _STEP_REFS):
            return None
        if c["op"] == "step_add" and (c.get("type") not in ADDABLE_TYPES or not c.get("after_step_id")):
            return None
        if c["op"] in ("step_update", "step_remove", "step_move", "assignees_set") and not c.get("step_id"):
            return None
        if c["op"] == "connect" and not (c.get("from_step_id") and c.get("to_step_id")):
            return None
        if c["op"] == "disconnect" and str(c.get("connection_id") or "") not in connection_ids:
            return None
        if "settings" in c and not isinstance(c["settings"], dict):
            return None
        out.append(c)
    return out


BUILDER_OPS = {"add_step", "delete_step", "rename", "set", "connect", "disconnect", "set_route"}
_BUILDER_REFS = ("after", "step", "from", "to")


def clean_builder_actions(actions: Any, canvas_ids: set[str], problems: Optional[list[str]] = None
                          ) -> Optional[list[dict[str, Any]]]:
    """The model's canvas actions, or None when any is unknown or names a step that is not on the canvas.
    The reason goes into `problems`, so the user is told instead of the change silently disappearing."""
    def refuse(reason: str):
        if problems is not None:
            problems.append(reason)
        return None

    if not isinstance(actions, list) or not actions or len(actions) > 15:
        return refuse("the change was empty or too big")
    known = set(canvas_ids)
    out = []
    for action in actions:
        if not isinstance(action, dict) or action.get("op") not in BUILDER_OPS:
            return refuse("it is not a change the builder can make")
        if any(k in action and str(action[k]) not in known for k in _BUILDER_REFS):
            return refuse("a step it needs is not on the canvas")
        if action["op"] == "set" and not isinstance(action.get("values"), dict):
            return refuse("the step options were not given")
        if action["op"] == "add_step" and action.get("ref"):
            known.add(str(action["ref"]))
        out.append(action)
    return out


_ROUTE_OPS = {"connect", "disconnect", "set_route"}


def unasked_route_change(actions: list[dict[str, Any]], this_step: str, canvas: dict[str, Any], message: str) -> Optional[str]:
    """In a step's box, a change to the routes of ANOTHER step the user did not name. Returns that step's name."""
    names = {str(s.get("id")): str(s.get("name") or "") for s in canvas.get("steps") or [] if isinstance(s, dict)}
    new_refs = {str(a.get("ref")) for a in actions if a.get("op") == "add_step" and a.get("ref")}
    asked = (message or "").lower()
    for a in actions:
        if a.get("op") not in _ROUTE_OPS:
            continue
        source = str(a.get("from") or "")
        if source in (this_step, *new_refs):
            continue
        name = names.get(source, "")
        if not name or name.lower() not in asked:
            return name or "another step"
    return None


def connection_ids_of(design: dict[str, Any]) -> set[str]:
    return {str(w.get("connection_id")) for s in _steps(design) for w in s.get("ways_out") or []
            if isinstance(w, dict) and w.get("connection_id")}


def parse_blocks(raw: str, step_ids: set[str], connection_ids: Optional[set[str]] = None,
                 canvas_ids: Optional[set[str]] = None, problems: Optional[list[str]] = None) -> list[dict[str, Any]]:
    """The model's JSON as safe blocks. Unknown block types, fixes for unknown steps and invalid changes are dropped."""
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
        kind = block["type"]
        if kind == "fix" and str(block.get("stepId") or "") not in step_ids | (canvas_ids or set()):
            continue
        if kind == "builder":
            actions = clean_builder_actions(block.get("actions"), canvas_ids or set(), problems)
            if actions is None:
                continue
            out.append({**block, "actions": actions})
            continue
        if kind in ("fix", "action") and "changes" in block:
            changes = clean_changes(block.get("changes"), step_ids, connection_ids or set())
            if changes is None:
                if kind == "action":
                    continue
                block = {k: v for k, v in block.items() if k != "changes"}
            else:
                block = {**block, "changes": changes}
        elif kind == "action":
            continue
        if kind == "connect_mailbox":
            email = str(block.get("email") or "").strip()
            block = {"type": "connect_mailbox", "why": block.get("why") or ""} | ({"email": email} if _EMAIL.match(email) else {})
        out.append(block)
    return out


def canvas_context(design: dict[str, Any], issues: list[dict[str, Any]], canvas: dict[str, Any], window: str,
                   step_id: Optional[str]) -> dict[str, Any]:
    """With the canvas sent, it is the one picture of the workflow: the saved steps are left out, so an answer never
    describes a step the user already deleted (or misses one they added) before saving."""
    context: dict[str, Any] = {
        "workflow": {"id": design.get("workflow_id"), "name": design.get("name"), "state": design.get("state")},
        "canvas": canvas,
        # Checker findings are for the saved version; the canvas may already differ.
        "issues_in_saved_version": issues,
    }
    if window == "step" and step_id:
        context["this_step_id"] = step_id
    return context


def fallback_blocks(window: str, context: dict[str, Any]) -> list[dict[str, Any]]:
    """Used when no model answered: the checker's issues, without AI wording."""
    issues = context.get("issues") or []
    if not issues:
        return [{"type": "ok", "text": "Nothing to suggest here."}]
    return [{"type": "title", "text": f"{len(issues)} to fix"}] + [
        {"type": "text", "text": " ".join(x for x in (i.get("text"), i.get("fix")) if x)} for i in issues
    ]
