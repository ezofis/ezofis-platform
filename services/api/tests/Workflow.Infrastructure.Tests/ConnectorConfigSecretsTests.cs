using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ConnectorConfigSecretsTests
{
    private static readonly ConnectorSecretProtector Protector = new(
        new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectorSecrets:Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
            })
            .Build(),
        NullLogger<ConnectorSecretProtector>.Instance);

    private const string Key = """{"client_email":"sa@p.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----x"}""";

    [Fact]
    public void ServiceAccountKey_IsEncryptedAtRest_AndRevealedForServerUse()
    {
        var incoming = JsonSerializer.Serialize(new { bucket = "docs", serviceAccountKey = Key });

        var stored = ConnectorConfigSecrets.ProtectForStorage(incoming, null, Protector)!;

        Assert.DoesNotContain("PRIVATE KEY", stored);
        Assert.Contains("\"bucket\":\"docs\"", stored);
        var revealed = ConnectorConfigSecrets.Reveal(stored, Protector)!;
        using var doc = JsonDocument.Parse(revealed);
        Assert.Equal(Key, doc.RootElement.GetProperty("serviceAccountKey").GetString());
    }

    [Fact]
    public void Responses_ShowTheSecretMasked()
    {
        var stored = ConnectorConfigSecrets.ProtectForStorage(
            JsonSerializer.Serialize(new { bucket = "docs", serviceAccountKey = Key }), null, Protector);

        var shown = ConnectorConfigSecrets.MaskForResponse(stored)!;

        Assert.Contains(ConnectorConfigSecrets.Mask, shown);
        Assert.DoesNotContain("enc:v1:", shown);
    }

    [Fact]
    public void SendingTheMaskBack_KeepsTheStoredKey()
    {
        var stored = ConnectorConfigSecrets.ProtectForStorage(
            JsonSerializer.Serialize(new { bucket = "docs", serviceAccountKey = Key }), null, Protector);

        var updated = ConnectorConfigSecrets.ProtectForStorage(
            JsonSerializer.Serialize(new { bucket = "new-bucket", serviceAccountKey = ConnectorConfigSecrets.Mask }), stored, Protector);
        var leftOut = ConnectorConfigSecrets.ProtectForStorage(
            JsonSerializer.Serialize(new { bucket = "other" }), stored, Protector);

        foreach (var json in new[] { updated, leftOut })
        {
            using var doc = JsonDocument.Parse(ConnectorConfigSecrets.Reveal(json, Protector)!);
            Assert.Equal(Key, doc.RootElement.GetProperty("serviceAccountKey").GetString());
        }
    }

    [Fact]
    public void OtherConnectors_ConfigIsLeftAlone()
    {
        // SAP keeps clientSecret in ConfigJson and reads it directly; the Python SFTP agent reads ConfigJson too.
        const string sap = """{"baseUrl":"https://sap.example","clientSecret":"s3cret","host":"sftp"}""";

        Assert.Equal(sap, ConnectorConfigSecrets.ProtectForStorage(sap, null, Protector));
        Assert.Equal(sap, ConnectorConfigSecrets.MaskForResponse(sap));
        Assert.Equal("not json", ConnectorConfigSecrets.ProtectForStorage("not json", null, Protector));
    }
}
