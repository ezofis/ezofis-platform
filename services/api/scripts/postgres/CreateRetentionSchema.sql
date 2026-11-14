-- Folder retention (policies, approvals, audit, daily runs) -- tenant database, schema "repository".
-- Applied lazily by RetentionSchema.EnsureTablesAsync, only from retention code paths (never from
-- ordinary /api/repositories traffic). Idempotent: safe to run any number of times.
-- Item lifecycle columns live on each per-folder items table and are added by
-- RetentionSchema.EnsureItemColumnsAsync (see also Alter-Repository-Items-Retention.sql).

CREATE TABLE IF NOT EXISTS repository."RetentionPolicies" (
    "Id" uuid NOT NULL CONSTRAINT "PK_RetentionPolicies" PRIMARY KEY,
    "TenantId" uuid NOT NULL,
    "RepositoryId" uuid NOT NULL,
    "FolderId" uuid NULL,
    "Name" varchar(200) NOT NULL,
    "Description" text NULL,
    "TriggerSource" varchar(80) NOT NULL,
    "DurationValue" integer NOT NULL CONSTRAINT "CK_RetentionPolicies_Duration" CHECK ("DurationValue" > 0),
    "DurationUnit" varchar(8) NOT NULL CONSTRAINT "CK_RetentionPolicies_Unit" CHECK ("DurationUnit" IN ('days', 'months', 'years')),
    "Action" varchar(24) NOT NULL CONSTRAINT "CK_RetentionPolicies_Action" CHECK ("Action" IN ('no_action', 'archive', 'soft_delete', 'permanent_delete')),
    "MatchType" varchar(4) NOT NULL DEFAULT 'all' CONSTRAINT "CK_RetentionPolicies_Match" CHECK ("MatchType" IN ('all', 'any')),
    "ConditionsJson" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "RequireApproval" boolean NOT NULL DEFAULT true,
    "NotifyOwner" boolean NOT NULL DEFAULT false,
    "IsEnabled" boolean NOT NULL DEFAULT true,
    "SortOrder" integer NOT NULL DEFAULT 0,
    "AiGenerated" boolean NOT NULL DEFAULT false,
    "CreatedBy" uuid NULL,
    "CreatedAtUtc" timestamptz NOT NULL DEFAULT now(),
    "ModifiedBy" uuid NULL,
    "ModifiedAtUtc" timestamptz NULL,
    "IsDeleted" boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS "IX_RetentionPolicies_Repo"
    ON repository."RetentionPolicies" ("TenantId", "RepositoryId", "IsDeleted", "SortOrder");

CREATE TABLE IF NOT EXISTS repository."RetentionApprovals" (
    "Id" uuid NOT NULL CONSTRAINT "PK_RetentionApprovals" PRIMARY KEY,
    "TenantId" uuid NOT NULL,
    "RepositoryId" uuid NOT NULL,
    "ItemId" uuid NOT NULL,
    "ItemName" varchar(512) NULL,
    "PolicyId" uuid NOT NULL,
    "PolicyName" varchar(200) NULL,
    "Action" varchar(24) NOT NULL,
    "Status" varchar(16) NOT NULL DEFAULT 'pending',
    "RunId" uuid NULL,
    "RequestedAtUtc" timestamptz NOT NULL DEFAULT now(),
    "DecidedBy" uuid NULL,
    "DecidedAtUtc" timestamptz NULL,
    "DecisionNote" text NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_RetentionApprovals_OpenPerItem"
    ON repository."RetentionApprovals" ("RepositoryId", "ItemId") WHERE "Status" = 'pending';
CREATE INDEX IF NOT EXISTS "IX_RetentionApprovals_Queue"
    ON repository."RetentionApprovals" ("TenantId", "Status", "RequestedAtUtc");

-- Append-only history. Never deleted with the item, so "who removed this, and why" stays answerable.
CREATE TABLE IF NOT EXISTS repository."RetentionAudit" (
    "Id" bigint GENERATED ALWAYS AS IDENTITY CONSTRAINT "PK_RetentionAudit" PRIMARY KEY,
    "TenantId" uuid NOT NULL,
    "RepositoryId" uuid NOT NULL,
    "ItemId" uuid NULL,
    "ItemName" varchar(512) NULL,
    "PolicyId" uuid NULL,
    "PolicyName" varchar(200) NULL,
    "RunId" uuid NULL,
    "Event" varchar(40) NOT NULL,
    "ActorUserId" uuid NULL,
    "ActorKind" varchar(16) NOT NULL DEFAULT 'system',
    "DryRun" boolean NOT NULL DEFAULT false,
    "DetailsJson" jsonb NULL,
    "CreatedAtUtc" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IX_RetentionAudit_Repo"
    ON repository."RetentionAudit" ("TenantId", "RepositoryId", "CreatedAtUtc" DESC);
CREATE INDEX IF NOT EXISTS "IX_RetentionAudit_Item"
    ON repository."RetentionAudit" ("TenantId", "ItemId", "PolicyId", "Event");

-- One row per tenant, day and kind: the claim that stops two API instances repeating a sweep.
CREATE TABLE IF NOT EXISTS repository."RetentionRuns" (
    "Id" uuid NOT NULL CONSTRAINT "PK_RetentionRuns" PRIMARY KEY,
    "TenantId" uuid NOT NULL,
    "RunDate" date NOT NULL,
    "Kind" varchar(8) NOT NULL,
    "DryRun" boolean NOT NULL,
    "Status" varchar(12) NOT NULL DEFAULT 'running',
    "ClaimedBy" varchar(200) NOT NULL,
    "StartedAtUtc" timestamptz NOT NULL DEFAULT now(),
    "FinishedAtUtc" timestamptz NULL,
    "CountsJson" jsonb NULL,
    "Error" text NULL,
    CONSTRAINT "UX_RetentionRuns_Day" UNIQUE ("TenantId", "RunDate", "Kind")
);
