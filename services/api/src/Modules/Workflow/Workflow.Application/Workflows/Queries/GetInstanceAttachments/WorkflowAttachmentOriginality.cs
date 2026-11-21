namespace SaaSApp.Workflow.Application.Workflows.Queries.GetInstanceAttachments;

/// <summary>
/// Marks the "primary" documents of a ticket so the frontend can surface them first: the source .eml of an email ticket and every
/// document a workflow step generated (recorded as <see cref="Contracts.WorkflowAttachmentKind.Generated"/>, whatever it is called).
/// Extracted / supporting files stay <c>isOriginal: false</c>.
/// </summary>
public static class WorkflowAttachmentOriginality
{
    public static bool IsOriginal(string? fileName, string? contentType, bool isGenerated = false) =>
        isGenerated || LooksLikeEml(fileName, contentType) || IsLegacyQuoteDocumentFileName(fileName);

    public static bool LooksLikeEml(string? fileName, string? contentType)
    {
        if (!string.IsNullOrWhiteSpace(fileName)
            && fileName.EndsWith(".eml", StringComparison.OrdinalIgnoreCase))
            return true;

        if (string.IsNullOrWhiteSpace(contentType))
            return false;

        return contentType.Contains("rfc822", StringComparison.OrdinalIgnoreCase)
            || contentType.Contains("message/rfc822", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Only for documents generated before generated attachments were recorded (no row in workflow_generated_attachments):
    /// those can be recognised by their quote file name alone. New documents are marked by where they came from.
    /// </summary>
    public static bool IsLegacyQuoteDocumentFileName(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
            return false;

        var stem = Path.GetFileNameWithoutExtension(fileName);
        var marker = stem.LastIndexOf("_quote_", StringComparison.OrdinalIgnoreCase);
        return marker > 0
            && fileName.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase)
            && int.TryParse(stem[(marker + "_quote_".Length)..], out _);
    }
}
