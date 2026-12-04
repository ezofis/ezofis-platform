-- Catalog DB: OAuth browser sign-in for MCP (design docs/architecture/mcp-server-design.md 4.6) -- Postgres.
-- The API applies this by itself on first use, and only while Mcp:OAuth:Enabled is true. Safe to re-run.
-- Codes and tokens are stored as SHA-256 hashes only. They live in the catalog because the token endpoint is called
-- with nothing but a code or a token, before any organization is known.

CREATE SCHEMA IF NOT EXISTS catalog;

-- Clients that registered themselves (RFC 7591). Public clients: no secret.
CREATE TABLE IF NOT EXISTS catalog."OAuthClients" (
    "ClientId"      varchar(64)  NOT NULL CONSTRAINT "PK_OAuthClients" PRIMARY KEY,
    "Name"          varchar(100) NOT NULL,
    "RedirectUris"  text[]       NOT NULL,
    "CreatedAtUtc"  timestamptz  NOT NULL
);

-- Authorization codes: single use, short lived.
CREATE TABLE IF NOT EXISTS catalog."OAuthCodes" (
    "CodeHash"      varchar(64)  NOT NULL CONSTRAINT "PK_OAuthCodes" PRIMARY KEY,
    "ClientId"      varchar(64)  NOT NULL,
    "TenantId"      uuid         NOT NULL,
    "Email"         varchar(256) NOT NULL,
    "Scope"         varchar(16)  NOT NULL,
    "RedirectUri"   varchar(512) NOT NULL,
    "CodeChallenge" varchar(64)  NOT NULL,
    "Resource"      varchar(512) NOT NULL,
    "ExpiresAtUtc"  timestamptz  NOT NULL,
    "UsedAtUtc"     timestamptz  NULL,
    "GrantId"       uuid         NULL
);

-- One connected app of one person in one organization. Holds the current access and refresh token hashes.
CREATE TABLE IF NOT EXISTS catalog."OAuthGrants" (
    "Id"                 uuid         NOT NULL CONSTRAINT "PK_OAuthGrants" PRIMARY KEY,
    "ClientId"           varchar(64)  NOT NULL,
    "ClientName"         varchar(100) NOT NULL,
    "TenantId"           uuid         NOT NULL,
    "Email"              varchar(256) NOT NULL,
    "Scope"              varchar(16)  NOT NULL,
    "Resource"           varchar(512) NOT NULL,
    "CreatedAtUtc"       timestamptz  NOT NULL,
    "ExpiresAtUtc"       timestamptz  NOT NULL,
    "LastUsedAtUtc"      timestamptz  NULL,
    "RevokedAtUtc"       timestamptz  NULL,
    "RevokedReason"      varchar(32)  NULL,
    "AccessHash"         varchar(64)  NOT NULL,
    "AccessExpiresAtUtc" timestamptz  NOT NULL,
    "RefreshHash"        varchar(64)  NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_OAuthGrants_AccessHash" ON catalog."OAuthGrants" ("AccessHash");
CREATE UNIQUE INDEX IF NOT EXISTS "UX_OAuthGrants_RefreshHash" ON catalog."OAuthGrants" ("RefreshHash");
CREATE INDEX IF NOT EXISTS "IX_OAuthGrants_Tenant_Email" ON catalog."OAuthGrants" ("TenantId", lower("Email"));

-- Refresh tokens already exchanged. Seeing one again means it was copied: the grant is revoked.
CREATE TABLE IF NOT EXISTS catalog."OAuthUsedRefreshTokens" (
    "TokenHash" varchar(64) NOT NULL CONSTRAINT "PK_OAuthUsedRefreshTokens" PRIMARY KEY,
    "GrantId"   uuid        NOT NULL
);
