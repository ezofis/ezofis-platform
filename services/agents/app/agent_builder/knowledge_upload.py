"""Documents uploaded as an agent's knowledge: read in the background so the request never waits for parsing or OCR.

The API stores the file in the tenant container under ``agent-knowledge/`` and calls ``POST data/documents``. That creates a
pending revision (shown as ``processing``) and a task here that parses it with the resource ingestion pipeline (OCR for scanned
pages and images when an OCR service is configured). No embeddings are written: ``search_memory`` is keyword search.

The tasks live in this process only: a restart loses them, and a revision still pending after ``STALL_AFTER`` is shown as failed
so the person can upload again.
"""
from __future__ import annotations

import asyncio
import dataclasses
import hashlib
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder import files
from app.agent_builder.docprep.ocr import reader_for_mode
from app.agent_builder.resources.ingest import IngestOptions, ingest_revision
from app.agent_builder.resources.parsers import SUPPORTED_EXTENSIONS
from app.agent_builder.store.data_repo import DataRepository
from app.agent_builder.store.resources_repo import ResourcesRepository
from app.config import get_settings

logger = logging.getLogger("orchestrator.agent_builder")

FOLDER = "agent-knowledge"  # the same folder as AgentBuilderController.KnowledgeFilesFolder
_BLOB_PATH = re.compile(rf"{FOLDER}/\d{{4}}/\d{{2}}/\d{{2}}/[0-9a-f]{{32}}_[A-Za-z0-9._\- ]{{1,120}}")
STALL_AFTER = timedelta(hours=1)
STALLED = "Reading stopped before it finished. Upload the file again."
CONCURRENCY = 2  # files parsed at the same time per process; the others wait their turn
MAX_NOTICES = 5


def check_blob_path(path: str) -> str:
    """Only a file uploaded as knowledge: an agent can never be given another file of the tenant."""
    files.validate_blob_path(path)
    if not _BLOB_PATH.fullmatch(path):
        raise ValueError("this is not an uploaded knowledge file")
    return path


def check_file_name(file_name: str) -> None:
    if not file_name.lower().endswith(SUPPORTED_EXTENSIONS):
        raise ValueError(f"unsupported file type; supported: {', '.join(SUPPORTED_EXTENSIONS)}")


def resource_name(file_name: str) -> str:
    """The name the agent uses for the file (``data_edit.valid_resource_name``). The same file name is the same document."""
    base = file_name.replace("\\", "/").rsplit("/", 1)[-1]
    stem, dot, ext = base.rpartition(".")
    ext = (dot + ext).lower()
    clean = re.sub(r"[^A-Za-z0-9_.\-]+", "_", stem).strip("_.-")
    if not clean:  # a name with no latin letters at all: keep different files apart
        clean = "document-" + hashlib.sha256(stem.encode()).hexdigest()[:8]
    return clean[: 63 - len(ext)] + ext


def stalled(rec: dict[str, Any]) -> bool:
    created = rec.get("created_at")
    if rec.get("parsed_state") != "pending" or rec.get("source_file_ref") == "editor" or created is None:
        return False
    if isinstance(created, str):
        created = datetime.fromisoformat(created)
    return datetime.now(timezone.utc) - created > STALL_AFTER


def notices(rec: dict[str, Any]) -> list[dict[str, Any]]:
    """The parser's warnings grouped by code: ``[{code, message, pages}]`` (``message`` is the first one of the group)."""
    report = (rec.get("meta") or {}).get("import_report") or {}
    groups: dict[str, dict[str, Any]] = {}
    for w in report.get("warnings") or []:
        g = groups.setdefault(w.get("code") or "other", {"code": w.get("code") or "other", "message": w.get("message") or "", "pages": []})
        if w.get("page") is not None and len(g["pages"]) < 50:
            g["pages"].append(w["page"])
    if (rec.get("meta") or {}).get("attach_error"):
        groups["not_attached"] = {"code": "not_attached", "message": rec["meta"]["attach_error"], "pages": []}
    return list(groups.values())[:MAX_NOTICES]


