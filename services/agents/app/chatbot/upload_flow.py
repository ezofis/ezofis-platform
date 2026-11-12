"""Uploading an attached file: the chat asks how, then the real screen does it.

Three ways, as in the Folders screen:
  index        Upload with index: the Upload screen opens with the file in the chosen
               repository (and folder); the user fills the index fields there, OCR helps.
  intelligent  Intelligent upload: the Intelligent Upload screen opens with the file;
               the AI classifies it and fills the fields, the user reviews.
  quick        Quick upload: straight into the repository with no fields, after Confirm.

The chat asks for the type (as buttons) unless the message names it, then for the
repository when one is needed. No LLM: the answers are short and matched in code.
"""
from __future__ import annotations

import re
from typing import Optional

UPLOAD_TYPES = ("index", "intelligent", "quick")
TYPE_LABELS = {
    "index": "Upload with index",
    "intelligent": "Intelligent upload",
    "quick": "Quick upload",
}
_TYPE_HELP = {
    "index": "you pick the folder and fill the fields (OCR helps)",
    "intelligent": "AI classifies it and fills the fields, you review",
    "quick": "straight into the repository, no fields",
}

_UPLOAD_RE = re.compile(
    r"\b(upload|put|store|save|file|add|move|place)\b[^.?!]{0,40}\b(to|into|in|under)\b|"
    r"\b(upload|intelligent upload|classify)\b",
    re.I,
)
_INTELLIGENT_RE = re.compile(r"\b(intelligent|classify|classification|auto[- ]?(fill|index)|ai upload)\b", re.I)
_QUICK_RE = re.compile(r"\b(quick upload|quick|no index|without index|no fields)\b", re.I)
_INDEX_RE = re.compile(r"\b(with index|index(ing|ed)?|fill (the )?fields|normal upload|upload with)\b", re.I)
_FOLDER_RE = re.compile(r"\b(?:in|into|under)\s+(?:the\s+)?([A-Za-z0-9][\w &-]{0,40}?)\s+folder\b", re.I)
_CANCEL_RE = re.compile(r"^\s*(cancel|stop|never ?mind|no thanks|don'?t)\b", re.I)


def wants_upload(text: str) -> bool:
    from app.chatbot.safety import fix_typos

    return bool(_UPLOAD_RE.search(fix_typos(text or "")))


_RELEVANT_RE = re.compile(r"\b(relevant|right|correct|appropriate|suitable|best)\s+(repo|repository|folder|place)", re.I)


def wants_ai_to_pick(text: str) -> bool:
    """'upload to the relevant repository': the AI should choose, Intelligent upload fits."""
    return bool(_RELEVANT_RE.search(text or ""))


UPLOAD_OR_WORKFLOW = ("Upload to a repository", "Start a workflow")


def upload_or_workflow_question(file_name: str) -> tuple[str, list[dict]]:
    reply = f"Do you want to upload {file_name} to a repository, or start a workflow with it?"
    return reply, [
        {"type": "paragraph", "text": reply},
        {"type": "choices", "items": [{"label": label} for label in UPLOAD_OR_WORKFLOW]},
    ]


def detect_type(text: str) -> str:
    t = (text or "").strip().lower()
    numbered = {"1": "index", "2": "intelligent", "3": "quick"}
    if t.rstrip(".") in numbered:
        return numbered[t.rstrip(".")]
    for kind, label in TYPE_LABELS.items():
        if t == label.lower():
            return kind
    if _INTELLIGENT_RE.search(t):
        return "intelligent"
    if _QUICK_RE.search(t):
        return "quick"
    if _INDEX_RE.search(t):
        return "index"
    return ""


def is_cancel(text: str) -> bool:
    return bool(_CANCEL_RE.match(text or ""))


def folder_from_text(text: str) -> str:
    m = _FOLDER_RE.search(text or "")
    return m.group(1).strip() if m else ""


