"""What a Prompt agent step with its own prompt gives the model: the text of its files, form fields and the email."""
from __future__ import annotations

from typing import Any, Optional

MAX_FILES = 5
MAX_PAGES = 20
DEFAULT_PAGES = 5
MAX_INPUT_CHARS = 400_000


def page_limit(value: Any) -> int:
    """The pages to read of each file: 1 to 20, and the first 5 when nothing is set."""
    try:
        return min(max(int(value), 1), MAX_PAGES)
    except (TypeError, ValueError):
        return DEFAULT_PAGES


async def read_files(engine: Any, sources: list[dict[str, Any]], pages: int, tenant_id: str) -> tuple[str, Optional[str]]:
    """(text, error). With several files, one that can't be read is named in the text; it is an error only when none can."""
    from app.tools.ocr_tool import run_ocr_tool

    # One after the other: the OCR service fails on concurrent requests.
    results = [
        await run_ocr_tool(engine, pageno="-1", max_pages=pages, by_page=True, tenant_id=tenant_id, **source)
        for source in sources
    ]
    good = [r for r in results if r.get("status") != "FAILED"]
    if results and not good:
        return "", str(results[0].get("error"))
    if len(results) == 1:
        return results[0].get("text") or "", None
    parts = []
    for number, (source, result) in enumerate(zip(sources, results), start=1):
        name = (source.get("filename") or source.get("filepath") or "").replace("\\", "/").rsplit("/", 1)[-1]
        body = (result.get("text") or "") if result in good else "(This file could not be read.)"
        parts.append(f"--- File {number}: {name} ---\n{body}")
    return "\n\n".join(parts), None


def user_message(text: str, form_fields: Any, email: Any) -> str:
    parts = [f"Document Text:\n{text}"] if text else []
    lines = [
        f"{str(f.get('label') or '').strip()}: {f.get('value')}"
        for f in (form_fields if isinstance(form_fields, list) else [])
        if isinstance(f, dict) and str(f.get("label") or "").strip() and f.get("value") not in (None, "")
    ]
    if lines:
        parts.append("Form Fields:\n" + "\n".join(lines))
    mail = email if isinstance(email, dict) else {}
    lines = [f"{name}: {mail[key]}" for key, name in (("subject", "Subject"), ("from", "From"), ("body", "Body")) if mail.get(key)]
    if lines:
        parts.append("Email:\n" + "\n".join(lines))
    return "\n\n".join(parts) or "No document text was found."
