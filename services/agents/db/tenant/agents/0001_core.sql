-- Agent Builder (generic, data-defined agents) -- core schema, migration 0001.
-- Target: TENANT database (ezofis_Tenant_*), schema "agents".
-- Independent of the hard-coded FTL agents and of every existing table.
--
-- Applied by app.agent_builder.store.schema.TenantAgentsSchema (versioned,
-- checksummed, advisory-locked; one transaction per file) and by
-- scripts/apply_tenant_agents_schema.py. NEVER EDIT an applied file: add
-- 0002_..., 0003_... instead (a changed checksum makes ensure() fail loudly).
-- Each statement is idempotent anyway, so a manual re-run is harmless.
--
-- The file is executed as ONE multi-statement script (it contains $$ function
-- bodies), so do not split it on ';'. pgvector objects live in pgvector.sql.
--
-- Every tenant-root table carries tenant_id (the tenant DB already isolates
-- tenants; the column is defence in depth). Child tables are scoped through
-- their parent.

CREATE SCHEMA IF NOT EXISTS agents;

-- ---------------------------------------------------------------- agent
CREATE TABLE IF NOT EXISTS agents.agent (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          TEXT NOT NULL,
    name               TEXT NOT NULL,
    slug               TEXT NOT NULL,
    description        TEXT NOT NULL DEFAULT '',
    kind               TEXT NOT NULL DEFAULT 'extract'
                       CHECK (kind IN ('extract', 'classify', 'decide', 'generate')),
    status             TEXT NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'active', 'archived')),
    current_version_id UUID,
    owner              TEXT,
    created_by         TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by         TEXT,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, slug)
);

-- -------------------------------------------------------- agent_version
CREATE TABLE IF NOT EXISTS agents.agent_version (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id     UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    number       INT  NOT NULL CHECK (number >= 1),
    state        TEXT NOT NULL DEFAULT 'draft'
                 CHECK (state IN ('draft', 'published', 'retired')),
    definition   JSONB NOT NULL,
    content_hash TEXT  NOT NULL,
    note         TEXT,
    meta         JSONB NOT NULL DEFAULT '{}'::jsonb,   -- e.g. {"rolled_back_from": 3}
    created_by   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ,
    retired_at   TIMESTAMPTZ,
    UNIQUE (agent_id, number),
    CHECK (state = 'draft' OR published_at IS NOT NULL)
);

-- at most one editable draft per agent
CREATE UNIQUE INDEX IF NOT EXISTS agent_version_one_draft_idx
    ON agents.agent_version (agent_id) WHERE state = 'draft';

-- exactly one published (live) version per agent; older ones are retired
CREATE UNIQUE INDEX IF NOT EXISTS agent_version_one_published_idx
    ON agents.agent_version (agent_id) WHERE state = 'published';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_current_version_fk') THEN
        ALTER TABLE agents.agent
            ADD CONSTRAINT agent_current_version_fk
            FOREIGN KEY (current_version_id) REFERENCES agents.agent_version(id)
            ON DELETE SET NULL;
    END IF;
END $$;

-- Immutability guard: once published, a version's content can never change.
--   draft     -> anything (including becoming published)
--   published -> only the transition to 'retired' (state + retired_at)
--   retired   -> nothing
--   DELETE    -> only drafts. Published/retired versions block the delete,
--                which also blocks deleting an agent that has any (such agents
--                are archived instead).
CREATE OR REPLACE FUNCTION agents.guard_agent_version() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.state <> 'draft' THEN
            RAISE EXCEPTION 'agent_version % is % and cannot be deleted', OLD.id, OLD.state
                USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN OLD;
    END IF;

    -- UPDATE
    IF OLD.state = 'draft' THEN
        RETURN NEW;
    END IF;

    IF OLD.state = 'published' AND NEW.state = 'retired'
       AND NEW.id           = OLD.id
       AND NEW.agent_id     = OLD.agent_id
       AND NEW.number       = OLD.number
       AND NEW.definition   = OLD.definition
       AND NEW.content_hash = OLD.content_hash
       AND NEW.note         IS NOT DISTINCT FROM OLD.note
       AND NEW.meta         = OLD.meta
       AND NEW.created_by   IS NOT DISTINCT FROM OLD.created_by
       AND NEW.created_at   = OLD.created_at
       AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'agent_version % is % and is immutable (only published -> retired is allowed)',
        OLD.id, OLD.state USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agent_version_guard ON agents.agent_version;
