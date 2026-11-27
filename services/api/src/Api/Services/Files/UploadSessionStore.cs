using System.Collections.Concurrent;
using Npgsql;
using NpgsqlTypes;

namespace SaaSApp.Api.Services.Files;

/// <summary>One upload session (tenant DB <c>files.upload_sessions</c>).</summary>
public sealed record UploadSession(
    Guid Id,
    Guid UserId,
    string? UserEmail,
    string Purpose,
    string FileName,
    string ContentType,
    long SizeBytes,
    string? Sha256,
    string State,
    long ReceivedBytes,
    bool? Sha256Ok,
    int ChunkBytes,
    string StoragePath,
    string? Via,
    string? ResultJson,
    DateTime? UsedAtUtc,
    string? UsedBy,
    string? Problem,
    DateTime CreatedAtUtc,
    DateTime ExpiresAtUtc,
    DateTime? ReceivedAtUtc,
    DateTime? FinishedAtUtc,
    DateTime? BytesRemovedAtUtc)
{
    public bool Chunked => ChunkBytes > 0;

    public int TotalChunks => Chunked ? (int)((SizeBytes + ChunkBytes - 1) / ChunkBytes) : 1;
}

/// <summary>A use of a download link, for <c>files.download_link_uses</c>.</summary>
public sealed record DownloadLinkUse(Guid LinkId, Guid UserId, string TargetKind, string TargetRef, string? FileName, string? Via, DateTime UsedAtUtc);

/// <summary>
/// Rows of upload sessions in a tenant database. Every state change is one conditional UPDATE, so two calls racing on the
/// same upload (two PUTs, two finishes) cannot both win.
/// </summary>
public interface IUploadSessionStore
{
    Task EnsureSchemaAsync(Guid tenantId, string connection, CancellationToken ct);
    Task InsertAsync(string connection, UploadSession session, CancellationToken ct);
    Task<UploadSession?> GetAsync(string connection, Guid id, CancellationToken ct);
    Task<int> CountOpenAsync(string connection, Guid userId, DateTime nowUtc, CancellationToken ct);

    /// <summary>Moves the upload from one of <paramref name="from"/> to <paramref name="to"/> while it has not expired.</summary>
    Task<bool> TryMoveAsync(string connection, Guid id, IReadOnlyCollection<string> from, string to, DateTime nowUtc, CancellationToken ct);

    /// <summary>Any open state → cancelled, expired or not.</summary>
    Task CancelAsync(string connection, Guid id, DateTime nowUtc, CancellationToken ct);

    /// <summary>receiving → received, with what arrived.</summary>
    Task<bool> MarkReceivedAsync(string connection, Guid id, long receivedBytes, bool? sha256Ok, DateTime nowUtc, CancellationToken ct);

    /// <summary>Any open state → rejected (the bytes broke a rule).</summary>
    Task RejectAsync(string connection, Guid id, string problem, DateTime nowUtc, CancellationToken ct);

    /// <summary>finishing → finished, storing what finishing produced and how long the upload stays usable.</summary>
    Task<bool> MarkFinishedAsync(string connection, Guid id, string resultJson, DateTime expiresAtUtc, DateTime nowUtc, CancellationToken ct);

    /// <summary>finished staged upload, never used → used once by <paramref name="usedBy"/>.</summary>
    Task<bool> MarkUsedAsync(string connection, Guid id, string usedBy, DateTime nowUtc, CancellationToken ct);

    Task MarkBytesRemovedAsync(string connection, Guid id, DateTime nowUtc, CancellationToken ct);

    /// <summary>Uploads whose bytes can go: expired, cancelled, rejected, or finished into a target that copied them.</summary>
    Task<IReadOnlyList<UploadSession>> ListSweepableAsync(string connection, DateTime nowUtc, int limit, CancellationToken ct);

