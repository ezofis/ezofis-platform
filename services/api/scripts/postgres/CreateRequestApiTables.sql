-- Tenant DB: tables for calls made with a key (MCP server or the public API) -- Postgres.
-- The API applies this by itself on first use (TenantScript.EnsureAsync, once per tenant per API process), so running it
-- by hand is optional. Safe to re-run. Design: docs/architecture/mcp-server-design.md 9.6 (N-04, N-06) and 10.3.

CREATE SCHEMA IF NOT EXISTS mcp;

-- N-04: the first answer to a write sent with an Idempotency-Key, so a retry of the same call (for example after a client
-- timeout) gets that answer instead of starting a second request or posting a second comment. Rows older than 24 hours are
-- ignored and removed. "Status" is NULL while the first call is still running.
CREATE TABLE IF NOT EXISTS mcp.idempotency (
    "Key"            varchar(128) NOT NULL,
    "UserId"         uuid         NOT NULL,
    "Method"         varchar(10)  NOT NULL,
    "Path"           varchar(512) NOT NULL,
    "RequestHash"    char(64)     NOT NULL,
    "Status"         integer      NULL,
    "ContentType"    varchar(200) NULL,
    "Body"           bytea        NULL,
    "CreatedAtUtc"   timestamptz  NOT NULL DEFAULT now(),
    "CompletedAtUtc" timestamptz  NULL,
    CONSTRAINT "PK_mcp_idempotency" PRIMARY KEY ("Key", "UserId", "Method", "Path")
);
CREATE INDEX IF NOT EXISTS "IX_mcp_idempotency_CreatedAtUtc" ON mcp.idempotency ("CreatedAtUtc");

-- N-06: request history rows written by a call made with a key: "via MCP (client, key …a1b2)" or "via the API (key …)".
-- One row per transaction row of workflow.transaction_{suffix} the call created or acted on; the history read joins it.
CREATE TABLE IF NOT EXISTS mcp.request_via (
    "WorkflowId"       uuid         NOT NULL,
    "TransactionRowId" integer      NOT NULL,
    "InstanceId"       uuid         NOT NULL,
    "UserId"           uuid         NOT NULL,
    "Via"              varchar(16)  NOT NULL,
    "Client"           varchar(64)  NULL,
    "KeyHint"          varchar(32)  NULL,
    "Tool"             varchar(64)  NULL,
    "RecordedAtUtc"    timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT "PK_mcp_request_via" PRIMARY KEY ("WorkflowId", "TransactionRowId")
);
CREATE INDEX IF NOT EXISTS "IX_mcp_request_via_InstanceId" ON mcp.request_via ("InstanceId");
