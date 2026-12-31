-- System templates for the Workflows, Agents, Folders, Forms and Tables galleries.
-- Run once on the CATALOG database (shared by all tenants). Safe to re-run.
CREATE SCHEMA IF NOT EXISTS catalog;

CREATE TABLE IF NOT EXISTS catalog.system_templates (
    id           uuid         NOT NULL DEFAULT gen_random_uuid(),
    module       varchar(20)  NOT NULL,
    key          varchar(64)  NOT NULL,   -- readable slug, for example 'ap'; unique within a module
    title        varchar(200) NOT NULL,
    description  text         NOT NULL,
    json         jsonb        NOT NULL,   -- { "card": {category,icon,strip,tags,badge} }; a "definition" key is added once a design is saved
    sort_order   int          NOT NULL DEFAULT 0,
    is_active    boolean      NOT NULL DEFAULT true,
    created_by   uuid         NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    updated_by   uuid         NULL,
    updated_at   timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT pk_system_templates PRIMARY KEY (id),
    CONSTRAINT uq_system_templates_module_key UNIQUE (module, key),
    CONSTRAINT ck_system_templates_module CHECK (module IN ('workflows','agents','folders','forms','tables'))
);

-- The gallery query: active templates of one module in display order.
CREATE INDEX IF NOT EXISTS ix_system_templates_module_active_sort
    ON catalog.system_templates (module, is_active, sort_order);

-- Category filter.
CREATE INDEX IF NOT EXISTS ix_system_templates_category
    ON catalog.system_templates ((json->'card'->>'category'));
