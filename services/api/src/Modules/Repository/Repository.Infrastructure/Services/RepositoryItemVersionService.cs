using System.Globalization;
using System.Text.RegularExpressions;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Storage;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Reads the version family of a repository file. Uploading a file whose name already exists in
/// the folder stores it as <c>name_vN.ext</c> with <c>file_version = N</c>
/// (<see cref="RepositoryItemVersionResolver"/>), so a family is every non-deleted file in the
/// same folder with the same base name.
/// </summary>
public sealed class RepositoryItemVersionService : IRepositoryItemVersionService
{
    /// <summary>Safety cap: a family this large is almost certainly not one document's versions.</summary>
    private const int MaxVersions = 200;

    /// <summary>Large text/JSON columns that are not needed here.</summary>
    private static readonly HashSet<string> SkippedColumns = new(StringComparer.OrdinalIgnoreCase)
    {
        "ocr_text", "ocr_json", "summary_json", "encrypt_password"
    };

    private static readonly Regex VersionSuffix = new(
        @"_v(\d+)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IStaticRepositoryProvisioner _provisioner;

    public RepositoryItemVersionService(
        ITenantConnectionProvider connectionProvider,
        IStaticRepositoryProvisioner provisioner)
    {
        _connectionProvider = connectionProvider;
        _provisioner = provisioner;
    }

    public async Task<RepositoryItemVersionFamilyDto?> GetVersionFamilyAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        CancellationToken cancellationToken = default)
    {
        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");
        if (!RepositorySqlHelper.IsValidItemsTableName(repo.ItemsTableName))
            throw new InvalidOperationException("Repository not found.");

        var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, repo.ItemsTableName, cancellationToken);
        var hasFolder = RepositoryItemTableColumns.Has(tableColumns, "FolderId");
        var hasFileVersion = RepositoryItemTableColumns.Has(tableColumns, "FileVersion");

        // The opened item: its folder and file name define the family.
        var folderSelect = hasFolder ? "folder_id" : "NULL::uuid";
        var currentSql = $"""
            SELECT file_name, {folderSelect}
            FROM {table}
            WHERE id = @ItemId AND repository_id = @RepositoryId AND is_deleted = false;
            """;

        string? currentName;
        Guid? folderId;
        await using (var currentCmd = new NpgsqlCommand(currentSql, connection))
        {
            currentCmd.Parameters.AddWithValue("@ItemId", itemId);
            currentCmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            await using var reader = await currentCmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            currentName = reader.IsDBNull(0) ? null : reader.GetString(0);
            folderId = reader.IsDBNull(1) ? null : reader.GetGuid(1);
        }

        var versionStrategy = repo.VersionStrategy;
        var baseFileName = RepositoryVersionStrategy.FamilyBaseName(currentName ?? string.Empty, versionStrategy);
        if (string.IsNullOrWhiteSpace(baseFileName))
            return new RepositoryItemVersionFamilyDto(itemId, currentName ?? string.Empty, Array.Empty<RepositoryItemVersionDto>());

        var selectList = RepositorySqlHelper.BuildAliasedSelectList(
            tableColumns
                .Where(c => !SkippedColumns.Contains(c))
                .OrderBy(c => c, StringComparer.OrdinalIgnoreCase),
            "i");
        var folderFilter = hasFolder
            ? "AND ((@FolderId IS NULL AND i.folder_id IS NULL) OR i.folder_id = @FolderId)"
            : string.Empty;

        // LIKE is only a coarse pre-filter ("_" is a wildcard); the exact base-name match is checked below.
        // A timestamp folder also names versions name_yyyyMMdd_HHmmss.ext.
        var timestampFilter = RepositoryVersionStrategy.IsTimestamp(versionStrategy)
            ? @" OR i.file_name ILIKE @TimestampLike ESCAPE '\'"
            : string.Empty;
        var familySql = $"""
            SELECT {selectList}
            FROM {table} i
            WHERE i.repository_id = @RepositoryId
              AND i.tenant_id = @TenantId
              AND i.is_deleted = false
              {folderFilter}
              AND (lower(i.file_name) = lower(@BaseFileName) OR lower(i.file_name) LIKE lower(@VersionedLike){timestampFilter})
            LIMIT {MaxVersions + 1};
            """;

