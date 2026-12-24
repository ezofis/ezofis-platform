-- System defaults: the model and two fallbacks an inference point uses when neither the customer nor its own policy sets one
-- (Staff console, AI gateway, System defaults). One row per inference point. A row is only read when a customer has nothing
-- of its own, so with no rows the gateway behaves exactly as before (the settings defaults).

CREATE TABLE IF NOT EXISTS catalog_system_agent_models (
    agent_slug TEXT PRIMARY KEY,
    model_id UUID REFERENCES catalog_models(id) ON DELETE SET NULL,
    fallback_model_id UUID REFERENCES catalog_models(id) ON DELETE SET NULL,
    fallback2_model_id UUID REFERENCES catalog_models(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
