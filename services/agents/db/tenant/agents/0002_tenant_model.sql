-- Agent Builder -- migration 0002: tenant BYO ("bring your own") models.
-- Target: TENANT database, schema "agents". Idempotent. NEVER EDIT once applied: add 0003_... instead.
--
-- One row = one model endpoint the tenant registered in Settings. The provider API key is stored ONLY as
-- AES-256-GCM ciphertext (api_key_enc = nonce || ciphertext || tag) with the id of the master key that sealed
-- it (api_key_kid, for rotation). The ciphertext is bound to (tenant_id, id) as associated data, so a row copied
-- to another tenant or another row does not decrypt. api_key_last4 is the only plaintext fragment kept (display hint).
-- No API ever returns api_key_enc. Application code selects explicit columns, never the key column, except in the
-- resolver (decrypts in memory for one run) and the re-encrypt (rotation) job.

CREATE SCHEMA IF NOT EXISTS agents;

CREATE TABLE IF NOT EXISTS agents.tenant_model (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        TEXT NOT NULL,
    label            TEXT NOT NULL,
    provider         TEXT NOT NULL CHECK (provider IN ('azure-openai', 'openai-compatible')),
    endpoint         TEXT NOT NULL,
    api_version      TEXT NOT NULL DEFAULT '',
    deployment       TEXT NOT NULL,                       -- Azure deployment name / provider model name
    api_style        TEXT NOT NULL DEFAULT 'chat' CHECK (api_style IN ('chat', 'responses')),
    reasoning_effort TEXT CHECK (reasoning_effort IS NULL OR reasoning_effort IN ('none', 'low', 'medium', 'high')),
    api_key_enc      BYTEA,                               -- NULL = no key stored
    api_key_kid      TEXT,                                -- master key id that sealed api_key_enc
    api_key_last4    TEXT,
    is_default       BOOLEAN NOT NULL DEFAULT FALSE,
    enabled          BOOLEAN NOT NULL DEFAULT TRUE,
    last_test_at     TIMESTAMPTZ,
    last_test_ok     BOOLEAN,
    created_by       TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by       TEXT,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, label),
    CHECK ((api_key_enc IS NULL) = (api_key_kid IS NULL)),
    CHECK (NOT is_default OR enabled)
);

-- at most one default per tenant
CREATE UNIQUE INDEX IF NOT EXISTS tenant_model_one_default_idx
    ON agents.tenant_model (tenant_id) WHERE is_default;
