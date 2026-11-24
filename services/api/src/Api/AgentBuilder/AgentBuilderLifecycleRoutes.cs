namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// Route keys of the Agents module's lifecycle and template routes (contracts/agent-builder/lifecycle-api.md) and their default actions. They
/// are merged into <see cref="AgentBuilderOptions.RouteActions"/>, so tightening is configuration (<c>AgentBuilder__RouteActions__agents.delete=delete,manage</c>).
/// </summary>
public static class AgentBuilderLifecycleRoutes
{
    public const string AgentsOverview = "agents.overview";
    public const string AgentsCreate = "agents.create";
    public const string AgentsImport = "agents.import";
    public const string AgentsExport = "agents.export";
    public const string AgentsUpdate = "agents.update";
    public const string AgentsArchive = "agents.archive";
    public const string AgentsDelete = "agents.delete";
    public const string TemplatesList = "templates.list";
    public const string TemplatesInstall = "templates.install";

    public static readonly IReadOnlyDictionary<string, string> DefaultActions = new Dictionary<string, string>
    {
        [AgentsOverview] = "view",
        [AgentsCreate] = "create",
        [AgentsImport] = "create",
        [AgentsExport] = "export",
        [AgentsUpdate] = "edit",
        [AgentsArchive] = "delete",
        [AgentsDelete] = "delete",
        [TemplatesList] = "view",
        [TemplatesInstall] = "create",
    };
}
