-- Catalog models: what a model can do (text, vision, tools, json), shown as chips in the staff console (Master models).
-- Idempotent and backwards compatible: existing rows become text-only, which is what the gateway assumed before.

ALTER TABLE catalog_models
    ADD COLUMN IF NOT EXISTS capabilities TEXT[] NOT NULL DEFAULT ARRAY['text']::TEXT[];