CREATE TRIGGER agent_version_guard
    BEFORE UPDATE OR DELETE ON agents.agent_version
    FOR EACH ROW EXECUTE FUNCTION agents.guard_agent_version();

-- ------------------------------------------------------------- resource
-- Uploaded document / dataset (rule book, price book, catalogue ...). The
-- file itself lives in blob storage (source_file_ref); only metadata here.
CREATE TABLE IF NOT EXISTS agents.resource (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       TEXT NOT NULL,
    agent_id        UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    kind            TEXT NOT NULL DEFAULT 'document'
                    CHECK (kind IN ('document', 'table', 'catalog', 'rulebook')),
    source_file_ref TEXT,
    revision        INT  NOT NULL DEFAULT 1 CHECK (revision >= 1),
    effective_from  TIMESTAMPTZ,
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'active', 'superseded')),
    content_hash    TEXT,
    parsed_state    TEXT NOT NULL DEFAULT 'pending'
                    CHECK (parsed_state IN ('pending', 'parsed', 'failed')),
    parse_error     TEXT,
    embedding_model TEXT,   -- model that produced this resource's chunk embeddings
    embedding_dim   INT,
    meta            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agent_id, name, revision)
);

-- exactly one active revision per (agent, resource name)
ALTER TABLE agents.resource ADD COLUMN IF NOT EXISTS embedding_model TEXT;
ALTER TABLE agents.resource ADD COLUMN IF NOT EXISTS embedding_dim INT;

CREATE UNIQUE INDEX IF NOT EXISTS resource_one_active_idx
    ON agents.resource (agent_id, name) WHERE status = 'active';

-- --------------------------------------------------------- resource_chunk
-- RAG index. The embedding column + hnsw index are added by pgvector.sql
-- whenever pgvector is available (VECTOR(1536), cosine, hnsw: service convention).
CREATE TABLE IF NOT EXISTS agents.resource_chunk (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    resource_id UUID NOT NULL REFERENCES agents.resource(id) ON DELETE CASCADE,
    seq         INT  NOT NULL,
    page        INT,
    section     TEXT,
    text        TEXT NOT NULL,
    meta        JSONB NOT NULL DEFAULT '{}'::jsonb,
    text_search TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
    UNIQUE (resource_id, seq)
);
CREATE INDEX IF NOT EXISTS resource_chunk_text_search_idx
    ON agents.resource_chunk USING gin (text_search);