    /// <summary>Removes rows whose bytes are gone and that ended before <paramref name="beforeUtc"/>.</summary>
    Task<int> DeleteOldAsync(string connection, DateTime beforeUtc, CancellationToken ct);

    Task RecordDownloadAsync(string connection, DownloadLinkUse use, CancellationToken ct);
}

/// <summary>
/// <see cref="IUploadSessionStore"/> on PostgreSQL. The tables come from <c>scripts/postgres/CreateUploadSessions.sql</c>,
/// applied once per tenant per process (the same pattern as <c>McpStore</c>).
/// </summary>
public sealed class PostgresUploadSessionStore : IUploadSessionStore
{
    public const string SchemaScript = "CreateUploadSessions.sql";

    private static readonly ConcurrentDictionary<string, byte> Applied = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Locks = new(StringComparer.Ordinal);

    private const string Columns =
        """
        "Id", "UserId", "UserEmail", "Purpose", "FileName", "ContentType", "SizeBytes", "Sha256", "State", "ReceivedBytes",
        "Sha256Ok", "ChunkBytes", "StoragePath", "Via", "Result"::text, "UsedAtUtc", "UsedBy", "Problem", "CreatedAtUtc",
        "ExpiresAtUtc", "ReceivedAtUtc", "FinishedAtUtc", "BytesRemovedAtUtc"
        """;

