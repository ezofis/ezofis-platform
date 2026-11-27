using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Npgsql;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.Requests;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// N-04 (design <c>docs/architecture/mcp-server-design.md</c> 9.6 and 10.3): a write sent with an <c>Idempotency-Key</c>
/// header to a route the MCP manifest marks <c>idempotency: required</c> (start a request, act, comment, share, …) is run
/// once; a repeat with the same key, by the same person, to the same path gets the first answer back instead of starting a
/// second request. The MCP server sends the header on every write; anyone else may send it too.
/// <list type="bullet">
/// <item>Only successful (2xx) answers are kept, for 24 hours, in the tenant table <c>mcp.idempotency</c>. A failed call
/// keeps nothing, so it can be tried again with the same key.</item>
/// <item>Same key with a different body or query: <c>422 idempotency_key_reused</c>. Same key while the first call still
/// runs: <c>409 idempotency_in_progress</c> (Retry-After 2).</item>
/// <item>A replayed answer carries <c>Idempotency-Replayed: true</c>.</item>
/// <item>Routes not marked, calls without the header, reads and unsigned calls pass through untouched.</item>
/// </list>
/// </summary>
public sealed partial class IdempotencyMiddleware
{
    public const string HeaderName = "Idempotency-Key";
    public const string ReplayedHeader = "Idempotency-Replayed";

    /// <summary>Answers larger than this are not kept (the call is still answered normally).</summary>
    public const int MaxStoredBodyBytes = 1024 * 1024;

    private static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    private readonly RequestDelegate _next;
    private readonly ILogger<IdempotencyMiddleware> _logger;

    public IdempotencyMiddleware(RequestDelegate next, ILogger<IdempotencyMiddleware> logger)
    {
        _next = next;
        _logger = logger;
    }

    public async Task InvokeAsync(
        HttpContext context,
        McpRouteCatalog catalog,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider)
    {
        var request = context.Request;
        if (HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method) || HttpMethods.IsOptions(request.Method)
            || !request.Headers.TryGetValue(HeaderName, out var values))
        {
            await _next(context);
            return;
        }

        var route = catalog.Find(request.Method, context.GetEndpoint());
        if (route is not { IdempotencyRequired: true })
        {
            await _next(context);
            return;
        }

