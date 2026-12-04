using Npgsql;

namespace SaaSApp.Api.Services.OAuth;

public sealed record OAuthClient(string ClientId, string Name, IReadOnlyList<string> RedirectUris, DateTime CreatedAtUtc);

public sealed record OAuthCode(
    string CodeHash, string ClientId, Guid TenantId, string Email, string Scope, string RedirectUri, string CodeChallenge,
    string Resource, DateTime ExpiresAtUtc);

public sealed record OAuthGrant(
    Guid Id, string ClientId, string ClientName, Guid TenantId, string Email, string Scope, string Resource,
    DateTime CreatedAtUtc, DateTime ExpiresAtUtc, DateTime? LastUsedAtUtc, DateTime AccessExpiresAtUtc)
{
    /// <summary>A stable, safe name for logs and timelines (never derived from a token).</summary>
    public string Hint => "app-" + Id.ToString("N")[^6..];
}

/// <summary>A code taken once: the code when it was still unused, or the grant it produced when it was used before.</summary>
public sealed record OAuthCodeTake(OAuthCode? Code, Guid? ReplayedGrantId);

/// <summary>Catalog storage of OAuth clients, codes and connections. "Active" grants are not revoked and not expired.</summary>
public interface IOAuthStore
{
    Task AddClientAsync(OAuthClient client, CancellationToken ct);
    Task<OAuthClient?> GetClientAsync(string clientId, CancellationToken ct);
    Task AddCodeAsync(OAuthCode code, CancellationToken ct);

    /// <summary>Marks the code used, atomically, noting the grant it is about to produce.</summary>
    Task<OAuthCodeTake> TakeCodeAsync(string codeHash, Guid newGrantId, CancellationToken ct);

    /// <summary>Stores a new connection and revokes the person's older one with the same client in that organization.</summary>
    Task AddGrantAsync(OAuthGrant grant, string accessHash, string refreshHash, CancellationToken ct);

    Task<OAuthGrant?> FindByAccessHashAsync(string accessHash, CancellationToken ct);
    Task<OAuthGrant?> FindByRefreshHashAsync(string refreshHash, CancellationToken ct);

    /// <summary>The grant whose earlier, already exchanged refresh token this is.</summary>
    Task<Guid?> FindByUsedRefreshHashAsync(string refreshHash, CancellationToken ct);

    /// <summary>Replaces both tokens if the refresh token is still the current one. False when someone else was first.</summary>
    Task<bool> RotateAsync(Guid grantId, string oldRefreshHash, string accessHash, DateTime accessExpiresUtc, string refreshHash, CancellationToken ct);

    Task<bool> RevokeAsync(Guid grantId, string reason, CancellationToken ct);

    /// <summary>Active connections of an organization, or of one person in it. Newest first.</summary>
    Task<IReadOnlyList<OAuthGrant>> ListAsync(Guid tenantId, string? email, CancellationToken ct);

    Task TouchAsync(Guid grantId, CancellationToken ct);
}

public sealed class PostgresOAuthStore : IOAuthStore
{
    public const string SchemaScript = "CreateMcpOAuthCatalog.sql";

    private static readonly SemaphoreSlim SchemaLock = new(1, 1);
    private static string? _appliedTo;

    private const string GrantColumns =
        """
        "Id", "ClientId", "ClientName", "TenantId", "Email", "Scope", "Resource", "CreatedAtUtc", "ExpiresAtUtc", "LastUsedAtUtc", "AccessExpiresAtUtc"
        """;

    private const string Active = """ "RevokedAtUtc" IS NULL AND "ExpiresAtUtc" > now() """;

    private readonly string _connectionString;

    public PostgresOAuthStore(string connectionString) => _connectionString = connectionString;

    public async Task AddClientAsync(OAuthClient client, CancellationToken ct)
    {
        // Registration is open to anyone, so clients nobody ever connected are removed after a day, with dead codes.
        await ExecuteAsync(
            """
            DELETE FROM catalog."OAuthCodes" WHERE "ExpiresAtUtc" < now() - interval '1 day';
            DELETE FROM catalog."OAuthClients" c
             WHERE c."CreatedAtUtc" < now() - interval '1 day'
               AND NOT EXISTS (SELECT 1 FROM catalog."OAuthGrants" g WHERE g."ClientId" = c."ClientId");
            INSERT INTO catalog."OAuthClients" ("ClientId", "Name", "RedirectUris", "CreatedAtUtc") VALUES (@id, @name, @uris, @at)
            """, ct, ("@id", client.ClientId), ("@name", client.Name), ("@uris", client.RedirectUris.ToArray()), ("@at", client.CreatedAtUtc));
    }

