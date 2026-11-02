namespace SaaSApp.Api.Options;

/// <summary>
/// How the API reaches the AI gateway's internal staff routes on the agents service.
/// <c>AdminKey</c> must equal the agents' <c>GATEWAY_ADMIN_KEY</c> (24 characters or more). Empty means the staff
/// AI gateway screens answer 503. Set it as an environment secret (<c>AiGateway__AdminKey</c>); never commit a value.
/// </summary>
public sealed class AiGatewayAdminOptions
{
    public const string SectionName = "AiGateway";

    public string AdminKey { get; set; } = string.Empty;

    public int TimeoutSeconds { get; set; } = 10;
}
