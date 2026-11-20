using SaaSApp.Api.Services.Playground;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Tests;

/// <summary>Key format, hashing (must match the SQL backfill), hints, scopes and the per-key rate limit.</summary>
public class PlaygroundApiKeysTests
{
    [Fact]
    public void New_keys_are_random_prefixed_and_long_enough()
    {
        var a = PlaygroundApiKeys.Generate();
        var b = PlaygroundApiKeys.Generate();
        Assert.NotEqual(a, b);
        Assert.Matches("^pg_[0-9a-f]{32}$", a);
    }

    [Fact]
    public void Hash_is_lower_case_hex_sha256_like_the_sql_backfill()
    {
        // Postgres: SELECT encode(sha256(convert_to('abc', 'UTF8')), 'hex')
        Assert.Equal("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", PlaygroundApiKeys.Hash("abc"));
        Assert.Equal(PlaygroundApiKeys.Hash("abc"), PlaygroundApiKeys.Hash("  abc  "));
    }

    [Fact]
    public void Hint_shows_only_the_start_and_end_of_the_key()
    {
        var key = "pg_" + "0123456789abcdef" + "0123456789abcdef"; // fake, built from parts for the secret scanner
        Assert.Equal("pg_012…cdef", PlaygroundApiKeys.Hint(key));
        Assert.DoesNotContain("456789abcdef0123456789ab", PlaygroundApiKeys.Hint(key));
        Assert.Equal("••••", PlaygroundApiKeys.Hint("short"));
    }

    [Theory]
    [InlineData(null, "read")]
    [InlineData("", "read")]
    [InlineData("anything", "read")]
    [InlineData("READ", "read")]
    [InlineData("read-write", "read-write")]
    [InlineData("Write", "read-write")]
    [InlineData("readwrite", "read-write")]
    public void Unknown_scopes_fall_back_to_read_only(string? scope, string expected)
    {
        Assert.Equal(expected, PlaygroundKeyScope.Normalize(scope));
    }

    [Theory]
    [InlineData("read", "GET", true)]
    [InlineData("read", "HEAD", true)]
    [InlineData("read", "OPTIONS", true)]
    [InlineData("read", "POST", false)]
    [InlineData("read", "PUT", false)]
    [InlineData("read", "PATCH", false)]
    [InlineData("read", "DELETE", false)]
    [InlineData("read-write", "POST", true)]
    [InlineData("read-write", "DELETE", true)]
    public void Read_only_keys_can_only_read(string scope, string method, bool allowed)
    {
        Assert.Equal(allowed, PlaygroundKeyScope.Allows(scope, method));
    }

    [Fact]
    public void Rate_limit_counts_each_key_separately()
    {
        using var limiter = new PlaygroundRateLimiter(2, TimeSpan.FromMinutes(1));
        Assert.True(limiter.TryAcquire("a"));
        Assert.True(limiter.TryAcquire("a"));
        Assert.False(limiter.TryAcquire("a"));
        Assert.True(limiter.TryAcquire("b"));
    }

    [Theory]
    [InlineData("CreatePlaygroundApiKeySchema.sql", "KeyHash")]
    [InlineData("CreatePlaygroundApiKeyCatalog.sql", "KeyHash")]
    public void Schema_scripts_are_embedded_and_add_the_hash_column(string script, string column)
    {
        using var stream = typeof(PlaygroundApiKeyService).Assembly.GetManifestResourceStream(script);
        Assert.NotNull(stream);
        using var reader = new StreamReader(stream!);
        var sql = reader.ReadToEnd();
        Assert.Contains($"ADD COLUMN IF NOT EXISTS \"{column}\"", sql);
        Assert.Contains("encode(sha256(convert_to(", sql);
    }
}

public class PlaygroundApiUsageTests
{
    [Theory]
    [InlineData(1, 1)]
    [InlineData(7, 7)]
    [InlineData(90, 90)]
    [InlineData(0, 7)]
    [InlineData(-3, 7)]
    [InlineData(91, 7)]
    [InlineData(10000, 7)]
    public void The_usage_period_is_1_to_90_days(int asked, int used)
    {
        Assert.Equal(used, PlaygroundApiUsage.NormalizeDays(asked));
    }
}
