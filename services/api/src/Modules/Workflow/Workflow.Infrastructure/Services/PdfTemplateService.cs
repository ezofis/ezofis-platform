using System.Collections.Concurrent;
using System.Text.Json;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Tenant PDF template library (workflow.pdf_templates). The table is created on first use per
/// tenant database, like workflow.delegations; the same DDL is kept in
/// scripts/postgres/Create_PdfTemplates.sql. Deletes are soft.
/// </summary>
public sealed class PdfTemplateService : IPdfTemplateService
{
    private const int MaxNameLength = 150;
    private const int MaxDescriptionLength = 1000;
    private static readonly ConcurrentDictionary<string, byte> EnsuredDatabases = new();

    private readonly ITenantContext _tenantContext;

    public PdfTemplateService(ITenantContext tenantContext)
    {
        _tenantContext = tenantContext;
    }

    public async Task<IReadOnlyList<PdfTemplateSummaryDto>> ListAsync(Guid tenantId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT id, name, description, page_count, element_count,
                   created_at_utc, created_by, modified_at_utc, modified_by
            FROM workflow.pdf_templates
            WHERE tenant_id = @TenantId AND is_deleted = false
            ORDER BY modified_at_utc DESC;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        var list = new List<PdfTemplateSummaryDto>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            list.Add(new PdfTemplateSummaryDto(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.GetInt32(3),
                reader.GetInt32(4),
                reader.GetDateTime(5),
                reader.IsDBNull(6) ? null : reader.GetString(6),
                reader.GetDateTime(7),
                reader.IsDBNull(8) ? null : reader.GetString(8)));
        }
        return list;
    }

    public async Task<PdfTemplateDto?> GetAsync(Guid tenantId, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        return await ReadOneAsync(connection, tenantId, id, cancellationToken);
    }

    public async Task<PdfTemplateDto> CreateAsync(
        Guid tenantId, string? userName, PdfTemplateUpsertDto request, CancellationToken cancellationToken = default)
    {
        var (name, description, pages, elements) = Validate(request);
        await using var connection = await OpenAsync(cancellationToken);
        await EnsureNameFreeAsync(connection, tenantId, name, null, cancellationToken);

        var id = Guid.NewGuid();
        const string sql = """
            INSERT INTO workflow.pdf_templates
                (id, tenant_id, name, description, template_json, page_count, element_count,
                 created_at_utc, created_by, modified_at_utc, modified_by)
            VALUES (@Id, @TenantId, @Name, @Description, @TemplateJson, @PageCount, @ElementCount,
                    now(), @User, now(), @User);
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Name", name);
            cmd.Parameters.AddWithValue("@Description", (object?)description ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@TemplateJson", request.TemplateJson);
            cmd.Parameters.AddWithValue("@PageCount", pages);
            cmd.Parameters.AddWithValue("@ElementCount", elements);
            cmd.Parameters.AddWithValue("@User", (object?)userName ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        return (await ReadOneAsync(connection, tenantId, id, cancellationToken))!;
    }

    public async Task<PdfTemplateDto?> UpdateAsync(
        Guid tenantId, Guid id, string? userName, PdfTemplateUpsertDto request, CancellationToken cancellationToken = default)
    {
        var (name, description, pages, elements) = Validate(request);
        await using var connection = await OpenAsync(cancellationToken);
        await EnsureNameFreeAsync(connection, tenantId, name, id, cancellationToken);

        const string sql = """
            UPDATE workflow.pdf_templates
            SET name = @Name, description = @Description, template_json = @TemplateJson,
                page_count = @PageCount, element_count = @ElementCount,
                modified_at_utc = now(), modified_by = @User
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Name", name);
            cmd.Parameters.AddWithValue("@Description", (object?)description ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@TemplateJson", request.TemplateJson);
            cmd.Parameters.AddWithValue("@PageCount", pages);
            cmd.Parameters.AddWithValue("@ElementCount", elements);
            cmd.Parameters.AddWithValue("@User", (object?)userName ?? DBNull.Value);
            if (await cmd.ExecuteNonQueryAsync(cancellationToken) == 0)
                return null;
        }
        return await ReadOneAsync(connection, tenantId, id, cancellationToken);
    }

    public async Task<bool> DeleteAsync(Guid tenantId, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            UPDATE workflow.pdf_templates
            SET is_deleted = true, modified_at_utc = now()
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await cmd.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>Name, description and the page / element counts read from the template JSON.</summary>
    internal static (string Name, string? Description, int Pages, int Elements) Validate(PdfTemplateUpsertDto request)
    {
        var name = (request.Name ?? "").Trim();
        if (name.Length == 0)
            throw new ArgumentException("Template name is required.");
        if (name.Length > MaxNameLength)
            throw new ArgumentException($"Template name must be {MaxNameLength} characters or fewer.");
        var description = string.IsNullOrWhiteSpace(request.Description) ? null : request.Description.Trim();
        if (description is { Length: > MaxDescriptionLength })
            throw new ArgumentException($"Description must be {MaxDescriptionLength} characters or fewer.");
        if (string.IsNullOrWhiteSpace(request.TemplateJson))
            throw new ArgumentException("Template JSON is required.");

        try
        {
            using var doc = JsonDocument.Parse(request.TemplateJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !doc.RootElement.TryGetProperty("schemas", out var schemas)
                || schemas.ValueKind != JsonValueKind.Array)
                throw new ArgumentException("Template JSON must have a \"schemas\" list.");
            var pages = 0;
            var elements = 0;
            foreach (var page in schemas.EnumerateArray())
            {
                pages++;
                if (page.ValueKind == JsonValueKind.Array)
                    elements += page.GetArrayLength();
            }
            return (name, description, pages, elements);
        }
        catch (JsonException)
        {
            throw new ArgumentException("Template JSON is not valid JSON.");
        }
    }

    private static async Task EnsureNameFreeAsync(
        NpgsqlConnection connection, Guid tenantId, string name, Guid? exceptId, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT 1 FROM workflow.pdf_templates
            WHERE tenant_id = @TenantId AND is_deleted = false AND lower(name) = lower(@Name)
              AND (@ExceptId::uuid IS NULL OR id <> @ExceptId::uuid)
            LIMIT 1;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Name", name);
        cmd.Parameters.Add(new NpgsqlParameter("@ExceptId", NpgsqlTypes.NpgsqlDbType.Uuid)
        {
            Value = (object?)exceptId ?? DBNull.Value,
        });
        if (await cmd.ExecuteScalarAsync(cancellationToken) is not null)
            throw new ArgumentException("A template with this name already exists.");
    }

    private static async Task<PdfTemplateDto?> ReadOneAsync(
        NpgsqlConnection connection, Guid tenantId, Guid id, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT id, name, description, template_json, page_count, element_count,
                   created_at_utc, created_by, modified_at_utc, modified_by
            FROM workflow.pdf_templates
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return new PdfTemplateDto(
            reader.GetGuid(0),
            reader.GetString(1),
            reader.IsDBNull(2) ? null : reader.GetString(2),
            reader.GetString(3),
            reader.GetInt32(4),
            reader.GetInt32(5),
            reader.GetDateTime(6),
            reader.IsDBNull(7) ? null : reader.GetString(7),
            reader.GetDateTime(8),
            reader.IsDBNull(9) ? null : reader.GetString(9));
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        if (!EnsuredDatabases.ContainsKey(connectionString))
        {
            await using var cmd = new NpgsqlCommand(SchemaSql, connection) { CommandTimeout = 60 };
            await cmd.ExecuteNonQueryAsync(cancellationToken);
            EnsuredDatabases.TryAdd(connectionString, 0);
        }
        return connection;
    }

    // Keep in step with scripts/postgres/Create_PdfTemplates.sql.
    private const string SchemaSql = """
        CREATE SCHEMA IF NOT EXISTS workflow;

        CREATE TABLE IF NOT EXISTS workflow.pdf_templates (
            id uuid NOT NULL CONSTRAINT pk_pdf_templates PRIMARY KEY,
            tenant_id uuid NOT NULL,
            name varchar(150) NOT NULL,
            description text NULL,
            template_json text NOT NULL,
            page_count integer NOT NULL DEFAULT 1,
            element_count integer NOT NULL DEFAULT 0,
            created_at_utc timestamptz NOT NULL DEFAULT now(),
            created_by varchar(256) NULL,
            modified_at_utc timestamptz NOT NULL DEFAULT now(),
            modified_by varchar(256) NULL,
            is_deleted boolean NOT NULL DEFAULT false
        );
        CREATE INDEX IF NOT EXISTS ix_pdf_templates_tenant
            ON workflow.pdf_templates (tenant_id, is_deleted, modified_at_utc DESC);
        """;
}
