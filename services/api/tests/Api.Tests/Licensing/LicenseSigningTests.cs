using System.Text;
using SaaSApp.Api.Services.Licensing;

namespace SaaSApp.Api.Tests.Licensing;

public sealed class LicenseSigningTests
{
    private static readonly LicenseSigningKey KeyA = Ed25519LicenseSigner.GenerateKey("ezv-test-a");
    private static readonly LicenseSigningKey KeyB = Ed25519LicenseSigner.GenerateKey("ezv-test-b");

    private static Ed25519LicenseSigner Signer(string activeKid, params LicenseSigningKey[] keys) =>
        new(new LicenseSigningOptions { ActiveKid = activeKid, Keys = keys.ToList() });

    private static LicensePayload Sample() => new()
    {
        KeyId = "LK-2026-000123",
        Type = "PLAN_ACTIVATION",
        CustomerId = "CU-1004",
        EntityId = "EN-1004-01",
        Binding = new LicenseBinding { Mode = "CLOUD", TenantId = Guid.Parse("6f1c1d4e-1111-4222-8333-944455556666") },
        Plan = "BUSINESS",
        Users = 40,
        Credits = new LicenseCredits { Amount = null, Mode = "FAIR_USAGE", Cycle = "YEARLY", Expires = new DateOnly(2027, 11, 30) },
        Features = [new LicenseFeatureQty { Code = "SSO_SAML", Qty = 1 }],
        Term = new LicenseTerm { Start = new DateOnly(2026, 12, 1), End = new DateOnly(2027, 11, 30), Coterm = true },
        IssuedAt = new DateTime(2026, 11, 21, 10, 4, 0, DateTimeKind.Utc),
        IssuedBy = "ops.priya",
        ApprovedBy = "ezofis.approver",
    };

    [Fact]
    public void Sign_then_verify_round_trips_payload()
    {
        var signer = Signer(KeyA.Kid, KeyA);
        var expected = Sample();
        var token = signer.Sign(expected);

        var result = signer.Verify(token);

        Assert.True(result.Ok, result.Error);
        Assert.Equal("ezv-test-a", result.Kid);
        Assert.Equal(expected, result.Payload! with { Features = expected.Features });
        Assert.Equal("SSO_SAML", result.Payload!.Features.Single().Code);
        Assert.Equal("FAIR_USAGE", result.Payload.Credits!.Mode);
        Assert.Null(result.Payload.Credits.Amount);
    }

    [Fact]
    public void Header_and_payload_use_spec_field_names()
    {
        var token = Signer(KeyA.Kid, KeyA).Sign(Sample());
        var parts = token.Split('.');
        var header = Encoding.UTF8.GetString(Ed25519LicenseSigner.FromBase64Url(parts[0]));
        var body = Encoding.UTF8.GetString(Ed25519LicenseSigner.FromBase64Url(parts[1]));

        Assert.Contains("\"alg\":\"EdDSA\"", header);
        Assert.Contains("\"kid\":\"ezv-test-a\"", header);
        Assert.Contains("\"key_id\":\"LK-2026-000123\"", body);
        Assert.Contains("\"major_version\":6", body);
        Assert.Contains("\"tenant_id\":\"6f1c1d4e-1111-4222-8333-944455556666\"", body);
        Assert.Contains("\"start\":\"2026-12-01\"", body);
    }

    [Fact]
    public void Tampered_payload_fails()
    {
        var signer = Signer(KeyA.Kid, KeyA);
        var parts = signer.Sign(Sample()).Split('.');
        var forged = Ed25519LicenseSigner.Base64Url(Encoding.UTF8.GetBytes(
            Encoding.UTF8.GetString(Ed25519LicenseSigner.FromBase64Url(parts[1])).Replace("\"users\":40", "\"users\":400")));

        var result = signer.Verify($"{parts[0]}.{forged}.{parts[2]}");

        Assert.False(result.Ok);
        Assert.Equal("Signature check failed.", result.Error);
    }

