"""Agent Builder resources: documents (RAG), rule books and price books.

Pure functions (parsers, chunker, rule/table extraction) plus the async
``ingest_resource`` service. Independent of the hard-coded FTL agents.
"""
from app.agent_builder.resources.chunker import chunk_blocks
from app.agent_builder.resources.embedder import (
    Embedder,
    EmbeddingDimensionError,
    EmbeddingError,
    FakeEmbedder,
    LiteLLMEmbedder,
    RetryingEmbedder,
    build_embedder,
)
from app.agent_builder.resources.ingest import IngestError, IngestOptions, IngestResult, ingest_resource
from app.agent_builder.resources.parsers import ParseError, parse_file
from app.agent_builder.resources.rulebook import RuleImportConfig, extract_rules
from app.agent_builder.resources.tables import TableImportConfig, build_lookup

__all__ = [
    "Embedder", "EmbeddingDimensionError", "EmbeddingError", "FakeEmbedder", "IngestError", "IngestOptions",
    "IngestResult", "LiteLLMEmbedder", "ParseError", "RetryingEmbedder", "RuleImportConfig", "TableImportConfig",
    "build_embedder", "build_lookup", "chunk_blocks", "extract_rules", "ingest_resource", "parse_file",
]
