using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Which connector fields are secrets, and how they are encrypted, masked, kept on update and migrated. Values are made at run time.</summary>
public sealed class ConnectorSecretRulesTests
{
    private static ConnectorSecretProtector NewProtector(bool withKey = true) => new(
        new ConfigurationBuilder()
            .AddInMemoryCollection(withKey
                ? new Dictionary<string, string?> { ["ConnectorSecrets:Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)) }
                : new Dictionary<string, string?>())
            .Build(),
        NullLogger<ConnectorSecretProtector>.Instance);

    private static string Fake(string label) => label + "-" + Guid.NewGuid().ToString("N");

    private static string Json(params (string Name, object? Value)[] fields) =>
        JsonSerializer.Serialize(fields.ToDictionary(f => f.Name, f => f.Value));

    private static JsonObject Parse(string? json) => (JsonObject)JsonNode.Parse(json!)!;

    public static IEnumerable<object[]> SecretNames() =>
        new[]
        {
            "apiKey", "api_key", "bearerToken", "token", "accessToken", "refreshToken", "secret", "clientSecret",
            "password", "privateKey", "serviceAccountKey", "webhookSecret", "dbPassword", "hmacSecret", "passphrase"
        }.Select(n => new object[] { n });

    public static IEnumerable<object[]> PlainNames() =>
        new[] { "host", "bucket", "tokenUrl", "tokenEndpoint", "apiBaseUrl", "username", "port", "passwordPolicy", "odataService" }
            .Select(n => new object[] { n });

    [Theory]
    [MemberData(nameof(SecretNames))]
    public void SecretFields_AreEncryptedOnWrite_AndRevealedForServerUse(string name)
    {
        var protector = NewProtector();
        var value = Fake("val");

        var stored = ConnectorConfigSecrets.ProtectForStorage(Json((name, value), ("host", "h.example.com")), null, protector)!;

        Assert.DoesNotContain(value, stored);
        Assert.StartsWith(ConnectorSecretProtector.Prefix, Parse(stored)[name]!.GetValue<string>());
        Assert.Equal("h.example.com", Parse(stored)["host"]!.GetValue<string>());
        Assert.Equal(value, Parse(ConnectorConfigSecrets.Reveal(stored, protector))[name]!.GetValue<string>());
    }

    [Theory]
    [MemberData(nameof(PlainNames))]
    public void OtherFields_AreNotTouched(string name)
    {
        var protector = NewProtector();
        var json = Json((name, "some value"));

        Assert.Equal(json, ConnectorConfigSecrets.ProtectForStorage(json, null, protector));
        Assert.Equal(json, ConnectorConfigSecrets.MaskForResponse(json));
    }

    [Fact]
    public void NestedAndArrayFields_AreCovered()
    {
        var protector = NewProtector();
        var token = Fake("tok");
        var incoming = $$"""{"live":{"purchaseOrderLookupUrl":"https://gw.example.com","bearerToken":"{{token}}"},"hooks":[{"url":"https://x.example.com","signingSecret":"{{token}}"}]}""";

        var stored = ConnectorConfigSecrets.ProtectForStorage(incoming, null, protector)!;

        Assert.DoesNotContain(token, stored);
        var shown = ConnectorConfigSecrets.MaskForResponse(stored)!;
        Assert.Contains("https://gw.example.com", shown);
        Assert.Equal(ConnectorConfigSecrets.Mask, Parse(shown)["live"]!["bearerToken"]!.GetValue<string>());
        Assert.Equal(ConnectorConfigSecrets.Mask, Parse(shown)["hooks"]![0]!["signingSecret"]!.GetValue<string>());
        Assert.Equal(new[] { "live.bearerToken", "hooks[0].signingSecret" }, ConnectorConfigSecrets.ListSetSecrets(stored).ToArray());
        Assert.Equal(token, Parse(ConnectorConfigSecrets.Reveal(stored, protector))["live"]!["bearerToken"]!.GetValue<string>());
    }

    [Fact]
    public void PlainValuesWithoutThePrefix_StillRead()
    {
        var protector = NewProtector();
        var value = Fake("old");
        var plain = Json(("apiKey", value));

        Assert.Equal(plain, ConnectorConfigSecrets.Reveal(plain, protector));
        // and a connector read with no key at all keeps working
        Assert.Equal(plain, ConnectorConfigSecrets.Reveal(plain, NewProtector(withKey: false)));
    }

    [Fact]
    public void WithNoKey_ValuesAreStoredAsSent_AndTheSaveDoesNotFail()
    {
        var protector = NewProtector(withKey: false);
        var json = Json(("apiKey", Fake("v")), ("host", "h"));

        Assert.Equal(json, ConnectorConfigSecrets.ProtectForStorage(json, null, protector));
    }

    [Fact]
    public void Responses_MaskTheValue_ButNotAnEmptyOne()
    {
        var protector = NewProtector();
        var stored = ConnectorConfigSecrets.ProtectForStorage(Json(("apiKey", Fake("v")), ("password", ""), ("host", "h")), null, protector);

        var shown = Parse(ConnectorConfigSecrets.MaskForResponse(stored));

        Assert.Equal(ConnectorConfigSecrets.Mask, shown["apiKey"]!.GetValue<string>());
        Assert.Equal("", shown["password"]!.GetValue<string>());
        Assert.Equal(new[] { "apiKey" }, ConnectorConfigSecrets.ListSetSecrets(stored).ToArray());
    }

    [Fact]
    public void Responses_MaskAnythingStoredEncrypted_EvenUnderAnUnlistedName()
    {
        var protector = NewProtector();
        var odd = Json(("customCredential", protector.Protect(Fake("v"))));

        Assert.Equal(ConnectorConfigSecrets.Mask, Parse(ConnectorConfigSecrets.MaskForResponse(odd))["customCredential"]!.GetValue<string>());
    }

    [Fact]
    public void PlaceholderRoundTrip_KeepsTheStoredValue_AndANewValueReplacesIt()
    {
        var protector = NewProtector();
        var first = Fake("one");
        var stored = ConnectorConfigSecrets.ProtectForStorage(Json(("apiKey", first), ("host", "a")), null, protector);

        // what the browser got, edited (host) and sent back unchanged for the secret
        var shown = ConnectorConfigSecrets.MaskForResponse(stored)!;
        var edited = Parse(shown);
        edited["host"] = "b";
        var kept = ConnectorConfigSecrets.ProtectForStorage(edited.ToJsonString(), stored, protector);
        var omitted = ConnectorConfigSecrets.ProtectForStorage(Json(("host", "c")), stored, protector);

        foreach (var json in new[] { kept, omitted })
            Assert.Equal(first, Parse(ConnectorConfigSecrets.Reveal(json, protector))["apiKey"]!.GetValue<string>());
        Assert.Equal("b", Parse(kept)["host"]!.GetValue<string>());

        var second = Fake("two");
        var replaced = ConnectorConfigSecrets.ProtectForStorage(Json(("apiKey", second)), stored, protector);
        Assert.Equal(second, Parse(ConnectorConfigSecrets.Reveal(replaced, protector))["apiKey"]!.GetValue<string>());

        // cleared on purpose
        var cleared = ConnectorConfigSecrets.ProtectForStorage(Json(("apiKey", "")), stored, protector);
        Assert.Equal("", Parse(cleared)["apiKey"]!.GetValue<string>());
    }

    [Fact]
    public void PlaceholderWithNothingStored_DropsTheField()
    {
        var protector = NewProtector();
        var stored = ConnectorConfigSecrets.ProtectForStorage(Json(("apiKey", ConnectorConfigSecrets.Mask), ("host", "h")), null, protector);

        Assert.False(Parse(stored).ContainsKey("apiKey"));
    }

    [Fact]
    public void NestedPlaceholder_KeepsTheNestedStoredValue()
    {
        var protector = NewProtector();
        var token = Fake("tok");
        var stored = ConnectorConfigSecrets.ProtectForStorage(
            new JsonObject { ["live"] = new JsonObject { ["bearerToken"] = token } }.ToJsonString(), null, protector);
        var shown = ConnectorConfigSecrets.MaskForResponse(stored)!;

        var kept = ConnectorConfigSecrets.ProtectForStorage(shown, stored, protector);

        Assert.Equal(token, Parse(ConnectorConfigSecrets.Reveal(kept, protector))["live"]!["bearerToken"]!.GetValue<string>());
    }

    [Fact]
    public void ProviderOverrides_CanAddAndExcludeNames()
    {
        var protector = NewProtector();
        var rules = new ConnectorSecretRules(extraSecretNames: new[] { "pin" }, excludedNames: new[] { "tokenName", "password" });
        var json = Json(("pin", Fake("p")), ("password", "visible"), ("apiKey", Fake("k")));

        var stored = ConnectorConfigSecrets.ProtectForStorage(json, null, protector, rules)!;

        Assert.StartsWith(ConnectorSecretProtector.Prefix, Parse(stored)["pin"]!.GetValue<string>());
        Assert.Equal("visible", Parse(stored)["password"]!.GetValue<string>());
        Assert.StartsWith(ConnectorSecretProtector.Prefix, Parse(stored)["apiKey"]!.GetValue<string>());
    }

    [Fact]
    public void NotAJsonObject_IsStoredUnchanged()
    {
        var protector = NewProtector();

        Assert.Equal("not json", ConnectorConfigSecrets.ProtectForStorage("not json", null, protector));
        Assert.Null(ConnectorConfigSecrets.ProtectForStorage(null, null, protector));
        Assert.Equal("not json", ConnectorConfigSecrets.MaskForResponse("not json"));
    }

    // ------------------------------------------------------------------ migration

    private sealed class FakeStore : IConnectorConfigStore
    {
        public readonly Dictionary<Guid, (string Provider, string? Json)> Rows = new();
        public Func<Guid, string>? ChangeBeforeWrite;

        public Task<IReadOnlyList<ConnectorConfigRow>> ListAsync(CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ConnectorConfigRow>>(Rows.Select(r => new ConnectorConfigRow(r.Key, r.Value.Provider, r.Value.Json)).ToList());

        public Task<bool> TryReplaceAsync(Guid id, string expectedJson, string newJson, CancellationToken cancellationToken)
        {
            if (ChangeBeforeWrite != null)
                Rows[id] = (Rows[id].Provider, ChangeBeforeWrite(id));
            if (Rows[id].Json != expectedJson)
                return Task.FromResult(false);
            Rows[id] = (Rows[id].Provider, newJson);
            return Task.FromResult(true);
        }
    }

    private static (FakeStore Store, Guid Sftp, Guid Sap, Guid Done, string Password, string Token) Seed(ConnectorSecretProtector protector)
    {
        var store = new FakeStore();
        var (sftp, sap, done) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var password = Fake("pw");
        var token = Fake("tok");
        store.Rows[sftp] = ("SFTP", Json(("host", "h.example.com"), ("password", password)));
        store.Rows[sap] = ("SAP", $$"""{"apiBaseUrl":"https://s.example.com","live":{"bearerToken":"{{token}}"},"clientSecret":"{{Fake("cs")}}"}""");
        store.Rows[done] = ("GCP", Json(("bucket", "b"), ("serviceAccountKey", protector.Protect(Fake("key")))));
        return (store, sftp, sap, done, password, token);
    }

    [Fact]
    public async Task Migration_DryRun_CountsAndWritesNothing()
    {
        var protector = NewProtector();
        var (store, sftp, sap, done, password, _) = Seed(protector);
        var before = store.Rows.ToDictionary(r => r.Key, r => r.Value.Json);

        var result = await new ConnectorSecretMigrationService(protector).RunAsync(store, apply: false);

        Assert.False(result.Applied);
        Assert.True(result.KeyConfigured);
        Assert.Equal(3, result.ConnectorsScanned);
        Assert.Equal(2, result.ConnectorsWithPlainSecrets);
        Assert.Equal(3, result.PlainSecretFields);
        Assert.Equal(0, result.FieldsEncrypted);
        Assert.Equal(
            new[] { ("SAP", 1, 2), ("SFTP", 1, 1) },
            result.ByProvider.Select(p => (p.ProviderCode, p.Connectors, p.Fields)).ToArray());
        Assert.All(store.Rows, r => Assert.Equal(before[r.Key], r.Value.Json));
        // the result carries counts only
        Assert.DoesNotContain(password, JsonSerializer.Serialize(result));
        _ = (sftp, sap, done);
    }

    [Fact]
    public async Task Migration_Apply_EncryptsPlainFields_AndIsSafeToRepeat()
    {
        var protector = NewProtector();
        var (store, sftp, sap, done, password, token) = Seed(protector);
        var service = new ConnectorSecretMigrationService(protector);

        var first = await service.RunAsync(store, apply: true);
        var afterFirst = store.Rows.ToDictionary(r => r.Key, r => r.Value.Json);
        var second = await service.RunAsync(store, apply: true);

        Assert.True(first.Applied);
        Assert.Equal(3, first.FieldsEncrypted);
        Assert.DoesNotContain(password, store.Rows[sftp].Json!);
        Assert.DoesNotContain(token, store.Rows[sap].Json!);
        Assert.Equal(password, Parse(ConnectorConfigSecrets.Reveal(store.Rows[sftp].Json, protector))["password"]!.GetValue<string>());
        Assert.Equal(token, Parse(ConnectorConfigSecrets.Reveal(store.Rows[sap].Json, protector))["live"]!["bearerToken"]!.GetValue<string>());
        Assert.Equal("https://s.example.com", Parse(store.Rows[sap].Json)["apiBaseUrl"]!.GetValue<string>());

        Assert.Equal(0, second.PlainSecretFields);
        Assert.Equal(0, second.FieldsEncrypted);
        Assert.All(store.Rows, r => Assert.Equal(afterFirst[r.Key], r.Value.Json));
        _ = done;
    }

    [Fact]
    public async Task Migration_WithNoKey_ReportsButNeverWrites()
    {
        var withKey = NewProtector();
        var (store, _, _, _, _, _) = Seed(withKey);
        var before = store.Rows.ToDictionary(r => r.Key, r => r.Value.Json);

        var result = await new ConnectorSecretMigrationService(NewProtector(withKey: false)).RunAsync(store, apply: true);

        Assert.False(result.KeyConfigured);
        Assert.False(result.Applied);
        Assert.Equal(3, result.PlainSecretFields);
        Assert.All(store.Rows, r => Assert.Equal(before[r.Key], r.Value.Json));
    }

    [Fact]
    public async Task Migration_SkipsARowEditedWhileItRuns()
    {
        var protector = NewProtector();
        var (store, sftp, _, _, _, _) = Seed(protector);
        var edited = Json(("host", "edited.example.com"), ("password", Fake("newer")));
        store.ChangeBeforeWrite = id => id == sftp ? edited : store.Rows[id].Json!;

        var result = await new ConnectorSecretMigrationService(protector).RunAsync(store, apply: true);

        Assert.Equal(1, result.ConnectorsSkippedChanged);
        Assert.Equal(edited, store.Rows[sftp].Json);
    }

    // ------------------------------------------------------------------ readers

    [Fact]
    public void ReaderPath_AdapterSettingsStayReadable_WhenSecretsAreEncrypted()
    {
        // The OAuth/SAP helpers read non-secret settings (apiBaseUrl, odataService, samplePurchaseOrders) from a
        // stored ConfigJson; encrypting the secret fields next to them must not change what they see.
        var protector = NewProtector();
        var incoming = $$"""{"apiBaseUrl":"https://s.example.com","odataService":"API_PO","mode":"sample","samplePurchaseOrders":[{"po_number":"PO-1","vendor":"Contoso Trading","total":10,"currency":"USD","lines":[{"description":"Item","qty":1,"unit_price":10,"amount":10}]}],"bearerToken":"{{Fake("t")}}"}""";

        var stored = ConnectorConfigSecrets.ProtectForStorage(incoming, null, protector, "SAP");
        var forServer = ConnectorConfigSecrets.Reveal(stored, protector);
        var forBrowser = ConnectorConfigSecrets.MaskForResponse(stored, "SAP");

        Assert.True(SapSamplePurchaseOrderResolver.TryResolve(forBrowser, "PO-1", out var po, out _));
        Assert.NotNull(po);
        Assert.Equal("https://s.example.com", Parse(forServer)["apiBaseUrl"]!.GetValue<string>());
        Assert.Equal("API_PO", Parse(forServer)["odataService"]!.GetValue<string>());
        Assert.DoesNotContain("enc:v1:", forBrowser);
    }
}