    [Fact]
    public void Unknown_kid_fails_and_rotated_kid_still_verifies()
    {
        var oldToken = Signer(KeyA.Kid, KeyA).Sign(Sample());

        // After rotation: B signs, A kept as public-only.
        var rotated = Signer(KeyB.Kid, KeyB, new LicenseSigningKey { Kid = KeyA.Kid, PublicKey = KeyA.PublicKey });
        Assert.True(rotated.Verify(oldToken).Ok);
        Assert.True(rotated.Verify(rotated.Sign(Sample())).Ok);

        var stranger = Signer(KeyB.Kid, KeyB);
        Assert.Equal("Unknown signing key.", stranger.Verify(oldToken).Error);
    }

    [Theory]
    [InlineData("")]
    [InlineData("abc")]
    [InlineData("a.b.c")]
    [InlineData("eyJhbGciOiJIUzI1NiJ9.e30.xx")]
    public void Garbage_fails_without_throwing(string token) =>
        Assert.False(Signer(KeyA.Kid, KeyA).Verify(token).Ok);

    [Fact]
    public void Verify_only_server_cannot_sign()
    {
        var verifier = Signer(KeyA.Kid, new LicenseSigningKey { Kid = KeyA.Kid, PublicKey = KeyA.PublicKey });
        Assert.Throws<InvalidOperationException>(() => verifier.Sign(Sample()));
    }

    [Fact]
    public void Mismatched_key_pair_is_rejected_at_startup() =>
        Assert.Throws<InvalidOperationException>(() =>
            Signer(KeyA.Kid, new LicenseSigningKey { Kid = KeyA.Kid, PublicKey = KeyB.PublicKey, PrivateKey = KeyA.PrivateKey }));
}

public sealed class LicenseCodeTests
{
    [Fact]
    public void Generated_code_has_the_expected_shape_and_normalises_to_itself()
    {
        var code = LicenseCodeService.Generate();
        Assert.Matches("^EZV6(-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){4}$", code);
        Assert.Equal(code, LicenseCodeService.Normalize(code));
    }

    [Theory]
    [InlineData(" ezv6 7kq2 m9xd p4tr hb3w ", "EZV6-7KQ2-M9XD-P4TR-HB3W")]
    [InlineData("EZV67KQ2M9XDP4TRHB3W", "EZV6-7KQ2-M9XD-P4TR-HB3W")]
    [InlineData("EZV6-7KQ2-M9XD-P4TR", null)]        // too short
    [InlineData("EZV5-7KQ2-M9XD-P4TR-HB3W", null)]   // wrong prefix
    [InlineData("EZV6-7KQ2-M9XD-P4TR-HB3O", null)]   // O is not in the alphabet
    [InlineData(null, null)]
    public void Normalize(string? input, string? expected) =>
        Assert.Equal(expected, LicenseCodeService.Normalize(input));

    [Fact]
    public void Hash_is_stable_and_depends_on_pepper()
    {
        var a = new LicenseCodeService("pepper-one-0123456789");
        var b = new LicenseCodeService("pepper-two-0123456789");
        const string code = "EZV6-7KQ2-M9XD-P4TR-HB3W";

        Assert.Equal(a.Hash(code), a.Hash(code));
        Assert.NotEqual(a.Hash(code), b.Hash(code));
        Assert.Equal(64, a.Hash(code).Length);
    }

    [Fact]
    public void Short_pepper_is_rejected() =>
        Assert.Throws<InvalidOperationException>(() => new LicenseCodeService("short"));
}

public sealed class LicenseFileTests
{
    [Fact]
    public void Write_then_read_round_trips_a_token()
    {
        var token = new string('a', 150) + "." + new string('b', 90) + "." + new string('c', 86);
        var file = LicenseFile.Write(token);

        Assert.StartsWith(LicenseFile.Begin + "\n", file);
        Assert.EndsWith(LicenseFile.End + "\n", file);
        Assert.All(file.Split('\n').Where(l => !l.StartsWith("-----")), l => Assert.True(l.Length <= 64));
        Assert.Equal(token, LicenseFile.Read(file));
        Assert.Equal(token, LicenseFile.Read(file.Replace("\n", "\r\n")));
    }

    [Theory]
    [InlineData("x.y.z", "x.y.z")]
    [InlineData("-----BEGIN EZOFIS LICENSE-----\nnot a token\n-----END EZOFIS LICENSE-----", null)]
    [InlineData("-----BEGIN EZOFIS LICENSE-----\nx.y.z", null)]
    [InlineData("", null)]
    public void Read_edge_cases(string input, string? expected) =>
        Assert.Equal(expected, LicenseFile.Read(input));
}
