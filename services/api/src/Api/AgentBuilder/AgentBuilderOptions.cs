namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// Agent Builder (Phase 2) API settings, section <c>AgentBuilder</c>.
/// <c>Enabled</c> is the master flag; <c>TenantIds</c> is an allow-list (empty = every tenant while enabled).
/// <c>RouteActions</c> is the route -> required-action table: tightening access later is an edit of this table or of role data, never code.
/// </summary>
public sealed class AgentBuilderOptions
{
    public const string SectionName = "AgentBuilder";

    public bool Enabled { get; set; }

    /// <summary>Tenant ids allowed to use Agent Builder. Empty means all tenants (when <see cref="Enabled"/>).</summary>
    public List<string> TenantIds { get; set; } = new();

    /// <summary>
    /// Shared key the agents service expects (<c>X-Gateway-Key</c>, its <c>GATEWAY_ADMIN_KEY</c>). Empty falls back to
    /// <c>AiGateway:AdminKey</c>. Environment secret only (<c>AgentBuilder__GatewayKey</c>); never commit a value.
    /// </summary>
    public string GatewayKey { get; set; } = string.Empty;

    public int TimeoutSeconds { get; set; } = 30;

    /// <summary>
    /// The EZOFIS tenant where agents are built and tested, and released from to every client tenant (<see cref="AgentReleaseService"/>).
    /// Empty = releases are off. Set per environment (<c>AgentBuilder__ReleaseSourceTenantId</c>).
    /// </summary>
    public string ReleaseSourceTenantId { get; set; } = string.Empty;

    /// <summary>
    /// Route key -> comma-separated actions the caller must hold ALL of (empty text = any signed-in user). Keys are the constants in
    /// <see cref="AgentBuilderRoutes"/>. Configuration binds over these defaults key by key
    /// (<c>AgentBuilder__RouteActions__runs.full=view,manage</c>).
    /// </summary>
    public Dictionary<string, string> RouteActions { get; set; } = new(AgentBuilderRoutes.DefaultActions.Concat(AgentBuilderLifecycleRoutes.DefaultActions), StringComparer.OrdinalIgnoreCase);

    public bool IsTenantAllowed(Guid tenantId) =>
        TenantIds.Count == 0
        || TenantIds.Any(t => Guid.TryParse(t?.Trim(), out var id) && id == tenantId);

    /// <summary>
    /// The allow-list exactly as the engine reads it (<c>AgentBuilderFlag</c>): the bound list, else the comma-separated value of
    /// <c>AgentBuilder:TenantIds</c> (an app setting like <c>id1,id2</c>), with entries that hold several ids split too.
    /// </summary>
    public static List<string> ReadTenantIds(IEnumerable<string?>? bound, string? csv)
    {
        var list = (bound ?? Array.Empty<string?>())
            .SelectMany(t => (t ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .ToList();
        if (list.Count == 0 && !string.IsNullOrWhiteSpace(csv))
            list = csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
        return list;
    }

    /// <summary>The actions a route needs (all of them), from <see cref="RouteActions"/>; unknown route = <c>manage</c> (closed by default).</summary>
    public IReadOnlyList<string> RequiredActions(string routeKey)
    {
        if (!RouteActions.TryGetValue(routeKey, out var text))
            return new[] { "manage" };
        return (text ?? string.Empty)
            .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Select(a => a.ToLowerInvariant())
            .Distinct()
            .ToList();
    }
}

/// <summary>Route keys of <c>AgentBuilder:RouteActions</c> and their defaults (contracts/agent-builder/dotnet-endpoints.md).</summary>
public static class AgentBuilderRoutes
{
    public const string AgentsList = "agents.list";
    public const string AgentVersions = "agents.versions";
    public const string VersionSummary = "versions.summary";
    public const string TestFiles = "test-files";
    public const string TestRuns = "test-runs";
    public const string RunGet = "runs.get";
    public const string RunGetFull = "runs.full";
    public const string Publish = "publish";
    public const string Rollback = "rollback";
    public const string MappingSuggest = "mapping.suggest";
    public const string MappingValidate = "mapping.validate";
    // Draft / save control plane (P4-0, contracts/agent-builder/draft-api.md). Reading returns instructions, skills and rules text, so it needs edit.
    public const string DraftsRead = "drafts.read";
    public const string DraftsWrite = "drafts.write";
    public const string DraftsSettings = "drafts.settings";
    // Edit scope (contracts/agent-builder/workflow-copy-api.md): the workflow's own copy of an agent. Promote also needs an Admin or staff.
    public const string CopiesRead = "copies.read";
    public const string CopiesWrite = "copies.write";
    public const string CopiesPromote = "copies.promote";
    // Agents module settings and publish rules (contracts/agent-builder/settings-api.md). Everyone who can view reads the rules; changing them is manage.
    public const string SettingsRead = "settings.read";
    public const string SettingsWrite = "settings.write";
    public const string PolicyRead = "policy.read";
    public const string PolicyWrite = "policy.write";
    // One agent's own model (contracts/agent-builder/agent-model-api.md). Changing it also needs an Admin or staff, checked in code: a model costs money.
    public const string ModelRead = "model.read";
    public const string ModelWrite = "model.write";
    public const string StaffRoleSplit = "staff.role-split";
    // Use it (contracts/agent-builder/use-api.md): start a workflow with the agent, add it to a workflow, where it is used. The two writes also
    // need the workflow create/edit right (policy Admin), checked in code.
    public const string UseNewWorkflow = "use.new-workflow";
    public const string UseAttach = "use.attach";
    public const string UseWhereUsed = "use.where-used";

    public static readonly IReadOnlyDictionary<string, string> DefaultActions = new Dictionary<string, string>
    {
        [AgentsList] = "view",
        [AgentVersions] = "view",
        [VersionSummary] = "view",
        [TestFiles] = "create",
        [TestRuns] = "create",
        [RunGet] = "view",
        [RunGetFull] = "view,manage",
        // Agents module decision 2: anyone who may edit may publish and go back to a version, once the evaluation gate passes (it still applies).
        [Publish] = "edit",
        [Rollback] = "edit",
        [MappingSuggest] = "edit",
        [MappingValidate] = "edit",
        [DraftsRead] = "edit",
        [DraftsWrite] = "edit",
        [DraftsSettings] = "manage",
        [CopiesRead] = "edit",
        [CopiesWrite] = "edit",
        [CopiesPromote] = "edit",
        [SettingsRead] = "view",
        [SettingsWrite] = "manage",
        [PolicyRead] = "manage",
        [PolicyWrite] = "manage",
        [ModelRead] = "view",
        [ModelWrite] = "manage",
        [StaffRoleSplit] = "manage",
        [UseNewWorkflow] = "view",
        [UseAttach] = "view",
        [UseWhereUsed] = "view",
    };
}
