using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Npgsql;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Users.Application.Users;

namespace SaaSApp.Api.Services;

public interface IBrandingService
{
    Task<BrandingDto> SaveAsync(SaveBrandingRequest request, CancellationToken cancellationToken = default);
    Task<BrandingDto?> GetByBrandingNameAsync(string brandingName, CancellationToken cancellationToken = default);

    /// <summary>
    /// Removes all of one tenant's branding. Its branded sign-in link then reports "Branding not found" and the app looks
    /// like standard EZOFIS again. Returns how many rows were removed (0 when there was none).
    /// </summary>
    Task<int> DeleteForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>Name and last-change time of one tenant's latest branding, without the images; null when it has none.</summary>
    Task<BrandingSummary?> GetSummaryForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default);
}

public sealed record SaveBrandingRequest(
    Guid TenantId,
    Guid UserId,
    string UserEmail,
    string BrandingName,
    string BrandingJson);

public sealed record BrandingDto(
    Guid Id,
    Guid TenantId,
    Guid UserId,
    string UserEmail,
    string BrandingName,
    string BrandingJson,
    DateTime CreatedAtUtc,
    DateTime? ModifiedAtUtc);

public sealed class BrandingService : IBrandingService
{
    private readonly IDbContextFactory<CatalogDbContext> _dbFactory;
    private readonly IConfiguration _configuration;
    private readonly IBrandingCryptoService _crypto;

    // The table is created once per process. The session endpoint reads branding on every call, so it must not run the
    // CREATE TABLE statements each time.
    private static volatile bool _schemaEnsured;

    public BrandingService(
        IDbContextFactory<CatalogDbContext> dbFactory,
        IConfiguration configuration,
        IBrandingCryptoService crypto)
    {
        _dbFactory = dbFactory;
        _configuration = configuration;
        _crypto = crypto;
    }

    public async Task<BrandingDto> SaveAsync(SaveBrandingRequest request, CancellationToken cancellationToken = default)
    {
        if (request.TenantId == Guid.Empty)
            throw new ArgumentException("TenantId is required.");
        if (request.UserId == Guid.Empty)
            throw new ArgumentException("UserId is required.");
        if (string.IsNullOrWhiteSpace(request.UserEmail))
            throw new ArgumentException("UserEmail is required.");
        if (string.IsNullOrWhiteSpace(request.BrandingName))
            throw new ArgumentException("BrandingName is required.");

        await EnsureSchemaAsync(cancellationToken);

        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken);
        var name = request.BrandingName.Trim();
        var existing = await db.Brandings
            .Where(b => !b.IsDeleted
                        && b.TenantId == request.TenantId
                        && b.BrandingName == name)
            .OrderByDescending(b => b.CreatedAtUtc)
            .FirstOrDefaultAsync(cancellationToken);

        if (existing != null)
        {
            existing.UserId = request.UserId;
            existing.UserEmail = request.UserEmail.Trim();
            existing.BrandingJson = string.IsNullOrWhiteSpace(request.BrandingJson) ? "{}" : request.BrandingJson;
            existing.ModifiedAtUtc = DateTime.UtcNow;
            await db.SaveChangesAsync(cancellationToken);
            return Map(existing);
        }

        var row = new Branding
        {
            Id = Guid.NewGuid(),
            TenantId = request.TenantId,
            UserId = request.UserId,
            UserEmail = request.UserEmail.Trim(),
            BrandingName = name,
            BrandingJson = string.IsNullOrWhiteSpace(request.BrandingJson) ? "{}" : request.BrandingJson,
            CreatedAtUtc = DateTime.UtcNow,
            IsDeleted = false
        };
        db.Brandings.Add(row);
        await db.SaveChangesAsync(cancellationToken);
        return Map(row);
    }

    public async Task<BrandingDto?> GetByBrandingNameAsync(string brandingName, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(brandingName))
            return null;

        await EnsureSchemaAsync(cancellationToken);

        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken);
        var name = brandingName.Trim();
        var row = await db.Brandings
            .AsNoTracking()
            .Where(b => !b.IsDeleted && b.BrandingName == name)
            .OrderByDescending(b => b.ModifiedAtUtc ?? b.CreatedAtUtc)
            .FirstOrDefaultAsync(cancellationToken);

        return row == null ? null : Map(row);
    }

    public async Task<int> DeleteForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty)
            throw new ArgumentException("TenantId is required.");

        await EnsureSchemaAsync(cancellationToken);

        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken);
        // Soft delete, like the rest of the catalog: every read already skips IsDeleted rows.
        var now = DateTime.UtcNow;
        return await db.Brandings
            .Where(b => !b.IsDeleted && b.TenantId == tenantId)
            .ExecuteUpdateAsync(
                s => s.SetProperty(b => b.IsDeleted, true).SetProperty(b => b.ModifiedAtUtc, now),
                cancellationToken);
    }

    public async Task<BrandingSummary?> GetSummaryForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty)
            return null;

        await EnsureSchemaAsync(cancellationToken);

        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken);
        // Only the name and the date: the branding JSON carries the logo and favicon images.
        var row = await db.Brandings
            .AsNoTracking()
            .Where(b => !b.IsDeleted && b.TenantId == tenantId)
            .OrderByDescending(b => b.ModifiedAtUtc ?? b.CreatedAtUtc)
            .Select(b => new { b.BrandingName, UpdatedAtUtc = b.ModifiedAtUtc ?? b.CreatedAtUtc })
            .FirstOrDefaultAsync(cancellationToken);

        return row == null
            ? null
            : new BrandingSummary(row.BrandingName, _crypto.Encrypt(row.BrandingName), row.UpdatedAtUtc);
    }

    private static BrandingDto Map(Branding row) =>
        new(row.Id, row.TenantId, row.UserId, row.UserEmail, row.BrandingName, row.BrandingJson, row.CreatedAtUtc, row.ModifiedAtUtc);

    private async Task EnsureSchemaAsync(CancellationToken cancellationToken)
    {
        if (_schemaEnsured)
            return;

        var cs = _configuration.GetConnectionString("DefaultConnection")
            ?? _configuration.GetConnectionString("CatalogConnection")
            ?? throw new InvalidOperationException("Catalog connection string not configured.");

        await using var connection = new NpgsqlConnection(cs);
        await connection.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(EnsureSchemaSql, connection) { CommandTimeout = 120 };
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        _schemaEnsured = true;
    }

    private const string EnsureSchemaSql = """
        CREATE SCHEMA IF NOT EXISTS catalog;

        CREATE TABLE IF NOT EXISTS catalog."Branding" (
            "Id"              uuid NOT NULL CONSTRAINT "PK_Branding" PRIMARY KEY,
            "TenantId"        uuid NOT NULL,
            "UserId"          uuid NOT NULL,
            "UserEmail"       varchar(256) NOT NULL,
            "BrandingName"    varchar(256) NOT NULL,
            "BrandingJson"    text NOT NULL,
            "CreatedAtUtc"    timestamptz NOT NULL DEFAULT ((NOW() AT TIME ZONE 'utc')),
            "ModifiedAtUtc"   timestamptz NULL,
            "IsDeleted"       boolean NOT NULL DEFAULT false
        );

        CREATE INDEX IF NOT EXISTS "IX_Branding_Name"
            ON catalog."Branding" ("BrandingName")
            WHERE "IsDeleted" = false;

        CREATE INDEX IF NOT EXISTS "IX_Branding_Tenant_Name"
            ON catalog."Branding" ("TenantId", "BrandingName")
            WHERE "IsDeleted" = false;
        """;
}
