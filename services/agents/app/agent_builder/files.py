"""Run input files: validation of ``inputs.files[]``, tenant blob reading, and server-side document preparation.

``inputs.files[]`` items (contracts/agent-builder/agents-service-additions.md section 4):

    {"name": "...", "blob_path": "inbox/2026/11/14/<guid>_spec.pdf"}   path inside the tenant's container ``ezts{tenantId}``
    {"name": "...", "content_b64": "..."}                               small files only (the request body cap applies)
    {"name": "...", "path": "/data/x.pdf"}                              agents container filesystem; development only

The container of a ``blob_path`` always comes from the TENANT of the request, never from the path, and a path cannot name a
container, a scheme or a parent directory, so one tenant can never read another tenant's files. A blob is read once per run
(``RunFiles`` memo) and larger than ``AGENT_BUILDER_MAX_FILE_BYTES`` becomes an ``unreadable`` document (``file_too_large``), not a
failed run. Images and scanned PDF pages are read through the OCR service when the run has an OCR reader (docprep/ocr.py, on unless
the node sets ``inputs.ocr = "off"``); otherwise, or when OCR finds no text, they come back ``needs_ocr``.

The blob reader is the same one the data-import path uses (``app.data_import.blob.tenant_container_name`` + the Azure SDK client from
``AZURE_STORAGE_CONNECTION_STRING``); tests replace it through ``app.state.agent_builder_blob_reader``.
"""
from __future__ import annotations

import asyncio
import contextvars
import logging
import posixpath
import re
import time
from typing import Any, Callable, Optional

from fastapi import HTTPException

logger = logging.getLogger("orchestrator.agent_builder")

MAX_BLOB_PATH = 1024
MAX_FILES = 50
_CONTROL = re.compile(r"[\x00-\x1f\x7f\\?#]")

# A reader takes (tenant_id, blob_path, max_bytes) and returns the bytes; it raises BlobProblem.
BlobReader = Callable[[str, str, int], bytes]


class BlobProblem(Exception):
    """A file could not be read. ``reason`` is the stable code shown on the document (file_too_large, file_not_found, ...)."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(detail or reason)
        self.reason = reason
        self.detail = detail


def validate_blob_path(path: Any, *, prefix: str = "ezts") -> str:
    """The path inside the tenant container, unchanged, or ValueError. Refuses absolute paths, ``..``/``.`` segments, URLs, container
    prefixes (``ezts<32 hex>/...``), backslashes, query/fragment characters and control characters."""
    if not isinstance(path, str) or not path.strip():
        raise ValueError("blob_path must be a non-empty string")
    if path != path.strip() or len(path) > MAX_BLOB_PATH:
        raise ValueError(f"blob_path must not start or end with spaces and is at most {MAX_BLOB_PATH} characters")
    if "://" in path or _CONTROL.search(path):
        raise ValueError("blob_path must be a plain path inside the tenant container (no URL, backslash, ? or #)")
    if path.startswith("/"):
        raise ValueError("blob_path must not start with '/'")
    parts = path.split("/")
    if any(p in ("", ".", "..") for p in parts):
        raise ValueError("blob_path must not contain empty, '.' or '..' segments")
    if re.fullmatch(re.escape(prefix.lower()) + r"[0-9a-f]{32}", parts[0].lower()):
        raise ValueError("blob_path is relative to the tenant container; do not include the container name")
    return path


def validate_files(files: Any, *, allow_local_paths: bool, prefix: str = "ezts") -> list[dict[str, Any]]:
    """Check ``inputs.files`` and return a normalized copy. ``ValueError`` with a short message (no payload echoed) for the 422."""
    if not isinstance(files, list):
        raise ValueError("inputs.files must be a list")
    if len(files) > MAX_FILES:
        raise ValueError(f"inputs.files has more than {MAX_FILES} files")
    out: list[dict[str, Any]] = []
    for i, f in enumerate(files):
        where = f"inputs.files[{i}]"
        if not isinstance(f, dict):
            raise ValueError(f"{where} must be an object")
        sources = [k for k in ("blob_path", "content_b64", "path") if f.get(k) is not None]
        if len(sources) != 1:
            raise ValueError(f"{where} needs exactly one of blob_path, content_b64, path")
        unknown = set(f) - {"name", "blob_path", "content_b64", "path", "content_type"}
        if unknown:
            raise ValueError(f"{where} has unknown key(s) {sorted(unknown)}")
        item = dict(f)
        if sources[0] == "path" and not allow_local_paths:
            raise ValueError(f"{where}.path is not allowed on this server; use blob_path or content_b64")
        if sources[0] == "blob_path":
            try:
                item["blob_path"] = validate_blob_path(f["blob_path"], prefix=prefix)
            except ValueError as exc:
                raise ValueError(f"{where}.{exc}") from None
            item.setdefault("name", posixpath.basename(item["blob_path"]))
        if sources[0] == "content_b64" and not isinstance(f["content_b64"], str):
            raise ValueError(f"{where}.content_b64 must be a base64 string")
        name = item.get("name")
        if name is not None and (not isinstance(name, str) or not name.strip() or len(name) > 255):
            raise ValueError(f"{where}.name must be a non-empty string of at most 255 characters")
        out.append(item)
    return out


def azure_blob_reader(tenant_id: str, blob_path: str, max_bytes: int) -> bytes:
    """Default reader: the tenant's container, size checked before the download."""
    from app.config import get_settings
    from app.data_import.blob import tenant_container_name

    conn = (get_settings().azure_storage_connection_string or "").strip()
    if not conn:
        raise BlobProblem("storage_unavailable", "Azure blob storage is not configured")
    try:
        from azure.storage.blob import BlobServiceClient
    except ImportError:
        raise BlobProblem("storage_unavailable", "azure-storage-blob is not installed") from None
    try:
        blob = BlobServiceClient.from_connection_string(conn).get_blob_client(container=tenant_container_name(tenant_id), blob=blob_path)
        try:
            props = blob.get_blob_properties()
        except Exception as exc:  # noqa: BLE001
            if type(exc).__name__ == "ResourceNotFoundError":
                raise BlobProblem("file_not_found", "the file was not found in the tenant storage") from None
            raise
        if props.size is not None and props.size > max_bytes:
            raise BlobProblem("file_too_large", f"{props.size} bytes is more than the limit of {max_bytes}")
        return blob.download_blob().readall()
    except BlobProblem:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("agent_builder_blob_read_failed", extra={"tenant_id": tenant_id, "error_type": type(exc).__name__})
        raise BlobProblem("storage_error", f"{type(exc).__name__}") from None


