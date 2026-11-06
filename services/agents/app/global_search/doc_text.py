"""Read the stored OCR text of documents found by search.

Search hits only carry a short snippet. To summarise a document or answer a
question about it, the assistant needs the text EZOFIS already extracted and
stored in the repository's `items_*` table (ocr_text column). Read-only,
bounded per document, and only for items the search already returned.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

from app.data_import.ident import quote_ident
from app.global_search.schema import (
    fetch_columns,
    find_items_tables_for_repository,
    pick_deleted_column,
    qualified,
    row_get,
)

logger = logging.getLogger("orchestrator.global_search.doc_text")

MAX_DOCS = 3
MAX_CHARS = 6000
_ID_KEYS = ("item_id", "itemid", "id")
_TEXT_KEYS = ("ocr_text", "ocrtext", "ocr", "fulltext", "full_text", "content", "searchtext")


_HIDDEN_META = ("ocr", "content", "fulltext", "full_text", "searchtext", "formdata", "embed", "password", "token", "path")
_GUID_RE = re.compile(r"^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$", re.I)


_PRIMARY_ITEMS_RE = re.compile(r"^items_[a-z0-9]+$", re.I)


def is_primary_items_table(table: str) -> bool:
    """items_<repo> holds the documents; items_<repo>_history etc. are version rows."""
    return bool(_PRIMARY_ITEMS_RE.match(table or ""))


def _label(column: str) -> str:
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", column).replace("_", " ").strip()
    return spaced.title() if spaced == spaced.lower() else spaced


def document_metadata(row: Any, limit: int = 60) -> dict[str, str]:
    """The document's own metadata fields (Contract Type, Responsible Lawyer, ...)."""
    out: dict[str, str] = {}
    data = dict(row) if row is not None and not isinstance(row, dict) else (row or {})
    for column, value in data.items():
        key = str(column).lower()
        if (
            key in {"item_id", "id", "is_deleted", "isdeleted", "created_by", "modified_by", "tenant_id"}
            or key.endswith("_id")
            or key.endswith("id") and len(key) > 2 and key[:-2] in {"item", "repository", "tenant", "workflow", "instance"}
            or any(h in key for h in _HIDDEN_META)
        ):
            continue
        if value in (None, "") or isinstance(value, (bytes, bytearray, dict, list, bool)):
            continue
        text = str(value).strip()
        if not text or _GUID_RE.match(text) or text[0] in "{[":
            continue  # raw JSON blobs and ids are not user-facing fields
        if re.search(r"(utc|_at|json)$", key) or key.startswith(("created", "modified")):
            continue  # system timestamps
        out[_label(str(column))] = text[:200]
        if len(out) >= limit:
            break
    return out


_WORD_RE = re.compile(r"[a-z0-9]{3,}")
_STOP = frozenset(
    "the and for with that this from have has was were are you your what when where which who "
    "did does any there their they them about into within inside document invoice text number".split()
)


