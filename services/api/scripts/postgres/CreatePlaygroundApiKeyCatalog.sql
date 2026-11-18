-- Catalog DB: playground API key -> tenant routing table -- Postgres
-- Ported from scripts/CreatePlaygroundApiKeyCatalog.sql -- Phase 3.

CREATE SCHEMA IF NOT EXISTS catalog;

CREATE TABLE IF NOT EXISTS catalog."PlaygroundApiKeyRoutes" (
    "ApiKey" varchar(128) NOT NULL CONSTRAINT "PK_PlaygroundApiKeyRoutes" PRIMARY KEY,
    "TenantId" uuid NOT NULL,
    "KeyId" uuid NOT NULL,
    "Email" varchar(256) NOT NULL,
    "IsActive" boolean NOT NULL DEFAULT true,
    "CreatedAtUtc" timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS "IX_PlaygroundApiKeyRoutes_TenantId" ON catalog."PlaygroundApiKeyRoutes" ("TenantId");
CREATE INDEX IF NOT EXISTS "IX_PlaygroundApiKeyRoutes_Email" ON catalog."PlaygroundApiKeyRoutes" ("Email");

-- Keys are looked up by SHA-256 hash. New rows store the hash in "ApiKey" too (it is the primary key);
-- older rows keep the plain key there until a later release empties it.
ALTER TABLE catalog."PlaygroundApiKeyRoutes" ADD COLUMN IF NOT EXISTS "KeyHash" varchar(64) NULL;
UPDATE catalog."PlaygroundApiKeyRoutes"
   SET "KeyHash" = encode(sha256(convert_to(btrim("ApiKey"), 'UTF8')), 'hex')
 WHERE "KeyHash" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UX_PlaygroundApiKeyRoutes_KeyHash" ON catalog."PlaygroundApiKeyRoutes" ("KeyHash");
