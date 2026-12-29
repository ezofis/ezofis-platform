using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Npgsql;

namespace SaaSApp.Api.ErrorCapture;

/// <summary>
/// Builds the PostHog "$exception" event for an unhandled API error.
/// Privacy rules (docs/devops/ERROR-CAPTURE-PLAN.md): never the exception message, never a request body, query string or raw path
/// with record ids, never an email. Only the exception type, method names, the route template, the status, the correlation id
/// and opaque tenant and user ids.
/// </summary>
public static class ErrorEventBuilder
{
    private static readonly Regex IdSegment = new(
        @"/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{3,})(?=/|$)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly string[] OwnNamespaces = { "SaaSApp" };

    public static IReadOnlyDictionary<string, object?> Build(
        Exception exception,
        string? routeTemplate,
        string? fallbackPath,
        string method,
        int status,
        string? correlationId,
        string? tenantId,
        string? userId,
        ErrorCaptureOptions options,
        string? typeOverride = null)
    {
        var inner = Unwrap(exception);
        // typeOverride lets error-watch tell a known condition (a full database) apart from bugs of the same exception type.
        var type = string.IsNullOrWhiteSpace(typeOverride) ? inner.GetType().Name : typeOverride;
        var frames = Frames(inner);
        var top = frames.LastOrDefault(f => (bool)f["in_app"]!) ?? frames.LastOrDefault();
        var route = RouteOf(routeTemplate, fallbackPath);

        var properties = new Dictionary<string, object?>
        {
            ["env"] = options.Env,
            ["source"] = "api",
            ["release"] = string.IsNullOrWhiteSpace(options.Release) ? null : options.Release,
            ["error_type"] = type,
            ["error_route"] = route,
            ["error_method"] = method,
            ["error_status"] = status,
            ["error_frame"] = top is null ? null : (string?)top["function"],
            // The innermost method, often framework code: error_frame alone names only the last method of ours that was passed.
            ["error_origin"] = OriginOf(frames),
            // The five-character PostgreSQL error code (42703 = missing column). Never the database's message.
            ["error_db_code"] = DbCodeOf(exception),
            ["correlation_id"] = correlationId,
            ["tenant_id"] = Opaque(tenantId),
            ["user_id"] = Opaque(userId),
            ["$exception_types"] = new[] { type },
            ["$exception_list"] = new object[]
            {
                new Dictionary<string, object?>
                {
                    ["type"] = type,
                    ["value"] = string.Empty, // the message is never sent
                    ["mechanism"] = new Dictionary<string, object?> { ["handled"] = false, ["type"] = "middleware" },
                    ["stacktrace"] = new Dictionary<string, object?> { ["type"] = "raw", ["frames"] = frames },
                },
            },
            ["$lib"] = "ezofis-api",
            ["$process_person_profile"] = false,
        };
        return properties;
    }

    /// <summary>The route template (<c>/api/forms/{id}</c>); with none, the path with record ids replaced, never the query.</summary>
    public static string RouteOf(string? routeTemplate, string? fallbackPath)
    {
        if (!string.IsNullOrWhiteSpace(routeTemplate))
        {
            return "/" + routeTemplate.TrimStart('/');
        }

        var path = fallbackPath ?? string.Empty;
        var cut = path.IndexOfAny(new[] { '?', '#' });
        if (cut >= 0)
        {
            path = path[..cut];
        }

        return path.Length == 0 ? "/unmatched" : IdSegment.Replace(path, "/:id");
    }

    /// <summary>A short stable code for a tenant or user id. A GUID is kept as is (it is already opaque); anything else is hashed.</summary>
    public static string? Opaque(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        if (Guid.TryParse(value, out _))
        {
            return value;
        }

        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(value));
        return Convert.ToHexString(hash)[..12].ToLowerInvariant();
    }

    // These only rethrow an exception that was thrown elsewhere.
    private static string? OriginOf(List<Dictionary<string, object?>> frames) => frames
        .Select(f => (string)f["function"]!)
        .LastOrDefault(f => !f.StartsWith("System.Runtime.ExceptionServices.", StringComparison.Ordinal)
                            && !f.StartsWith("System.Runtime.CompilerServices.", StringComparison.Ordinal));

    // EF Core and others wrap the database error, so look down the chain.
    private static string? DbCodeOf(Exception? ex)
    {
        for (; ex is not null; ex = ex.InnerException)
        {
            if (ex is PostgresException pg)
            {
                return pg.SqlState;
            }
        }

        return null;
    }

    private static Exception Unwrap(Exception ex)
    {
        while ((ex is AggregateException or TargetInvocationException) && ex.InnerException is not null)
        {
            ex = ex.InnerException;
        }

        return ex;
    }

    // Oldest call first, newest last, the order PostHog expects. Method names only: no file paths or arguments.
    private static List<Dictionary<string, object?>> Frames(Exception ex)
    {
        var frames = new List<Dictionary<string, object?>>();
        var trace = new System.Diagnostics.StackTrace(ex, fNeedFileInfo: false);
        foreach (var frame in trace.GetFrames().Reverse())
        {
            var m = frame.GetMethod();
            if (m is null)
            {
                continue;
            }

            var declaring = m.DeclaringType?.FullName ?? "?";
            frames.Add(new Dictionary<string, object?>
            {
                ["platform"] = "custom",
                ["lang"] = "csharp",
                ["function"] = $"{declaring}.{m.Name}",
                ["module"] = m.Module.Assembly.GetName().Name,
                ["in_app"] = OwnNamespaces.Any(ns => declaring.StartsWith(ns, StringComparison.Ordinal)),
            });
        }

        return frames;
    }
}