    public async Task<OAuthClient?> GetClientAsync(string clientId, CancellationToken ct) =>
        (await QueryAsync(
            """SELECT "ClientId", "Name", "RedirectUris", "CreatedAtUtc" FROM catalog."OAuthClients" WHERE "ClientId" = @id""",
            r => new OAuthClient(r.GetString(0), r.GetString(1), r.GetFieldValue<string[]>(2), r.GetDateTime(3)),
            ct, ("@id", clientId))).FirstOrDefault();

    public Task AddCodeAsync(OAuthCode c, CancellationToken ct) =>
        ExecuteAsync(
            """
            INSERT INTO catalog."OAuthCodes" ("CodeHash", "ClientId", "TenantId", "Email", "Scope", "RedirectUri", "CodeChallenge", "Resource", "ExpiresAtUtc")
            VALUES (@hash, @client, @tenant, @email, @scope, @redirect, @challenge, @resource, @expires)
            """, ct,
            ("@hash", c.CodeHash), ("@client", c.ClientId), ("@tenant", c.TenantId), ("@email", c.Email), ("@scope", c.Scope),
            ("@redirect", c.RedirectUri), ("@challenge", c.CodeChallenge), ("@resource", c.Resource), ("@expires", c.ExpiresAtUtc));

    public async Task<OAuthCodeTake> TakeCodeAsync(string codeHash, Guid newGrantId, CancellationToken ct)
    {
        var taken = (await QueryAsync(
            """
            UPDATE catalog."OAuthCodes" SET "UsedAtUtc" = now(), "GrantId" = @grant
             WHERE "CodeHash" = @hash AND "UsedAtUtc" IS NULL
            RETURNING "CodeHash", "ClientId", "TenantId", "Email", "Scope", "RedirectUri", "CodeChallenge", "Resource", "ExpiresAtUtc"
            """,
            r => new OAuthCode(r.GetString(0), r.GetString(1), r.GetGuid(2), r.GetString(3), r.GetString(4), r.GetString(5), r.GetString(6), r.GetString(7), r.GetDateTime(8)),
            ct, ("@hash", codeHash), ("@grant", newGrantId))).FirstOrDefault();
        if (taken is not null)
            return new OAuthCodeTake(taken, null);

        var replayed = await QueryAsync(
            """SELECT "GrantId" FROM catalog."OAuthCodes" WHERE "CodeHash" = @hash AND "GrantId" IS NOT NULL""",
            r => r.GetGuid(0), ct, ("@hash", codeHash));
        return new OAuthCodeTake(null, replayed.Count > 0 ? replayed[0] : null);
    }

    public Task AddGrantAsync(OAuthGrant g, string accessHash, string refreshHash, CancellationToken ct) =>
        ExecuteAsync(
            """
            UPDATE catalog."OAuthGrants" SET "RevokedAtUtc" = now(), "RevokedReason" = 'replaced'
             WHERE "TenantId" = @tenant AND lower("Email") = lower(@email) AND "ClientId" = @client AND "RevokedAtUtc" IS NULL;
            INSERT INTO catalog."OAuthGrants" ("Id", "ClientId", "ClientName", "TenantId", "Email", "Scope", "Resource",
                "CreatedAtUtc", "ExpiresAtUtc", "AccessHash", "AccessExpiresAtUtc", "RefreshHash")
            VALUES (@id, @client, @name, @tenant, @email, @scope, @resource, @created, @expires, @access, @accessExpires, @refresh)
            """, ct,
            ("@id", g.Id), ("@client", g.ClientId), ("@name", g.ClientName), ("@tenant", g.TenantId), ("@email", g.Email),
            ("@scope", g.Scope), ("@resource", g.Resource), ("@created", g.CreatedAtUtc), ("@expires", g.ExpiresAtUtc),
            ("@access", accessHash), ("@accessExpires", g.AccessExpiresAtUtc), ("@refresh", refreshHash));

    public Task<OAuthGrant?> FindByAccessHashAsync(string accessHash, CancellationToken ct) => FindAsync("AccessHash", accessHash, ct);

    public Task<OAuthGrant?> FindByRefreshHashAsync(string refreshHash, CancellationToken ct) => FindAsync("RefreshHash", refreshHash, ct);

    private async Task<OAuthGrant?> FindAsync(string column, string hash, CancellationToken ct) =>
        (await QueryAsync(
            $"""SELECT {GrantColumns} FROM catalog."OAuthGrants" WHERE "{column}" = @hash AND {Active}""",
            Read, ct, ("@hash", hash))).FirstOrDefault();

