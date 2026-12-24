using System.Text.Json;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <inheritdoc cref="IWorkflowRequestRenumberService"/>
/// <remarks>
/// Both tables are created on first use, like <c>workflow.ticket_number_counters</c>. Only requests
/// with a row in <c>workflow.request_numbers</c> are ever renumbered, so requests started before this,
/// and numbers a caller supplied, stay as they are.
/// </remarks>
public sealed class WorkflowRequestRenumberService : IWorkflowRequestRenumberService
{
    /// <summary>Width of <c>reference_number</c> on the instance and mailbox tables.</summary>
    private const int MaxNumberLength = 128;

    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowJsonStorageService _workflowJsonStorage;
    private readonly IFormJsonStorageService? _formJsonStorage;
    private readonly ILogger<WorkflowRequestRenumberService> _logger;

    public WorkflowRequestRenumberService(
        ITenantContext tenantContext,
        IWorkflowJsonStorageService workflowJsonStorage,
        ILogger<WorkflowRequestRenumberService> logger,
        IFormJsonStorageService? formJsonStorage = null)
    {
        _tenantContext = tenantContext;
        _workflowJsonStorage = workflowJsonStorage;
        _logger = logger;
        _formJsonStorage = formJsonStorage;
    }

    public async Task TrackAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        RequestNumberAllocation allocation,
        CancellationToken cancellationToken = default)
    {
        if (!allocation.FollowsFormValue)
            return;

        try
        {
            await using var connection = await OpenAsync(cancellationToken);

            const string sql = """
                CREATE SCHEMA IF NOT EXISTS workflow;

                CREATE TABLE IF NOT EXISTS workflow.request_numbers (
                    workflow_instance_id uuid NOT NULL
                        CONSTRAINT pk_request_numbers PRIMARY KEY,
                    workflow_id uuid NOT NULL,
                    sequence_number integer NOT NULL,
                    allocated_at_utc timestamptz NOT NULL
                );

                CREATE INDEX IF NOT EXISTS ix_request_numbers_workflow
                    ON workflow.request_numbers (workflow_id);

                CREATE TABLE IF NOT EXISTS workflow.request_number_history (
                    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    workflow_instance_id uuid NOT NULL,
                    workflow_id uuid NOT NULL,
                    reference_number varchar(128) NOT NULL,
                    replaced_at_utc timestamptz NOT NULL DEFAULT now()
                );

                CREATE INDEX IF NOT EXISTS ix_request_number_history_instance
                    ON workflow.request_number_history (workflow_instance_id);
                """;
            await using (var ensure = new NpgsqlCommand(sql, connection) { CommandTimeout = 60 })
                await ensure.ExecuteNonQueryAsync(cancellationToken);

            const string insertSql = """
                INSERT INTO workflow.request_numbers
                    (workflow_instance_id, workflow_id, sequence_number, allocated_at_utc)
                VALUES (@InstanceId, @WorkflowId, @Sequence, @AllocatedAt)
                ON CONFLICT (workflow_instance_id) DO NOTHING;
                """;
            await using var insert = new NpgsqlCommand(insertSql, connection);
            insert.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            insert.Parameters.AddWithValue("@WorkflowId", workflowId);
            insert.Parameters.AddWithValue("@Sequence", allocation.Sequence);
            insert.Parameters.AddWithValue("@AllocatedAt", DateTime.SpecifyKind(allocation.AllocatedAtUtc, DateTimeKind.Utc));
            await insert.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Could not record the request number of instance {InstanceId}; it will not be renumbered.", workflowInstanceId);
        }
    }

    public async Task<string?> RenumberAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await using var connection = await OpenAsync(cancellationToken);
            if (!await TableExistsAsync(connection, "request_numbers", cancellationToken))
                return null;

            return await RenumberAsync(connection, workflowId, workflowInstanceId, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Could not renumber instance {InstanceId} of workflow {WorkflowId}.", workflowInstanceId, workflowId);
            return null;
        }
    }

    public async Task RenumberForEntryAsync(Guid formEntryId, CancellationToken cancellationToken = default)
    {
        if (formEntryId == Guid.Empty)
            return;

        try
        {
            await using var connection = await OpenAsync(cancellationToken);
            if (!await TableExistsAsync(connection, "request_numbers", cancellationToken))
                return;

            var workflowIds = new List<Guid>();
            // The counter table has one row per workflow, so this stays small however many requests there are.
            const string workflowsSql = """
                SELECT c.workflow_id
                FROM workflow.ticket_number_counters c
                WHERE EXISTS (SELECT 1 FROM workflow.request_numbers r WHERE r.workflow_id = c.workflow_id);
                """;
            await using (var cmd = new NpgsqlCommand(workflowsSql, connection))
            await using (var reader = await cmd.ExecuteReaderAsync(cancellationToken))
            {
                while (await reader.ReadAsync(cancellationToken))
                    workflowIds.Add(reader.GetGuid(0));
            }

            foreach (var workflowId in workflowIds)
            {
                var suffix = Suffix(workflowId);
                if (!await TableExistsAsync(connection, $"process_form_{suffix}", cancellationToken))
                    continue;

                var instanceIds = new List<Guid>();
                var sql = $"""
                    SELECT DISTINCT workflow_instance_id
                    FROM workflow.process_form_{suffix}
                    WHERE form_entry_id = @EntryId AND is_deleted = false;
                    """;
                await using (var cmd = new NpgsqlCommand(sql, connection))
                {
                    cmd.Parameters.AddWithValue("@EntryId", formEntryId);
                    await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
                    while (await reader.ReadAsync(cancellationToken))
                        instanceIds.Add(reader.GetGuid(0));
                }

                foreach (var instanceId in instanceIds)
                    await RenumberAsync(connection, workflowId, instanceId, cancellationToken);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Could not renumber the request of form entry {EntryId}.", formEntryId);
        }
    }

    /// <summary>
    /// The number a tracked request should now have, or null to leave it as it is: it is finished, no
    /// Form Column field has a value, the result is too long, or nothing changed.
    /// </summary>
    internal static string? DecideNewNumber(
        IReadOnlyList<RequestNumberToken> template,
        int sequence,
        DateTime allocatedAtUtc,
        IReadOnlyDictionary<string, string> formColumnValues,
        string? currentNumber,
        WorkflowInstanceStatus status)
    {
        if (status is WorkflowInstanceStatus.Completed or WorkflowInstanceStatus.Cancelled)
            return null;

        // The start archive names the file after the request number until the real value is read, so a
        // field holding the stand-in number has no value yet.
        var placeholder = WorkflowRequestNumberTemplate.Placeholder(template, sequence);
        var values = formColumnValues
            .Where(v => !v.Value.Trim().Equals(placeholder, StringComparison.OrdinalIgnoreCase))
            .ToDictionary(v => v.Key, v => v.Value, StringComparer.OrdinalIgnoreCase);
        if (values.Count == 0)
            return null;

        var number = WorkflowRequestNumberTemplate.Render(template, sequence, allocatedAtUtc, values);
        return number.Length > MaxNumberLength || number.Equals(currentNumber, StringComparison.Ordinal)
            ? null
            : number;
    }

    private async Task<string?> RenumberAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        var suffix = Suffix(workflowId);

        // Storage reads stay outside the transaction, which should be short.
        var template = await LoadTemplateAsync(workflowId, cancellationToken);
        if (template is null || WorkflowRequestNumberTemplate.FormColumnLabels(template).Count == 0)
            return null;

        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

        // The row lock makes two saves of the same request renumber one after the other.
        int sequence;
        DateTime allocatedAtUtc;
        const string trackedSql = """
            SELECT sequence_number, allocated_at_utc
            FROM workflow.request_numbers
            WHERE workflow_instance_id = @InstanceId AND workflow_id = @WorkflowId
            FOR UPDATE;
            """;
        await using (var cmd = new NpgsqlCommand(trackedSql, connection, transaction))
        {
            cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            sequence = reader.GetInt32(0);
            allocatedAtUtc = reader.GetDateTime(1);
        }

        string? current;
        WorkflowInstanceStatus status;
        await using (var cmd = new NpgsqlCommand(
            $"SELECT reference_number, status FROM workflow.workflow_instances_{suffix} WHERE id = @InstanceId FOR UPDATE;",
            connection,
            transaction))
        {
            cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            current = reader.IsDBNull(0) ? null : reader.GetString(0);
            status = (WorkflowInstanceStatus)reader.GetInt32(1);
        }

        var values = await LoadFormColumnValuesAsync(connection, template, suffix, workflowInstanceId, cancellationToken);
        var number = DecideNewNumber(template, sequence, allocatedAtUtc, values, current, status);
        if (number is null)
            return current;

        if (!string.IsNullOrWhiteSpace(current))
        {
            const string historySql = """
                INSERT INTO workflow.request_number_history (workflow_instance_id, workflow_id, reference_number)
                VALUES (@InstanceId, @WorkflowId, @Number);
                """;
            await using var history = new NpgsqlCommand(historySql, connection, transaction);
            history.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            history.Parameters.AddWithValue("@WorkflowId", workflowId);
            history.Parameters.AddWithValue("@Number", current);
            await history.ExecuteNonQueryAsync(cancellationToken);
        }

        await using (var update = new NpgsqlCommand(
            $"UPDATE workflow.workflow_instances_{suffix} SET reference_number = @Number WHERE id = @InstanceId;",
            connection,
            transaction))
        {
            update.Parameters.AddWithValue("@Number", number);
            update.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            await update.ExecuteNonQueryAsync(cancellationToken);
        }

        // The mailbox tables carry their own copy; ids there are text, in either case.
        foreach (var prefix in new[] { "inbox", "sent", "completed" })
        {
            if (!await TableExistsAsync(connection, $"{prefix}_{suffix}", cancellationToken, transaction))
                continue;

            await using var update = new NpgsqlCommand(
                $"UPDATE workflow.{prefix}_{suffix} SET reference_number = @Number WHERE workflow_instance_id IN (@InstanceId, upper(@InstanceId));",
                connection,
                transaction);
            update.Parameters.AddWithValue("@Number", number);
            update.Parameters.AddWithValue("@InstanceId", workflowInstanceId.ToString("D"));
            await update.ExecuteNonQueryAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        _logger.LogInformation(
            "Renumbered request {InstanceId} from {OldNumber} to {NewNumber}.",
            workflowInstanceId,
            current,
            number);
        return number;
    }

    private async Task<Dictionary<string, string>> LoadFormColumnValuesAsync(
        NpgsqlConnection connection,
        IReadOnlyList<RequestNumberToken> template,
        string suffix,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        var none = new Dictionary<string, string>();
        if (!await TableExistsAsync(connection, $"process_form_{suffix}", cancellationToken))
            return none;

        string formId;
        Guid entryId;
        var sql = $"""
            SELECT w_form_id, form_entry_id
            FROM workflow.process_form_{suffix}
            WHERE workflow_instance_id = @InstanceId AND is_deleted = false
            ORDER BY id DESC
            LIMIT 1;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken) || reader.IsDBNull(0) || reader.IsDBNull(1))
                return none;
            formId = reader.GetString(0);
            entryId = reader.GetGuid(1);
        }

        var json = await WorkflowEzfbFormDataLoader.LoadFormDataJsonAsync(connection, formId, entryId, cancellationToken);
        if (string.IsNullOrWhiteSpace(json))
            return none;

        using var doc = JsonDocument.Parse(json);
        var formValues = doc.RootElement.EnumerateObject()
            .Where(p => p.Value.ValueKind != JsonValueKind.Null)
            .ToDictionary(
                p => p.Name,
                p => p.Value.ValueKind == JsonValueKind.String ? p.Value.GetString()! : p.Value.GetRawText(),
                StringComparer.OrdinalIgnoreCase);

        return await WorkflowTicketNumberService.ResolveFormColumnValuesAsync(
            _formJsonStorage, template, formValues, formId, cancellationToken);
    }

    private async Task<IReadOnlyList<RequestNumberToken>?> LoadTemplateAsync(Guid workflowId, CancellationToken cancellationToken)
    {
        var rawJson = await _workflowJsonStorage.GetWorkflowJsonAsync(workflowId, cancellationToken);
        return WorkflowTicketNumberService.ReadTemplate(rawJson);
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    private static async Task<bool> TableExistsAsync(
        NpgsqlConnection connection,
        string table,
        CancellationToken cancellationToken,
        NpgsqlTransaction? transaction = null)
    {
        await using var cmd = new NpgsqlCommand("SELECT to_regclass(@Table) IS NOT NULL;", connection, transaction);
        cmd.Parameters.AddWithValue("@Table", $"workflow.{table}");
        return await cmd.ExecuteScalarAsync(cancellationToken) is true;
    }

    private static string Suffix(Guid workflowId) => workflowId.ToString("N")[..8];
}
