using System.Collections.Concurrent;
using Npgsql;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.RefreshTokens;

/// <summary>
/// Refresh tokens in the tenant DB (auth."RefreshToken"), created on first use like auth."LoginHistory".
/// The same SQL is in scripts/postgres/Create-RefreshToken-Table.sql.
/// </summary>
public sealed class RefreshTokenStore : IRefreshTokenStore
{
    private static readonly ConcurrentDictionary<string, bool> Ensured = new(StringComparer.Ordinal);
    private readonly ITenantConnectionProvider _connectionProvider;

    public RefreshTokenStore(ITenantConnectionProvider connectionProvider)
    {
        _connectionProvider = connectionProvider;
    }

    public async Task InsertAsync(RefreshTokenRecord token, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            INSERT INTO auth."RefreshToken" (
                "Id", "TenantId", "UserId", "TokenHash", "FamilyId", "FamilyCreatedAtUtc", "CreatedAtUtc", "ExpiresAtUtc",
                "LastUsedAtUtc", "RevokedAtUtc", "ReplacedById", "LoggedFrom", "UserAgent", "IpAddress", "Amr")
            VALUES (
                @Id, @TenantId, @UserId, @TokenHash, @FamilyId, @FamilyCreatedAtUtc, @CreatedAtUtc, @ExpiresAtUtc,
                NULL, NULL, NULL, @LoggedFrom, @UserAgent, @IpAddress, @Amr);
            """;
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("@Id", token.Id);
        command.Parameters.AddWithValue("@TenantId", token.TenantId);
        command.Parameters.AddWithValue("@UserId", token.UserId);
        command.Parameters.AddWithValue("@TokenHash", token.TokenHash);
        command.Parameters.AddWithValue("@FamilyId", token.FamilyId);
        command.Parameters.AddWithValue("@FamilyCreatedAtUtc", token.FamilyCreatedAtUtc);
        command.Parameters.AddWithValue("@CreatedAtUtc", token.CreatedAtUtc);
        command.Parameters.AddWithValue("@ExpiresAtUtc", token.ExpiresAtUtc);
        command.Parameters.AddWithValue("@LoggedFrom", (object?)token.LoggedFrom ?? DBNull.Value);
        command.Parameters.AddWithValue("@UserAgent", (object?)token.UserAgent ?? DBNull.Value);
        command.Parameters.AddWithValue("@IpAddress", (object?)token.IpAddress ?? DBNull.Value);
        command.Parameters.AddWithValue("@Amr", (object?)token.Amr ?? DBNull.Value);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<RefreshTokenRecord?> FindByHashAsync(Guid tenantId, string tokenHash, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT "Id", "TenantId", "UserId", "TokenHash", "FamilyId", "FamilyCreatedAtUtc", "CreatedAtUtc", "ExpiresAtUtc",
                   "LastUsedAtUtc", "RevokedAtUtc", "ReplacedById", "LoggedFrom", "UserAgent", "IpAddress", "Amr"
            FROM auth."RefreshToken"
            WHERE "TenantId" = @TenantId AND "TokenHash" = @TokenHash
            LIMIT 1;
            """;
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("@TenantId", tenantId);
        command.Parameters.AddWithValue("@TokenHash", tokenHash);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new RefreshTokenRecord(
            reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetString(3), reader.GetGuid(4),
            Utc(reader.GetDateTime(5)), Utc(reader.GetDateTime(6)), Utc(reader.GetDateTime(7)),
            reader.IsDBNull(8) ? null : Utc(reader.GetDateTime(8)),
            reader.IsDBNull(9) ? null : Utc(reader.GetDateTime(9)),
            reader.IsDBNull(10) ? null : reader.GetGuid(10),
            reader.IsDBNull(11) ? null : reader.GetString(11),
            reader.IsDBNull(12) ? null : reader.GetString(12),
            reader.IsDBNull(13) ? null : reader.GetString(13),
            reader.IsDBNull(14) ? null : reader.GetString(14));
    }

