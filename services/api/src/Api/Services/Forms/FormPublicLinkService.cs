using System.Security.Cryptography;
using System.Text;
using Npgsql;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.Forms;

/// <summary>A form's shared link: whether it takes entries, its secret key and its limits.</summary>
public sealed record FormPublicLink(
    string FormId,
    bool Enabled,
    string Key,
    DateOnly? CloseOn,
    int? MaxEntries,
    string? ThanksMessage,
    DateTime? UpdatedAt,
    Guid? UpdatedBy);

/// <summary>Changes to a form's shared link. <see cref="NewKey"/> makes a new link; the old one stops working.</summary>
public sealed record FormPublicLinkUpdate(
    bool Enabled,
    DateOnly? CloseOn,
    int? MaxEntries,
    string? ThanksMessage,
    bool NewKey = false);

/// <summary>How many entries came in by each way (Link, Embedded).</summary>
public sealed record FormPublicLinkCounts(int Total, IReadOnlyDictionary<string, int> ByVia);

/// <summary>Why a shared link does not take entries now.</summary>
public enum FormPublicLinkClosedReason
{
    None,
    TurnedOff,
    PastCloseDate,
    Full,
}

public interface IFormPublicLinkService
{
    Task<FormPublicLink?> GetAsync(string formId, CancellationToken cancellationToken = default);

    /// <summary>The link, made (turned off, with a new key) when the form has none yet.</summary>
    Task<FormPublicLink> GetOrCreateAsync(string formId, Guid userId, CancellationToken cancellationToken = default);

    Task<FormPublicLink> SaveAsync(string formId, FormPublicLinkUpdate update, Guid userId, CancellationToken cancellationToken = default);

    Task<FormPublicLinkCounts> CountAsync(string formId, CancellationToken cancellationToken = default);

    /// <summary>Entry id → how it came in, for entries sent from the link or an embedded form.</summary>
    Task<IReadOnlyDictionary<Guid, string>> SourcesAsync(string formId, CancellationToken cancellationToken = default);

    Task RecordEntryAsync(string formId, Guid entryId, string via, CancellationToken cancellationToken = default);

    /// <summary>True when <paramref name="key"/> is this link's key (compared in constant time).</summary>
    bool KeyMatches(FormPublicLink link, string? key);

    Task<FormPublicLinkClosedReason> ClosedReasonAsync(FormPublicLink link, CancellationToken cancellationToken = default);
}

/// <summary>
/// Shared links live in the tenant's <c>dbo."formPublicLink"</c>; entries sent through one are noted in
/// <c>dbo."formPublicEntry"</c> (the entry itself is saved in the form's own table, as any other entry).
/// Schema: scripts/postgres/FormPublicLinks.sql, applied by <c>FormSchemaEnsuringMiddleware</c>.
/// </summary>
public sealed class FormPublicLinkService : IFormPublicLinkService
{
    public const int MaxThanksLength = 500;
    public static readonly string[] Ways = ["Link", "Embedded"];

    public const string SchemaMarkerSql = """
        SELECT 1 WHERE to_regclass('dbo."formPublicEntry"') IS NOT NULL
        """;

    public const string SchemaSql = """
        CREATE SCHEMA IF NOT EXISTS dbo;
        CREATE TABLE IF NOT EXISTS dbo."formPublicLink" (
            "formId" text PRIMARY KEY,
            "enabled" boolean NOT NULL DEFAULT false,
            "linkKey" text NOT NULL,
            "closeOn" date NULL,
            "maxEntries" integer NULL,
            "thanksMessage" text NULL,
            "updatedBy" uuid NULL,
            "updatedAt" timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS dbo."formPublicEntry" (
            "entryId" uuid PRIMARY KEY,
            "formId" text NOT NULL,
            "via" text NOT NULL,
            "createdAt" timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS "IX_formPublicEntry_formId" ON dbo."formPublicEntry" ("formId");
        """;

    private readonly ITenantConnectionProvider _connection;
    private readonly TimeProvider _time;

    public FormPublicLinkService(ITenantConnectionProvider connection, TimeProvider time)
    {
        _connection = connection;
        _time = time;
    }

