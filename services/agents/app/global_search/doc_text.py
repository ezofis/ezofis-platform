"""Read the stored OCR text of documents found by search.

Search hits only carry a short snippet. To summarise a document or answer a
question about it, the assistant needs the text EZOFIS already extracted and
stored in the repository's `items_*` table (ocr_text column). Read-only,
bounded per document, and only for items the search already returned.
"""
from __future__ import annotations

import logging
from typing import Any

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


async def fetch_document_texts(
    db: Any,
    documents: list[dict[str, str]],
    *,
    max_docs: int = MAX_DOCS,
    max_chars: int = MAX_CHARS,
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
        for schema, table in await find_items_tables_for_repository(db, repo_id):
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
                f"SELECT CAST({quote_ident(text_col)} AS text) AS body FROM {qualified(schema, table)} "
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
                text = str(row_get(row, "body") or "").strip()
                break
        out.append(
            {
                "name": str(doc.get("name") or item_id),
                "itemId": item_id,
                "text": text[:max_chars],
                "truncated": len(text) > max_chars,
                "has_text": bool(text),
            }
        )
    return out