class RunFiles:
    """Blob access for ONE run: bound to the request's tenant, reads each path once."""

    def __init__(self, tenant_id: str, reader: BlobReader, max_bytes: int):
        self.tenant_id, self._reader, self.max_bytes = tenant_id, reader, int(max_bytes)
        self._memo: dict[str, Any] = {}

    def fetch(self, blob_path: str) -> bytes:
        """The file's bytes or ``BlobProblem``. Cached (also failures) for the life of the run."""
        hit = self._memo.get(blob_path)
        if isinstance(hit, BlobProblem):
            raise hit
        if hit is not None:
            return hit
        try:
            data = self._reader(self.tenant_id, blob_path, self.max_bytes)
            if len(data) > self.max_bytes:
                raise BlobProblem("file_too_large", f"{len(data)} bytes is more than the limit of {self.max_bytes}")
        except BlobProblem as exc:
            self._memo[blob_path] = exc
            raise
        self._memo[blob_path] = data
        return data

    async def warm(self, files: list[dict[str, Any]]) -> None:
        """Read every blob of ``files`` off the event loop so the (synchronous) text-layer tools find them in memory."""
        start, count, failed = time.perf_counter(), 0, 0
        for f in files:
            if f.get("blob_path"):
                count += 1
                try:
                    await asyncio.to_thread(self.fetch, f["blob_path"])
                except BlobProblem:
                    failed += 1  # recorded in the memo; shown as an unreadable document
        if count:
            logger.info("agent_run_files_fetched", extra={
                "tenant_id": self.tenant_id, "files": count, "failed": failed, "ms": round((time.perf_counter() - start) * 1000, 1),
                "bytes": sum(len(v) for v in self._memo.values() if isinstance(v, (bytes, bytearray)))})


current_run_files: contextvars.ContextVar[Optional[RunFiles]] = contextvars.ContextVar("agent_builder_run_files", default=None)


def blob_reader_for(app_state: Any) -> BlobReader:
    return getattr(app_state, "agent_builder_blob_reader", None) or azure_blob_reader


async def prepare_inputs(definition: Any, inputs: dict[str, Any], run_files: Optional[RunFiles]) -> dict[str, Any]:
    """Server-side document preparation for agents that declare ``inputs.documents`` (a qualification agent).

    When the caller gave ``files`` but no ``documents``, the files are prepared with the text-layer reader (cached by content hash, so
    Document Preparation and Qualify parse the same bytes once) and the result becomes ``inputs.documents`` (doc id -> prepared
    document) and ``inputs.email``. Unreadable and ``needs_ocr`` documents stay in the mapping with their status (the prompt lists
    them as unreadable). The files list is reduced to names and blob paths afterwards. An agent that does not declare documents, or a
    caller that already prepared them, is left alone. Returns a new inputs dict."""
    from app.agent_builder.docprep import textlayer as tl

    files = inputs.get("files")
    reads = definition.inputs.documents or definition.kind == "chat"  # a chat agent always reads what the person attaches
    if not reads or inputs.get("documents") or not files:
        return inputs
    token = current_run_files.set(run_files) if run_files is not None else None
    try:
        prepared = await asyncio.to_thread(tl.prepare_files, files)
    finally:
        if token is not None:
            current_run_files.reset(token)
    out = {k: v for k, v in inputs.items() if k != "files"}
    out["documents"] = prepared["documents"]
    if prepared.get("email") is not None:
        out["email"] = prepared["email"]
    out["files"] = [{k: v for k, v in f.items() if k in ("name", "blob_path")} for f in files if isinstance(f, dict)]
    return out


def http_422(message: str) -> HTTPException:
    return HTTPException(status_code=422, detail=message[:300])