    public async Task<Guid?> FindByUsedRefreshHashAsync(string refreshHash, CancellationToken ct)
    {
        var found = await QueryAsync(
            """SELECT "GrantId" FROM catalog."OAuthUsedRefreshTokens" WHERE "TokenHash" = @hash""",
            r => r.GetGuid(0), ct, ("@hash", refreshHash));
        return found.Count > 0 ? found[0] : null;
    }

    public async Task<bool> RotateAsync(
        Guid grantId, string oldRefreshHash, string accessHash, DateTime accessExpiresUtc, string refreshHash, CancellationToken ct)
    {
        // One statement: the old token is remembered only if it was still the current one.
        var rows = await ExecuteAsync(
            $"""
            WITH rotated AS (
                UPDATE catalog."OAuthGrants"
                   SET "AccessHash" = @access, "AccessExpiresAtUtc" = @expires, "RefreshHash" = @refresh
                 WHERE "Id" = @id AND "RefreshHash" = @old AND {Active}
                RETURNING "Id")
            INSERT INTO catalog."OAuthUsedRefreshTokens" ("TokenHash", "GrantId") SELECT @old, "Id" FROM rotated
            """, ct, ("@id", grantId), ("@old", oldRefreshHash), ("@access", accessHash), ("@expires", accessExpiresUtc), ("@refresh", refreshHash));
        return rows == 1;
    }

    public async Task<bool> RevokeAsync(Guid grantId, string reason, CancellationToken ct) =>
        await ExecuteAsync(
            """UPDATE catalog."OAuthGrants" SET "RevokedAtUtc" = now(), "RevokedReason" = @reason WHERE "Id" = @id AND "RevokedAtUtc" IS NULL""",
            ct, ("@id", grantId), ("@reason", reason)) > 0;

    public Task<IReadOnlyList<OAuthGrant>> ListAsync(Guid tenantId, string? email, CancellationToken ct) =>
        QueryAsync(
            $"""
            SELECT {GrantColumns} FROM catalog."OAuthGrants"
             WHERE "TenantId" = @tenant AND {Active} {(email is null ? "" : """AND lower("Email") = lower(@email)""")}
             ORDER BY "CreatedAtUtc" DESC
            """,
            Read, ct, email is null ? [("@tenant", tenantId)] : [("@tenant", tenantId), ("@email", email)]);

    public Task TouchAsync(Guid grantId, CancellationToken ct) =>
        ExecuteAsync("""UPDATE catalog."OAuthGrants" SET "LastUsedAtUtc" = now() WHERE "Id" = @id""", ct, ("@id", grantId));

    private static OAuthGrant Read(NpgsqlDataReader r) => new(
        r.GetGuid(0), r.GetString(1), r.GetString(2), r.GetGuid(3), r.GetString(4), r.GetString(5), r.GetString(6),
        r.GetDateTime(7), r.GetDateTime(8), r.IsDBNull(9) ? null : r.GetDateTime(9), r.GetDateTime(10));

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken ct)
    {
        var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(ct);
        if (_appliedTo == _connectionString)
            return connection;

        await SchemaLock.WaitAsync(ct);
        try
        {
            if (_appliedTo != _connectionString)
            {
                await using var stream = typeof(PostgresOAuthStore).Assembly.GetManifestResourceStream(SchemaScript)
                    ?? throw new InvalidOperationException($"OAuth SQL script not embedded: {SchemaScript}");
                using var reader = new StreamReader(stream);
                await using var cmd = new NpgsqlCommand(await reader.ReadToEndAsync(ct), connection) { CommandTimeout = 120 };
                await cmd.ExecuteNonQueryAsync(ct);
                _appliedTo = _connectionString;
            }
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }
        finally
        {
            SchemaLock.Release();
        }

        return connection;
    }

    private async Task<int> ExecuteAsync(string sql, CancellationToken ct, params (string Name, object Value)[] parameters)
    {
        await using var connection = await OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in parameters)
            cmd.Parameters.AddWithValue(name, value);
        return await cmd.ExecuteNonQueryAsync(ct);
    }

    private async Task<IReadOnlyList<T>> QueryAsync<T>(
        string sql, Func<NpgsqlDataReader, T> read, CancellationToken ct, params (string Name, object Value)[] parameters)
    {
        await using var connection = await OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in parameters)
            cmd.Parameters.AddWithValue(name, value);
        var list = new List<T>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(read(r));
        return list;
    }
}