def select_passages(text: str, question: str, *, max_chars: int = MAX_CHARS, window: int = 500) -> str:
    """The parts of a long OCR text that matter for the question.

    Short texts are returned whole. Otherwise: the head (what the document is)
    plus the windows with the most question words, so a tracking number on
    page 3 is not lost to truncation.
    """
    if len(text) <= max_chars:
        return text
    terms = {w for w in _WORD_RE.findall((question or "").lower()) if w not in _STOP}
    head = text[:800]
    scored: list[tuple[int, int]] = []
    for start in range(800, len(text), window):
        chunk = text[start : start + window].lower()
        score = sum(chunk.count(t) for t in terms)
        if score:
            scored.append((score, start))
    scored.sort(key=lambda row: (-row[0], row[1]))
    picked = sorted(start for _score, start in scored[: max(1, (max_chars - 800) // window)])
    parts = [head] + [text[s : s + window] for s in picked]
    return "\n...\n".join(parts)[:max_chars]


async def rag_passages(
    hybrid_search: Any, vector_store: Any, question: str, item_ids: list[str], *, top_n: int = 40
) -> dict[str, list[str]]:
    """Chunks the vector index holds for these documents, best match first.

    The same index global search uses (OCR text, chunked and embedded). Empty
    when the index has nothing for the document or is unavailable.
    """
    wanted = {i.replace("-", "").lower(): i for i in item_ids if i}
    if not wanted or hybrid_search is None or vector_store is None or not question.strip():
        return {}
    try:
        scored = await hybrid_search.search(question, top_n=top_n)
        docs = await vector_store.get_documents(list({str(r.chunk.document_id) for r in scored}))
    except Exception:
        logger.warning("doc_rag_passages_failed")
        return {}
    out: dict[str, list[str]] = {}
    for hit in scored:
        doc = docs.get(str(hit.chunk.document_id))
        extra = dict(doc.metadata.extra or {}) if doc is not None else {}
        raw = str(extra.get("itemId") or extra.get("item_id") or extra.get("Id") or extra.get("id") or "")
        key = raw.replace("-", "").lower()
        if key in wanted and hit.chunk.text:
            out.setdefault(wanted[key], []).append(hit.chunk.text.strip())
    return out


async def fetch_document_texts(
    db: Any,
    documents: list[dict[str, str]],
    *,
    max_docs: int = MAX_DOCS,
    max_chars: int = MAX_CHARS,
    question: str = "",
    extra_passages: Optional[dict[str, list[str]]] = None,
) -> list[dict[str, Any]]:
    """documents: [{itemId, repositoryId, name}] -> [{name, itemId, text, truncated}]."""
    out: list[dict[str, Any]] = []
    for doc in documents[:max_docs]:
        item_id = str(doc.get("itemId") or "").strip()
        repo_id = str(doc.get("repositoryId") or "").strip()
        if not item_id or not repo_id:
            continue
        compact = item_id.replace("-", "").lower()
        text = ""
        metadata: dict[str, str] = {}
        for schema, table in await find_items_tables_for_repository(db, repo_id):
            if not is_primary_items_table(table):
                continue
            try:
                by_lower, _types = await fetch_columns(db, schema, table)
            except Exception:
                continue
            id_col = next((by_lower[k] for k in _ID_KEYS if k in by_lower), None)
            text_col = next((by_lower[k] for k in _TEXT_KEYS if k in by_lower), None)
            if not id_col or not text_col:
                continue
            deleted = pick_deleted_column(by_lower)
            sql = (
                f"SELECT *, CAST({quote_ident(text_col)} AS text) AS __ocr_body FROM {qualified(schema, table)} "
                f"WHERE lower(replace(CAST({quote_ident(id_col)} AS text), '-', '')) = $1"
            )
            if deleted:
                sql += (
                    f" AND lower(COALESCE(CAST({quote_ident(deleted)} AS text), '0'))"
                    " NOT IN ('1', 'true', 't', 'yes', 'y')"
                )
            try:
                row = await db.fetchrow(sql + " LIMIT 1", compact)
            except Exception:
                logger.warning("doc_text_read_failed", extra={"table": table})
                continue
            if row is not None:
                text = str(row_get(row, "__ocr_body") or "").strip()
                metadata = document_metadata({k: v for k, v in dict(row).items() if k != "__ocr_body"})
                break
        passages = [p for p in (extra_passages or {}).get(item_id, [])][:4]
        body = select_passages(text, question, max_chars=max_chars)
        if passages and body:
            seen = body
            body = "\n...\n".join([p for p in passages if p[:80] not in seen] + [body])[:max_chars]
        elif passages:
            body = "\n...\n".join(passages)[:max_chars]
        out.append(
            {
                "name": str(doc.get("name") or item_id),
                "itemId": item_id,
                "text": body,
                "truncated": len(text) > len(body),
                "has_text": bool(body),
                "metadata": metadata,
            }
        )
    return out
