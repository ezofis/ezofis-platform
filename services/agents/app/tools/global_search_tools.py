"""Global Search Dispatcher tools — agent always calls these; LLM does not choose them."""
from typing import Any, Optional

from app.global_search.document_content import fetch_document_content
from app.global_search.rag_search import drop_deleted_document_hits, search_documents_rag
from app.global_search.sql_search import (
    search_comments,
    search_document_metadata,
    search_forms,
    search_repositories,
    search_tickets,
    search_workflows,
)
from app.global_search.doc_text import fetch_document_texts, rag_passages
from app.global_search.records import RecordFilter, query_records
from app.knowledge.hybrid_search import HybridSearch
from app.knowledge.vector_store import VectorStore
from app.models.tool_schema import ToolSchema

SEARCH_REPOSITORIES_SCHEMA = ToolSchema(
    name="search_repositories",
    description="Quick metadata search for EZOFIS repository libraries by name/code.",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "specific_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query", "tenant_id"],
    },
)

SEARCH_WORKFLOWS_SCHEMA = ToolSchema(
    name="search_workflows",
    description="Quick metadata search for EZOFIS workflow definitions by name/status.",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query", "tenant_id"],
    },
)

SEARCH_REPO_METADATA_SCHEMA = ToolSchema(
    name="search_repo_metadata",
    description="Quick document metadata search (Items_* / RepositoryItem). matchSource=field|content.",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "specific_id": {"type": "string"},
            "workspace_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query", "tenant_id"],
    },
)

SEARCH_REPO_RAG_SCHEMA = ToolSchema(
    name="search_repo_rag",
    description="Perfect document search via hybrid RAG. matchSource=content.",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "specific_id": {"type": "string"},
            "workspace_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query"],
    },
)

SEARCH_FORMS_SCHEMA = ToolSchema(
    name="search_forms",
    description="Search ezfb_*_items form tables; formKind workflow vs master.",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query", "tenant_id"],
    },
)

SEARCH_COMMENTS_SCHEMA = ToolSchema(
    name="search_comments",
    description="Search workflow.workflow_comments_{suffix} comment text across the tenant.",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query", "tenant_id"],
    },
)

SEARCH_TICKETS_SCHEMA = ToolSchema(
    name="search_tickets",
    description=(
        "Search workflow instances, inbox/sent/completed, and transaction tables "
        "for requestNo / stage / ticket text."
    ),
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "tenant_id": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["query", "tenant_id"],
    },
)

FETCH_DOCUMENT_CONTENT_SCHEMA = ToolSchema(
    name="fetch_document_content",
    description=(
        "Chatbot: fields and text of one live repository item in this tenant, "
        "for answering questions about the active document."
    ),
    parameters={
        "type": "object",
        "properties": {
            "tenant_id": {"type": "string"},
            "item_id": {"type": "string"},
            "repository_id": {"type": "string"},
        },
        "required": ["tenant_id", "item_id"],
    },
)


def _search_db(tenant_pools: Any, catalog_store: Any):
    async def acquire(tenant_id: str):
        fn = getattr(tenant_pools, "acquire_for_global_search", None)
        if callable(fn):
            return await fn(tenant_id, catalog_store)
        return await tenant_pools.acquire(tenant_id)

    return acquire


def make_search_repositories_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(*, query: str, tenant_id: str, specific_id: str = "", limit: int = 20) -> list[dict[str, Any]]:
        db = await acquire(tenant_id)
        hits = await search_repositories(db, query, limit=limit, specific_id=specific_id)
        return [h.model_dump() for h in hits]

    return handler


def make_search_workflows_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(*, query: str, tenant_id: str, limit: int = 20) -> list[dict[str, Any]]:
        db = await acquire(tenant_id)
        hits = await search_workflows(db, query, limit=limit)
        return [h.model_dump() for h in hits]

    return handler


