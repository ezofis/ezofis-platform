using System.Text.RegularExpressions;
using Npgsql;

namespace SaaSApp.Api.Services.AuditLog;

public interface ILogDatabaseCreator
{
    /// <summary>
    /// Creates the log database <paramref name="logDatabaseName"/> on the server of <paramref name="tenantConnectionString"/>
    /// if it is missing, and applies its schema (safe to run again). Returns its connection string without credentials:
    /// readers and writers add the <c>ezofis_log_reader</c> / <c>ezofis_log_writer</c> login.
    /// </summary>
    Task<string> EnsureAsync(string tenantConnectionString, string logDatabaseName, CancellationToken cancellationToken);
}

/// <summary>
/// Creates a customer's log database. Uses the admin login of the tenant connection string, which
/// <c>scripts/2026-12-14_audit_log_roles.sql</c> made a member of <c>ezofis_log_owner</c>: the database and every table in
/// it are owned by that role, the writer login can only insert, the reader login can only read.
/// </summary>
public sealed partial class LogDatabaseCreator(ILogger<LogDatabaseCreator> logger) : ILogDatabaseCreator
{
    public const string OwnerRole = "ezofis_log_owner";
    public const string WriterRole = "ezofis_log_writer";
    public const string ReaderRole = "ezofis_log_reader";

    /// <summary>Managed Postgres can take 60+ seconds for CREATE DATABASE.</summary>
    private const int CreateDatabaseCommandTimeoutSeconds = 180;
    private const string SchemaResource = "CreateAuditLogDatabase.sql";

    /// <summary>log_ + lowercase letters, digits, underscore; at most 63 bytes (Postgres identifier limit).</summary>
    [GeneratedRegex("^log_[a-z0-9_]{1,59}$")]
    public static partial Regex NamePattern();

    /// <summary><c>log_</c> + the tenant database name in lowercase, or <c>log_</c> + the tenant id when that is too long.</summary>
    public static string NameFor(string? tenantDatabaseName, Guid tenantId)
    {
        var safe = new string((tenantDatabaseName ?? string.Empty).ToLowerInvariant()
            .Where(c => c is >= 'a' and <= 'z' or >= '0' and <= '9' or '_').ToArray());
        var name = "log_" + safe;
        return safe.Length > 0 && NamePattern().IsMatch(name) ? name : "log_" + tenantId.ToString("N");
    }

    public async Task<string> EnsureAsync(string tenantConnectionString, string logDatabaseName, CancellationToken cancellationToken)
    {
        if (!NamePattern().IsMatch(logDatabaseName))
            throw new ArgumentException($"\"{logDatabaseName}\" is not a valid log database name.", nameof(logDatabaseName));

        // CREATE DATABASE can't run inside a transaction: no pooling, no ambient transaction.
        var admin = new NpgsqlConnectionStringBuilder(tenantConnectionString) { Database = "postgres", Pooling = false, Enlist = false };
        if (admin.Timeout < 60)
            admin.Timeout = 60;

        await using (var conn = new NpgsqlConnection(admin.ConnectionString))
        {
            await conn.OpenAsync(cancellationToken);

            await EnsureRolesAsync(conn, cancellationToken);

            await using var exists = new NpgsqlCommand("SELECT 1 FROM pg_database WHERE datname = @d", conn);
            exists.Parameters.AddWithValue("d", logDatabaseName);
            if (await exists.ExecuteScalarAsync(cancellationToken) is null)
            {
                try
                {
                    await using var create = new NpgsqlCommand(
                        $"CREATE DATABASE \"{logDatabaseName}\" OWNER {OwnerRole}", conn)
                        { CommandTimeout = CreateDatabaseCommandTimeoutSeconds };
                    await create.ExecuteNonQueryAsync(cancellationToken);
                    logger.LogInformation("Created log database {LogDatabase}.", logDatabaseName);
                }
                catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.DuplicateDatabase)
                {
                    // Created by another instance in the meantime.
                }
            }

            await using var grants = new NpgsqlCommand(
                $"REVOKE ALL ON DATABASE \"{logDatabaseName}\" FROM PUBLIC; " +
                $"GRANT CONNECT ON DATABASE \"{logDatabaseName}\" TO {WriterRole}, {ReaderRole};", conn);
            await grants.ExecuteNonQueryAsync(cancellationToken);
        }

        var logDb = new NpgsqlConnectionStringBuilder(tenantConnectionString) { Database = logDatabaseName, Pooling = false, Enlist = false };
        await using (var conn = new NpgsqlConnection(logDb.ConnectionString))
        {
            await conn.OpenAsync(cancellationToken);
            await using var tx = await conn.BeginTransactionAsync(cancellationToken);
            // Every object the script creates is owned by the owner role, not by the admin login.
            await using (var setRole = new NpgsqlCommand($"SET LOCAL ROLE {OwnerRole}", conn, tx))
                await setRole.ExecuteNonQueryAsync(cancellationToken);
            await using (var schema = new NpgsqlCommand(await LoadSchemaAsync(cancellationToken), conn, tx) { CommandTimeout = 300 })
                await schema.ExecuteNonQueryAsync(cancellationToken);
            await tx.CommitAsync(cancellationToken);
        }

        return WithoutCredentials(tenantConnectionString, logDatabaseName);
    }

    /// <summary>Host, port, SSL and the database name only: no login or password is stored in the catalog.</summary>
    public static string WithoutCredentials(string tenantConnectionString, string logDatabaseName)
    {
        var b = new NpgsqlConnectionStringBuilder(tenantConnectionString) { Database = logDatabaseName };
        b.Remove("Username");
        b.Remove("Password");
        b.Remove("Passfile");
        return b.ConnectionString;
    }

    /// <summary>The three roles exist and this login may act as the owner role (script 2026-12-14_audit_log_roles.sql).</summary>
    private static async Task EnsureRolesAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        await using var missing = new NpgsqlCommand(
            "SELECT string_agg(r, ', ') FROM unnest(@roles::text[]) AS r WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)", conn);
        missing.Parameters.AddWithValue("roles", new[] { OwnerRole, WriterRole, ReaderRole });
        if (await missing.ExecuteScalarAsync(ct) is string { Length: > 0 } names)
            throw new InvalidOperationException(
                $"The log database roles are missing on this server ({names}). Run scripts/2026-12-14_audit_log_roles.sql as the admin login first.");

        await using var member = new NpgsqlCommand($"SELECT pg_has_role(current_user, '{OwnerRole}', 'MEMBER')", conn);
        if (await member.ExecuteScalarAsync(ct) is not true)
            throw new InvalidOperationException(
                $"This login is not a member of {OwnerRole}. Run scripts/2026-12-14_audit_log_roles.sql as the same admin login.");
    }

    private static async Task<string> LoadSchemaAsync(CancellationToken ct)
    {
        await using var stream = typeof(LogDatabaseCreator).Assembly.GetManifestResourceStream(SchemaResource)
            ?? throw new FileNotFoundException($"{SchemaResource} is not embedded. Rebuild SaaSApp.Api.");
        using var reader = new StreamReader(stream);
        return await reader.ReadToEndAsync(ct);
    }
}