        var key = values.ToString().Trim();
        if (!KeyPattern().IsMatch(key))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            await context.Response.WriteAsJsonAsync(new
            {
                error = "invalid",
                message = $"{HeaderName} must be 1 to 128 letters, digits or - _ . : characters."
            }, context.RequestAborted);
            return;
        }

        var userId = UserId(context.User);
        var tenantId = tenantProvider.GetTenantId();
        var connection = connectionProvider.ConnectionString;
        if (userId is null || tenantId is null || string.IsNullOrWhiteSpace(connection))
        {
            // Not signed in or no organization: the route itself answers (401/400); nothing to remember.
            await _next(context);
            return;
        }

        var ct = context.RequestAborted;
        await TenantScript.EnsureAsync(TenantScript.RequestApiTables, tenantId.Value, connection, ct);

        var path = request.Path.Value ?? "/";
        if (path.Length > 512)
            path = path[..512];
        var hash = await RequestHashAsync(request, ct);
        var store = new Store(connection, key, userId.Value, request.Method.ToUpperInvariant(), path);

        if (!await store.TryBeginAsync(hash, ct))
        {
            var existing = await store.ReadAsync(ct);
            if (existing is null)
            {
                // The first call finished with an error and its row was removed between our insert and read: run now.
                if (!await store.TryBeginAsync(hash, ct))
                {
                    await WriteInProgressAsync(context);
                    return;
                }
            }
            else
            {
                await AnswerExistingAsync(context, existing, hash);
                return;
            }
        }

        await RunAndKeepAsync(context, store);
    }

    private async Task RunAndKeepAsync(HttpContext context, Store store)
    {
        var original = context.Response.Body;
        await using var buffer = new MemoryStream();
        context.Response.Body = buffer;
        var kept = false;
        try
        {
            await _next(context);

            var status = context.Response.StatusCode;
            buffer.Position = 0;
            if (status is >= 200 and < 300 && buffer.Length <= MaxStoredBodyBytes)
            {
                // CancellationToken.None: the call already happened; remember it even if the client went away.
                await store.CompleteAsync(status, context.Response.ContentType, buffer.ToArray(), CancellationToken.None);
                kept = true;
            }
        }
        finally
        {
            context.Response.Body = original;
            if (!kept)
            {
                try
                {
                    await store.ForgetAsync(CancellationToken.None);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Idempotency row for {Method} {Path} could not be removed.", store.Method, store.Path);
                }
            }
        }

        buffer.Position = 0;
        if (buffer.Length > 0)
            await buffer.CopyToAsync(original, context.RequestAborted);
    }

    private static async Task AnswerExistingAsync(HttpContext context, Stored existing, string hash)
    {
        if (!string.Equals(existing.RequestHash, hash, StringComparison.Ordinal))
        {
            context.Response.StatusCode = StatusCodes.Status422UnprocessableEntity;
            await context.Response.WriteAsJsonAsync(new
            {
                error = "idempotency_key_reused",
                message = "This Idempotency-Key was already used for a different call. Use a new key for a new call."
            }, context.RequestAborted);
            return;
        }

        if (existing.Status is not { } status)
        {
            await WriteInProgressAsync(context);
            return;
        }

        context.Response.StatusCode = status;
        context.Response.Headers[ReplayedHeader] = "true";
        if (!string.IsNullOrWhiteSpace(existing.ContentType))
            context.Response.ContentType = existing.ContentType;
        if (existing.Body is { Length: > 0 } body)
            await context.Response.Body.WriteAsync(body, context.RequestAborted);
    }

    private static async Task WriteInProgressAsync(HttpContext context)
    {
        context.Response.StatusCode = StatusCodes.Status409Conflict;
        context.Response.Headers.RetryAfter = "2";
        await context.Response.WriteAsJsonAsync(new
        {
            error = "idempotency_in_progress",
            message = "The first call with this Idempotency-Key is still running. Try again in a moment."
        }, context.RequestAborted);
    }

    /// <summary>SHA-256 of the query string and the body: the same key must always carry the same call.</summary>
    public static async Task<string> RequestHashAsync(HttpRequest request, CancellationToken ct)
    {
        request.EnableBuffering();
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        sha.AppendData(Encoding.UTF8.GetBytes(request.QueryString.Value ?? string.Empty));
        sha.AppendData([0]);
        var chunk = new byte[16 * 1024];
        int read;
        while ((read = await request.Body.ReadAsync(chunk, ct)) > 0)
            sha.AppendData(chunk, 0, read);
        request.Body.Position = 0;
        return Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
    }

    private static Guid? UserId(ClaimsPrincipal user)
    {
        var sub = user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub");
        return Guid.TryParse(sub, out var id) && id != Guid.Empty ? id : null;
    }

    [GeneratedRegex(@"^[A-Za-z0-9_\-.:]{1,128}$")]
    private static partial Regex KeyPattern();

    private sealed record Stored(string RequestHash, int? Status, string? ContentType, byte[]? Body);

    /// <summary>The row of one key, person, method and path in <c>mcp.idempotency</c>.</summary>
    private sealed class Store(string connection, string key, Guid userId, string method, string path)
    {
        public string Method => method;
        public string Path => path;

        /// <summary>True when this call is the first with the key (a running row was added). Rows older than 24 hours count as gone.</summary>
        public async Task<bool> TryBeginAsync(string hash, CancellationToken ct)
        {
            await using var conn = await OpenAsync(ct);
            await using (var expire = new NpgsqlCommand(
                """
                DELETE FROM mcp.idempotency
                 WHERE "Key" = @key AND "UserId" = @user AND "Method" = @method AND "Path" = @path
                   AND "CreatedAtUtc" < now() - @life
                """, conn))
            {
                AddKey(expire);
                expire.Parameters.AddWithValue("@life", Lifetime);
                await expire.ExecuteNonQueryAsync(ct);
            }

            // Now and then, sweep everything that expired (cheap with the CreatedAtUtc index).
            if (Random.Shared.Next(50) == 0)
            {
                await using var sweep = new NpgsqlCommand(
                    """DELETE FROM mcp.idempotency WHERE "CreatedAtUtc" < now() - @life""", conn);
                sweep.Parameters.AddWithValue("@life", Lifetime);
                await sweep.ExecuteNonQueryAsync(ct);
            }

            await using var insert = new NpgsqlCommand(
                """
                INSERT INTO mcp.idempotency ("Key", "UserId", "Method", "Path", "RequestHash")
                VALUES (@key, @user, @method, @path, @hash)
                ON CONFLICT DO NOTHING
                """, conn);
            AddKey(insert);
            insert.Parameters.AddWithValue("@hash", hash);
            return await insert.ExecuteNonQueryAsync(ct) == 1;
        }

        public async Task<Stored?> ReadAsync(CancellationToken ct)
        {
            await using var conn = await OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                """
                SELECT "RequestHash", "Status", "ContentType", "Body" FROM mcp.idempotency
                 WHERE "Key" = @key AND "UserId" = @user AND "Method" = @method AND "Path" = @path
                """, conn);
            AddKey(cmd);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (!await r.ReadAsync(ct))
                return null;
            return new Stored(
                r.GetString(0).Trim(),
                r.IsDBNull(1) ? null : r.GetInt32(1),
                r.IsDBNull(2) ? null : r.GetString(2),
                r.IsDBNull(3) ? null : r.GetFieldValue<byte[]>(3));
        }

        public async Task CompleteAsync(int status, string? contentType, byte[] body, CancellationToken ct)
        {
            await using var conn = await OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                """
                UPDATE mcp.idempotency
                   SET "Status" = @status, "ContentType" = @type, "Body" = @body, "CompletedAtUtc" = now()
                 WHERE "Key" = @key AND "UserId" = @user AND "Method" = @method AND "Path" = @path
                """, conn);
            AddKey(cmd);
            cmd.Parameters.AddWithValue("@status", status);
            cmd.Parameters.AddWithValue("@type", (object?)Truncate(contentType, 200) ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@body", body);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        public async Task ForgetAsync(CancellationToken ct)
        {
            await using var conn = await OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                """
                DELETE FROM mcp.idempotency
                 WHERE "Key" = @key AND "UserId" = @user AND "Method" = @method AND "Path" = @path AND "Status" IS NULL
                """, conn);
            AddKey(cmd);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        private void AddKey(NpgsqlCommand cmd)
        {
            cmd.Parameters.AddWithValue("@key", key);
            cmd.Parameters.AddWithValue("@user", userId);
            cmd.Parameters.AddWithValue("@method", method);
            cmd.Parameters.AddWithValue("@path", path);
        }

        private async Task<NpgsqlConnection> OpenAsync(CancellationToken ct)
        {
            var conn = new NpgsqlConnection(connection);
            await conn.OpenAsync(ct);
            return conn;
        }

        private static string? Truncate(string? value, int max) =>
            value is null || value.Length <= max ? value : value[..max];
    }
}
