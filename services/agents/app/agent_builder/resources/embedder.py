"""Embedding behind a small Protocol.

* ``FakeEmbedder``: deterministic hashed bag-of-words vectors for tests and offline
  runs (similar texts give similar vectors; no network).
* ``LiteLLMEmbedder``: the platform's existing ``EmbeddingAdapter`` (LiteLLM,
  ``settings.embedding_model``, default ``text-embedding-3-small``, 1536 dims). To
  use the Azure OpenAI deployment set ``EMBEDDING_MODEL=azure/<deployment>`` and the
  usual LiteLLM Azure env vars (``AZURE_API_KEY``, ``AZURE_API_BASE``,
  ``AZURE_API_VERSION``); no key is read or stored here.
* ``RetryingEmbedder`` wraps any embedder: batches, retries with back-off, rejects
  wrong dimensions.

Texts and vectors are never logged.
"""
from __future__ import annotations

import asyncio
import hashlib
import math
import re
from typing import Any, Awaitable, Callable, Optional, Protocol, runtime_checkable

DEFAULT_DIM = 1536  # agents.resource_chunk.embedding is vector(1536)


class EmbeddingError(RuntimeError):
    """Embedding failed after retries (message is safe to show)."""


class EmbeddingDimensionError(EmbeddingError):
    pass


@runtime_checkable
class Embedder(Protocol):
    model: str
    dim: int

    async def embed(self, texts: list[str]) -> list[list[float]]: ...


class FakeEmbedder:
    def __init__(self, dim: int = DEFAULT_DIM, model: str = "fake-hash-embedding"):
        self.dim = dim
        self.model = model
        self.calls: list[int] = []  # batch sizes, for tests

    async def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(len(texts))
        return [self._one(t) for t in texts]

    def _one(self, text: str) -> list[float]:
        v = [0.0] * self.dim
        for tok in re.findall(r"[a-z0-9]+", text.lower()) or [""]:
            h = int.from_bytes(hashlib.blake2b(tok.encode(), digest_size=8).digest(), "big")
            v[h % self.dim] += 1.0 if (h >> 63) & 1 else -1.0
        norm = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / norm for x in v]


class LiteLLMEmbedder:
    def __init__(self, settings: Any = None, adapter: Any = None, dim: int = DEFAULT_DIM):
        if adapter is None:
            from app.config import Settings
            from app.llm.embedding_adapter import EmbeddingAdapter

            settings = settings or Settings()
            adapter = EmbeddingAdapter(settings)
        self._adapter = adapter
        self.model = getattr(settings, "embedding_model", None) or "text-embedding-3-small"
        self.dim = dim

    async def embed(self, texts: list[str]) -> list[list[float]]:
        try:
            return await self._adapter.embed(texts)
        except Exception as exc:  # EmbeddingAdapterError: the adapter already hides provider internals
            raise EmbeddingError(str(exc) or "The embedding provider is currently unavailable.") from exc


class RetryingEmbedder:
    def __init__(
        self,
        inner: Embedder,
        *,
        batch_size: int = 64,
        retries: int = 3,
        base_delay: float = 1.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self._inner = inner
        self.model = inner.model
        self.dim = inner.dim
        self.batch_size = max(1, batch_size)
        self.retries = max(0, retries)
        self.base_delay = base_delay
        self._sleep = sleep

    async def embed(self, texts: list[str]) -> list[list[float]]:
        out: list[list[float]] = []
        for i in range(0, len(texts), self.batch_size):
            batch = texts[i:i + self.batch_size]
            out.extend(await self._batch(batch))
        return out

    async def _batch(self, batch: list[str]) -> list[list[float]]:
        last: Optional[Exception] = None
        for attempt in range(self.retries + 1):
            try:
                vecs = await self._inner.embed(batch)
            except EmbeddingDimensionError:
                raise
            except Exception as exc:  # noqa: BLE001
                last = exc
                if attempt < self.retries:
                    await self._sleep(self.base_delay * (2 ** attempt))
                continue
            if len(vecs) != len(batch):
                raise EmbeddingError(f"embedding service returned {len(vecs)} vectors for {len(batch)} texts")
            for v in vecs:
                if len(v) != self.dim:
                    raise EmbeddingDimensionError(
                        f"embedding has {len(v)} dimensions but model '{self.model}' is configured for {self.dim}"
                    )
            return vecs
        raise EmbeddingError(f"embedding failed after {self.retries + 1} attempts: {type(last).__name__}") from last


def build_embedder(kind: str = "configured", settings: Any = None, dim: Optional[int] = None) -> Optional[Embedder]:
    """``fake`` | ``configured`` | ``none`` (no embeddings: text search only)."""
    if kind == "none":
        return None
    if kind == "fake":
        return RetryingEmbedder(FakeEmbedder(dim or DEFAULT_DIM))
    if kind == "configured":
        return RetryingEmbedder(LiteLLMEmbedder(settings, dim=dim or DEFAULT_DIM))
    raise ValueError(f"unknown embedder '{kind}' (fake|configured|none)")
