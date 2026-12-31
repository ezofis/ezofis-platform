-- Our own models (Staff console, AI gateway, Our own models): staff changes on top of private_models.json.
-- A row for a model that is in the file switches it off or gives it a key (stored encrypted); a row with custom = true is a
-- model staff added. With no rows the gateway behaves exactly as before (the file and the key settings).

CREATE TABLE IF NOT EXISTS catalog_own_models (
    entry_key TEXT PRIMARY KEY,
    model TEXT,
    api_base TEXT,
    api_key TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    custom BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