def make_search_repo_metadata_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(
        *,
        query: str,
        tenant_id: str,
        specific_id: str = "",
        workspace_id: str = "",
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        db = await acquire(tenant_id)
        hits = await search_document_metadata(
            db, query, specific_id=specific_id, workspace_id=workspace_id, limit=limit
        )
        hits = await drop_deleted_document_hits(db, hits)
        return [h.model_dump() for h in hits]

    return handler


def make_search_forms_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(*, query: str, tenant_id: str, limit: int = 20) -> list[dict[str, Any]]:
        db = await acquire(tenant_id)
        hits = await search_forms(db, query, limit=limit)
        return [h.model_dump() for h in hits]

    return handler


def make_search_comments_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(*, query: str, tenant_id: str, limit: int = 20) -> list[dict[str, Any]]:
        db = await acquire(tenant_id)
        hits = await search_comments(db, query, limit=limit)
        return [h.model_dump() for h in hits]

    return handler


def make_search_tickets_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(*, query: str, tenant_id: str, limit: int = 20) -> list[dict[str, Any]]:
        db = await acquire(tenant_id)
        hits = await search_tickets(db, query, limit=limit)
        return [h.model_dump() for h in hits]

    return handler


def make_search_repo_rag_handler(
    hybrid_search: HybridSearch,
    vector_store: VectorStore,
    tenant_pools: Any = None,
    catalog_store: Any = None,
):
    acquire = _search_db(tenant_pools, catalog_store) if tenant_pools is not None else None

    async def handler(
        *,
        query: str,
        tenant_id: str = "",
        specific_id: str = "",
        workspace_id: str = "",
        limit: int = 10,
        query_embedding: Optional[list[float]] = None,
    ) -> list[dict[str, Any]]:
        hits = await search_documents_rag(
            hybrid_search,
            vector_store,
            query,
            top_n=limit,
            specific_id=specific_id,
            workspace_id=workspace_id,
            query_embedding=query_embedding,
        )
        if not (tenant_id or "").strip() or acquire is None:
            return []
        try:
            db = await acquire(tenant_id)
        except Exception:
            db = None
        hits = await drop_deleted_document_hits(db, hits)
        return [h.model_dump() for h in hits]

    return handler


def make_fetch_document_content_handler(
    tenant_pools: Any,
    catalog_store: Any = None,
    vector_store: Optional[VectorStore] = None,
):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(*, tenant_id: str, item_id: str, repository_id: str = "") -> Optional[dict[str, Any]]:
        db = await acquire(tenant_id)
        return await fetch_document_content(
            db, vector_store, item_id=item_id, repository_id=repository_id
        )

    return handler


# --- Records and document text (from ezofis-platform's chatbot). Both are read-only. ------------

QUERY_RECORDS_SCHEMA = ToolSchema(
    name="query_records",
    description=(
        "Filter, count and total workflow / form records (for example invoices by due date, "
        "status, vendor, amount). Read-only; the numbers are computed in code."
    ),
    parameters={
        "type": "object",
        "properties": {
            "tenant_id": {"type": "string"},
            "filters": {"type": "array", "items": {"type": "object"}},
            "today": {"type": "string"},
            "limit": {"type": "integer"},
            "invoices_only": {"type": "boolean"},
        },
        "required": ["tenant_id"],
    },
)


def make_query_records_handler(tenant_pools: Any, catalog_store: Any = None):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(
        *,
        tenant_id: str,
        filters: Optional[list[dict[str, Any]]] = None,
        today: str = "",
        limit: int = 25,
        invoices_only: bool = False,
    ) -> dict[str, Any]:
        from app.global_search.records import RecordFilter, parse_date, query_records

        db = await acquire(tenant_id)
        parsed = [
            RecordFilter(str(f.get("field", "")), str(f.get("op", "")), str(f.get("value", "")))
            for f in (filters or [])
            if isinstance(f, dict)
        ]
        result = await query_records(
            db, filters=parsed, today=parse_date(today), limit=limit, invoices_only=bool(invoices_only)
        )
        return {
            "records": [r.brief() for r in result.records],
            "scanned": result.scanned,
            "with_due_date": result.with_due_date,
            "forms": result.forms,
            "capped": result.capped,
            "computed": result.computed,
        }

    return handler


READ_DOCUMENTS_SCHEMA = ToolSchema(
    name="read_documents",
    description="Read the stored OCR text of documents already found by search (bounded, read-only).",
    parameters={
        "type": "object",
        "properties": {
            "tenant_id": {"type": "string"},
            "documents": {"type": "array", "items": {"type": "object"}},
            "question": {"type": "string"},
        },
        "required": ["tenant_id", "documents"],
    },
)


def make_read_documents_handler(
    tenant_pools: Any, catalog_store: Any = None, hybrid_search: Any = None, vector_store: Any = None
):
    acquire = _search_db(tenant_pools, catalog_store)

    async def handler(
        *, tenant_id: str, documents: list[dict[str, Any]], question: str = ""
    ) -> list[dict[str, Any]]:
        from app.global_search.doc_text import fetch_document_texts, rag_passages

        db = await acquire(tenant_id)
        docs = [d for d in documents if isinstance(d, dict)]
        passages = await rag_passages(
            hybrid_search, vector_store, question, [str(d.get("itemId") or "") for d in docs]
        )
        return await fetch_document_texts(db, docs, question=question, extra_passages=passages)

    return handler
