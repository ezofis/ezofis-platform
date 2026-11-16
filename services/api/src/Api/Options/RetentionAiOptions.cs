namespace SaaSApp.Api.Options;

/// <summary>
/// AI drafting of retention policies (the wizard's "Suggest" button). The agents service only drafts; nothing is
/// saved or turned on by the AI. Off by default: set <c>RetentionAi__Enabled=true</c> where it should be offered.
/// </summary>
public sealed class RetentionAiOptions
{
    public const string SectionName = "RetentionAi";

    public bool Enabled { get; set; }

    /// <summary>
    /// Send a few existing values of text fields that have no fixed options (for example status words) so the
    /// suggested conditions use real values. The model never sees document content or file names.
    /// </summary>
    public bool SendValueSamples { get; set; } = true;

    public int MaxValuesPerField { get; set; } = 15;

    public int TimeoutSeconds { get; set; } = 60;
}
