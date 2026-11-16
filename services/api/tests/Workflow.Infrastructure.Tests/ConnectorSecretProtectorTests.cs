using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ConnectorSecretProtectorTests
{
    private static string NewKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static ConnectorSecretProtector Create(string? key, params string[] previousKeys)
    {
        var values = new Dictionary<string, string?> { ["ConnectorSecrets:Key"] = key };
        for (var i = 0; i < previousKeys.Length; i++)
            values[$"ConnectorSecrets:PreviousKeys:{i}"] = previousKeys[i];
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(values).Build();
        return new ConnectorSecretProtector(configuration, NullLogger<ConnectorSecretProtector>.Instance);
    }

    [Fact]
    public void Protect_ThenUnprotect_RoundTrips_AndHidesTheValue()
    {
        var protector = Create(NewKey());

        var stored = protector.Protect("ya29.access-token");

        Assert.StartsWith(ConnectorSecretProtector.Prefix, stored);
        Assert.DoesNotContain("access-token", stored);
        Assert.Equal("ya29.access-token", protector.Unprotect(stored));
    }

    [Fact]
    public void Protect_UsesAFreshNonceEachTime()
    {
        var protector = Create(NewKey());
        Assert.NotEqual(protector.Protect("same"), protector.Protect("same"));
    }

    [Fact]
    public void PlainValues_FromBeforeEncryption_AreReadAsTheyAre()
    {
        var protector = Create(NewKey());
        Assert.Equal("legacy-plain-token", protector.Unprotect("legacy-plain-token"));
        Assert.Null(protector.Unprotect(null));
    }

    [Fact]
    public void WithoutAKey_NothingIsEncrypted()
    {
        var protector = Create(null);
        Assert.False(protector.IsEnabled);
        Assert.Equal("token", protector.Protect("token"));
    }

    [Fact]
    public void AlreadyProtectedValues_AreNotEncryptedTwice()
    {
        var protector = Create(NewKey());
        var once = protector.Protect("token");
        Assert.Equal(once, protector.Protect(once));
    }

    [Fact]
    public void PreviousKeys_StillDecrypt_AfterKeyRotation()
    {
        var oldKey = NewKey();
        var stored = Create(oldKey).Protect("refresh-token");

        var rotated = Create(NewKey(), oldKey);

        Assert.Equal("refresh-token", rotated.Unprotect(stored));
    }

    [Fact]
    public void WrongKey_FailsLoudly()
    {
        var stored = Create(NewKey()).Protect("refresh-token");
        var other = Create(NewKey());

        var ex = Assert.Throws<InvalidOperationException>(() => other.Unprotect(stored));
        Assert.Contains("ConnectorSecrets:Key", ex.Message);
    }

    [Fact]
    public void KeyOfTheWrongSize_IsRejectedAtStartup()
    {
        Assert.Throws<InvalidOperationException>(() => Create(Convert.ToBase64String(new byte[16])));
    }
}