        var rows = new List<Dictionary<string, object?>>();
        await using (var familyCmd = new NpgsqlCommand(familySql, connection))
        {
            familyCmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            familyCmd.Parameters.AddWithValue("@TenantId", tenantId);
            familyCmd.Parameters.AddWithValue("@BaseFileName", baseFileName);
            familyCmd.Parameters.AddWithValue(
                "@VersionedLike",
                RepositoryFilePathHelper.BuildVersionedFileNameLikePattern(baseFileName));
            if (timestampFilter.Length > 0)
            {
                var stemPrefix = RepositoryItemVersionMatcher.BuildStemPrefixPattern(baseFileName).TrimEnd('%');
                familyCmd.Parameters.AddWithValue(
                    "@TimestampLike", stemPrefix + @"\_%" + Path.GetExtension(baseFileName));
            }

            if (hasFolder)
            {
                familyCmd.Parameters.Add(new NpgsqlParameter("FolderId", NpgsqlDbType.Uuid)
                {
                    Value = (object?)folderId ?? DBNull.Value
                });
            }

            await using var reader = await familyCmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var row = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
                for (var i = 0; i < reader.FieldCount; i++)
                    row[reader.GetName(i)] = reader.IsDBNull(i) ? null : reader.GetValue(i);
                rows.Add(row);
            }
        }

        var emailCache = new Dictionary<Guid, string?>();
        var versions = new List<RepositoryItemVersionDto>();
        foreach (var row in rows.Take(MaxVersions))
        {
            var fileName = GetString(row, "FileName") ?? string.Empty;
            if (!string.Equals(
                    RepositoryVersionStrategy.FamilyBaseName(fileName, versionStrategy),
                    baseFileName,
                    StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            if (row.GetValueOrDefault("Id") is not Guid id)
                continue;

            var (versionNumber, versionSource) = ResolveVersionNumber(
                fileName, hasFileVersion ? row.GetValueOrDefault("FileVersion") : null);

            versions.Add(new RepositoryItemVersionDto(
                id,
                repositoryId,
                fileName,
                GetString(row, "FileType"),
                ToLong(row.GetValueOrDefault("FileSize")),
                (int?)ToLong(row.GetValueOrDefault("TotalPages")),
                versionNumber,
                versionSource,
                row.GetValueOrDefault("CreatedAtUtc") as DateTime?,
                await ResolveCreatedByAsync(connection, row.GetValueOrDefault("CreatedBy"), emailCache, cancellationToken))
            {
                SecurityFields = ToSecurityFields(row)
            });
        }

        return new RepositoryItemVersionFamilyDto(
            itemId,
            baseFileName,
            versions
                .OrderBy(v => v.VersionNumber)
                .ThenBy(v => v.CreatedAtUtc ?? DateTime.MinValue)
                .ToList());
    }

    private static (int Number, string Source) ResolveVersionNumber(string fileName, object? storedVersion)
    {
        var stored = ToLong(storedVersion);
        if (stored is > 1)
            return ((int)stored.Value, "fileVersion");

        var stem = Path.GetFileNameWithoutExtension(fileName);
        var match = VersionSuffix.Match(stem ?? string.Empty);
        if (match.Success
            && int.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var fromName)
            && fromName > 0)
        {
            return (fromName, "fileName");
        }

        return (1, stored.HasValue ? "fileVersion" : "fileName");
    }

    private static async Task<string?> ResolveCreatedByAsync(
        NpgsqlConnection connection,
        object? createdBy,
        Dictionary<Guid, string?> cache,
        CancellationToken cancellationToken)
    {
        if (createdBy == null)
            return null;

        if (RepositoryUserNameResolver.TryParseUserId(createdBy, out var userId))
        {
            if (!cache.TryGetValue(userId, out var email))
            {
                email = await RepositoryUserNameResolver.ResolveEmailAsync(connection, userId, cancellationToken);
                cache[userId] = email;
            }

            return email;
        }

        var text = createdBy.ToString();
        return string.IsNullOrWhiteSpace(text) ? null : text;
    }

    private static IReadOnlyDictionary<string, string?> ToSecurityFields(Dictionary<string, object?> row)
    {
        var fields = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in row)
        {
            fields[key] = value switch
            {
                null => null,
                DateTime dt => dt.ToString("O", CultureInfo.InvariantCulture),
                IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture),
                _ => value.ToString()
            };
        }

        if (row.GetValueOrDefault("Id") is Guid id)
            fields["ItemId"] = id.ToString("D");
        return fields;
    }

    private static string? GetString(IReadOnlyDictionary<string, object?> row, string key) =>
        row.TryGetValue(key, out var value) ? value?.ToString() : null;

    private static long? ToLong(object? value)
    {
        if (value == null)
            return null;
        try
        {
            return Convert.ToInt64(value, CultureInfo.InvariantCulture);
        }
        catch (Exception ex) when (ex is FormatException or InvalidCastException or OverflowException)
        {
            return null;
        }
    }
}
