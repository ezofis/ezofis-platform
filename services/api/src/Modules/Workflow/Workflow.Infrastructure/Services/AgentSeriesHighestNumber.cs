using System.Text.RegularExpressions;
using Npgsql;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Read-only: the highest number already issued under a series name on a tenant's tickets, found as <c>NAME-123456</c> in the ticket form data of
/// every workflow (inbox, sent and completed tables). Used to start a new series after the numbers the tenant already uses.
/// </summary>
public static class AgentSeriesHighestNumber
{
    private static readonly Regex SafeName = new("^[A-Za-z0-9_]{1,32}$", RegexOptions.Compiled);

    /// <summary>Null when no ticket holds such a number. Numbers longer than 15 digits are ignored.</summary>
    public static async Task<long?> FindAsync(string connectionString, string seriesName, CancellationToken cancellationToken = default)
    {
        if (!SafeName.IsMatch(seriesName))
            throw new ArgumentException("The series name may hold letters, digits and underscores only.", nameof(seriesName));
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var tables = new List<string>();
        await using (var list = new NpgsqlCommand(
            """
            SELECT table_name FROM information_schema.columns
            WHERE table_schema = 'workflow' AND column_name = 'form_data'
              AND (table_name LIKE 'inbox\_%' OR table_name LIKE 'sent\_%' OR table_name LIKE 'completed\_%')
            """, connection))
        await using (var reader = await list.ExecuteReaderAsync(cancellationToken))
            while (await reader.ReadAsync(cancellationToken))
                tables.Add(reader.GetString(0));

        long? highest = null;
        foreach (var table in tables)
        {
            // The table name comes from information_schema (not from a caller) and is quoted; the series name is a bound regex pattern.
            var sql = $"""
                SELECT max(m[1]::bigint) FROM (
                    SELECT regexp_matches(form_data, @Pattern, 'g') AS m FROM workflow."{table.Replace("\"", "\"\"")}"
                    WHERE form_data IS NOT NULL
                ) x
                """;
            await using var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 120 };
            cmd.Parameters.AddWithValue("@Pattern", $@"\m{seriesName}-([0-9]{{1,15}})\M");
            var value = await cmd.ExecuteScalarAsync(cancellationToken);
            if (value is long n && (highest is null || n > highest))
                highest = n;
        }

        return highest;
    }
}
