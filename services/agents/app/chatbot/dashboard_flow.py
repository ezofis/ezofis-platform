"""Chat-guided Dashboard Designer: the words, the widget changes and the replies.

The Designer screen does the work (suggest KPIs and charts, Apply & Preview, Save);
the chat tells it what to do next through `dashboardCommand`, and the screen tells the
chat what happened through client events (dashboard_*). Nothing here touches data.
"""
from __future__ import annotations

import difflib
import re
from typing import Any, Optional

DASHBOARD_EVENTS = frozenset(
    {
        "dashboard_schema_ready",
        "dashboard_schema_failed",
        "dashboard_preview_ready",
        "dashboard_preview_failed",
        "dashboard_saved",
        "dashboard_save_failed",
        "dashboard_unavailable",
    }
)

APPLY_RE = re.compile(
    r"\b(apply|preview|show (me )?(it|the dashboard|the preview)|looks good|go ahead|continue|"
    r"yes|yeah|yep|ok(ay)?|next|build it|generate it|proceed|sure)\b",
    re.I,
)
SAVE_RE = re.compile(
    r"\b(save|yes|yeah|yep|keep (it|this)|looks good|perfect|great|ok(ay)?|done|confirm|sure|go ahead)\b",
    re.I,
)
RETRY_RE = re.compile(r"\b(retry|try again|again)\b", re.I)
REFRESH_RE = re.compile(r"\b(refresh|reload|update the preview)\b", re.I)
BACK_RE = re.compile(r"\b(change|edit|back|modify|adjust|different widgets|change widgets)\b", re.I)
STATUS_RE = re.compile(r"\b(status|done yet|ready yet|is it ready|how long|still)\b", re.I)

_OFF_RE = re.compile(
    r"\b(?:remove|drop|hide|exclude|without|turn off|disable|delete|no)\s+(?:the\s+)?(.+?)"
    r"(?=\s+(?:and|but|then)\s+(?:add|include|keep|show|turn on|enable)\b|$)",
    re.I,
)
_ON_RE = re.compile(
    r"\b(?:add|include|keep|show|turn on|enable|put back)\s+(?:the\s+)?(.+?)"
    r"(?=\s+(?:and|but|then)\s+(?:remove|drop|hide|exclude|turn off|disable|delete)\b|$)",
    re.I,
)
_ONLY_RE = re.compile(r"\bonly\s+(?:keep\s+|show\s+)?(?:the\s+)?(.+)$", re.I)
_TAIL_WORDS_RE = re.compile(r"\b(chart|charts|kpi|kpis|widget|widgets|card|cards|please|too|also)\b", re.I)


def widgets_of(draft: dict) -> list[dict]:
    """KPIs and charts from the screen, as [{id, label, kind, enabled}]."""
    out: list[dict] = []
    for kind in ("kpis", "charts"):
        for item in draft.get(kind) or []:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            out.append(
                {
                    "id": str(item["id"]),
                    "label": str(item.get("label") or item.get("title") or item["id"]),
                    "kind": "kpi" if kind == "kpis" else "chart",
                    "enabled": item.get("enabled") is not False,
                }
            )
    return out


def _names(phrase: str) -> list[str]:
    phrase = _TAIL_WORDS_RE.sub(" ", phrase or "")
    parts = re.split(r"\s*(?:,|\band\b|&|\+)\s*", phrase)
    return [" ".join(p.split()) for p in parts if len(" ".join(p.split())) >= 3]


def _match(name: str, widgets: list[dict]) -> Optional[dict]:
    wanted = name.casefold()
    for widget in widgets:
        if widget["label"].casefold() == wanted:
            return widget
    for widget in widgets:
        label = widget["label"].casefold()
        if wanted in label or label in wanted:
            return widget
    labels = [w["label"].casefold() for w in widgets]
    close = difflib.get_close_matches(wanted, labels, n=1, cutoff=0.7)
    if close:
        return widgets[labels.index(close[0])]
    return None


