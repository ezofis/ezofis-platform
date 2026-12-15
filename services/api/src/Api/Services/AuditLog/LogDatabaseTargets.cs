using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>One customer's log database, as a job that works on all of them sees it.</summary>
/// <param name="OwnerConnectionString">The admin login of a tenant that uses it, on the log database's host; run <c>SET ROLE ezofis_log_owner</c>.</param>
/// <param name="CustomerName">The App's name (else the Sandbox's), for alert emails.</param>
public sealed record LogDatabaseTarget(string Name, string OwnerConnectionString, string CustomerName);

public static class LogDatabaseTargets
{
    /// <summary>
    /// Each log database once, with an owner connection: the admin login of a tenant that uses it (its App or Sandbox)
    /// on the host/port of the log database's stored connection string.
    /// </summary>
    public static async Task<List<LogDatabaseTarget>> ReadAsync(IDbContextFactory<CatalogDbContext> catalog, ILogger logger, CancellationToken ct)
    {
        var list = new List<LogDatabaseTarget>();
        await using var db = await catalog.CreateDbContextAsync(ct);
        await using var conn = new NpgsqlConnection(db.Database.GetConnectionString());
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT DISTINCT ON ("LogDatabaseName") "LogDatabaseName", "LogConnectionString", "ConnectionString", "Name"
            FROM catalog."Tenants"
            WHERE "LogDatabaseName" IS NOT NULL AND "LogConnectionString" IS NOT NULL
            ORDER BY "LogDatabaseName", "IsActive" DESC, ("Environment" = 'live') DESC, "CreatedAtUtc"
            """, conn);
        try
        {
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var name = r.GetString(0);
                if (!LogDatabaseCreator.NamePattern().IsMatch(name))
                    continue;
                var log = new NpgsqlConnectionStringBuilder(r.GetString(1));
                var owner = new NpgsqlConnectionStringBuilder(r.GetString(2)) { Host = log.Host, Port = log.Port, Database = name };
                list.Add(new LogDatabaseTarget(name, owner.ConnectionString, r.IsDBNull(3) ? name : r.GetString(3)));
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            logger.LogWarning("catalog.Tenants has no LogDatabaseName column: run scripts/2026-12-14_catalog_audit_log_database.sql.");
        }
        return list;
    }
}
