using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using MailKit;
using MailKit.Net.Imap;
using MailKit.Search;
using MailKit.Security;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Sign-in details of an IMAP mailbox, as saved in the connector's ConfigJson.</summary>
public sealed record ImapSettings(string Host, int Port, string Username, string Password)
{
    public const string ProviderCode = "IMAP";

    /// <summary>Reads <c>{ host, port, username, password }</c> (password already decrypted).</summary>
    public static ImapSettings? Parse(string? configJson)
    {
        if (ConnectorJson.TryParseObject(configJson) is not { } obj)
            return null;

        var host = obj["host"]?.GetValue<string>();
        var username = obj["username"]?.GetValue<string>();
        var password = obj["password"]?.GetValue<string>();
        if (string.IsNullOrWhiteSpace(host) || string.IsNullOrWhiteSpace(username) || string.IsNullOrEmpty(password))
            return null;

        var port = obj["port"] is { } value && int.TryParse(value.ToString(), out var parsed) ? parsed : 993;
        return new ImapSettings(host.Trim(), port, username.Trim(), password);
    }

    public string ToConfigJson() =>
        JsonSerializer.Serialize(new { host = Host, port = Port, username = Username, password = Password });

    /// <summary>The password never appears in logs or error text.</summary>
    public override string ToString() => $"IMAP {Username} at {Host}:{Port}";
}

/// <summary>A new email in an IMAP inbox. <see cref="Id"/> is "uidValidity-uid".</summary>
public sealed record ImapMessageRef(string Id, string Subject, string From, DateTime ReceivedAtUtc, bool IsUnread);

/// <summary>
/// Reads an IMAP inbox. The server name is typed by a tenant user, so every connection is encrypted, limited to the
/// IMAP ports and refused for addresses inside our own network.
/// </summary>
public static class ImapMailboxClient
{
    private const int TimeoutMs = 30_000;
    private const int MaxMessageBytes = 25 * 1024 * 1024;

    public static bool IsAllowedPort(int port) => port is 993 or 143;

    /// <summary>False for loopback, private, link-local and other addresses that are not on the public internet.</summary>
    public static bool IsPublicAddress(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
            address = address.MapToIPv4();
        if (IPAddress.IsLoopback(address))
            return false;

        var bytes = address.GetAddressBytes();
        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            return bytes[0] switch
            {
                0 or 10 or 127 => false,
                100 => bytes[1] is < 64 or > 127, // carrier-grade NAT
                169 => bytes[1] != 254,           // link-local, cloud metadata
                172 => bytes[1] is < 16 or > 31,
                192 => !(bytes[1] == 168 || (bytes[1] == 0 && bytes[2] == 0)),
                198 => bytes[1] is not (18 or 19),
                168 => !(bytes[1] == 63 && bytes[2] == 129 && bytes[3] == 16), // Azure platform address
                >= 224 => false,
                _ => true,
            };
        }