def widget_changes(text: str, widgets: list[dict]) -> tuple[list[str], list[str], list[str]]:
    """(enable ids, disable ids, names not found) from "remove X and add Y" / "only X"."""
    enable: list[str] = []
    disable: list[str] = []
    missing: list[str] = []
    only = _ONLY_RE.search(text or "")
    if only:
        keep = [w for w in (_match(n, widgets) for n in _names(only.group(1))) if w]
        if keep:
            ids = {w["id"] for w in keep}
            return sorted(ids), [w["id"] for w in widgets if w["id"] not in ids], []
    for regex, target in ((_OFF_RE, disable), (_ON_RE, enable)):
        for match in regex.finditer(text or ""):
            for name in _names(match.group(1)):
                widget = _match(name, widgets)
                if widget is None:
                    missing.append(name)
                elif widget["id"] not in target:
                    target.append(widget["id"])
    return enable, disable, missing


def apply_changes(widgets: list[dict], enable: list[str], disable: list[str]) -> list[dict]:
    return [
        {**w, "enabled": True if w["id"] in enable else False if w["id"] in disable else w["enabled"]}
        for w in widgets
    ]


def widgets_blocks(source: str, widgets: list[dict], lead: str) -> tuple[str, list[dict]]:
    kpis = [w for w in widgets if w["kind"] == "kpi"]
    charts = [w for w in widgets if w["kind"] == "chart"]
    on = [w["label"] for w in widgets if w["enabled"]]
    reply = (
        f"{lead} For {source}: {', '.join(on) if on else 'nothing is selected yet'}. "
        "Say remove or add one (for example: remove "
        f"{(charts or kpis or [{'label': 'a chart'}])[0]['label']}), or Apply & Preview to see it with live data."
    )
    blocks: list[dict[str, Any]] = [{"type": "paragraph", "text": f"{lead} For {source}:"}]
    # Plain lines (not chips): ✓ shown, ✗ left out.
    for title, items in (("KPIs", kpis), ("Charts", charts)):
        if items:
            lines = "\n".join(f"{'✓' if w['enabled'] else '✗'} {w['label']}" for w in items)
            blocks.append({"type": "paragraph", "text": f"{title}:\n{lines}"})
    blocks.append(
        {
            "type": "paragraph",
            "text": "Remove or add one, or Apply & Preview to see it with live data.",
        }
    )
    blocks.append({"type": "choices", "items": [{"label": "Apply & Preview"}, {"label": "Cancel"}]})
    # One click to drop a widget (or bring back one that is off).
    toggles = [f"Remove {w['label']}" for w in widgets if w["enabled"]][:4]
    toggles += [f"Add {w['label']}" for w in widgets if not w["enabled"]][:2]
    if toggles:
        blocks.append({"type": "choices", "items": [{"label": t} for t in toggles]})
    return reply, blocks


def no_repository_reply(source: str) -> str:
    return (
        f"{source} has no repository linked, so there's no data to build a dashboard from yet. "
        "Choose another workflow, or a repository."
    )


def unavailable_reply(source: str, reason: str) -> str:
    if reason == "fixed":
        return (
            f"{source} has its own built-in dashboard, so it isn't designed from the chat. "
            "I've opened it for you on the Dashboard page."
        )
    return f"I couldn't open {source} in the Dashboard Designer. It may not be active any more."


_DETAILS_RE = re.compile(
    r"\b(?:showing|that shows|which shows|to show|shows?|with|displaying|including|tracking|for tracking|of)\s+(.{6,})$",
    re.I,
)
_KIND_WORD_RE = re.compile(r"\b(dashboards?|dashbord|reports?)\b", re.I)


def details_from_request(text: str) -> str:
    """What to show, when the first message already says it ("...showing invoice count by supplier")."""
    kind = _KIND_WORD_RE.search(text or "")
    tail = (text or "")[kind.end():] if kind else ""
    match = _DETAILS_RE.search(tail)
    if not match:
        return ""
    details = " ".join(match.group(1).split()).strip(" .?!")
    return details if len(details.split()) >= 2 else ""
