using SaaSApp.SharedKernel.Audit;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>The <c>Via</c> columns of repository."ItemTimelineEvents" (design N-06): lengths and display text.</summary>
internal static class TimelineVia
{
    internal const int ViaMax = 16;
    internal const int ClientMax = 64;
    internal const int KeyHintMax = 32;

    internal static string? Clip(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        var v = value.Trim();
        return v.Length <= max ? v : v[..max];
    }

    /// <summary>"via MCP (Claude Code, key …a1b2)", or null for events made in the web app.</summary>
    internal static string? Describe(string? via, string? client, string? keyHint) =>
        string.IsNullOrWhiteSpace(via) ? null : new RequestVia(via, client, keyHint).Describe();
}
