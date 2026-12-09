"""Thin async wrapper around LiteLLM's embedding call.

Same pattern as app/llm/adapter.py (the Chat LLM adapter): the embedding
provider is selected purely via EMBEDDING_MODEL — no provider-specific
branching here or anywhere else in the app. LiteLLM reads the matching
provider API key (already set for LLM_MODEL) directly from the environment.

Provider failures are caught and re-raised as EmbeddingAdapterError, same
discipline as LLMAdapterError: safe to show a generic message to callers,
never leaks the provider's raw exception or a stack trace.
"""
import logging
import os
from typing import Any

import litellm

from app.config import Settings
from app.llm.model_presets import DEFAULT_PRESET_ID, resolve_preset_overrides

logger = logging.getLogger("orchestrator.embeddings")


class EmbeddingAdapterError(Exception):
    """Raised when the configured embedding provider call fails for any
    reason. Safe to surface to API callers as-is — never wraps provider
    internals."""


class EmbeddingAdapter:
    def __init__(self, settings: Settings):
        self._model = settings.embedding_model

    def _call_kwargs(self) -> dict[str, Any]:
        """Where to send the embedding call.

        A bare model name ("text-embedding-3-small") means openai.com to
        LiteLLM. An environment whose default model is on Azure OpenAI has no
        openai.com key, so its embeddings go to that same Azure resource.
        A provider-prefixed EMBEDDING_MODEL or an OPENAI_API_KEY is used as is.
        """
        if "/" not in self._model and not os.environ.get("OPENAI_API_KEY"):
            preset = resolve_preset_overrides(DEFAULT_PRESET_ID) or {}
            if str(preset.get("model") or "").startswith("azure/") and preset.get("api_base"):
                return {
                    "model": f"azure/{self._model}",
                    "api_base": preset["api_base"],
                    "api_key": preset.get("api_key"),
                    "api_version": preset.get("api_version") or "2024-02-01",
                }
        return {"model": self._model}

    async def embed(self, texts: list[str]) -> list[list[float]]:
        """Embed a batch of texts. Returns one embedding vector per input,
        in the same order. Raises EmbeddingAdapterError on any provider
        failure. Never logs the input texts or the resulting vectors —
        only counts (see call sites in app/knowledge/)."""
        if not texts:
            return []
        try:
            response = await litellm.aembedding(input=texts, **self._call_kwargs())
        except Exception as exc:
            logger.warning(
                "embedding_call_failed",
                extra={"model": self._model, "error_type": type(exc).__name__, "input_count": len(texts)},
            )
            raise EmbeddingAdapterError("The embedding provider is currently unavailable.") from exc

        return [item["embedding"] for item in response.data]
