using System.Security.Cryptography;
using System.Text;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>Content hash of the stored designer JSON (design N-12). The same value is the <c>ETag</c> of a workflow read.</summary>
public static class WorkflowDesignETag
{
    public static string Of(string? workflowJson) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(workflowJson ?? string.Empty))).ToLowerInvariant()[..32];

    /// <summary>The value of an <c>If-Match</c> header without quotes or a weak marker; null when absent.</summary>
    public static string? FromHeader(string? ifMatch)
    {
        var value = ifMatch?.Trim();
        if (string.IsNullOrEmpty(value))
            return null;
        if (value.StartsWith("W/", StringComparison.Ordinal))
            value = value[2..];
        return value.Trim('"');
    }

    public static bool Matches(string given, string? workflowJson) =>
        given == "*" || string.Equals(given, Of(workflowJson), StringComparison.OrdinalIgnoreCase);
}