class Ingests:
    """The ingestion tasks of this process."""

    def __init__(self, limit: int = CONCURRENCY):
        self.tasks: set[asyncio.Task] = set()
        self.slots = asyncio.Semaphore(limit)

    def spawn(self, coro: Any) -> asyncio.Task:
        task = asyncio.get_running_loop().create_task(coro)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    async def drain(self) -> None:
        while self.tasks:
            await asyncio.wait(list(self.tasks))

    async def shutdown(self, timeout_s: float = 5.0) -> None:
        for t in list(self.tasks):
            t.cancel()
        if self.tasks:
            await asyncio.wait(list(self.tasks), timeout=timeout_s)


def ingests(app_state: Any) -> Ingests:
    found = getattr(app_state, "agent_builder_ingests", None)
    if found is None:
        found = app_state.agent_builder_ingests = Ingests()
    return found


async def start(app_state: Any, repo: Any, *, agent_id: str, name: str, file_name: str, blob_path: str, actor: Any,
                activate: bool, attach: Optional[Callable[[], Awaitable[None]]]) -> dict[str, Any]:
    """Create the pending revision and read the file in the background. ``attach`` adds the document to the agent and runs
    only after a successful read."""
    store = ResourcesRepository(repo._pool, repo.tenant_id)  # noqa: SLF001
    rec = await store.create_pending(agent_id, name=name, kind="document", source_file_ref=blob_path, created_by=actor.id,
                                     meta={"filename": file_name})
    rid = str(rec["id"])
    st = get_settings()
    max_bytes = int(st.agent_builder_knowledge_max_file_bytes)
    ocr = reader_for_mode(None, st)
    if ocr is not None:
        ocr = dataclasses.replace(ocr, max_pages=max(0, int(st.agent_builder_knowledge_ocr_max_pages)))
    reader = files.blob_reader_for(app_state)
    queue = ingests(app_state)

    async def job() -> None:
        try:
            async with queue.slots:
                try:
                    data = await asyncio.to_thread(reader, repo.tenant_id, blob_path, max_bytes)
                except files.BlobProblem as exc:
                    await store.mark_failed(rid, f"The file could not be read from storage ({exc.reason}).")
                    return
                result = await ingest_revision(store, None, rid, data=data, filename=file_name,
                                               options=IngestOptions(kind="document", ocr=ocr, activate=activate))
            await DataRepository(repo).audit_upload(
                agent_id, name, rec["revision"], actor=actor.id, actor_role=actor.role,
                outcome=("published" if activate else "draft") if result.ok else "failed", detail={"file": file_name})
            if result.ok and attach is not None:
                await _attach(store, rid, attach)
        except asyncio.CancelledError:
            await _fail_quietly(store, rid, STALLED)
            raise
        except Exception as exc:  # noqa: BLE001 - never leave a revision "processing" for a known failure
            logger.warning("agent_knowledge_ingest_failed", extra={"resource_id": rid, "error_type": type(exc).__name__})
            await _fail_quietly(store, rid, "The file could not be read. Try again.")

    queue.spawn(job())
    return rec


async def _attach(store: ResourcesRepository, rid: str, attach: Callable[[], Awaitable[None]]) -> None:
    for attempt in (1, 2):  # once more when the agent was saved by someone else meanwhile
        try:
            await attach()
            return
        except Exception as exc:  # noqa: BLE001
            if attempt == 2:
                logger.warning("agent_knowledge_attach_failed", extra={"resource_id": rid, "error_type": type(exc).__name__})
                await store._pool.execute(  # noqa: SLF001
                    "UPDATE agents.resource SET meta = meta || jsonb_build_object('attach_error', $2::text) WHERE id = $1::uuid",
                    rid, "The document was read but could not be added to the agent. Upload it again.")


async def _fail_quietly(store: ResourcesRepository, rid: str, reason: str) -> None:
    try:
        await store.mark_failed(rid, reason)
    except Exception:  # noqa: BLE001 - already active or the database is gone; STALL_AFTER covers the rest
        pass