    public async Task<bool> MarkRotatedAsync(Guid id, Guid replacedById, DateTime nowUtc, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            UPDATE auth."RefreshToken"
            SET "RevokedAtUtc" = @Now, "LastUsedAtUtc" = @Now, "ReplacedById" = @ReplacedById
            WHERE "Id" = @Id AND "RevokedAtUtc" IS NULL;
            """;
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("@Id", id);
        command.Parameters.AddWithValue("@ReplacedById", replacedById);
        command.Parameters.AddWithValue("@Now", nowUtc);
        return await command.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    public async Task RevokeAsync(Guid id, DateTime nowUtc, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """UPDATE auth."RefreshToken" SET "RevokedAtUtc" = @Now WHERE "Id" = @Id AND "RevokedAtUtc" IS NULL;""";
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("@Id", id);
        command.Parameters.AddWithValue("@Now", nowUtc);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task RevokeFamilyAsync(Guid tenantId, Guid familyId, DateTime nowUtc, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            UPDATE auth."RefreshToken" SET "RevokedAtUtc" = @Now
            WHERE "TenantId" = @TenantId AND "FamilyId" = @FamilyId AND "RevokedAtUtc" IS NULL;
            """;
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("@TenantId", tenantId);
        command.Parameters.AddWithValue("@FamilyId", familyId);
        command.Parameters.AddWithValue("@Now", nowUtc);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString;
        if (string.IsNullOrEmpty(connectionString))
            throw new InvalidOperationException("No tenant database is selected (X-Tenant-Id).");

        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        if (!Ensured.ContainsKey(connectionString))
        {
            await EnsureTableAsync(connection, cancellationToken);
            Ensured[connectionString] = true;
        }
        return connection;
    }

    private static DateTime Utc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);

    private static async Task EnsureTableAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        const string sql = """
            CREATE SCHEMA IF NOT EXISTS auth;

            CREATE TABLE IF NOT EXISTS auth."RefreshToken" (
                "Id"                 uuid NOT NULL CONSTRAINT "PK_RefreshToken" PRIMARY KEY,
                "TenantId"           uuid NOT NULL,
                "UserId"             uuid NOT NULL,
                "TokenHash"          varchar(64) NOT NULL,
                "FamilyId"           uuid NOT NULL,
                "FamilyCreatedAtUtc" timestamptz NOT NULL,
                "CreatedAtUtc"       timestamptz NOT NULL,
                "ExpiresAtUtc"       timestamptz NOT NULL,
                "LastUsedAtUtc"      timestamptz NULL,
                "RevokedAtUtc"       timestamptz NULL,
                "ReplacedById"       uuid NULL,
                "LoggedFrom"         varchar(32) NULL,
                "UserAgent"          varchar(512) NULL,
                "IpAddress"          varchar(64) NULL,
                "Amr"                varchar(64) NULL
            );

            ALTER TABLE auth."RefreshToken" ADD COLUMN IF NOT EXISTS "Amr" varchar(64) NULL;

            CREATE UNIQUE INDEX IF NOT EXISTS "UX_RefreshToken_TokenHash" ON auth."RefreshToken" ("TokenHash");
            CREATE INDEX IF NOT EXISTS "IX_RefreshToken_Family" ON auth."RefreshToken" ("TenantId", "FamilyId");
            CREATE INDEX IF NOT EXISTS "IX_RefreshToken_User" ON auth."RefreshToken" ("TenantId", "UserId");
            """;

        try
        {
            await using var command = new NpgsqlCommand(sql, connection) { CommandTimeout = 60 };
            await command.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState is
            PostgresErrorCodes.DuplicateTable or
            PostgresErrorCodes.DuplicateObject or
            PostgresErrorCodes.DuplicateSchema or
            PostgresErrorCodes.UniqueViolation)
        {
            // Race: another request created the table/index — safe to continue.
        }
    }
}
