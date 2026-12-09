using System.Xml.Linq;
using Microsoft.AspNetCore.DataProtection.Repositories;
using Npgsql;

namespace SaaSApp.Api.Services;

/// <summary>
/// Keeps the ASP.NET Data Protection keys in the catalog database (catalog."DataProtectionKeys"),
/// so every API instance and every redeploy reads the same keys. Without it each container makes its own
/// keys on start, and anything protected before (such as authenticator secrets) can no longer be read.
/// </summary>
public sealed class CatalogDataProtectionKeyRepository : IXmlRepository
{
    private readonly string _connectionString;
    private readonly object _schemaLock = new();
    private bool _schemaEnsured;

    public CatalogDataProtectionKeyRepository(string connectionString)
    {
        _connectionString = connectionString;
    }

    public IReadOnlyCollection<XElement> GetAllElements()
    {
        using var connection = Open();
        using var cmd = new NpgsqlCommand(
            """SELECT "Xml" FROM catalog."DataProtectionKeys" ORDER BY "Id";""", connection);
        using var reader = cmd.ExecuteReader();
        var elements = new List<XElement>();
        while (reader.Read())
            elements.Add(XElement.Parse(reader.GetString(0)));
        return elements;
    }

    public void StoreElement(XElement element, string friendlyName)
    {
        using var connection = Open();
        using var cmd = new NpgsqlCommand(
            """
            INSERT INTO catalog."DataProtectionKeys" ("FriendlyName", "Xml")
            VALUES (@name, @xml)
            ON CONFLICT ("FriendlyName") DO NOTHING;
            """,
            connection);
        cmd.Parameters.AddWithValue("name", friendlyName);
        cmd.Parameters.AddWithValue("xml", element.ToString(SaveOptions.DisableFormatting));
        cmd.ExecuteNonQuery();
    }

    private NpgsqlConnection Open()
    {
        var connection = new NpgsqlConnection(_connectionString);
        connection.Open();
        EnsureSchema(connection);
        return connection;
    }

    private void EnsureSchema(NpgsqlConnection connection)
    {
        if (_schemaEnsured)
            return;
        lock (_schemaLock)
        {
            if (_schemaEnsured)
                return;
            using var cmd = new NpgsqlCommand(EnsureSchemaSql, connection) { CommandTimeout = 120 };
            cmd.ExecuteNonQuery();
            _schemaEnsured = true;
        }
    }

    private const string EnsureSchemaSql = """
        CREATE SCHEMA IF NOT EXISTS catalog;

        CREATE TABLE IF NOT EXISTS catalog."DataProtectionKeys" (
            "Id"            bigint GENERATED ALWAYS AS IDENTITY CONSTRAINT "PK_DataProtectionKeys" PRIMARY KEY,
            "FriendlyName"  varchar(256) NOT NULL,
            "Xml"           text NOT NULL,
            "CreatedAtUtc"  timestamptz NOT NULL DEFAULT ((NOW() AT TIME ZONE 'utc'))
        );

        CREATE UNIQUE INDEX IF NOT EXISTS "IX_DataProtectionKeys_FriendlyName"
            ON catalog."DataProtectionKeys" ("FriendlyName");
        """;
}