def find_repository(text: str, repositories: list[dict]) -> Optional[dict]:
    """The repository the message names: whole answer first, then a name inside the text."""
    lowered = " ".join((text or "").lower().split())
    if not lowered:
        return None
    for repo in repositories:
        if repo["name"].lower() == lowered:
            return repo
    for repo in sorted(repositories, key=lambda r: len(r["name"]), reverse=True):
        if re.search(rf"(?<![\w]){re.escape(repo['name'].lower())}(?![\w])", lowered):
            return repo
    return None


def type_question(file_name: str, *, ai_pick: bool = False) -> tuple[str, list[dict]]:
    lines = [f"{i}. {TYPE_LABELS[k]}: {_TYPE_HELP[k]}" for i, k in enumerate(UPLOAD_TYPES, start=1)]
    hint = " Intelligent upload picks the right repository for you." if ai_pick else ""
    reply = f"How would you like to upload {file_name}?{hint}\n" + "\n".join(lines)
    blocks = [
        {"type": "paragraph", "text": f"How would you like to upload {file_name}?{hint}"},
        {"type": "paragraph", "text": "\n".join(lines)},
        {"type": "choices", "items": [{"label": TYPE_LABELS[k]} for k in UPLOAD_TYPES]},
    ]
    return reply, blocks


def repository_question(repositories: list[dict], lead: str = "") -> tuple[str, list[dict]]:
    reply = f"{lead} Which repository should I upload it to?".strip()
    blocks: list[dict] = [{"type": "paragraph", "text": reply}]
    if repositories:
        blocks.append(
            {
                "type": "repo_picker",
                "title": "Choose a repository",
                "items": [{"name": r["name"], "repositoryId": r["id"]} for r in repositories[:8]],
            }
        )
    return reply, blocks


# --- the screen's own steps, guided from the chat ------------------------------------------

_YES_RE = re.compile(
    r"^\s*(yes|yeah|yep|save|index|submit|start|retry|try again|ok|okay|go ahead|proceed|confirm|done|looks good|correct|sure)\b",
    re.I,
)
_OTHER_REPO_RE = re.compile(r"\b(another|other|different|change|choose|pick)\b", re.I)
_FIELD_SET_RE = re.compile(
    r"^\s*(?:set|change|update|make)?\s*(?:the\s+)?(.+?)\s*(?:\bis\b|\bto\b|=|:)\s*(.+?)\s*$", re.I
)


def is_yes(text: str) -> bool:
    return bool(_YES_RE.match(text or ""))


def wants_other_repository(text: str) -> bool:
    return bool(_OTHER_REPO_RE.search(text or ""))


# --- Intelligent Upload's two best matches: suggested and relevant ---------------------------

_SUGGESTED_RE = re.compile(r"\b(suggested|first|top|best|1st)\b", re.I)
_RELEVANT_RE = re.compile(r"\b(relevant|second|2nd|other one|next)\b", re.I)


def classified_options(event: dict, fallback_name: str = "") -> list[dict]:
    """The screen's two best matches as [{id, name, confidence}]: suggested, then relevant."""
    out: list[dict] = []
    seen: set[str] = set()
    for item in event.get("suggestions") or []:
        if not isinstance(item, dict):
            continue
        repo_id = str(item.get("repositoryId") or "").strip()
        name = str(item.get("repositoryName") or "").strip()
        if not repo_id or not name or repo_id.lower() in seen or name.lower() in {o["name"].lower() for o in out}:
            continue
        seen.add(repo_id.lower())
        try:
            confidence = max(0, min(100, int(round(float(item.get("confidence") or 0)))))
        except (TypeError, ValueError):
            confidence = 0
        out.append({"id": repo_id, "name": name, "confidence": confidence})
        if len(out) == 2:
            break
    if not out and fallback_name:
        out.append({"id": "", "name": fallback_name, "confidence": 0})
    return out


