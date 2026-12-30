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

-- Sign-in on the link, the folder for uploaded files, who sent an entry, and files sent through the link.
ALTER TABLE dbo."formPublicLink" ADD COLUMN IF NOT EXISTS "requireSignIn" boolean NOT NULL DEFAULT false;
ALTER TABLE dbo."formPublicLink" ADD COLUMN IF NOT EXISTS "uploadFolderId" uuid NULL;
ALTER TABLE dbo."formPublicEntry" ADD COLUMN IF NOT EXISTS "senderEmail" text NULL;
ALTER TABLE dbo."formPublicEntry" ADD COLUMN IF NOT EXISTS "signedInWith" text NULL;
CREATE TABLE IF NOT EXISTS dbo."formPublicFile" (
    "itemId" uuid PRIMARY KEY,
    "formId" text NOT NULL,
    "fieldId" text NOT NULL,
    "repositoryId" uuid NOT NULL,
    "fileName" text NOT NULL,
    "fileSize" bigint NOT NULL,
    "visitor" text NOT NULL,
    "entryId" uuid NULL,
    "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IX_formPublicFile_formId" ON dbo."formPublicFile" ("formId");