    public static async Task EnsureSchemaAsync(string connectionString, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(SchemaSql, connection);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<FormPublicLink?> GetAsync(string formId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            SELECT "formId", "enabled", "linkKey", "closeOn", "maxEntries", "thanksMessage", "updatedAt", "updatedBy"
            FROM dbo."formPublicLink" WHERE "formId" = @FormId
            """, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return new FormPublicLink(
            reader.GetString(0),
            reader.GetBoolean(1),
            reader.GetString(2),
            reader.IsDBNull(3) ? null : reader.GetFieldValue<DateOnly>(3),
            reader.IsDBNull(4) ? null : reader.GetInt32(4),
            reader.IsDBNull(5) ? null : reader.GetString(5),
            reader.GetDateTime(6),
            reader.IsDBNull(7) ? null : reader.GetGuid(7));
    }

    public async Task<FormPublicLink> GetOrCreateAsync(string formId, Guid userId, CancellationToken cancellationToken = default)
    {
        if (await GetAsync(formId, cancellationToken) is { } link)
            return link;
        await using (var connection = await OpenAsync(cancellationToken))
        {
            await using var cmd = new NpgsqlCommand("""
                INSERT INTO dbo."formPublicLink" ("formId", "enabled", "linkKey", "updatedBy")
                VALUES (@FormId, false, @Key, @UserId)
                ON CONFLICT ("formId") DO NOTHING
                """, connection);
            cmd.Parameters.AddWithValue("@FormId", formId);
            cmd.Parameters.AddWithValue("@Key", NewKey());
            cmd.Parameters.AddWithValue("@UserId", userId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        return (await GetAsync(formId, cancellationToken))!;
    }

    public async Task<FormPublicLink> SaveAsync(string formId, FormPublicLinkUpdate update, Guid userId, CancellationToken cancellationToken = default)
    {
        if (update.MaxEntries is < 1)
            throw new ArgumentException("Most entries must be 1 or more.");
        var thanks = update.ThanksMessage?.Trim();
        if (thanks is { Length: > MaxThanksLength })
            throw new ArgumentException($"The thank-you message can be at most {MaxThanksLength} characters.");

        await GetOrCreateAsync(formId, userId, cancellationToken);
        await using (var connection = await OpenAsync(cancellationToken))
        {
            await using var cmd = new NpgsqlCommand($"""
                UPDATE dbo."formPublicLink"
                SET "enabled" = @Enabled, "closeOn" = @CloseOn, "maxEntries" = @MaxEntries,
                    "thanksMessage" = @Thanks, "updatedBy" = @UserId, "updatedAt" = now()
                    {(update.NewKey ? ", \"linkKey\" = @Key" : "")}
                WHERE "formId" = @FormId
                """, connection);
            cmd.Parameters.AddWithValue("@FormId", formId);
            cmd.Parameters.AddWithValue("@Enabled", update.Enabled);
            cmd.Parameters.AddWithValue("@CloseOn", update.CloseOn is { } d ? d : DBNull.Value);
            cmd.Parameters.AddWithValue("@MaxEntries", update.MaxEntries is { } m ? m : DBNull.Value);
            cmd.Parameters.AddWithValue("@Thanks", string.IsNullOrEmpty(thanks) ? DBNull.Value : thanks);
            cmd.Parameters.AddWithValue("@UserId", userId);
            if (update.NewKey)
                cmd.Parameters.AddWithValue("@Key", NewKey());
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        return (await GetAsync(formId, cancellationToken))!;
    }

    public async Task<FormPublicLinkCounts> CountAsync(string formId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            SELECT "via", COUNT(1) FROM dbo."formPublicEntry" WHERE "formId" = @FormId GROUP BY "via"
            """, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        var byVia = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            byVia[reader.GetString(0)] = (int)reader.GetInt64(1);
        return new FormPublicLinkCounts(byVia.Values.Sum(), byVia);
    }

    public async Task<IReadOnlyDictionary<Guid, string>> SourcesAsync(string formId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            SELECT "entryId", "via" FROM dbo."formPublicEntry" WHERE "formId" = @FormId
            """, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        var map = new Dictionary<Guid, string>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            map[reader.GetGuid(0)] = reader.GetString(1);
        return map;
    }

    public async Task RecordEntryAsync(string formId, Guid entryId, string via, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO dbo."formPublicEntry" ("entryId", "formId", "via") VALUES (@EntryId, @FormId, @Via)
            ON CONFLICT ("entryId") DO NOTHING
            """, connection);
        cmd.Parameters.AddWithValue("@EntryId", entryId);
        cmd.Parameters.AddWithValue("@FormId", formId);
        cmd.Parameters.AddWithValue("@Via", NormalizeVia(via));
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public bool KeyMatches(FormPublicLink link, string? key) =>
        !string.IsNullOrEmpty(key)
        && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(link.Key), Encoding.UTF8.GetBytes(key));

    public async Task<FormPublicLinkClosedReason> ClosedReasonAsync(FormPublicLink link, CancellationToken cancellationToken = default)
    {
        if (!link.Enabled)
            return FormPublicLinkClosedReason.TurnedOff;
        if (link.CloseOn is { } close && DateOnly.FromDateTime(_time.GetUtcNow().UtcDateTime) > close)
            return FormPublicLinkClosedReason.PastCloseDate;
        if (link.MaxEntries is { } max && (await CountAsync(link.FormId, cancellationToken)).Total >= max)
            return FormPublicLinkClosedReason.Full;
        return FormPublicLinkClosedReason.None;
    }

    /// <summary>Link or Embedded; anything else counts as Link.</summary>
    public static string NormalizeVia(string? via) =>
        Ways.FirstOrDefault(w => string.Equals(w, via, StringComparison.OrdinalIgnoreCase)) ?? "Link";

    private static string NewKey() =>
        Convert.ToHexString(RandomNumberGenerator.GetBytes(12)).ToLowerInvariant();

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connection.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }
}
