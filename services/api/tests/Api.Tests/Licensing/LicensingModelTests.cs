using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Tests.Licensing;

/// <summary>EF mapping of the License Module tables must match scripts/2026-11-23_license_module.sql (+ 2026-11-25_license_billing.sql).</summary>
public sealed class LicensingModelTests
{
    private static IModel BuildModel()
    {
        var options = new DbContextOptionsBuilder<CatalogDbContext>()
            .UseNpgsql("Host=localhost;Database=none")
            .Options;
        using var db = new CatalogDbContext(options);
        return db.Model;
    }

    private static string ReadScript()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !File.Exists(Path.Combine(dir.FullName, "scripts", "2026-11-23_license_module.sql")))
            dir = dir.Parent;
        Assert.NotNull(dir);
        // The base script plus the later license scripts (Stripe billing tables).
        return File.ReadAllText(Path.Combine(dir!.FullName, "scripts", "2026-11-23_license_module.sql"))
               + "\n" + File.ReadAllText(Path.Combine(dir.FullName, "scripts", "2026-11-25_license_billing.sql"));
    }

    [Fact]
    public void Every_license_table_and_column_exists_in_the_sql_script()
    {
        var sql = ReadScript();
        var entities = BuildModel().GetEntityTypes()
            .Where(t => t.GetSchema() is "license_authority" or "license")
            .ToList();
        Assert.Equal(13, entities.Count); // 11 + Stripe billing (2)

        foreach (var entity in entities)
        {
            var table = entity.GetTableName()!;
            var schema = entity.GetSchema()!;
            var start = sql.IndexOf($"CREATE TABLE IF NOT EXISTS {schema}.{table} (", StringComparison.Ordinal);
            Assert.True(start >= 0, $"missing table {schema}.{table}");
            var body = sql[start..sql.IndexOf("\n);", start, StringComparison.Ordinal)];
            var id = StoreObjectIdentifier.Table(table, schema);
            foreach (var prop in entity.GetProperties())
            {
                var col = prop.GetColumnName(id)!;
                Assert.Matches($@"\n\s+{col}\s", body);
            }
        }
    }

    [Theory]
    [InlineData("TenantId", "tenant_id")]
    [InlineData("ActivationWindowEnd", "activation_window_end")]
    [InlineData("Id", "id")]
    public void Snake_case(string input, string expected) =>
        Assert.Equal(expected, CatalogDbContext.ToSnakeCase(input));
}
