-- Refresh tokens for mobile sign-ins (EzofisAuth:RefreshTokens). Run per tenant database.
-- RefreshTokenStore also creates this table on first use; this script is for DBAs and fresh environments.
-- Only the SHA-256 hash of each token is stored, never the token itself.

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth."RefreshToken" (
    "Id"                 uuid NOT NULL CONSTRAINT "PK_RefreshToken" PRIMARY KEY,
    "TenantId"           uuid NOT NULL,
    "UserId"             uuid NOT NULL,
    "TokenHash"          varchar(64) NOT NULL,
    "FamilyId"           uuid NOT NULL,        -- same for every token in one rotation chain (one sign-in)
    "FamilyCreatedAtUtc" timestamptz NOT NULL, -- when that sign-in happened (absolute limit)
    "CreatedAtUtc"       timestamptz NOT NULL,
    "ExpiresAtUtc"       timestamptz NOT NULL,
    "LastUsedAtUtc"      timestamptz NULL,
    "RevokedAtUtc"       timestamptz NULL,     -- set on rotation, sign-out or reuse
    "ReplacedById"       uuid NULL,
    "LoggedFrom"         varchar(32) NULL,
    "UserAgent"          varchar(512) NULL,
    "IpAddress"          varchar(64) NULL,
    "Amr"                varchar(64) NULL      -- how the sign-in was done (pwd / pwd,otp,mfa); a refresh keeps it, never upgrades it
);

ALTER TABLE auth."RefreshToken" ADD COLUMN IF NOT EXISTS "Amr" varchar(64) NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "UX_RefreshToken_TokenHash" ON auth."RefreshToken" ("TokenHash");
CREATE INDEX IF NOT EXISTS "IX_RefreshToken_Family" ON auth."RefreshToken" ("TenantId", "FamilyId");
CREATE INDEX IF NOT EXISTS "IX_RefreshToken_User" ON auth."RefreshToken" ("TenantId", "UserId");
