"""Read one repository document's fields and text for Chatbot questions.

Tenant safety: the item must be live in this tenant's DB (`item_is_live`)
before anything is returned, including vector chunks, which are stored
outside the tenant DB.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from app.data_import.ident import quote_ident
from app.global_search.rag_search import item_is_live
from app.global_search.schema import (
    fetch_columns,
    find_items_tables_for_repository,
    find_table,
    qualified,
)
from app.knowledge.vector_store import VectorStore, VectorStoreUnavailableError

logger = logging.getLogger("orchestrator.global_search.document_content")

_ID_KEYS = ("id", "itemid", "item_id", "repositoryitemid", "ifileid")
_CONTENT_KEYS = frozenset({"ocr_text", "ocrtext", "ocr", "content", "fulltext", "full_text", "searchtext"})
# Never sent to the model: ids, secrets, storage paths and vectors.
_SKIP_KEYS = frozenset(
    {
        "id",
        "itemid",
        "item_id",
        "ifileid",
        "ifile_id",
        "repositoryitemid",
        "wrepositoryid",
        "repositoryid",
        "repository_id",
        "embedding",
        "password",
        "token",
        "filepath",
        "file_path",
        "ifilepath",
        "blobpath",
        "blob_path",
        "isdeleted",
        "is_deleted",
    }
)
_FIELD_VALUE_CHARS = 500
_MAX_FIELDS = 60
_MAX_CHUNKS = 200


def _is_content_column(key: str) -> bool:
    return key in _CONTENT_KEYS or "ocr" in key


def _row_items(row: Any) -> list[tuple[str, Any]]:
    try:
        return list(dict(row).items())
    except Exception:
        return []


async def _item_row(db: Any, *, item_id: str, repository_id: str) -> Optional[Any]:
    compact = item_id.replace("-", "").lower()
    tables: list[tuple[str, str]] = []
    if repository_id:
        tables.extend(await find_items_tables_for_repository(db, repository_id))
    located = await find_table(
        db,
        ("repositoryitem", "repositoryitems", "repository_item"),
        prefer_schemas=("repository", "dbo", "public"),
    )
    if located:
        tables.append(located)
    for schema, table in tables:
        try:
            by_lower, _types = await fetch_columns(db, schema, table)
        except Exception:
            continue
        id_col = next((by_lower[key] for key in _ID_KEYS if key in by_lower), None)
        if not id_col:
            continue
        sql = (
            f"SELECT * FROM {qualified(schema, table)} "
            f"WHERE lower(replace(CAST({quote_ident(id_col)} AS text), '-', '')) = $1 "
            f"LIMIT 1"
        )
        try:
            row = await db.fetchrow(sql, compact)
        except Exception:
            logger.warning("document_content_row_failed", extra={"table": f"{schema}.{table}"})
            continue
        if row is not None:
            return row
    return None


async def fetch_document_content(
    db: Any,
    vector_store: Optional[VectorStore],
    *,
    item_id: str,
    repository_id: str = "",
) -> Optional[dict[str, Any]]:
    """{"fields": {...}, "text": str, "chunks": [str]}, or None when the item is not live here."""
    item_id = (item_id or "").strip()
    repository_id = (repository_id or "").strip()
    if not item_id or db is None:
        return None
    if not await item_is_live(db, item_id=item_id, repository_id=repository_id):
        logger.info("document_content_not_live", extra={"item_id": item_id})
        return None

    fields: dict[str, str] = {}
    texts: list[str] = []
    row = await _item_row(db, item_id=item_id, repository_id=repository_id)
    for column, value in _row_items(row):
        key = str(column).lower()
        if key in _SKIP_KEYS or value in (None, ""):
            continue
        text = str(value).strip()
        if not text:
            continue
        if _is_content_column(key):
            texts.append(text)
        elif len(fields) < _MAX_FIELDS:
            fields[str(column)] = text[:_FIELD_VALUE_CHARS]

    chunks: list[str] = []
    if vector_store is not None:
        try:
            chunks = await vector_store.get_chunks_for_item(item_id, limit=_MAX_CHUNKS)
        except VectorStoreUnavailableError:
            chunks = []
    return {"fields": fields, "text": "\n\n".join(texts), "chunks": chunks}
