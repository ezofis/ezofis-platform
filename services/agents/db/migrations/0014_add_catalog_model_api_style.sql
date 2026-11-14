-- Catalog models: API style (chat completions vs. Responses API) and default reasoning effort.
-- Idempotent and backwards compatible: existing rows become api_style 'chat' / no effort, which is what they did before.

ALTER TABLE catalog_models
    ADD COLUMN IF NOT EXISTS api_style TEXT NOT NULL DEFAULT 'chat';

ALTER TABLE catalog_models
    ADD COLUMN IF NOT EXISTS reasoning_effort TEXT;

-- One statement per constraint (the migration splitter in app/catalog/store.py cuts at line-ending semicolons, so no DO blocks).
ALTER TABLE catalog_models DROP CONSTRAINT IF EXISTS catalog_models_api_style_chk;

ALTER TABLE catalog_models
    ADD CONSTRAINT catalog_models_api_style_chk CHECK (api_style IN ('chat', 'responses'));

ALTER TABLE catalog_models DROP CONSTRAINT IF EXISTS catalog_models_reasoning_effort_chk;

ALTER TABLE catalog_models
    ADD CONSTRAINT catalog_models_reasoning_effort_chk
    CHECK (reasoning_effort IS NULL OR reasoning_effort IN ('none', 'low', 'medium', 'high'));
