-- Portals (MCP slice S12, design 9.3). Catalog database. Safe to re-run: only creates what is missing.
-- The old catalog."PortalJsonSnapshots" table is kept: the API writes published portals back to it so an older
-- API build keeps working after a rollback, and portal.legacy_backup holds each blob as it was before migration.

CREATE SCHEMA IF NOT EXISTS portal;
CREATE SCHEMA IF NOT EXISTS catalog;

CREATE TABLE IF NOT EXISTS catalog."PortalJsonSnapshots" (
    "Id"              uuid NOT NULL CONSTRAINT "PK_PortalJsonSnapshots" PRIMARY KEY,
    "Token"           varchar(64) NOT NULL,
    "TenantId"        uuid NOT NULL,
    "UserId"          uuid NOT NULL,
    "PortalJson"      text NOT NULL,
    "CreatedAtUtc"    timestamptz NOT NULL DEFAULT ((NOW() AT TIME ZONE 'utc')),
    "ModifiedAtUtc"   timestamptz NULL,
    "IsDeleted"       boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_PortalJsonSnapshots_Tenant_User_Active"
    ON catalog."PortalJsonSnapshots" ("TenantId", "UserId") WHERE "IsDeleted" = false;

CREATE TABLE IF NOT EXISTS portal.portals (
    portal_id      uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL,
    owner_user_id  uuid NOT NULL,
    number         bigint NOT NULL,             -- the id in the public link /portals/{number}?tenantId&userId
    slug           text NOT NULL,
    state          text NOT NULL CHECK (state IN ('draft', 'published')),
    record         text NOT NULL,               -- the settings record the web portal pages read (JSON)
    pages          text NOT NULL DEFAULT '[]',  -- page order, and the content and link pages (JSON)
    version        integer NOT NULL DEFAULT 1,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz NULL,
    -- Deleted rows keep their number, so an old link never opens a different portal.
    CONSTRAINT ux_portals_number UNIQUE (tenant_id, owner_user_id, number)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_portals_slug ON portal.portals (tenant_id, lower(slug)) WHERE deleted_at IS NULL;

-- One row per organization whose old portal JSON has been read into portal.portals.
CREATE TABLE IF NOT EXISTS portal.migrations (
    tenant_id    uuid PRIMARY KEY,
    migrated_at  timestamptz NOT NULL DEFAULT now(),
    portals      integer NOT NULL,
    skipped      integer NOT NULL
);

CREATE TABLE IF NOT EXISTS portal.legacy_backup (
    tenant_id    uuid NOT NULL,
    user_id      uuid NOT NULL,
    portal_json  text NOT NULL,
    taken_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id)
);
