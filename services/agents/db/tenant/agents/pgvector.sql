-- Repeatable step (NOT recorded in agents.schema_migrations): runs on every
-- ensure() once per process per tenant DB. Adds the embedding column and the
-- hnsw index as soon as pgvector can be used, so a tenant database where the
-- extension is enabled LATER gets them on the next ensure(). Never fails.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
        BEGIN
            CREATE EXTENSION IF NOT EXISTS vector;
        EXCEPTION WHEN OTHERS THEN
            RAISE NOTICE 'pgvector not available (%); embeddings disabled for this tenant DB', SQLERRM;
        END;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
        ALTER TABLE agents.resource_chunk ADD COLUMN IF NOT EXISTS embedding vector(1536);
        CREATE INDEX IF NOT EXISTS resource_chunk_embedding_idx
            ON agents.resource_chunk USING hnsw (embedding vector_cosine_ops);
    END IF;
END $$;