-- ------------------------------------------------------------- rulebook
-- Derived data: produced by ingesting a rule-book resource (design 17.12).
CREATE TABLE IF NOT EXISTS agents.rulebook (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       TEXT NOT NULL,
    agent_id        UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    resource_id     UUID REFERENCES agents.resource(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    columns         JSONB NOT NULL DEFAULT '[]'::jsonb,
    authority_order JSONB NOT NULL DEFAULT '[]'::jsonb,
    revision        INT  NOT NULL DEFAULT 1 CHECK (revision >= 1),
    effective_from  TIMESTAMPTZ,
    status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'superseded')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agent_id, name, revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS rulebook_one_active_idx
    ON agents.rulebook (agent_id, name) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS agents.rulebook_row (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rulebook_id UUID NOT NULL REFERENCES agents.rulebook(id) ON DELETE CASCADE,
    seq         INT  NOT NULL DEFAULT 0,
    rule_key    TEXT NOT NULL,
    category    TEXT,
    when_text   TEXT,
    then_text   TEXT,
    severity    TEXT NOT NULL DEFAULT 'info'
                CHECK (severity IN ('block', 'review', 'info')),
    status      TEXT NOT NULL DEFAULT 'active',
    extra       JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (rulebook_id, rule_key)
);

-- --------------------------------------------------------- lookup tables
CREATE TABLE IF NOT EXISTS agents.lookup_table (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   TEXT NOT NULL,
    agent_id    UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    resource_id UUID REFERENCES agents.resource(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    key_columns JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_kind TEXT NOT NULL DEFAULT 'resource'
                CHECK (source_kind IN ('resource', 'form')),
    source_ref  TEXT,
    revision    INT  NOT NULL DEFAULT 1 CHECK (revision >= 1),
    status      TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'superseded')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agent_id, name, revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS lookup_table_one_active_idx
    ON agents.lookup_table (agent_id, name) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS agents.lookup_row (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lookup_table_id UUID NOT NULL REFERENCES agents.lookup_table(id) ON DELETE CASCADE,
    key_text        TEXT NOT NULL,   -- canonical key (key column values joined by U+001F, upper-cased)
    data            JSONB NOT NULL,
    seq             INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS lookup_row_key_idx
    ON agents.lookup_row (lookup_table_id, key_text);

-- ------------------------------------------------------------------ run
CREATE TABLE IF NOT EXISTS agents.run (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          TEXT NOT NULL,
    agent_version_id   UUID NOT NULL REFERENCES agents.agent_version(id),
    workflow_id        TEXT,
    instance_id        TEXT,
    activity_id        TEXT,
    attempt            INT NOT NULL DEFAULT 1,
    status             TEXT NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'running', 'succeeded', 'review', 'failed')),
    outcome            TEXT,
    started_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at        TIMESTAMPTZ,
    model_ref          TEXT,
    tokens_in          INT NOT NULL DEFAULT 0,
    tokens_out         INT NOT NULL DEFAULT 0,
    latency_ms         INT,
    correlation_id     TEXT,
    error              TEXT,
    input_refs         JSONB NOT NULL DEFAULT '{}'::jsonb,
    resource_revisions JSONB NOT NULL DEFAULT '{}'::jsonb,
    output             JSONB,
    idempotency_key    TEXT
);
-- (instance_id, activity_id, attempt) style key: a retry returns the stored run
CREATE UNIQUE INDEX IF NOT EXISTS run_idempotency_idx
    ON agents.run (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS run_version_idx ON agents.run (agent_version_id, started_at DESC);
CREATE INDEX IF NOT EXISTS run_instance_idx ON agents.run (tenant_id, instance_id);

CREATE TABLE IF NOT EXISTS agents.run_step (
    run_id     UUID NOT NULL REFERENCES agents.run(id) ON DELETE CASCADE,
    seq        INT  NOT NULL,
    kind       TEXT NOT NULL
               CHECK (kind IN ('model_call', 'tool_call', 'validator', 'repair')),
    request    JSONB,
    response   JSONB,
    tokens_in  INT NOT NULL DEFAULT 0,
    tokens_out INT NOT NULL DEFAULT 0,
    ms         INT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, seq)
);

-- ------------------------------------------------- test sets and evals
CREATE TABLE IF NOT EXISTS agents.test_set (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   TEXT NOT NULL,
    agent_id    UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agent_id, name)
);

CREATE TABLE IF NOT EXISTS agents.test_case (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    test_set_id       UUID NOT NULL REFERENCES agents.test_set(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    tags              TEXT[] NOT NULL DEFAULT '{}',
    inputs            JSONB NOT NULL DEFAULT '{}'::jsonb,
    expected_accepted JSONB,
    expected_raw      JSONB,
    split             TEXT NOT NULL DEFAULT 'dev' CHECK (split IN ('dev', 'holdout')),
    source            TEXT,
    notes             TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (test_set_id, name)
);

CREATE TABLE IF NOT EXISTS agents.eval_run (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        TEXT NOT NULL,
    agent_version_id UUID NOT NULL REFERENCES agents.agent_version(id),
    test_set_id      UUID NOT NULL REFERENCES agents.test_set(id),
    repeat_n         INT NOT NULL DEFAULT 1 CHECK (repeat_n >= 1),
    status           TEXT NOT NULL DEFAULT 'running'
                     CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
    started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at      TIMESTAMPTZ,
    summary          JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS agents.eval_result (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    eval_run_id  UUID NOT NULL REFERENCES agents.eval_run(id) ON DELETE CASCADE,
    run_id       UUID REFERENCES agents.run(id) ON DELETE SET NULL,
    case_id      UUID NOT NULL REFERENCES agents.test_case(id),
    repeat_index INT NOT NULL DEFAULT 0,
    scores       JSONB NOT NULL DEFAULT '{}'::jsonb,
    passed       BOOLEAN,
    diff         JSONB
);
CREATE INDEX IF NOT EXISTS eval_result_run_idx ON agents.eval_result (eval_run_id);

-- --------------------------------------------------- number_series (stub)
-- Interface only in Phase 1 (design 17.4); allocation logic comes later.
CREATE TABLE IF NOT EXISTS agents.number_series (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   TEXT NOT NULL,
    name        TEXT NOT NULL,
    format      TEXT NOT NULL DEFAULT '{seq}',
    start_value BIGINT NOT NULL DEFAULT 1,
    next_value  BIGINT NOT NULL DEFAULT 1,
    reset       TEXT NOT NULL DEFAULT 'never' CHECK (reset IN ('never', 'yearly')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
