-- Shared form links: a form's link settings and which entries came in through it.
-- Applied per tenant by FormSchemaEnsuringMiddleware (FormPublicLinkService.SchemaSql); safe to run again.
CREATE SCHEMA IF NOT EXISTS dbo;

CREATE TABLE IF NOT EXISTS dbo."formPublicLink" (
    "formId" text PRIMARY KEY,
    "enabled" boolean NOT NULL DEFAULT false,
    "linkKey" text NOT NULL,
    "closeOn" date NULL,
    "maxEntries" integer NULL,
    "thanksMessage" text NULL,
    "updatedBy" uuid NULL,
    "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dbo."formPublicEntry" (
    "entryId" uuid PRIMARY KEY,
    "formId" text NOT NULL,
    "via" text NOT NULL,
    "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "IX_formPublicEntry_formId" ON dbo."formPublicEntry" ("formId");