    public async Task EnsureSchemaAsync(Guid tenantId, string connection, CancellationToken ct)
    {
        var key = tenantId.ToString("N");
        if (Applied.ContainsKey(key))
            return;
        var gate = Locks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (Applied.ContainsKey(key))
                return;
            await using var conn = await OpenAsync(connection, ct);
            await using var cmd = new NpgsqlCommand(LoadScript(), conn) { CommandTimeout = 120 };
            await cmd.ExecuteNonQueryAsync(ct);
            Applied[key] = 1;
        }
        finally
        {
            gate.Release();
        }
    }

    public static string LoadScript()
    {
        using var stream = typeof(PostgresUploadSessionStore).Assembly.GetManifestResourceStream(SchemaScript)
            ?? throw new InvalidOperationException($"SQL script not embedded: {SchemaScript}");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    public async Task InsertAsync(string connection, UploadSession s, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO files.upload_sessions ("Id", "UserId", "UserEmail", "Purpose", "FileName", "ContentType", "SizeBytes",
                "Sha256", "State", "ReceivedBytes", "ChunkBytes", "StoragePath", "Via", "CreatedAtUtc", "ExpiresAtUtc", "UpdatedAtUtc")
            VALUES (@id, @user, @email, @purpose, @name, @type, @size, @sha, @state, 0, @chunk, @path, @via, @created, @expires, @created)
            """, conn);
        cmd.Parameters.AddWithValue("@id", s.Id);
        cmd.Parameters.AddWithValue("@user", s.UserId);
        cmd.Parameters.AddWithValue("@email", (object?)s.UserEmail ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@purpose", s.Purpose);
        cmd.Parameters.AddWithValue("@name", s.FileName);
        cmd.Parameters.AddWithValue("@type", s.ContentType);
        cmd.Parameters.AddWithValue("@size", s.SizeBytes);
        cmd.Parameters.AddWithValue("@sha", (object?)s.Sha256 ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@state", s.State);
        cmd.Parameters.AddWithValue("@chunk", s.ChunkBytes);
        cmd.Parameters.AddWithValue("@path", s.StoragePath);
        cmd.Parameters.AddWithValue("@via", (object?)s.Via ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@created", Utc(s.CreatedAtUtc));
        cmd.Parameters.AddWithValue("@expires", Utc(s.ExpiresAtUtc));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<UploadSession?> GetAsync(string connection, Guid id, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand($"SELECT {Columns} FROM files.upload_sessions WHERE \"Id\" = @id", conn);
        cmd.Parameters.AddWithValue("@id", id);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        return await r.ReadAsync(ct) ? Read(r) : null;
    }

    public async Task<int> CountOpenAsync(string connection, Guid userId, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT count(*) FROM files.upload_sessions
             WHERE "UserId" = @user AND "State" = ANY(@open) AND "ExpiresAtUtc" > @now
            """, conn);
        cmd.Parameters.AddWithValue("@user", userId);
        cmd.Parameters.Add(TextArray("@open", UploadStates.Open));
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(ct));
    }

    public async Task<bool> TryMoveAsync(string connection, Guid id, IReadOnlyCollection<string> from, string to, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions SET "State" = @to, "UpdatedAtUtc" = @now
             WHERE "Id" = @id AND "State" = ANY(@from) AND "ExpiresAtUtc" > @now
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.AddWithValue("@to", to);
        cmd.Parameters.Add(TextArray("@from", from));
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        return await cmd.ExecuteNonQueryAsync(ct) == 1;
    }

    public async Task CancelAsync(string connection, Guid id, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions SET "State" = 'cancelled', "UpdatedAtUtc" = @now
             WHERE "Id" = @id AND "State" = ANY(@open)
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.Add(TextArray("@open", UploadStates.Open));
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<bool> MarkReceivedAsync(string connection, Guid id, long receivedBytes, bool? sha256Ok, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions
               SET "State" = 'received', "ReceivedBytes" = @bytes, "Sha256Ok" = @ok, "ReceivedAtUtc" = @now, "UpdatedAtUtc" = @now
             WHERE "Id" = @id AND "State" = 'receiving'
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.AddWithValue("@bytes", receivedBytes);
        cmd.Parameters.AddWithValue("@ok", (object?)sha256Ok ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        return await cmd.ExecuteNonQueryAsync(ct) == 1;
    }

    public async Task RejectAsync(string connection, Guid id, string problem, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions SET "State" = 'rejected', "Problem" = @problem, "UpdatedAtUtc" = @now
             WHERE "Id" = @id AND "State" = ANY(@open)
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.AddWithValue("@problem", problem.Length > 400 ? problem[..400] : problem);
        cmd.Parameters.Add(TextArray("@open", UploadStates.Open));
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<bool> MarkFinishedAsync(string connection, Guid id, string resultJson, DateTime expiresAtUtc, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions
               SET "State" = 'finished', "Result" = @result::jsonb, "FinishedAtUtc" = @now, "ExpiresAtUtc" = @expires, "UpdatedAtUtc" = @now
             WHERE "Id" = @id AND "State" = 'finishing'
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.AddWithValue("@result", resultJson);
        cmd.Parameters.AddWithValue("@expires", Utc(expiresAtUtc));
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        return await cmd.ExecuteNonQueryAsync(ct) == 1;
    }

    public async Task<bool> MarkUsedAsync(string connection, Guid id, string usedBy, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions SET "UsedAtUtc" = @now, "UsedBy" = @by, "UpdatedAtUtc" = @now
             WHERE "Id" = @id AND "State" = 'finished' AND "UsedAtUtc" IS NULL AND "ExpiresAtUtc" > @now
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.AddWithValue("@by", usedBy.Length > 120 ? usedBy[..120] : usedBy);
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        return await cmd.ExecuteNonQueryAsync(ct) == 1;
    }

    public async Task MarkBytesRemovedAsync(string connection, Guid id, DateTime nowUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE files.upload_sessions
               SET "BytesRemovedAtUtc" = @now, "UpdatedAtUtc" = @now,
                   "State" = CASE WHEN "State" IN ('waiting', 'receiving', 'received') THEN 'expired' ELSE "State" END
             WHERE "Id" = @id
            """, conn);
        cmd.Parameters.AddWithValue("@id", id);
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<IReadOnlyList<UploadSession>> ListSweepableAsync(string connection, DateTime nowUtc, int limit, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        // "finishing" is left alone unless it is long past its expiry (a finish that died with the process).
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT {Columns} FROM files.upload_sessions
             WHERE "BytesRemovedAtUtc" IS NULL
               AND (   ("ExpiresAtUtc" < @now AND "State" <> 'finishing')
                    OR ("ExpiresAtUtc" < @stale AND "State" = 'finishing')
                    OR "State" IN ('cancelled', 'rejected')
                    OR ("State" = 'finished' AND "Purpose" NOT IN ('staged', 'request_start', 'ocr')))
             ORDER BY "ExpiresAtUtc"
             LIMIT @limit
            """, conn);
        cmd.Parameters.AddWithValue("@now", Utc(nowUtc));
        cmd.Parameters.AddWithValue("@stale", Utc(nowUtc.AddHours(-1)));
        cmd.Parameters.AddWithValue("@limit", limit);
        var list = new List<UploadSession>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(Read(r));
        return list;
    }

    public async Task<int> DeleteOldAsync(string connection, DateTime beforeUtc, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            DELETE FROM files.upload_sessions WHERE "BytesRemovedAtUtc" IS NOT NULL AND "UpdatedAtUtc" < @before;
            DELETE FROM files.download_link_uses WHERE "UsedAtUtc" < @before - interval '335 days';
            """, conn);
        cmd.Parameters.AddWithValue("@before", Utc(beforeUtc));
        return await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task RecordDownloadAsync(string connection, DownloadLinkUse use, CancellationToken ct)
    {
        await using var conn = await OpenAsync(connection, ct);
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO files.download_link_uses ("LinkId", "UserId", "TargetKind", "TargetRef", "FileName", "Via", "UsedAtUtc")
            VALUES (@link, @user, @kind, @ref, @name, @via, @at)
            """, conn);
        cmd.Parameters.AddWithValue("@link", use.LinkId);
        cmd.Parameters.AddWithValue("@user", use.UserId);
        cmd.Parameters.AddWithValue("@kind", use.TargetKind);
        cmd.Parameters.AddWithValue("@ref", use.TargetRef);
        cmd.Parameters.AddWithValue("@name", (object?)Cut(use.FileName, 255) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@via", (object?)Cut(use.Via, 160) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@at", Utc(use.UsedAtUtc));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static UploadSession Read(NpgsqlDataReader r) => new(
        r.GetGuid(0),
        r.GetGuid(1),
        r.IsDBNull(2) ? null : r.GetString(2),
        r.GetString(3),
        r.GetString(4),
        r.GetString(5),
        r.GetInt64(6),
        r.IsDBNull(7) ? null : r.GetString(7).Trim(),
        r.GetString(8),
        r.GetInt64(9),
        r.IsDBNull(10) ? null : r.GetBoolean(10),
        r.GetInt32(11),
        r.GetString(12),
        r.IsDBNull(13) ? null : r.GetString(13),
        r.IsDBNull(14) ? null : r.GetString(14),
        r.IsDBNull(15) ? null : r.GetDateTime(15),
        r.IsDBNull(16) ? null : r.GetString(16),
        r.IsDBNull(17) ? null : r.GetString(17),
        r.GetDateTime(18),
        r.GetDateTime(19),
        r.IsDBNull(20) ? null : r.GetDateTime(20),
        r.IsDBNull(21) ? null : r.GetDateTime(21),
        r.IsDBNull(22) ? null : r.GetDateTime(22));

    private static NpgsqlParameter TextArray(string name, IEnumerable<string> values) =>
        new(name, NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = values.ToArray() };

    private static DateTime Utc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);

    private static string? Cut(string? value, int max) => value is null ? null : value.Length > max ? value[..max] : value;

    private static async Task<NpgsqlConnection> OpenAsync(string connectionString, CancellationToken ct)
    {
        var conn = new NpgsqlConnection(connectionString);
        await conn.OpenAsync(ct);
        return conn;
    }
}
