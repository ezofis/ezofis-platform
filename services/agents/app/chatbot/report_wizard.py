"""Chat-guided Report Builder: the chat asks each step, the real builder does the work.

After the chat opens the Report Builder with a source and a request, the web
app generates the preview there and tells the chat (client_event
"report_ready"), sending the builder's draft with every message: name,
columns, filters, schedule and preview row count. The chat then walks the
user through the builder's steps in order:

    details (name) → fields (columns) → filters → schedule → save

Each answer becomes a `builder` instruction (go to a step, change the draft,
or save) that the web app applies to the real builder, so the user sees every
change on screen. Saving happens in the builder itself, as the signed-in user.

One model call reads each answer; with the model off a small fallback keeps
the flow going (ok/no keeps the current value).
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from app.chatbot.search_plan import KEYWORD_PRESET_ID, _parse_json_object
from app.llm.adapter import LLMAdapter
from app.llm.model_presets import resolve_preset_overrides

logger = logging.getLogger("orchestrator.chatbot.report_wizard")

STEPS = ("generating", "details", "fields", "filters", "schedule", "save")
_OPERATORS = (
    "equals",
    "notEquals",
    "contains",
    "greaterThan",
    "lessThan",
    "isEmpty",
    "isNotEmpty",
)
_RECURRENCES = ("Daily", "Weekly", "Monthly")
_FORMATS = ("PDF", "Excel", "CSV")
_DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):[0-5]\d$")
_KEEP_WORDS = frozenset(
    {"ok", "okay", "yes", "fine", "keep", "keep it", "good", "looks good", "no", "none", "skip", "next",
     "no thanks", "nothing", "that's fine", "sure"}
)
_CANCEL_WORDS = frozenset({"cancel", "stop", "quit", "exit", "never mind", "nevermind"})
_MAX_LISTED = 10

_SYSTEM = (
    "You read one answer in a chat that guides a user through the EZOFIS Report Builder. "
    "The current step and the report's columns are given. Reply with ONLY JSON, no markdown:\n"
    '{"action":"answer|keep|cancel|other|unclear","name":null,"add":[],"remove":[],'
    '"filters":[],"scheduled":null,"recurrence":null,"day":null,"time":null,'
    '"recipients":[],"format":null,"status":null}\n'
    "- keep: the user accepts the current value or wants nothing here (ok, yes, no, none, skip).\n"
    "- cancel: the user wants to stop building the report.\n"
    "- other: the message is about something else entirely (a search, a count, a new question).\n"
    "- unclear: you cannot tell what they want for this step.\n"
    "- answer, by step:\n"
    "  details: name is the report name they gave.\n"
    "  fields: add and remove are column keys from columns (match by label or key).\n"
    "  filters: filters is a list of {field, operator, value}; field is a column key, operator "
    "is one of equals, notEquals, contains, greaterThan, lessThan, isEmpty, isNotEmpty.\n"
    "  schedule: scheduled true; recurrence Daily, Weekly or Monthly; day a weekday (Weekly) or "
    "a day of the month 1-28 (Monthly); time HH:MM 24h; recipients email addresses; format "
    "PDF, Excel or CSV when given. A plain no means keep.\n"
    "  save: status is Published (publish) or Draft (save as draft).\n"
    "Never invent column keys or email addresses."
)


@dataclass
class WizardTurn:
    reply: str
    builder: dict[str, Any] = field(default_factory=dict)
    # Step to stay on or move to; None ends the guided flow.
    next_step: Optional[str] = None
    # The message was about something else: let the normal chat handle it.
    fall_through: bool = False
    usage: Optional[dict] = None
    # Buttons shown under the question (each sends its label as the answer).
    choices: list[str] = field(default_factory=list)


# --- the builder's draft, as the web app sends it -----------------------------------------


def columns(draft: dict) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for col in draft.get("columns") or []:
        if not isinstance(col, dict):
            continue
        key = str(col.get("key") or "").strip()
        if key:
            out.append(
                {
                    "key": key,
                    "label": str(col.get("label") or key).strip()[:80],
                    "selected": bool(col.get("selected")),
                }
            )
    return out[:200]


def _labels(cols: list[dict], selected: Optional[bool] = None) -> list[str]:
    return [c["label"] for c in cols if selected is None or c["selected"] == selected]


def _list_text(items: list[str]) -> str:
    if not items:
        return "none"
    shown = ", ".join(items[:_MAX_LISTED])
    more = len(items) - _MAX_LISTED
    return f"{shown} and {more} more" if more > 0 else shown


def _filters_text(filters: list[dict], cols: list[dict]) -> str:
    if not filters:
        return "no filters"
    by_key = {c["key"]: c["label"] for c in cols}
    words = {
        "equals": "is",
        "notEquals": "is not",
        "contains": "contains",
        "greaterThan": "is more than",
        "lessThan": "is less than",
        "isEmpty": "is empty",
        "isNotEmpty": "is not empty",
    }
    parts = []
    for f in filters:
        label = by_key.get(str(f.get("field")), str(f.get("field")))
        op = words.get(str(f.get("operator")), str(f.get("operator")))
        value = str(f.get("value") or "")
        parts.append(f"{label} {op} {value}".strip())
    return "filter: " + "; ".join(parts)


def _schedule_text(draft: dict) -> str:
    if not draft.get("scheduled"):
        return "not scheduled"
    s = draft.get("schedule") if isinstance(draft.get("schedule"), dict) else {}
    when = str(s.get("recurrence") or "Weekly").lower()
    day = str(s.get("day") or "")
    on = f" on {day}" if day and when != "daily" else ""
    to = ", ".join(s.get("recipients") or [])
    return f"emailed {when}{on} at {s.get('time') or '09:00'} to {to or 'nobody yet'}"


# --- questions --------------------------------------------------------------------------------


def question(step: str, draft: dict) -> str:
    cols = columns(draft)
    if step == "details":
        rows = draft.get("rowCount")
        rows_text = f"{rows} rows" if isinstance(rows, int) else "a preview"
        name = str(draft.get("name") or "").strip()
        suggest = f' I suggest "{name}". Reply ok to keep it, or type a new name.' if name else ""
        return (
            f"Your report is ready: {rows_text} with {_list_text(_labels(cols, True))}. "
            f"What should we call it?{suggest}"
        )
    if step == "fields":
        chosen = _labels(cols, True)
        others = _labels(cols, False)
        extra = f" You can also add: {_list_text(others)}." if others else ""
        return (
            f"The report shows these columns: {_list_text(chosen)}.{extra} "
            "Want to add or remove any? Reply ok to keep them."
        )
    if step == "filters":
        current = draft.get("filters") or []
        now = f" It has {_filters_text(current, cols)} now." if current else ""
        return (
            f"Do you want to filter it?{now} For example: Status is Approved, or Amount more "
            "than 1000. Reply no to skip."
        )
    if step == "schedule":
        return (
            "Should I email this report on a schedule? For example: weekly on Monday at 09:00 "
            "to name@example.com. Reply no to skip."
        )
    if step == "save":
        name = str(draft.get("name") or "Untitled report")
        return (
            f'All set: "{name}", {len(_labels(cols, True))} columns, '
            f"{_filters_text(draft.get('filters') or [], cols)}, {_schedule_text(draft)}. "
            "Should I publish it, or save it as a draft?"
        )
    if step == "saving":
        return "I'm saving your report now."
    return "The report is still generating. I'll continue as soon as the preview is ready."


# --- reading an answer ----------------------------------------------------------------------


def _fallback(step: str, message: str) -> dict:
    text = " ".join((message or "").lower().split()).strip(" .!")
    if text in _CANCEL_WORDS:
        return {"action": "cancel"}
    if text in _KEEP_WORDS:
        return {"action": "keep"}
    if step == "details" and message.strip():
        return {"action": "answer", "name": message.strip()}
    if step == "save":
        if "publish" in text:
            return {"action": "answer", "status": "Published"}
        if "draft" in text:
            return {"action": "answer", "status": "Draft"}
    return {"action": "unclear"}


async def _interpret(
    llm: LLMAdapter, step: str, message: str, draft: dict
) -> tuple[dict, Optional[dict]]:
    payload = {
        "step": step,
        "message": message,
        "columns": [{"key": c["key"], "label": c["label"]} for c in columns(draft)],
    }
    overrides = resolve_preset_overrides(KEYWORD_PRESET_ID) or {}
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            **overrides,
        )
    except Exception:
        logger.warning("chatbot_report_wizard_llm_failed", extra={"step": step})
        return _fallback(step, message), None
    data = _parse_json_object(str(result.get("content") or "")) or {}
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    if str(data.get("action") or "") not in {"answer", "keep", "cancel", "other", "unclear"}:
        return _fallback(step, message), usage
    return data, usage


# Buttons for each step's question, so the chat can be answered with one click.
_STEP_CHOICES = {
    "details": ["Keep this name", "Cancel"],
    "fields": ["Keep these columns", "Cancel"],
    "filters": ["No filters", "Cancel"],
    "schedule": ["No schedule", "Cancel"],
    "save": ["Publish", "Save as draft", "Cancel"],
}
_KEEP_BUTTONS = frozenset({"keep this name", "keep these columns", "no filters", "no filter", "no schedule"})


def step_choices(step: str) -> list[str]:
    return list(_STEP_CHOICES.get(step, []))


def _button_answer(step: str, message: str) -> Optional[dict]:
    """A clicked button (or the same words typed): read directly, no model call."""
    text = " ".join((message or "").lower().split()).strip(" .!")
    if text in _KEEP_BUTTONS:
        return {"action": "keep"}
    if text in _CANCEL_WORDS:
        return {"action": "cancel"}
    if step == "save" and text in {"publish", "publish it"}:
        return {"action": "answer", "status": "Published"}
    if step == "save" and text in {"save as draft", "save as a draft", "draft"}:
        return {"action": "answer", "status": "Draft"}
    return None


def _go(step: str, draft: dict, patch: Optional[dict] = None, *, lead: str = "") -> WizardTurn:
    """Move the builder (and the chat) to `step`, applying `patch` first."""
    merged = {**draft, **(patch or {})}
    builder: dict[str, Any] = {"step": "schedule" if step == "save" else step}
    if patch:
        builder["patch"] = patch
    reply = question(step, merged)
    return WizardTurn(
        reply=f"{lead} {reply}".strip(), builder=builder, next_step=step, choices=step_choices(step)
    )


def _stay(step: str, draft: dict, lead: str) -> WizardTurn:
    return WizardTurn(
        reply=f"{lead} {question(step, draft)}".strip(), next_step=step, choices=step_choices(step)
    )


def _clean_filters(raw: Any, cols: list[dict]) -> list[dict]:
    keys = {c["key"] for c in cols}
    out: list[dict] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        key = str(item.get("field") or "").strip()
        op = str(item.get("operator") or "").strip()
        value = str(item.get("value") or "").strip()[:200]
        if key not in keys or op not in _OPERATORS:
            continue
        if op not in ("isEmpty", "isNotEmpty") and not value:
            continue
        out.append({"field": key, "operator": op, "value": value})
    return out[:10]


def _clean_schedule(data: dict, draft: dict) -> tuple[Optional[dict], str]:
    """(schedule, problem). problem is a question to ask again."""
    current = draft.get("schedule") if isinstance(draft.get("schedule"), dict) else {}
    recurrence = str(data.get("recurrence") or current.get("recurrence") or "Weekly").title()
    if recurrence not in _RECURRENCES:
        recurrence = "Weekly"
    day = str(data.get("day") or current.get("day") or "").strip()
    if recurrence == "Weekly":
        day = day.title() if day.title() in _DAYS else "Monday"
    elif recurrence == "Monthly":
        day = day if day.isdigit() and 1 <= int(day) <= 28 else "1"
    time = str(data.get("time") or current.get("time") or "09:00").strip()
    if not _TIME_RE.match(time):
        time = "09:00"
    if len(time) == 4:
        time = "0" + time
    recipients = [
        str(e).strip() for e in (data.get("recipients") or []) if _EMAIL_RE.match(str(e).strip())
    ][:20]
    if not recipients:
        return None, "Who should receive it? Give me one or more email addresses."
    fmt = str(data.get("format") or current.get("format") or "PDF")
    fmt = next((f for f in _FORMATS if f.lower() == fmt.lower()), "PDF")
    return {
        "recurrence": recurrence,
        "day": day,
        "time": time,
        "recipients": recipients,
        "format": fmt,
    }, ""


async def wizard_turn(
    llm: LLMAdapter,
    *,
    step: str,
    message: str,
    draft: dict,
    event: str = "",
) -> WizardTurn:
    """One turn of the guided Report Builder."""
    draft = draft if isinstance(draft, dict) else {}
    if event == "report_failed":
        return WizardTurn(
            reply=(
                "The Report Builder couldn't generate this report. Could you describe it "
                "differently? For example: invoices from last month with vendor, amount and status."
            ),
            next_step=None,
        )
    if event == "report_saved":
        name = str(draft.get("name") or "Your report")
        status = "published" if draft.get("status") == "Published" else "saved as a draft"
        return WizardTurn(reply=f'Done. "{name}" is {status}. You can find it under Reports.')
    if event == "report_save_failed":
        return WizardTurn(
            reply="I couldn't save the report. Please check the builder, then tell me: publish or draft?",
            next_step="save",
        )
    if event == "report_ready":
        if not columns(draft):
            return WizardTurn(
                reply="The report came back without columns. Could you describe what it should show?",
                next_step=None,
            )
        return _go("details", draft)

    if step == "generating":
        data, usage = await _interpret(llm, step, message, draft)
        action = data.get("action")
        if action == "other":
            return WizardTurn(reply="", fall_through=True, usage=usage)
        if action == "cancel":
            return WizardTurn(reply="Okay, I've stopped. Nothing was saved.", builder={"cancel": True}, usage=usage)
        if columns(draft):
            return _go("details", draft)
        turn = _stay("generating", draft, "")
        turn.usage = usage
        return turn

    clicked = _button_answer(step, message)
    if clicked is not None:
        return _answer(step, clicked, draft)
    data, usage = await _interpret(llm, step, message, draft)
    turn = _answer(step, data, draft)
    turn.usage = usage
    return turn


_PUBLISH_RE = re.compile(r"\bpublish(?:ed|ing)?\b", re.I)


def auto_save_turn(draft: dict, request: str = "") -> WizardTurn:
    """Auto mode: keep the name, columns and filters the builder made, skip the schedule,
    and save. Saved as a draft unless the request said publish, so nothing is shared
    before the user has looked at it."""
    draft = draft if isinstance(draft, dict) else {}
    cols = columns(draft)
    if not cols:
        return WizardTurn(
            reply="The report came back without columns. Could you describe what it should show?",
            next_step=None,
        )
    status = "Published" if _PUBLISH_RE.search(request or "") else "Draft"
    patch: dict[str, Any] = {}
    name = str(draft.get("name") or "").strip()
    if not name:
        name = "Untitled report"
        patch["name"] = name
    rows = draft.get("rowCount")
    rows_text = f"{rows} rows, " if isinstance(rows, int) else ""
    chosen = len(_labels(cols, True))
    words = "Publishing it" if status == "Published" else "Saving it as a draft"
    reply = (
        f'Your report "{name}" is ready: {rows_text}{chosen} columns, '
        f"{_filters_text(draft.get('filters') or [], cols)}, not scheduled. {words} now…"
    )
    builder: dict[str, Any] = {"step": "schedule", "save": status}
    if patch:
        builder["patch"] = patch
    return WizardTurn(reply=reply, builder=builder, next_step="saving")


def _answer(step: str, data: dict, draft: dict) -> WizardTurn:
    action = str(data.get("action") or "unclear")
    cols = columns(draft)
    if action == "other":
        return WizardTurn(reply="", fall_through=True, next_step=step)
    if action == "cancel":
        return WizardTurn(reply="Okay, I've stopped. Nothing was saved.", builder={"cancel": True})
    if action == "unclear":
        return _stay(step, draft, "Sorry, I didn't get that.")

    if step == "details":
        if action == "keep":
            if not str(draft.get("name") or "").strip():
                return _stay(step, draft, "The report needs a name.")
            return _go("fields", draft)
        name = " ".join(str(data.get("name") or "").split())[:120]
        if not name:
            return _stay(step, draft, "The report needs a name.")
        return _go("fields", draft, {"name": name}, lead=f'Named it "{name}".')

    if step == "fields":
        if action == "keep":
            return _go("filters", draft)
        keys = {c["key"] for c in cols}
        add = [k for k in data.get("add") or [] if k in keys]
        remove = {k for k in data.get("remove") or [] if k in keys}
        chosen = [c["key"] for c in cols if c["selected"] and c["key"] not in remove]
        chosen += [k for k in add if k not in chosen]
        if not chosen:
            return _stay(step, draft, "A report needs at least one column.")
        if not add and not remove:
            return _stay(step, draft, "I couldn't match those columns.")
        updated = [{**c, "selected": c["key"] in chosen} for c in cols]
        return _go("filters", {**draft, "columns": updated}, {"fields": chosen}, lead="Updated the columns.")

    if step == "filters":
        if action == "keep":
            return _go("schedule", draft)
        filters = _clean_filters(data.get("filters"), cols)
        if not filters:
            return _stay(step, draft, "I couldn't match that filter to a column.")
        return _go("schedule", draft, {"filters": filters}, lead=f"Added the {_filters_text(filters, cols)}.")

    if step == "schedule":
        if action == "keep" or data.get("scheduled") is False:
            return _go("save", draft, {"scheduled": False})
        schedule, problem = _clean_schedule(data, draft)
        if schedule is None:
            return WizardTurn(reply=problem, next_step=step)
        patch = {"scheduled": True, "schedule": schedule}
        return _go("save", draft, patch, lead="Scheduled it.")

    if step == "save":
        status = str(data.get("status") or "")
        if status not in ("Published", "Draft"):
            return _stay(step, draft, "")
        words = "Publishing" if status == "Published" else "Saving it as a draft"
        return WizardTurn(reply=f"{words} now…", builder={"save": status}, next_step="saving")

    return _stay(step, draft, "")
