-- Folder storage switch (move a folder's files to another storage, or switch and delete the old files)
-- Postgres, TENANT database (run on each ezofis_Tenant_<id>). Idempotent: safe to run more than once.
--
-- What it does
--   Creates repository."StorageSwitches": one row per storage switch of a folder. The API writes it when someone
--   changes a folder's storage while the folder has files, and the background job (Hangfire) updates the progress
--   (files done / failed, bytes) so folder settings can show "Moving 120 of 450 files...".
--
-- Nothing else changes: folders and files keep their storage until someone starts a switch.

BEGIN;

CREATE TABLE IF NOT EXISTS repository."StorageSwitches" (
    "Id"                    uuid         NOT NULL PRIMARY KEY,
    "TenantId"              uuid         NOT NULL,
    "RepositoryId"          uuid         NOT NULL,
    -- 'move'    : copy every file to the new storage, then switch the folder (old copies are kept)
    -- 'replace' : switch the folder now, then delete the old files and remove them from the folder
    "Mode"                  varchar(16)  NOT NULL,
    -- Queued | Running | Completed | CompletedWithErrors | Failed
    "Status"                varchar(32)  NOT NULL,
    "FromStorageProviderId" uuid         NULL,
    "ToStorageProviderId"   uuid         NOT NULL,
    "TotalFiles"            integer      NOT NULL DEFAULT 0,
    "DoneFiles"             integer      NOT NULL DEFAULT 0,
    "FailedFiles"           integer      NOT NULL DEFAULT 0,
    "TotalBytes"            bigint       NOT NULL DEFAULT 0,
    "DoneBytes"             bigint       NOT NULL DEFAULT 0,
    "LastError"             text         NULL,
    -- [{ "itemId": "...", "fileName": "...", "error": "..." }], at most 200 entries
    "Failures"              jsonb        NOT NULL DEFAULT '[]'::jsonb,
    "JobId"                 varchar(64)  NULL,
    "CreatedBy"             uuid         NULL,
    "CreatedAtUtc"          timestamptz  NOT NULL DEFAULT now(),
    "StartedAtUtc"          timestamptz  NULL,
    "CompletedAtUtc"        timestamptz  NULL
);

CREATE INDEX IF NOT EXISTS "IX_StorageSwitches_Repository"
    ON repository."StorageSwitches" ("TenantId", "RepositoryId", "CreatedAtUtc" DESC);

COMMIT;

-- Check
SELECT COUNT(*) AS storage_switches FROM repository."StorageSwitches";