        // Only global unicast (2000::/3) for IPv6.
        return (bytes[0] & 0xE0) == 0x20;
    }

    /// <summary>Signs in and opens the inbox; throws with a plain message when that fails.</summary>
    public static Task TestAsync(ImapSettings settings, CancellationToken cancellationToken) =>
        WithInboxAsync(settings, FolderAccess.ReadOnly, _ => Task.FromResult(true), cancellationToken);

    /// <summary>The newest <paramref name="maxResults"/> emails of the inbox.</summary>
    public static Task<IReadOnlyList<ImapMessageRef>> ListAsync(
        ImapSettings settings, int maxResults, bool unreadOnly, CancellationToken cancellationToken) =>
        WithInboxAsync<IReadOnlyList<ImapMessageRef>>(settings, FolderAccess.ReadOnly, async inbox =>
        {
            var found = await inbox.SearchAsync(unreadOnly ? SearchQuery.NotSeen : SearchQuery.All, cancellationToken);
            var newest = found.OrderByDescending(u => u.Id).Take(Math.Max(1, maxResults)).ToList();
            if (newest.Count == 0)
                return [];

            var summaries = await inbox.FetchAsync(
                newest,
                MessageSummaryItems.UniqueId | MessageSummaryItems.InternalDate
                    | MessageSummaryItems.Envelope | MessageSummaryItems.Flags,
                cancellationToken);
            return summaries
                .Select(s => new ImapMessageRef(
                    MessageId(inbox.UidValidity, s.UniqueId.Id),
                    s.Envelope?.Subject ?? string.Empty,
                    s.Envelope?.From?.ToString() ?? string.Empty,
                    (s.InternalDate ?? DateTimeOffset.UtcNow).UtcDateTime,
                    s.Flags?.HasFlag(MessageFlags.Seen) != true))
                .OrderByDescending(m => m.ReceivedAtUtc)
                .ToList();
        }, cancellationToken);

    /// <summary>The whole email as .eml bytes. Reading it does not mark it as read.</summary>
    public static Task<byte[]> GetRawAsync(ImapSettings settings, string messageId, CancellationToken cancellationToken) =>
        WithInboxAsync(settings, FolderAccess.ReadOnly, async inbox =>
        {
            var uid = UidOf(inbox, messageId);
            var summaries = await inbox.FetchAsync([uid], MessageSummaryItems.Size, cancellationToken);
            if (summaries.Count == 0)
                throw new InvalidOperationException("The email is no longer in the inbox.");
            if (summaries[0].Size > MaxMessageBytes)
                throw new InvalidOperationException("The email is larger than 25 MB.");

            await using var source = await inbox.GetStreamAsync(uid, string.Empty, cancellationToken);
            using var buffer = new MemoryStream();
            await source.CopyToAsync(buffer, cancellationToken);
            return buffer.ToArray();
        }, cancellationToken);

    public static Task MarkReadAsync(ImapSettings settings, string messageId, CancellationToken cancellationToken) =>
        WithInboxAsync(settings, FolderAccess.ReadWrite, async inbox =>
        {
            await inbox.AddFlagsAsync(UidOf(inbox, messageId), MessageFlags.Seen, true, cancellationToken);
            return true;
        }, cancellationToken);

    public static string MessageId(uint uidValidity, uint uid) => $"imap-{uidValidity}-{uid}";

    public static bool TryParseMessageId(string? messageId, out uint uidValidity, out uint uid)
    {
        uidValidity = 0;
        uid = 0;
        var parts = (messageId ?? string.Empty).Split('-');
        return parts.Length == 3
            && parts[0] == "imap"
            && uint.TryParse(parts[1], out uidValidity)
            && uint.TryParse(parts[2], out uid)
            && uid > 0;
    }

    private static UniqueId UidOf(IMailFolder inbox, string messageId)
    {
        if (!TryParseMessageId(messageId, out var uidValidity, out var uid) || uidValidity != inbox.UidValidity)
            throw new InvalidOperationException("The email is no longer in the inbox.");
        return new UniqueId(uid);
    }

    private static async Task<T> WithInboxAsync<T>(
        ImapSettings settings,
        FolderAccess access,
        Func<IMailFolder, Task<T>> work,
        CancellationToken cancellationToken)
    {
        if (!IsAllowedPort(settings.Port))
            throw new InvalidOperationException("Use IMAP port 993 (SSL) or 143 (STARTTLS).");

        using var client = new ImapClient { Timeout = TimeoutMs };
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeoutMs);

            var socket = await OpenSocketAsync(settings.Host, settings.Port, timeout.Token);
            await client.ConnectAsync(
                socket,
                settings.Host,
                settings.Port,
                settings.Port == 993 ? SecureSocketOptions.SslOnConnect : SecureSocketOptions.StartTls,
                timeout.Token);
            await client.AuthenticateAsync(settings.Username, settings.Password, timeout.Token);
            await client.Inbox.OpenAsync(access, timeout.Token);

            var result = await work(client.Inbox);
            await client.DisconnectAsync(true, cancellationToken);
            return result;
        }
        catch (AuthenticationException)
        {
            throw new InvalidOperationException(
                "The mail server did not accept the sign-in. Check the user name and password (many providers need an app password).");
        }
        catch (SslHandshakeException)
        {
            throw new InvalidOperationException("A secure connection to the mail server could not be made.");
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new InvalidOperationException("The mail server did not answer in time.");
        }
        catch (Exception ex) when (ex is SocketException or IOException or NotSupportedException or ProtocolException or CommandException)
        {
            throw new InvalidOperationException("Could not read the mailbox. Check the IMAP server name and port.");
        }
    }

    /// <summary>
    /// Connects to an address checked here, not to the name, so a DNS answer that changes in between cannot point
    /// the connection inside our network.
    /// </summary>
    private static async Task<Socket> OpenSocketAsync(string host, int port, CancellationToken cancellationToken)
    {
        var addresses = await Dns.GetHostAddressesAsync(host, cancellationToken);
        if (addresses.Length == 0 || !addresses.All(IsPublicAddress))
            throw new InvalidOperationException("This mail server address is not allowed.");

        var socket = new Socket(SocketType.Stream, ProtocolType.Tcp);
        try
        {
            await socket.ConnectAsync(addresses, port, cancellationToken);
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }
}
