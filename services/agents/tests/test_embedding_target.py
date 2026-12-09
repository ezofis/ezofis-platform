"""Embeddings go to the environment's Azure OpenAI resource when there is no openai.com key."""
from types import SimpleNamespace

from app.llm import embedding_adapter as ea


def _adapter(model="text-embedding-3-small"):
    return ea.EmbeddingAdapter(SimpleNamespace(embedding_model=model))


AZURE = {"model": "azure/gpt-5.4-mini", "api_base": "https://example.openai.azure.com", "api_key": "test-key", "api_version": "2025-01-01-preview"}


def test_azure_default_model_sends_embeddings_to_the_same_resource(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(ea, "resolve_preset_overrides", lambda _id: AZURE)
    kw = _adapter()._call_kwargs()
    assert kw["model"] == "azure/text-embedding-3-small" and kw["api_base"] == AZURE["api_base"]


def test_openai_key_prefixed_model_or_non_azure_default_are_left_alone(monkeypatch):
    monkeypatch.setattr(ea, "resolve_preset_overrides", lambda _id: AZURE)
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    assert _adapter()._call_kwargs() == {"model": "text-embedding-3-small"}
    monkeypatch.delenv("OPENAI_API_KEY")
    assert _adapter("azure/my-embed")._call_kwargs() == {"model": "azure/my-embed"}
    monkeypatch.setattr(ea, "resolve_preset_overrides", lambda _id: {"model": "openai/qwen", "api_base": "http://x"})
    assert _adapter()._call_kwargs() == {"model": "text-embedding-3-small"}
