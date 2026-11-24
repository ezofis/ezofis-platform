using System.Collections.Concurrent;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

public sealed record WorkflowRequestDraftSummary(
    Guid Id,
    Guid WorkflowId,
    string? PortalId,
    int Version,
    string Status,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

public sealed record WorkflowRequestDraft(
    Guid Id,
    Guid WorkflowId,
    string? PortalId,
    int Version,
    string Status,
    Guid? InstanceId,
    JsonElement FormValues,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

public enum DraftSaveStatus
{
    Saved,
    NotFound,
    VersionConflict,
    AlreadySubmitted,
}

public sealed record DraftSaveResult(DraftSaveStatus Status, int CurrentVersion);

public interface IWorkflowRequestDraftService
{
    Task<IReadOnlyList<WorkflowRequestDraftSummary>> ListAsync(
        Guid userId, Guid? workflowId, string? portalId, CancellationToken cancellationToken = default);

    Task<WorkflowRequestDraft?> GetAsync(Guid draftId, Guid userId, CancellationToken cancellationToken = default);

    /// <summary>Creates the draft (baseVersion 0) or updates it when baseVersion matches the stored version.</summary>
    Task<DraftSaveResult> SaveAsync(
        Guid draftId, Guid userId, Guid workflowId, string? portalId, int baseVersion, JsonElement formValues,
        CancellationToken cancellationToken = default);

    /// <summary>Marks the draft submitted. Calling it again is fine. False when the user has no such draft.</summary>
    Task<bool> MarkSubmittedAsync(Guid draftId, Guid userId, Guid? instanceId, CancellationToken cancellationToken = default);

    /// <summary>Deletes an unsubmitted draft. False when the user has no such draft.</summary>
    Task<bool> DeleteAsync(Guid draftId, Guid userId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Auto-saved drafts of new requests in workflow.request_drafts (tenant database). Every query is limited to the calling user,
/// so a draft id alone never reaches someone else's draft. The table is ensured in code; the same DDL is in
/// scripts/postgres/Create_WorkflowRequestDrafts.sql.
/// </summary>
public sealed class WorkflowRequestDraftService : IWorkflowRequestDraftService
{
    public const int MaxFormValuesBytes = 1_000_000;
    private const int ListLimit = 50;

    private static readonly ConcurrentDictionary<string, byte> TableEnsured = new(StringComparer.Ordinal);

    private readonly ITenantContext _tenantContext;

    public WorkflowRequestDraftService(ITenantContext tenantContext) => _tenantContext = tenantContext;

    public async Task<IReadOnlyList<WorkflowRequestDraftSummary>> ListAsync(
        Guid userId, Guid? workflowId, string? portalId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT id, workflow_id, portal_id, version, status, created_at, updated_at
            FROM workflow.request_drafts
            WHERE user_id = @user_id AND status = 'DRAFT'
              AND (@workflow_id::uuid IS NULL OR workflow_id = @workflow_id::uuid)
              AND (@portal_id::text IS NULL OR portal_id = @portal_id::text)
            ORDER BY updated_at DESC
            LIMIT @limit
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.Add(new NpgsqlParameter("@user_id", NpgsqlDbType.Uuid) { Value = userId });
        cmd.Parameters.Add(new NpgsqlParameter("@workflow_id", NpgsqlDbType.Uuid) { Value = (object?)workflowId ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@portal_id", NpgsqlDbType.Text) { Value = (object?)NullIfBlank(portalId) ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@limit", ListLimit);

        var rows = new List<WorkflowRequestDraftSummary>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            rows.Add(new WorkflowRequestDraftSummary(
                reader.GetGuid(0),
                reader.GetGuid(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.GetInt32(3),
                reader.GetString(4),
                reader.GetFieldValue<DateTimeOffset>(5),
                reader.GetFieldValue<DateTimeOffset>(6)));
        }
        return rows;
    }

    public async Task<WorkflowRequestDraft?> GetAsync(Guid draftId, Guid userId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT id, workflow_id, portal_id, version, status, instance_id, form_values::text, created_at, updated_at
            FROM workflow.request_drafts
            WHERE id = @id AND user_id = @user_id
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.Add(new NpgsqlParameter("@id", NpgsqlDbType.Uuid) { Value = draftId });
        cmd.Parameters.Add(new NpgsqlParameter("@user_id", NpgsqlDbType.Uuid) { Value = userId });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        using var values = JsonDocument.Parse(reader.GetString(6));
        return new WorkflowRequestDraft(
            reader.GetGuid(0),
            reader.GetGuid(1),
            reader.IsDBNull(2) ? null : reader.GetString(2),
            reader.GetInt32(3),
            reader.GetString(4),
            reader.IsDBNull(5) ? null : reader.GetGuid(5),
            values.RootElement.Clone(),
            reader.GetFieldValue<DateTimeOffset>(7),
            reader.GetFieldValue<DateTimeOffset>(8));
    }

    public async Task<DraftSaveResult> SaveAsync(
        Guid draftId, Guid userId, Guid workflowId, string? portalId, int baseVersion, JsonElement formValues,
        CancellationToken cancellationToken = default)
    {
        if (draftId == Guid.Empty)
            throw new ArgumentException("Draft id is required.");
        if (workflowId == Guid.Empty)
            throw new ArgumentException("Workflow id is required.");
        if (formValues.ValueKind != JsonValueKind.Object)
            throw new ArgumentException("Form values must be a JSON object.");
        var valuesJson = formValues.GetRawText();
        if (System.Text.Encoding.UTF8.GetByteCount(valuesJson) > MaxFormValuesBytes)
            throw new ArgumentException("The draft is too large to save.");

        await using var connection = await OpenAsync(cancellationToken);

        // Insert, or update only the user's own unsubmitted draft at the version the client last saw. The workflow of an
        // existing draft never changes.
        const string sql = """
            INSERT INTO workflow.request_drafts (id, user_id, workflow_id, portal_id, form_values, version)
            VALUES (@id, @user_id, @workflow_id, @portal_id, @form_values::jsonb, 1)
            ON CONFLICT (id) DO UPDATE SET
                form_values = EXCLUDED.form_values,
                version = workflow.request_drafts.version + 1,
                updated_at = now()
            WHERE workflow.request_drafts.user_id = @user_id
              AND workflow.request_drafts.workflow_id = @workflow_id
              AND workflow.request_drafts.status = 'DRAFT'
              AND workflow.request_drafts.version = @base_version
            RETURNING version
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.Add(new NpgsqlParameter("@id", NpgsqlDbType.Uuid) { Value = draftId });
            cmd.Parameters.Add(new NpgsqlParameter("@user_id", NpgsqlDbType.Uuid) { Value = userId });
            cmd.Parameters.Add(new NpgsqlParameter("@workflow_id", NpgsqlDbType.Uuid) { Value = workflowId });
            cmd.Parameters.Add(new NpgsqlParameter("@portal_id", NpgsqlDbType.Text) { Value = (object?)NullIfBlank(portalId) ?? DBNull.Value });
            cmd.Parameters.Add(new NpgsqlParameter("@form_values", NpgsqlDbType.Text) { Value = valuesJson });
            cmd.Parameters.AddWithValue("@base_version", baseVersion);
            var saved = await cmd.ExecuteScalarAsync(cancellationToken);
            if (saved is int version)
                return new DraftSaveResult(DraftSaveStatus.Saved, version);
        }

        // Nothing written: say why, without revealing other users' drafts.
        const string checkSql = """
            SELECT version, status FROM workflow.request_drafts
            WHERE id = @id AND user_id = @user_id AND workflow_id = @workflow_id
            """;
        await using var check = new NpgsqlCommand(checkSql, connection);
        check.Parameters.Add(new NpgsqlParameter("@id", NpgsqlDbType.Uuid) { Value = draftId });
        check.Parameters.Add(new NpgsqlParameter("@user_id", NpgsqlDbType.Uuid) { Value = userId });
        check.Parameters.Add(new NpgsqlParameter("@workflow_id", NpgsqlDbType.Uuid) { Value = workflowId });
        await using var reader = await check.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return new DraftSaveResult(DraftSaveStatus.NotFound, 0);
        var current = reader.GetInt32(0);
        return reader.GetString(1) == "DRAFT"
            ? new DraftSaveResult(DraftSaveStatus.VersionConflict, current)
            : new DraftSaveResult(DraftSaveStatus.AlreadySubmitted, current);
    }

    public async Task<bool> MarkSubmittedAsync(
        Guid draftId, Guid userId, Guid? instanceId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            UPDATE workflow.request_drafts SET
                status = 'SUBMITTED',
                instance_id = COALESCE(@instance_id, instance_id),
                submitted_at = COALESCE(submitted_at, now()),
                updated_at = now()
            WHERE id = @id AND user_id = @user_id
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.Add(new NpgsqlParameter("@id", NpgsqlDbType.Uuid) { Value = draftId });
        cmd.Parameters.Add(new NpgsqlParameter("@user_id", NpgsqlDbType.Uuid) { Value = userId });
        cmd.Parameters.Add(new NpgsqlParameter("@instance_id", NpgsqlDbType.Uuid) { Value = (object?)instanceId ?? DBNull.Value });
        return await cmd.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    public async Task<bool> DeleteAsync(Guid draftId, Guid userId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            DELETE FROM workflow.request_drafts
            WHERE id = @id AND user_id = @user_id AND status = 'DRAFT'
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.Add(new NpgsqlParameter("@id", NpgsqlDbType.Uuid) { Value = draftId });
        cmd.Parameters.Add(new NpgsqlParameter("@user_id", NpgsqlDbType.Uuid) { Value = userId });
        return await cmd.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    private static string? NullIfBlank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await EnsureTableAsync(connection, cancellationToken);
        return connection;
    }

    private static async Task EnsureTableAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var cacheKey = connection.ConnectionString;
        if (TableEnsured.ContainsKey(cacheKey))
            return;

        // Same DDL as scripts/postgres/Create_WorkflowRequestDrafts.sql. Idempotent.
        const string sql = """
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE IF NOT EXISTS workflow.request_drafts (
                id            uuid        PRIMARY KEY,
                user_id       uuid        NOT NULL,
                workflow_id   uuid        NOT NULL,
                portal_id     text        NULL,
                form_values   jsonb       NOT NULL DEFAULT '{}'::jsonb,
                version       integer     NOT NULL DEFAULT 1,
                status        text        NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED')),
                instance_id   uuid        NULL,
                created_at    timestamptz NOT NULL DEFAULT now(),
                updated_at    timestamptz NOT NULL DEFAULT now(),
                submitted_at  timestamptz NULL
            );
            CREATE INDEX IF NOT EXISTS ix_request_drafts_user_status_updated
                ON workflow.request_drafts (user_id, status, updated_at DESC);
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        TableEnsured.TryAdd(cacheKey, 0);
    }
}
