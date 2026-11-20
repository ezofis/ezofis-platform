"""OCR for Agent Builder runs: images and PDF pages without a text layer, read through the platform OCR service.

The text-layer reader (``textlayer.py``) asks the run's ``OcrReader`` (bound in ``current_ocr`` by the run API) to read what has no
usable text. No reader bound = no OCR (tests, evaluation, local tools keep the plain text-layer behaviour). A node turns OCR off with
``inputs.ocr = "off"`` (sent as ``overrides.ocr``). Synchronous on purpose: the reader runs in a worker thread, never on the event loop.
"""
from __future__ import annotations

import contextvars
import logging
import mimetypes
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Optional

import httpx

logger = logging.getLogger("agent_builder.docprep.ocr")

OCR_MODES = ("auto", "off")
DEFAULT_OCR_MODE = "auto"


class OcrFailed(Exception):
    """The OCR service could not read the file (network, HTTP error, no text in the answer)."""


@dataclass(frozen=True)
class OcrReader:
    url: str
    engine: str = "paddle"
    api_key: Optional[str] = None
    timeout_s: float = 60.0
    max_pages: int = 40
    workers: int = 4

    @property
    def cache_tag(self) -> str:
        """Part of the text-layer cache key: an OCR'd result is never served to a run without OCR, or the other way round."""
        return f"ocr:{self.engine}"

    def read(self, data: bytes, filename: str, content_type: str = "") -> str:
        """Text of one image or one single-page PDF. Raises ``OcrFailed``."""
        if not data:
            raise OcrFailed("empty file")
        ctype = content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream"
        headers = {"X-Api-Key": self.api_key} if self.api_key else None
        try:
            with httpx.Client(timeout=self.timeout_s) as client:
                response = client.post(self.url, data={"engine": self.engine, "pageno": "1"},
                                       files={"file": (filename, data, ctype)}, headers=headers)
                response.raise_for_status()
                payload = response.json() if response.headers.get("content-type", "").startswith("application/json") else None
                body = response.text
        except (httpx.HTTPError, ValueError) as exc:
            raise OcrFailed(f"OCR request failed ({type(exc).__name__})") from None
        from app.integrations.ocr_engine import _extract_text_from_response

        text = _extract_text_from_response(payload, response_text=body)
        if text is None:
            raise OcrFailed("the OCR service returned no text")
        return text.strip()

    def read_many(self, items: list[tuple[int, bytes, str, str]]) -> dict[int, Any]:
        """``[(key, data, filename, content_type)]`` -> ``{key: text | OcrFailed}``, a few at a time."""
        out: dict[int, Any] = {}
        if not items:
            return out

        def one(item: tuple[int, bytes, str, str]) -> tuple[int, Any]:
            key, data, name, ctype = item
            try:
                return key, self.read(data, name, ctype)
            except OcrFailed as exc:
                logger.warning("agent_builder_ocr_failed", extra={"file_ext": os.path.splitext(name)[1].lower(), "error": str(exc)})
                return key, exc

        with ThreadPoolExecutor(max_workers=max(1, min(self.workers, len(items)))) as pool:
            for key, result in pool.map(one, items):
                out[key] = result
        return out


current_ocr: contextvars.ContextVar[Optional[OcrReader]] = contextvars.ContextVar("agent_builder_ocr", default=None)


def reader_for_mode(mode: Optional[str], settings: Any) -> Optional[OcrReader]:
    """The reader a run uses: None when the node turned OCR off or no OCR service is configured."""
    if (mode or DEFAULT_OCR_MODE) == "off":
        return None
    url = (getattr(settings, "ocr_extract_url", None) or "").strip()
    if not url:
        return None
    return OcrReader(
        url=url,
        engine=getattr(settings, "ocr_engine", None) or "paddle",
        api_key=(getattr(settings, "ocr_api_key", None) or "").strip() or None,
        timeout_s=float(getattr(settings, "agent_builder_ocr_timeout_s", 60.0)),
        max_pages=max(0, int(getattr(settings, "agent_builder_ocr_max_pages", 40))),
        workers=max(1, int(getattr(settings, "agent_builder_ocr_workers", 4))),
    )
