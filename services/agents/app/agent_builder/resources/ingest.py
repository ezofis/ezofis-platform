"""Ingestion pipeline: bytes + metadata -> pending revision -> parse -> chunk -> embed ->
(one transaction) active / previous superseded. On any failure the previous revision
stays active and the new one is marked ``failed`` with a readable reason.

Service function, no HTTP. ``kind``: ``document`` (chunks for search), ``rulebook``
(exact ``rulebook_row`` rows + chunks of the prose and of the rules) or ``table``
(exact ``lookup_row`` rows + chunks of the rows).
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional

from app.agent_builder.resources.chunker import DEFAULT_CHUNK_WORDS, DEFAULT_OVERLAP_WORDS, chunk_blocks, chunk_lines
from app.agent_builder.resources.embedder import Embedder, EmbeddingError
from app.agent_builder.resources.models import ParseResult, Warn
from app.agent_builder.resources.parsers import ParseError, parse_file
from app.agent_builder.resources.rulebook import RuleImportConfig, extract_rules, rule_row_text
from app.agent_builder.resources.tables import TableImportConfig, build_lookup
from app.agent_builder.store.resources_repo import ResourcesRepository

logger = logging.getLogger("orchestrator.agent_builder.resources")
KINDS = ("document", "rulebook", "table")


class IngestError(ValueError):
    """Readable reason a resource could not be ingested (stored in ``parse_error``)."""


@dataclass
class IngestOptions:
    kind: str = "document"
    chunk_words: int = DEFAULT_CHUNK_WORDS
    overlap_words: int = DEFAULT_OVERLAP_WORDS
    rules: RuleImportConfig = field(default_factory=RuleImportConfig)
    table: TableImportConfig = field(default_factory=TableImportConfig)
    effective_from: Optional[datetime] = None
    created_by: Optional[str] = None
    source_file_ref: Optional[str] = None
    ocr: Optional[Any] = None  # docprep.ocr.OcrReader: read scanned pages and images (None = text layer only)
    activate: bool = True  # False: a parsed DRAFT revision that no run uses until it is published


@dataclass
class IngestResult:
    ok: bool
    resource: dict[str, Any]
    report: dict[str, Any]
    error: Optional[str] = None

    @property
    def revision(self) -> int:
        return self.resource["revision"]


def _tag(chunks: list[dict[str, Any]], origin: str) -> list[dict[str, Any]]:
    for c in chunks:
        c["meta"]["origin"] = origin
    return chunks


def _build(parsed: ParseResult, filename: str, o: IngestOptions) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    """-> (chunks, store kwargs for activate_ingested, report)."""
    warnings: list[Warn] = list(parsed.warnings)
    store: dict[str, Any] = {}
    report: dict[str, Any] = {"file": filename, "kind": o.kind, "file_type": parsed.file_type}
    if parsed.page_count is not None:
        report["pages"] = parsed.page_count
        report["pages_needing_ocr"] = [w.page for w in parsed.warnings if w.code == "needs_ocr"]
    if o.kind == "document":
        chunks = _tag(chunk_blocks(parsed.blocks, size=o.chunk_words, overlap=o.overlap_words), "text")
        if not chunks:
            hint = ""
            if any(w.code == "ocr_failed" for w in warnings):
                hint = " The OCR service could not read it; try again later."
            elif report.get("pages_needing_ocr"):
                hint = " Every page lacks a text layer; run it through OCR first."
            raise IngestError("No text could be extracted from the file." + hint)
    elif o.kind == "rulebook":
        ri = extract_rules(parsed, o.rules)
        warnings += ri.warnings
        if not ri.rows:
            raise IngestError(
                "No rules found: no sheet/table has a rule id column "
                f"(looked for {', '.join(o.rules.id_columns)}). Name the key columns for the table(s) or check the file."
            )
        chunks = _tag(chunk_blocks(parsed.blocks, size=o.chunk_words, overlap=o.overlap_words, skip_table_indexes=ri.rule_table_indexes), "text")
        lines = [(rule_row_text(r), i + 1) for i, r in enumerate(ri.rows)]
        chunks += _tag(chunk_lines(lines, section="rules", size=o.chunk_words), "rules")
        store.update(rulebook_rows=ri.rows, rulebook_columns=ri.columns)
        report.update(rules=ri.report())
        report.pop("warnings", None)
    elif o.kind == "table":
        li = build_lookup(parsed, o.table)
        warnings += li.warnings
        if not li.rows:
            raise IngestError("No usable rows found for the price book / table" + (f" (key columns: {', '.join(li.key_columns)})." if li.key_columns else "."))
        store.update(lookup_rows=li.rows, lookup_key_columns=li.key_columns)
        lines = [(" | ".join(f"{k}: {v}" for k, v in r["data"].items() if not k.startswith("_") and v not in ("", None)), r["data"].get("_row", i))
                 for i, r in enumerate(li.rows) if "_alias_of" not in r["data"]]
        chunks = _tag(chunk_lines(lines, section=o.table.table or None, size=o.chunk_words), "rows")
        report.update(table=li.report())
    else:
        raise IngestError(f"Unknown kind '{o.kind}' (use {', '.join(KINDS)}).")
    report["chunks"] = len(chunks)
    report["warnings"] = [w.as_dict() for w in warnings]
    return chunks, store, report


async def ingest_resource(
    repo: ResourcesRepository,
    embedder: Optional[Embedder],
    *,
    agent_id: str,
    name: str,
    data: bytes,
    filename: str,
    options: Optional[IngestOptions] = None,
) -> IngestResult:
    o = options or IngestOptions()
    if o.kind not in KINDS:
        raise ValueError(f"kind must be one of {KINDS}")
    res = await repo.create_pending(
        agent_id, name=name, kind=o.kind, source_file_ref=o.source_file_ref or filename,
        content_hash=hashlib.sha256(data).hexdigest(), effective_from=o.effective_from,
        created_by=o.created_by, meta={"filename": filename},
        embedding_model=embedder.model if embedder else None, embedding_dim=embedder.dim if embedder else None,
    )
    return await ingest_revision(repo, embedder, res["id"], data=data, filename=filename, options=o)


async def ingest_revision(
    repo: ResourcesRepository,
    embedder: Optional[Embedder],
    rid: str,
    *,
    data: bytes,
    filename: str,
    options: IngestOptions,
) -> IngestResult:
    """Parse ``data`` into the pending revision ``rid``. Never raises: a problem is stored as a failed revision."""
    o = options
    report: dict[str, Any] = {"file": filename, "kind": o.kind}
    try:
        parsed = await asyncio.to_thread(parse_file, data, filename, o.ocr)
        chunks, store, report = _build(parsed, filename, o)
        if embedder is not None and chunks:
            vectors = await embedder.embed([c["text"] for c in chunks])
            if len(vectors) != len(chunks):
                raise EmbeddingError("embedding service returned a different number of vectors than texts")
            for c, v in zip(chunks, vectors):
                c["embedding"] = v
        active = await repo.activate_ingested(
            rid, chunks=chunks, embedding_model=embedder.model if embedder else None,
            embedding_dim=embedder.dim if embedder else None, meta={"import_report": report}, activate=o.activate, **store,
        )
        return IngestResult(True, active, report)
    except Exception as exc:  # noqa: BLE001 - everything becomes a readable failed revision
        reason = str(exc) if isinstance(exc, (IngestError, ParseError, EmbeddingError)) else f"Unexpected error ({type(exc).__name__}): {exc}"
        reason = reason[:500]
        logger.warning("resource_ingest_failed", extra={"resource_id": rid, "error_type": type(exc).__name__})
        failed = await repo.mark_failed(rid, reason, meta={"import_report": {**report, "failed": True}})
        return IngestResult(False, failed, report, error=reason)
