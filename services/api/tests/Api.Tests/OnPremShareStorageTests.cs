using System.Text;
using SaaSApp.Repository.Infrastructure.Storage.Share;
using Xunit;

namespace SaaSApp.Api.Tests;

public sealed class OnPremShareStorageTests
{
    [Theory]
    [InlineData(@"\\fileserver01\Finance\AP", "fileserver01", "Finance", "AP")]
    [InlineData(@"\\nas01\ap-invoices", "nas01", "ap-invoices", "")]
    [InlineData("//nas01/share/a/b", "nas01", "share", "a/b")]
    [InlineData("smb://10.0.0.5/docs/in", "10.0.0.5", "docs", "in")]
    public void Smb_path_splits_into_host_share_and_folder(string path, string host, string share, string folder)
    {
        var settings = ShareSettings.Parse($$"""{"protocol":"smb","path":{{Json(path)}}}""");

        Assert.Equal(ShareProtocol.Smb, settings.Protocol);
        Assert.Equal(host, settings.Host);
        Assert.Equal(share, settings.ShareName);
        Assert.Equal(folder, settings.BasePath);
        Assert.Equal(ShareSettings.SmbPort, settings.Port);
    }

    [Theory]
    [InlineData("sftp", "sftp://files.company.com/finance/ap", "files.company.com", 22, "finance/ap")]
    [InlineData("sftp", "files.company.com:2222/finance", "files.company.com", 2222, "finance")]
    [InlineData("ftp", "ftp://files.company.com/finance/ap", "files.company.com", 21, "finance/ap")]
    [InlineData("ftp", "ftp://files.company.com:2121", "files.company.com", 2121, "")]
    public void Url_path_uses_default_port_unless_given(string protocol, string path, string host, int port, string folder)
    {
        var settings = ShareSettings.Parse($$"""{"protocol":"{{protocol}}","path":{{Json(path)}}}""");

        Assert.Equal(host, settings.Host);
        Assert.Equal(port, settings.Port);
        Assert.Equal(folder, settings.BasePath);
    }

    [Fact]
    public void Hidden_characters_from_a_copied_path_are_dropped()
    {
        var settings = ShareSettings.Parse($$"""{"protocol":"smb","path":{{Json("\u202A\\\\localhost\\D$\\Test Path on premise ")}}}""");

        Assert.Equal("localhost", settings.Host);
        Assert.Equal("D$", settings.ShareName);
        Assert.Equal("Test Path on premise", settings.BasePath);
    }

    [Fact]
    public void Account_is_ignored_when_impersonation_is_off()
    {
        var settings = ShareSettings.Parse("""{"protocol":"sftp","path":"sftp://h/x","impersonate":false,"username":"u","password":"p"}""");

        Assert.Null(settings.Username);
        Assert.Null(settings.Password);
    }

    [Fact]
    public void Account_is_read_when_impersonating()
    {
        var settings = ShareSettings.Parse("""{"protocol":"smb","path":"\\\\srv\\s","impersonate":true,"domain":"CORP","username":"svc","password":"p"}""");

        Assert.Equal("CORP", settings.Domain);
        Assert.Equal("svc", settings.Username);
        Assert.Equal("p", settings.Password);
    }

    [Theory]
    [InlineData("""{"protocol":"smb"}""")]
    [InlineData("""{"protocol":"smb","path":"\\\\onlyserver"}""")]
    [InlineData("""{"protocol":"webdav","path":"x"}""")]
    public void Bad_settings_give_a_message(string json) =>
        Assert.Throws<InvalidOperationException>(() => ShareSettings.Parse(json));

    [Fact]
    public void Resolve_puts_files_under_the_share_folder()
    {
        var settings = ShareSettings.Parse("""{"protocol":"smb","path":"\\\\srv\\Finance\\AP"}""");

        Assert.Equal("AP/archive/Invoices/INV-1.pdf", settings.Resolve(null, "archive/Invoices/INV-1.pdf"));
        Assert.Equal("AP/sub/archive/x.pdf", settings.Resolve("sub", "archive/x.pdf"));
    }

    [Fact]
    public void Cipher_round_trips_any_range()
    {
        var cipher = new ShareFileCipher("test-secret");
        var plain = Enumerable.Range(0, 5000).Select(i => (byte)(i * 7)).ToArray();

        using var encrypted = new MemoryStream();
        cipher.EncryptingStream(new MemoryStream(plain)).CopyTo(encrypted, 333);
        var stored = encrypted.ToArray();

        Assert.Equal(plain.Length + ShareFileCipher.HeaderLength, stored.Length);
        Assert.True(ShareFileCipher.IsProtected(stored));
        Assert.NotEqual(plain, stored[ShareFileCipher.HeaderLength..]);

        var header = stored[..ShareFileCipher.HeaderLength];
        foreach (var (offset, length) in new[] { (0, 5000), (5, 11), (16, 16), (1000, 1777), (4990, 10) })
        {
            var chunk = stored.AsSpan(ShareFileCipher.HeaderLength + offset, length).ToArray();
            cipher.Decrypt(header, chunk, offset);
            Assert.Equal(plain.AsSpan(offset, length).ToArray(), chunk);
        }
    }

    [Fact]
    public void Plain_files_are_not_seen_as_protected() =>
        Assert.False(ShareFileCipher.IsProtected(Encoding.UTF8.GetBytes("%PDF-1.7 hello world, plain")));

    private static string Json(string value) => System.Text.Json.JsonSerializer.Serialize(value);
}
