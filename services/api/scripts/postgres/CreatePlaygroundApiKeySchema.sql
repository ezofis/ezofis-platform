-- Tenant DB: playground API keys + usage log -- Postgres
-- Ported from scripts/CreatePlaygroundApiKeySchema.sql -- Phase 3.

CREATE SCHEMA IF NOT EXISTS dbo;

CREATE TABLE IF NOT EXISTS dbo."playgroundApiKeys" (
    "Id" uuid NOT NULL CONSTRAINT "PK_playgroundApiKeys" PRIMARY KEY,
    "Email" varchar(256) NOT NULL,
    "ApiKey" varchar(128) NOT NULL,
    "KeyLabel" varchar(100) NULL,
    "ProtectedPassword" varchar(512) NULL,
    "CreatedAtUtc" timestamptz NOT NULL,
    "ExpiresAtUtc" timestamptz NULL,
    "IsActive" boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_playgroundApiKeys_ApiKey" ON dbo."playgroundApiKeys" ("ApiKey");
CREATE INDEX IF NOT EXISTS "IX_playgroundApiKeys_Email_CreatedAtUtc" ON dbo."playgroundApiKeys" ("Email", "CreatedAtUtc" DESC);

CREATE TABLE IF NOT EXISTS dbo."playgroundApiUsageLog" (
    "Id" uuid NOT NULL CONSTRAINT "PK_playgroundApiUsageLog" PRIMARY KEY,
    "ApiKeyId" uuid NOT NULL,
    "ApiKey" varchar(128) NOT NULL,
    "Email" varchar(256) NOT NULL,
    "Endpoint" varchar(512) NOT NULL,
    "HttpMethod" varchar(16) NOT NULL,
    "StatusCode" integer NOT NULL,
    "DurationMs" bigint NOT NULL,
    "RequestedAtUtc" timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS "IX_playgroundApiUsageLog_ApiKeyId" ON dbo."playgroundApiUsageLog" ("ApiKeyId");
CREATE INDEX IF NOT EXISTS "IX_playgroundApiUsageLog_Email_RequestedAtUtc" ON dbo."playgroundApiUsageLog" ("Email", "RequestedAtUtc" DESC);

-- Passwords are no longer stored (they were kept base64-encoded and returned by /api/playground).
-- Clear any left from before. Safe to run again; does nothing once the column is empty.
UPDATE dbo."playgroundApiKeys" SET "ProtectedPassword" = NULL WHERE "ProtectedPassword" IS NOT NULL;

-- Keys are stored as a SHA-256 hash only (the full key is shown once, when it is created).
-- "ApiKey" stays for keys made before this change and is emptied in a later release.
-- "Scope": 'read' (GET/HEAD/OPTIONS only) or 'read-write'. Older keys become read-only.
ALTER TABLE dbo."playgroundApiKeys" ADD COLUMN IF NOT EXISTS "KeyHash" varchar(64) NULL;
ALTER TABLE dbo."playgroundApiKeys" ADD COLUMN IF NOT EXISTS "KeyHint" varchar(32) NULL;
ALTER TABLE dbo."playgroundApiKeys" ADD COLUMN IF NOT EXISTS "Scope" varchar(16) NOT NULL DEFAULT 'read';
ALTER TABLE dbo."playgroundApiKeys" ALTER COLUMN "ApiKey" DROP NOT NULL;
UPDATE dbo."playgroundApiKeys"
   SET "KeyHash" = encode(sha256(convert_to(btrim("ApiKey"), 'UTF8')), 'hex'),
       "KeyHint" = left(btrim("ApiKey"), 6) || '…' || right(btrim("ApiKey"), 4)
 WHERE "KeyHash" IS NULL AND "ApiKey" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UX_playgroundApiKeys_KeyHash" ON dbo."playgroundApiKeys" ("KeyHash");

-- The usage log keeps only the hint, never the key.
UPDATE dbo."playgroundApiUsageLog"
   SET "ApiKey" = left("ApiKey", 6) || '…' || right("ApiKey", 4)
 WHERE length("ApiKey") > 16;

-- MCP keys (scopes 'mcp' / 'mcp-read', prefix ezm_) share these tables. "Scope" is wide enough for 'mcp-read'.
-- The usage log says which MCP tool made a call and from which coding assistant (attested client name).
-- Both are NULL for playground (pg_) keys.
ALTER TABLE dbo."playgroundApiUsageLog" ADD COLUMN IF NOT EXISTS "Tool" varchar(64) NULL;
ALTER TABLE dbo."playgroundApiUsageLog" ADD COLUMN IF NOT EXISTS "Client" varchar(64) NULL;
CREATE INDEX IF NOT EXISTS "IX_playgroundApiUsageLog_RequestedAtUtc" ON dbo."playgroundApiUsageLog" ("RequestedAtUtc" DESC);