def classified_question(file_name: str, read_as: str, options: list[dict]) -> tuple[str, list[dict]]:
    """Ask which of the two matches to use (always asked, in Auto mode too)."""
    def line(label: str, option: dict) -> str:
        match = f" ({option['confidence']}% match)" if option.get("confidence") else ""
        return f"{label}: {option['name']}{match}"

    lines = [line("Suggested", options[0])]
    if len(options) > 1:
        lines.append(line("Relevant", options[1]))
    ask = "Which repository should I use?" if len(options) > 1 else "Shall I use it?"
    head = f"The AI read {file_name}{read_as}."
    reply = f"{head} {'. '.join(lines)}. {ask}"
    blocks: list[dict] = [
        {"type": "paragraph", "text": head},
        {"type": "paragraph", "text": "\n".join(lines)},
        {"type": "paragraph", "text": ask},
        {
            "type": "choices",
            "items": [{"label": o["name"]} for o in options]
            + [{"label": "Choose another repository"}, {"label": "Cancel"}],
        },
    ]
    return reply, blocks


def pick_classified(text: str, options: list[dict]) -> Optional[dict]:
    """Which of the two matches the answer means: by name, "suggested"/"relevant", or yes."""
    if not options:
        return None
    named = find_repository(text, options)
    if named:
        return named
    if len(options) > 1 and _RELEVANT_RE.search(text or ""):
        return options[1]
    if _SUGGESTED_RE.search(text or "") or is_yes(text):
        return options[0]
    return None


def fields_summary(
    file_name: str,
    fields: list[dict],
    repository: str = "",
    *,
    action: str = "Save",
    action_text: str = "index it",
    head: str = "",
    auto_note: str = "",
) -> tuple[str, list[dict]]:
    """The index fields the screen filled, the required ones still empty, and Save / Cancel.

    auto_note (Auto mode): said instead of the question, with no buttons, because the
    chat runs the step itself ("Saving it now.").
    """
    filled = [f for f in fields if str(f.get("value") or "").strip()]
    missing = [f for f in fields if f.get("required") and not str(f.get("value") or "").strip()]
    lines = [f"{f.get('label')}: {str(f.get('value')).strip()}" for f in filled[:15]]
    head = head or f"I filled these fields for {file_name} from the document:"
    body = "\n".join(lines) if lines else "No fields could be read from it."
    need = (
        "Still needed: " + ", ".join(str(f.get("label")) for f in missing) + "."
        if missing
        else ""
    )
    where = f" in {repository}" if repository else ""
    ask = (
        f"Say {action} to {action_text}{where}, or change a field, for example: "
        f"{(filled or fields or [{'label': 'Amount'}])[0].get('label')} is ..."
    )
    if auto_note:
        ask = auto_note
    reply = " ".join(x for x in (head, body.replace("\n", "; "), need, ask) if x)
    blocks = [
        {"type": "paragraph", "text": head},
        {"type": "paragraph", "text": body},
        *([{"type": "paragraph", "text": need}] if need else []),
        {"type": "paragraph", "text": ask},
    ]
    if not auto_note:
        blocks.append({"type": "choices", "kind": "confirm", "items": [{"label": action}, {"label": "Cancel"}]})
    return reply, blocks


def parse_field_changes(text: str, fields: list[dict]) -> dict[str, str]:
    """'Amount is 700, Invoice No is INV-9' -> {amount key: '700', invoice key: 'INV-9'}."""
    by_label = {str(f.get("label") or "").strip().lower(): str(f.get("key")) for f in fields if f.get("key")}
    changes: dict[str, str] = {}
    for part in re.split(r"\s*(?:,|;|\band\b)\s*(?=[A-Za-z][\w ./-]{0,40}\s*(?:\bis\b|\bto\b|=|:))", text or ""):
        m = _FIELD_SET_RE.match(part)
        if not m:
            continue
        label, value = m.group(1).strip().lower(), m.group(2).strip()
        key = by_label.get(label) or next(
            (k for lbl, k in by_label.items() if label in lbl or lbl in label), None
        )
        if key and value:
            changes[key] = value[:500]
    return changes
