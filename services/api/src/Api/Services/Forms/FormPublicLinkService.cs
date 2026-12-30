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
    Guid? UpdatedBy,
    bool RequireSignIn = false,
    Guid? UploadFolderId = null);

/// <summary>Changes to a form's shared link. <see cref="NewKey"/> makes a new link; the old one stops working.</summary>
public sealed record FormPublicLinkUpdate(
    bool Enabled,
    DateOnly? CloseOn,
    int? MaxEntries,
    string? ThanksMessage,
    bool NewKey = false,
    bool RequireSignIn = false,
    Guid? UploadFolderId = null);

/// <summary>How an entry came in, and who sent it when the link asks people to sign in.</summary>
public sealed record FormPublicEntrySource(string Via, string? Email);

/// <summary>A file sent through the link. <see cref="Visitor"/> is the page or person that sent it.</summary>
public sealed record FormPublicFile(Guid ItemId, string FormId, string FieldId, Guid RepositoryId, string FileName, long FileSize, string Visitor);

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
    Task<IReadOnlyDictionary<Guid, FormPublicEntrySource>> SourcesAsync(string formId, CancellationToken cancellationToken = default);

    /// <summary>Forms whose link is on, or that already have entries sent through it.</summary>
    Task<IReadOnlyList<string>> SharedFormIdsAsync(CancellationToken cancellationToken = default);

    Task RecordEntryAsync(string formId, Guid entryId, string via, FormVisitor? visitor, CancellationToken cancellationToken = default);

    Task AddFileAsync(FormPublicFile file, CancellationToken cancellationToken = default);

    /// <summary>Files this visitor sent for the form that no entry uses yet.</summary>
    Task<IReadOnlyDictionary<Guid, FormPublicFile>> UnusedFilesAsync(string formId, string visitor, CancellationToken cancellationToken = default);

    /// <summary>Notes which entry the files belong to, so no other entry can use them.</summary>
    Task UseFilesAsync(Guid entryId, IReadOnlyCollection<Guid> itemIds, CancellationToken cancellationToken = default);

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
        SELECT 1 WHERE to_regclass('dbo."formPublicFile"') IS NOT NULL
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
        ALTER TABLE dbo."formPublicLink" ADD COLUMN IF NOT EXISTS "requireSignIn" boolean NOT NULL DEFAULT false;
        ALTER TABLE dbo."formPublicLink" ADD COLUMN IF NOT EXISTS "uploadFolderId" uuid NULL;
        ALTER TABLE dbo."formPublicEntry" ADD COLUMN IF NOT EXISTS "senderEmail" text NULL;
        ALTER TABLE dbo."formPublicEntry" ADD COLUMN IF NOT EXISTS "signedInWith" text NULL;
        CREATE TABLE IF NOT EXISTS dbo."formPublicFile" (
            "itemId" uuid PRIMARY KEY,
            "formId" text NOT NULL,
            "fieldId" text NOT NULL,
            "repositoryId" uuid NOT NULL,
            "fileName" text NOT NULL,
            "fileSize" bigint NOT NULL,
            "visitor" text NOT NULL,
            "entryId" uuid NULL,
            "createdAt" timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS "IX_formPublicFile_formId" ON dbo."formPublicFile" ("formId");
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
            SELECT "formId", "enabled", "linkKey", "closeOn", "maxEntries", "thanksMessage", "updatedAt", "updatedBy",
                   "requireSignIn", "uploadFolderId"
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
            reader.IsDBNull(7) ? null : reader.GetGuid(7),
            reader.GetBoolean(8),
            reader.IsDBNull(9) ? null : reader.GetGuid(9));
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
                    "thanksMessage" = @Thanks, "requireSignIn" = @RequireSignIn, "uploadFolderId" = @UploadFolderId,
                    "updatedBy" = @UserId, "updatedAt" = now()
                    {(update.NewKey ? ", \"linkKey\" = @Key" : "")}
                WHERE "formId" = @FormId
                """, connection);
            cmd.Parameters.AddWithValue("@FormId", formId);
            cmd.Parameters.AddWithValue("@Enabled", update.Enabled);
            cmd.Parameters.AddWithValue("@CloseOn", update.CloseOn is { } d ? d : DBNull.Value);
            cmd.Parameters.AddWithValue("@MaxEntries", update.MaxEntries is { } m ? m : DBNull.Value);
            cmd.Parameters.AddWithValue("@Thanks", string.IsNullOrEmpty(thanks) ? DBNull.Value : thanks);
            cmd.Parameters.AddWithValue("@RequireSignIn", update.RequireSignIn);
            cmd.Parameters.AddWithValue("@UploadFolderId", update.UploadFolderId is { } folder ? folder : DBNull.Value);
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

    public async Task<IReadOnlyDictionary<Guid, FormPublicEntrySource>> SourcesAsync(string formId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            SELECT "entryId", "via", "senderEmail" FROM dbo."formPublicEntry" WHERE "formId" = @FormId
            """, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        var map = new Dictionary<Guid, FormPublicEntrySource>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            map[reader.GetGuid(0)] = new FormPublicEntrySource(reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2));
        return map;
    }

    public async Task<IReadOnlyList<string>> SharedFormIdsAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            SELECT "formId" FROM dbo."formPublicLink" WHERE "enabled"
            UNION
            SELECT "formId" FROM dbo."formPublicEntry"
            """, connection);
        var ids = new List<string>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            ids.Add(reader.GetString(0));
        return ids;
    }

    public async Task RecordEntryAsync(string formId, Guid entryId, string via, FormVisitor? visitor, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO dbo."formPublicEntry" ("entryId", "formId", "via", "senderEmail", "signedInWith")
            VALUES (@EntryId, @FormId, @Via, @Email, @Method)
            ON CONFLICT ("entryId") DO NOTHING
            """, connection);
        cmd.Parameters.AddWithValue("@EntryId", entryId);
        cmd.Parameters.AddWithValue("@FormId", formId);
        cmd.Parameters.AddWithValue("@Via", NormalizeVia(via));
        cmd.Parameters.AddWithValue("@Email", (object?)visitor?.Email ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Method", (object?)visitor?.Method ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task AddFileAsync(FormPublicFile file, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO dbo."formPublicFile" ("itemId", "formId", "fieldId", "repositoryId", "fileName", "fileSize", "visitor")
            VALUES (@ItemId, @FormId, @FieldId, @RepositoryId, @FileName, @FileSize, @Visitor)
            """, connection);
        cmd.Parameters.AddWithValue("@ItemId", file.ItemId);
        cmd.Parameters.AddWithValue("@FormId", file.FormId);
        cmd.Parameters.AddWithValue("@FieldId", file.FieldId);
        cmd.Parameters.AddWithValue("@RepositoryId", file.RepositoryId);
        cmd.Parameters.AddWithValue("@FileName", file.FileName);
        cmd.Parameters.AddWithValue("@FileSize", file.FileSize);
        cmd.Parameters.AddWithValue("@Visitor", file.Visitor);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<IReadOnlyDictionary<Guid, FormPublicFile>> UnusedFilesAsync(string formId, string visitor, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            SELECT "itemId", "fieldId", "repositoryId", "fileName", "fileSize" FROM dbo."formPublicFile"
            WHERE "formId" = @FormId AND "visitor" = @Visitor AND "entryId" IS NULL
            """, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        cmd.Parameters.AddWithValue("@Visitor", visitor);
        var files = new Dictionary<Guid, FormPublicFile>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            files[reader.GetGuid(0)] = new FormPublicFile(
                reader.GetGuid(0), formId, reader.GetString(1), reader.GetGuid(2), reader.GetString(3), reader.GetInt64(4), visitor);
        return files;
    }

    public async Task UseFilesAsync(Guid entryId, IReadOnlyCollection<Guid> itemIds, CancellationToken cancellationToken = default)
    {
        if (itemIds.Count == 0)
            return;
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand("""
            UPDATE dbo."formPublicFile" SET "entryId" = @EntryId WHERE "itemId" = ANY(@ItemIds) AND "entryId" IS NULL
            """, connection);
        cmd.Parameters.AddWithValue("@EntryId", entryId);
        cmd.Parameters.AddWithValue("@ItemIds", itemIds.ToArray());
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
