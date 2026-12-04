using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Workflow.Application.Forms.Design;

namespace SaaSApp.Api.Services;

/// <summary>
/// Content-hash ETags for whole-object writes (MCP design N-12): the read answers <c>ETag</c>, the write takes an optional
/// <c>If-Match</c> and answers <c>409 stale_etag</c> when the object changed since. Without <c>If-Match</c> nothing changes,
/// so the web app is unaffected. Hash only what a person edits: no run counters, token times or viewer rights.
/// </summary>
public static class ContentEtag
{
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Locks = new(StringComparer.Ordinal);

    public static string Of(object content) =>
        Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(content, content.GetType())))[..32];

    public static void Set(ControllerBase controller, string etag)
    {
        if (controller.ControllerContext.HttpContext is { } http)
            http.Response.Headers.ETag = $"\"{etag}\"";
    }

    public static string? IfMatch(ControllerBase controller)
    {
        var value = controller.ControllerContext.HttpContext?.Request.Headers.IfMatch.FirstOrDefault();
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    /// <summary>The 409 when <paramref name="ifMatch"/> no longer names <paramref name="current"/>; else null.</summary>
    public static IActionResult? Stale(string ifMatch, string current) =>
        FormDesignDocument.Matches(ifMatch, current)
            ? null
            : new ConflictObjectResult(new
            {
                error = "stale_etag",
                message = "Someone changed it since you read it. Read it again, apply your change to the new version and send its etag.",
                etag = current,
            });

    /// <summary>
    /// Holds writers that send <c>If-Match</c> for one object in this process between the check and the save. Not across
    /// instances, and writers without <c>If-Match</c> are not held.
    /// </summary>
    public static async Task<IDisposable> LockAsync(string key, CancellationToken ct)
    {
        var gate = Locks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        return new Release(gate);
    }

    private sealed class Release(SemaphoreSlim gate) : IDisposable
    {
        public void Dispose() => gate.Release();
    }
}
