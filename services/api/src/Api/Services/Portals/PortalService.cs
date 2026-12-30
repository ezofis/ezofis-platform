using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using SaaSApp.Api.Configuration;

namespace SaaSApp.Api.Services.Portals;

public sealed record PortalActor(Guid TenantId, Guid UserId, string? Email);

public sealed class PortalCreateRequest
{
    [JsonPropertyName("name")] public string? Name { get; set; }
    [JsonPropertyName("slug")] public string? Slug { get; set; }
    [JsonPropertyName("audience")] public string? Audience { get; set; }
    [JsonPropertyName("theme")] public JsonObject? Theme { get; set; }
    /// <summary>The web editor's whole settings record. Not offered to coding assistants.</summary>
    [JsonPropertyName("record")] public JsonObject? Record { get; set; }
}

public sealed class PortalUpdateRequest
{
    [JsonPropertyName("name")] public string? Name { get; set; }
    [JsonPropertyName("slug")] public string? Slug { get; set; }
    [JsonPropertyName("audience")] public string? Audience { get; set; }
    [JsonPropertyName("theme")] public JsonObject? Theme { get; set; }
    [JsonPropertyName("record")] public JsonObject? Record { get; set; }
}

public sealed class PortalPageRequest
{
    [JsonPropertyName("kind")] public string? Kind { get; set; }
    [JsonPropertyName("title")] public string? Title { get; set; }
    [JsonPropertyName("after_page_id")] public string? AfterPageId { get; set; }
    [JsonPropertyName("settings")] public JsonObject? Settings { get; set; }
}

/// <summary>What visitor sign-in, link sharing and lookups read: published portals in the saved record shape.</summary>
public interface IPortalRecords
{
    Task<string?> GetOwnerJsonAsync(Guid tenantId, Guid ownerUserId, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<string>> GetTenantJsonAsync(Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>The owner of the only portal with this number in the organization; null when none or several have it.</summary>
    Task<Guid?> FindOwnerAsync(Guid tenantId, long number, CancellationToken cancellationToken = default);

    /// <summary>The owner of the portal with this key and number in the organization; null when there is none.</summary>
    Task<Guid?> FindOwnerByKeyAsync(Guid tenantId, Guid key, long number, CancellationToken cancellationToken = default);

    /// <summary>The key a visitor must present for this portal; null when its number is still enough.</summary>
    Task<Guid?> RequiredKeyAsync(Guid tenantId, Guid ownerUserId, long number, CancellationToken cancellationToken = default);
}

/// <summary>Portal building (design 9.3). Who may call is decided by the controller; every call is scoped to a tenant.</summary>
public sealed class PortalService : IPortalRecords
{
    private const int MaxPages = 50;
    private const int MaxText = 20_000;
    /// <summary>Record setting: the portal opens only by its key, never by its number. Off on portals made before it.</summary>
    private const string SecureLink = "secureLink";
    private static readonly TimeSpan PreviewFor = TimeSpan.FromHours(1);
    private static readonly string[] Audiences = ["public", "signed_in", "portal_users"];

    private readonly IPortalStore _store;
    private readonly IConfiguration _configuration;
    private readonly TimeProvider _time;

    public PortalService(IPortalStore store, IConfiguration configuration, TimeProvider? time = null)
    {
        _store = store;
        _configuration = configuration;
        _time = time ?? TimeProvider.System;
    }

    // ------------------------------------------------------------------ reads

    public async Task<JsonObject> ListAsync(PortalActor actor, bool mine, bool includeRecord, CancellationToken ct)
    {
        await _store.EnsureMigratedAsync(actor.TenantId, false, ct);
        var rows = await _store.ListAsync(actor.TenantId, mine ? actor.UserId : null, ct);
        var shared = await SharedNumbersAsync(actor.TenantId, ct);
        var portals = new JsonArray();
        foreach (var row in rows)
            portals.Add(Summary(row, includeRecord, shared));
        return new JsonObject { ["portals"] = portals };
    }

    /// <summary>The caller's own published portals and the workflows each one starts (request pages share these links).</summary>
    public async Task<JsonObject> LinksAsync(PortalActor actor, CancellationToken ct)
    {
        await _store.EnsureMigratedAsync(actor.TenantId, false, ct);
        var shared = await SharedNumbersAsync(actor.TenantId, ct);
        var portals = new JsonArray();
        foreach (var row in (await _store.ListAsync(actor.TenantId, actor.UserId, ct)).Where(r => r.IsPublished))
        {
            var ids = new JsonArray();
            foreach (var id in WorkflowIds(ParseRecord(row)))
                ids.Add(id);
            portals.Add(new JsonObject { ["number"] = row.Number, ["name"] = NameOf(row), ["workflow_ids"] = ids, ["url"] = Url(row, shared.Contains(row.Number)) });
        }

        return new JsonObject { ["portals"] = portals };
    }

    public async Task<JsonObject> GetAsync(PortalActor actor, Guid portalId, IPortalWorkflowLookup workflows, CancellationToken ct)
    {
        var row = await RequireAsync(actor.TenantId, portalId, ct);
        var portal = Detail(row, await SharedNumbersAsync(actor.TenantId, ct));
        portal["issues"] = await IssuesAsync(row, workflows, ct);
        return portal;
    }

    public static JsonObject PageKinds() => new()
    {
        ["kinds"] = new JsonArray(
            Kind("start_request", "Start a request", true, "Lets visitors start a workflow.", Schema(("workflow_id", "The workflow (from workflows_list)."))),
            Kind("content", "Text", true, "A titled block of plain text on the portal home.", Schema(("markdown", "The text. Shown as written (no formatting)."))),
            Kind("link", "Link", true, "A titled link on the portal home.", Schema(("url", "An https address."))),
            Kind("request_status", "Request status", false, "Built in: every portal shows the visitor's own requests. Nothing to add.", Schema()),
            Kind("form_entry", "Form entry", false, "Not available yet: portals cannot show a form on its own. Use start_request.", Schema()),
            Kind("documents", "Documents", false, "Not available yet: portals cannot show repository folders.", Schema())),
    };

    private static JsonObject Kind(string kind, string title, bool available, string description, JsonObject schema) =>
        new() { ["kind"] = kind, ["title"] = title, ["available"] = available, ["description"] = description, ["settings_schema"] = schema };

    private static JsonObject Schema(params (string Name, string Description)[] fields)
    {
        var properties = new JsonObject();
        var required = new JsonArray();
        foreach (var (name, description) in fields)
        {
            properties[name] = new JsonObject { ["type"] = "string", ["description"] = description };
            required.Add(name);
        }

        return new JsonObject { ["type"] = "object", ["properties"] = properties, ["required"] = required };
    }

    // ------------------------------------------------------------------ changes

    public async Task<JsonObject> CreateAsync(PortalActor actor, PortalCreateRequest request, CancellationToken ct)
    {
        await _store.EnsureMigratedAsync(actor.TenantId, true, ct);
        var record = request.Record?.DeepClone().AsObject() ?? new JsonObject();
        var name = (request.Name ?? PortalLegacy.Text(record["name"])).Trim();
        if (name.Length is 0 or > 200)
            throw PortalException.Invalid("Give the portal a name of up to 200 characters.");

        var now = _time.GetUtcNow().ToString("O");
        record["name"] = name;
        record["isDeleted"] = false;
        record[SecureLink] = true;
        record["createdAt"] = now;
        record["createdBy"] = actor.UserId.ToString();
        record["createdByEmail"] = actor.Email ?? "";

        var settings = PortalLegacy.Embedded(record, "settingsJson");
        settings["tenantId"] = actor.TenantId.ToString();
        if (request.Theme != null)
            settings["branding"] = request.Theme.DeepClone();
        var audience = request.Audience ?? (settings["loginType"] == null && settings["authentication"] == null ? "public" : null);
        if (audience != null)
            ApplyAudience(settings, audience);
        record["settingsJson"] = settings.ToJsonString();
        if (!record.ContainsKey("contentJson"))
            record["contentJson"] = new JsonObject { ["howItWorks"] = new JsonArray(), ["workflows"] = new JsonArray() }.ToJsonString();

        var existing = await _store.ListAsync(actor.TenantId, null, ct);
        var slug = request.Slug == null
            ? PortalLegacy.UniqueSlug(name, existing.Select(r => r.Slug).ToHashSet(StringComparer.OrdinalIgnoreCase))
            : CheckSlug(request.Slug);

        var row = new PortalRow(Guid.NewGuid(), actor.TenantId, actor.UserId, 0, slug, PortalRow.Draft, "", "[]", 1);
        var stored = await _store.InsertAsync(row, number =>
        {
            record["id"] = number;
            return record.ToJsonString();
        }, ct);
        return await AnswerAsync(stored, ct);
    }

    public async Task<JsonObject> UpdateAsync(PortalActor actor, Guid portalId, string? ifMatch, PortalUpdateRequest request, CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        var record = ParseRecord(row);
        if (request.Record != null)
        {
            // Keys the editor does not send are kept; the link number and who made the portal cannot be changed.
            foreach (var (key, value) in request.Record)
            {
                if (key is "id" or "isDeleted" or "createdAt" or "createdBy" or "createdByEmail")
                    continue;
                record[key] = value?.DeepClone();
            }
        }

        if (request.Name != null)
            record["name"] = request.Name.Trim();
        if (PortalLegacy.Text(record["name"]).Trim().Length is 0 or > 200)
            throw PortalException.Invalid("Give the portal a name of up to 200 characters.");
        if (request.Theme != null || request.Audience != null)
        {
            var settings = PortalLegacy.Embedded(record, "settingsJson");
            if (request.Theme != null)
                settings["branding"] = MergeTheme(settings["branding"] as JsonObject, request.Theme);
            if (request.Audience != null)
                ApplyAudience(settings, request.Audience);
            record["settingsJson"] = settings.ToJsonString();
        }

        StampTenant(record, actor.TenantId);
        record["modifiedAt"] = _time.GetUtcNow().ToString("O");
        record["modifiedBy"] = actor.UserId.ToString();
        record["modifiedByEmail"] = actor.Email;

        return await SaveAsync(row with
        {
            Slug = request.Slug == null ? row.Slug : CheckSlug(request.Slug),
            Record = record.ToJsonString(),
        }, ct);
    }

    public async Task DeleteAsync(PortalActor actor, Guid portalId, string? ifMatch, CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        if (!await _store.UpdateAsync(row, delete: true, ct))
            throw Stale();
    }

    public async Task<JsonObject> AddPageAsync(PortalActor actor, Guid portalId, string? ifMatch, PortalPageRequest request,
        IPortalWorkflowLookup workflows, CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        var pages = Pages(row);
        if (pages.Count >= MaxPages)
            throw PortalException.Invalid($"A portal can have up to {MaxPages} pages.");

        var kind = request.Kind?.Trim() ?? "";
        if (kind is not ("start_request" or "content" or "link"))
            throw new PortalException(400, "kind_not_available", "Pages of this kind cannot be added. See portal_page_kinds.");

        PortalPage page;
        if (kind == "start_request")
        {
            var workflowId = Setting(request.Settings, "workflow_id");
            var info = await workflows.GetAsync(workflowId, ct) ?? throw PortalException.NotFound("Workflow");
            if (pages.Any(p => p.PageId == WorkflowPageId(workflowId)))
                throw new PortalException(409, "page_exists", "This portal already starts that workflow.");
            page = new PortalPage(WorkflowPageId(workflowId), kind, request.Title?.Trim() is { Length: > 0 } t ? t : info.Name,
                new JsonObject { ["workflow_id"] = workflowId });
        }
        else
        {
            page = new PortalPage($"p_{Guid.NewGuid():N}", kind, CheckTitle(request.Title), CheckSettings(kind, request.Settings));
        }

        pages.Insert(PositionAfter(pages, request.AfterPageId), page);
        var answer = await SavePagesAsync(actor, row, pages, ct);
        answer["page"] = PageJson(page);
        return answer;
    }

    public async Task<JsonObject> UpdatePageAsync(PortalActor actor, Guid portalId, string pageId, string? ifMatch, PortalPageRequest request,
        CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        var pages = Pages(row);
        var index = IndexOf(pages, pageId);
        var page = pages[index];
        if (request.Title != null)
            page = page with { Title = CheckTitle(request.Title) };
        if (request.Settings != null)
        {
            if (page.Kind == "start_request")
            {
                if (Setting(request.Settings, "workflow_id") != PortalLegacy.Text(page.Settings["workflow_id"]))
                    throw PortalException.Invalid("To start a different workflow, remove this page and add another.");
            }
            else
            {
                page = page with { Settings = CheckSettings(page.Kind, request.Settings) };
            }
        }

        pages[index] = page;
        var answer = await SavePagesAsync(actor, row, pages, ct);
        answer["page"] = PageJson(page);
        return answer;
    }

    public async Task<JsonObject> RemovePageAsync(PortalActor actor, Guid portalId, string pageId, string? ifMatch, CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        var pages = Pages(row);
        pages.RemoveAt(IndexOf(pages, pageId));
        return await SavePagesAsync(actor, row, pages, ct);
    }

    public async Task<JsonObject> MovePageAsync(PortalActor actor, Guid portalId, string pageId, string? ifMatch, PortalPageRequest request,
        CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        var pages = Pages(row);
        var index = IndexOf(pages, pageId);
        var page = pages[index];
        pages.RemoveAt(index);
        // No after_page_id: to the top.
        pages.Insert(string.IsNullOrEmpty(request.AfterPageId) ? 0 : PositionAfter(pages, request.AfterPageId), page);
        return await SavePagesAsync(actor, row, pages, ct);
    }

    public async Task<JsonObject> ValidateAsync(PortalActor actor, Guid portalId, IPortalWorkflowLookup workflows, CancellationToken ct)
    {
        var issues = await IssuesAsync(await RequireAsync(actor.TenantId, portalId, ct), workflows, ct);
        return new JsonObject { ["ok"] = !issues.Any(IsError), ["issues"] = issues };
    }

    public async Task<JsonObject> PublishAsync(PortalActor actor, Guid portalId, string? ifMatch, bool allowIssues,
        IPortalWorkflowLookup workflows, CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        if (!allowIssues)
        {
            var issues = await IssuesAsync(row, workflows, ct);
            if (issues.Any(IsError))
                throw new PortalException(422, "invalid_portal", "Fix the errors before publishing.", issues);
        }

        return await SaveAsync(row with { State = PortalRow.Published }, ct);
    }

    public async Task<JsonObject> UnpublishAsync(PortalActor actor, Guid portalId, string? ifMatch, CancellationToken ct)
    {
        var row = await RequireCurrentAsync(actor.TenantId, portalId, ifMatch, ct);
        return await SaveAsync(row with { State = PortalRow.Draft }, ct);
    }

    // ------------------------------------------------------------------ preview and the public page

    public async Task<JsonObject> PreviewLinkAsync(PortalActor actor, Guid portalId, CancellationToken ct)
    {
        var row = await RequireAsync(actor.TenantId, portalId, ct);
        var expires = _time.GetUtcNow().Add(PreviewFor);
        var token = $"{expires.ToUnixTimeSeconds()}.{Sign(row.TenantId, row.OwnerUserId, row.Number, expires.ToUnixTimeSeconds())}";
        var url = Url(row, (await SharedNumbersAsync(actor.TenantId, ct)).Contains(row.Number));
        url += $"{(url.Contains('?') ? '&' : '?')}preview={token}";
        return new JsonObject { ["url"] = url, ["expires_at"] = expires.ToString("O") };
    }

    /// <summary>
    /// What the public portal page loads, without sign-in: one published portal (or a draft with a valid preview token).
    /// Who made or changed it is left out.
    /// </summary>
    public async Task<JsonObject?> GetPublicAsync(Guid tenantId, Guid? linkOwnerId, long number, string? preview, CancellationToken ct)
    {
        if (tenantId == Guid.Empty || number <= 0)
            return null;
        await _store.EnsureMigratedAsync(tenantId, false, ct);
        var ownerUserId = linkOwnerId is { } given && given != Guid.Empty ? given : await FindOwnerAsync(tenantId, number, ct);
        if (ownerUserId == null)
            return null;
        var row = (await _store.ListAsync(tenantId, ownerUserId, ct)).FirstOrDefault(r => r.Number == number);
        return row == null || RequiresKey(row) ? null : Public(row, preview);
    }

    /// <summary>The same read by the portal's key, which names the organization too.</summary>
    public async Task<JsonObject?> GetPublicByKeyAsync(Guid key, string? preview, CancellationToken ct)
    {
        var row = key == Guid.Empty ? null : await _store.FindByKeyAsync(key, ct);
        return row == null ? null : Public(row, preview);
    }

    private JsonObject? Public(PortalRow row, string? preview)
    {
        if (!row.IsPublished && !ValidPreview(row, preview))
            return null;

        var record = ParseRecord(row);
        foreach (var key in new[] { "createdBy", "createdByEmail", "modifiedBy", "modifiedByEmail" })
            record.Remove(key);
        // The page sends this as X-Tenant-Id for the visitor, so it is never taken from what was saved.
        StampTenant(record, row.TenantId);
        var pages = new JsonArray();
        foreach (var page in Pages(row).Where(p => p.Kind != "start_request"))
            pages.Add(PageJson(page));
        return new JsonObject { ["record"] = record, ["pages"] = pages };
    }

    private static void StampTenant(JsonObject record, Guid tenantId)
    {
        var settings = PortalLegacy.Embedded(record, "settingsJson");
        settings["tenantId"] = tenantId.ToString();
        record["settingsJson"] = settings.ToJsonString();
    }

    private bool ValidPreview(PortalRow row, string? token)
    {
        var parts = token?.Split('.', 2);
        if (parts is not { Length: 2 } || !long.TryParse(parts[0], out var expires) || expires < _time.GetUtcNow().ToUnixTimeSeconds())
            return false;
        return CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(Sign(row.TenantId, row.OwnerUserId, row.Number, expires)),
            Encoding.ASCII.GetBytes(parts[1]));
    }

    private string Sign(Guid tenantId, Guid ownerUserId, long number, long expires)
    {
        var key = _configuration["Files:LinkSigningKey"] is { Length: > 0 } own ? own : EzofisAuthConfiguration.ResolveSigningKey(_configuration);
        if (string.IsNullOrEmpty(key) || key.Length < 32)
            throw new InvalidOperationException("No signing key is configured for preview links.");
        var mac = HMACSHA256.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes($"portal-preview|{tenantId:N}|{ownerUserId:N}|{number}|{expires}"));
        return Convert.ToHexString(mac).ToLowerInvariant();
    }

    // ------------------------------------------------------------------ records for sign-in, sharing and lookups

    private Task<IReadOnlySet<long>> SharedNumbersAsync(Guid tenantId, CancellationToken ct) =>
        _store.SharedNumbersAsync(tenantId, ct);

    public async Task<Guid?> FindOwnerAsync(Guid tenantId, long number, CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty || number <= 0)
            return null;
        await _store.EnsureMigratedAsync(tenantId, false, cancellationToken);
        var owners = await _store.OwnersOfNumberAsync(tenantId, number, cancellationToken);
        return owners.Count == 1 ? owners[0] : null;
    }

    public async Task<Guid?> FindOwnerByKeyAsync(Guid tenantId, Guid key, long number, CancellationToken cancellationToken = default)
    {
        var row = await _store.FindByKeyAsync(key, cancellationToken);
        return row != null && row.TenantId == tenantId && row.Number == number ? row.OwnerUserId : null;
    }

    public async Task<Guid?> RequiredKeyAsync(Guid tenantId, Guid ownerUserId, long number, CancellationToken cancellationToken = default)
    {
        await _store.EnsureMigratedAsync(tenantId, false, cancellationToken);
        var row = (await _store.ListAsync(tenantId, ownerUserId, cancellationToken)).FirstOrDefault(r => r.Number == number);
        return row != null && RequiresKey(row) ? row.PortalId : null;
    }

    private static bool RequiresKey(PortalRow row) =>
        ParseRecord(row)[SecureLink] is JsonValue value && value.TryGetValue<bool>(out var on) && on;

    public async Task<string?> GetOwnerJsonAsync(Guid tenantId, Guid ownerUserId, CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty || ownerUserId == Guid.Empty)
            return null;
        await _store.EnsureMigratedAsync(tenantId, false, cancellationToken);
        var records = (await _store.ListAsync(tenantId, ownerUserId, cancellationToken)).Where(r => r.IsPublished).Select(r => r.Record).ToList();
        return records.Count == 0 ? null : PortalLegacy.ToBlob(records);
    }

    public async Task<IReadOnlyList<string>> GetTenantJsonAsync(Guid tenantId, CancellationToken cancellationToken = default)
    {
        await _store.EnsureMigratedAsync(tenantId, false, cancellationToken);
        return (await _store.ListAsync(tenantId, null, cancellationToken))
            .Where(r => r.IsPublished)
            .GroupBy(r => r.OwnerUserId)
            .Select(g => PortalLegacy.ToBlob(g.Select(r => r.Record)))
            .ToList();
    }

    // ------------------------------------------------------------------ pages

    internal sealed record PortalPage(string PageId, string Kind, string Title, JsonObject Settings);

    private static string WorkflowPageId(string workflowId) => $"wf_{workflowId.ToLowerInvariant()}";

    private static JsonArray WorkflowEntries(JsonObject record) =>
        PortalLegacy.Embedded(record, "contentJson")["workflows"] as JsonArray ?? new JsonArray();

    private static IReadOnlyList<string> WorkflowIds(JsonObject record)
    {
        var ids = WorkflowEntries(record).OfType<JsonObject>().Select(w => PortalLegacy.Text(w["id"])).Where(i => i is not ("" or "0")).ToList();
        if (ids.Count == 0 && PortalLegacy.Text(record["workflowId"]) is { } single and not ("" or "0"))
            ids.Add(single);
        return ids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    /// <summary>
    /// The workflows of the settings record are the start_request pages (so the web editor and the page tools never
    /// disagree); the pages column holds the order and the content and link pages.
    /// </summary>
    internal static List<PortalPage> Pages(PortalRow row)
    {
        var record = ParseRecord(row);
        var names = WorkflowEntries(record).OfType<JsonObject>()
            .GroupBy(w => PortalLegacy.Text(w["id"]), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => PortalLegacy.Text(g.First()["name"]), StringComparer.OrdinalIgnoreCase);
        var starts = WorkflowIds(record).ToDictionary(WorkflowPageId, id => id);
        var stored = JsonNode.Parse(row.Pages) as JsonArray ?? new JsonArray();

        var pages = new List<PortalPage>();
        foreach (var item in stored.OfType<JsonObject>())
        {
            var pageId = PortalLegacy.Text(item["page_id"]);
            var kind = PortalLegacy.Text(item["kind"]);
            var title = PortalLegacy.Text(item["title"]);
            if (kind == "start_request")
            {
                if (starts.Remove(pageId, out var workflowId))
                    pages.Add(new PortalPage(pageId, kind, title, new JsonObject { ["workflow_id"] = workflowId }));
            }
            else
            {
                pages.Add(new PortalPage(pageId, kind, title, item["settings"]?.DeepClone() as JsonObject ?? new JsonObject()));
            }
        }

        foreach (var (pageId, workflowId) in starts)
        {
            var name = names.GetValueOrDefault(workflowId) is { Length: > 0 } n ? n : workflowId;
            pages.Add(new PortalPage(pageId, "start_request", name, new JsonObject { ["workflow_id"] = workflowId }));
        }

        return pages;
    }

    private Task<JsonObject> SavePagesAsync(PortalActor actor, PortalRow row, List<PortalPage> pages, CancellationToken ct)
    {
        var record = ParseRecord(row);
        var content = PortalLegacy.Embedded(record, "contentJson");
        var existing = (content["workflows"] as JsonArray ?? new JsonArray()).OfType<JsonObject>().ToList();
        var workflows = new JsonArray();
        foreach (var page in pages.Where(p => p.Kind == "start_request"))
        {
            var id = PortalLegacy.Text(page.Settings["workflow_id"]);
            // Keeps what the web editor stored for the workflow (categories, process info).
            var entry = existing.FirstOrDefault(w => string.Equals(PortalLegacy.Text(w["id"]), id, StringComparison.OrdinalIgnoreCase))?.DeepClone().AsObject()
                        ?? new JsonObject
                        {
                            ["id"] = id, ["name"] = page.Title, ["category"] = new JsonArray(), ["categoryFieldId"] = "",
                            ["categoryFieldMasterSync"] = new JsonArray(), ["processInfo"] = new JsonArray(),
                        };
            workflows.Add(entry);
        }

        content["workflows"] = workflows;
        record["contentJson"] = content.ToJsonString();
        record["workflowId"] = workflows.Count > 0 ? workflows[0]!["id"]!.DeepClone() : "";
        record["workflow"] = workflows.Count > 0 ? PortalLegacy.Text(workflows[0]!["name"]) : "";
        record["modifiedAt"] = _time.GetUtcNow().ToString("O");
        record["modifiedBy"] = actor.UserId.ToString();
        record["modifiedByEmail"] = actor.Email;

        var stored = new JsonArray();
        foreach (var page in pages)
            stored.Add(PageJson(page));
        return SaveAsync(row with { Record = record.ToJsonString(), Pages = stored.ToJsonString() }, ct);
    }

    private static JsonObject PageJson(PortalPage page) => new()
    {
        ["page_id"] = page.PageId, ["kind"] = page.Kind, ["title"] = page.Title, ["settings"] = page.Settings.DeepClone(),
    };

    private static int IndexOf(List<PortalPage> pages, string pageId)
    {
        var index = pages.FindIndex(p => p.PageId.Equals(pageId, StringComparison.OrdinalIgnoreCase));
        return index >= 0 ? index : throw PortalException.NotFound("Page");
    }

    private static int PositionAfter(List<PortalPage> pages, string? afterPageId) =>
        string.IsNullOrEmpty(afterPageId) ? pages.Count : IndexOf(pages, afterPageId) + 1;

    private static string Setting(JsonObject? settings, string name) =>
        PortalLegacy.Text(settings?[name]).Trim() is { Length: > 0 } value ? value : throw PortalException.Invalid($"settings.{name} is needed.");

    private static string CheckTitle(string? title) =>
        title?.Trim() is { Length: > 0 and <= 200 } t ? t : throw PortalException.Invalid("Give the page a title of up to 200 characters.");

    private static JsonObject CheckSettings(string kind, JsonObject? settings)
    {
        if (kind == "content")
        {
            var text = Setting(settings, "markdown");
            if (text.Length > MaxText)
                throw PortalException.Invalid($"The text can be up to {MaxText} characters.");
            return new JsonObject { ["markdown"] = text };
        }

        var url = Setting(settings, "url");
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps || url.Length > 2000)
            throw PortalException.Invalid("The link must be an https address.");
        return new JsonObject { ["url"] = url };
    }

    // ------------------------------------------------------------------ audience, issues, shapes

    /// <summary>The audience is the portal's sign-in method, as the web editor stores it.</summary>
    internal static string AudienceOf(JsonObject settings)
    {
        var auth = settings["authentication"] as JsonObject;
        var loginType = PortalLegacy.Text(settings["loginType"]);
        var authType = PortalLegacy.Text(auth?["loginType"]);
        if (loginType == "masterLogin" || (loginType == "" && authType == "MASTER_LOGIN"))
            return "portal_users";
        if (loginType == "applicationLogin" || (loginType == "" && authType == "APPLICATION_LOGIN"))
            return "signed_in";
        return "public";
    }

    private static void ApplyAudience(JsonObject settings, string audience)
    {
        if (!Audiences.Contains(audience))
            throw PortalException.Invalid("audience must be public, signed_in or portal_users.");
        var auth = settings["authentication"]?.DeepClone() as JsonObject ?? new JsonObject();
        var (loginType, authType) = audience switch
        {
            "portal_users" => ("masterLogin", "MASTER_LOGIN"),
            "signed_in" => ("applicationLogin", "APPLICATION_LOGIN"),
            _ => ("emailOtp", "EMAIL_LOGIN"),
        };
        settings["loginType"] = loginType;
        auth["loginType"] = authType;
        if (audience != "portal_users")
        {
            auth["formId"] = 0;
            auth["passwordTypes"] = audience == "signed_in" ? "PASSWORD" : "OTP";
        }

        if (audience == "public")
        {
            auth["signInType"] = false;
            auth["socialLogin"] = new JsonArray();
        }

        settings["authentication"] = auth;
    }

    private static string Reach(string audience) => audience switch
    {
        "portal_users" => "People listed in the portal's master form can sign in.",
        "signed_in" => "People with an account in your organization can sign in.",
        _ => "Anyone with the link can sign in with a code sent to their email.",
    };

    private async Task<JsonArray> IssuesAsync(PortalRow row, IPortalWorkflowLookup workflows, CancellationToken ct)
    {
        var record = ParseRecord(row);
        var settings = PortalLegacy.Embedded(record, "settingsJson");
        var issues = new JsonArray();
        void Add(string severity, string code, string message, string? pageId = null) =>
            issues.Add(new JsonObject { ["severity"] = severity, ["code"] = code, ["message"] = message, ["page_id"] = pageId });

        var starts = Pages(row).Where(p => p.Kind == "start_request").ToList();
        if (starts.Count == 0)
            Add("error", "no_workflow", "The portal starts no workflow. Add a start_request page.");
        foreach (var page in starts)
        {
            var info = await workflows.GetAsync(PortalLegacy.Text(page.Settings["workflow_id"]), ct);
            if (info == null)
                Add("error", "workflow_missing", "The workflow no longer exists.", page.PageId);
            else if (!info.Published)
                Add("error", "workflow_not_published", $"Workflow {info.Name} is not published.", page.PageId);
            else if (AudienceOf(settings) != "signed_in" && !info.AllowsPortalUsers)
                Add("error", "workflow_not_for_portals", $"Workflow {info.Name} does not let portal users start it (start step setting \"Portal Users\").", page.PageId);
        }

        if (AudienceOf(settings) == "portal_users")
        {
            var auth = settings["authentication"] as JsonObject;
            var usernames = auth?["usernameField"] is JsonArray list ? list.Select(PortalLegacy.Text) : [PortalLegacy.Text(auth?["usernameField"])];
            if (PortalLegacy.Text(auth?["formId"]) is "" or "0" || !usernames.Any(u => u.Length > 0))
                Add("error", "master_login_incomplete", "Choose the master form and its username field in Settings > Portals.");
            else if (PortalLegacy.Text(auth?["passwordTypes"]) == "PASSWORD" && PortalLegacy.Text(auth?["passwordField"]).Length == 0)
                Add("error", "master_login_incomplete", "Choose the password field in Settings > Portals.");
        }

        return issues;
    }

    private static bool IsError(JsonNode? issue) => PortalLegacy.Text(issue?["severity"]) == "error";

    private static string CheckSlug(string slug)
    {
        var s = slug.Trim().ToLowerInvariant();
        return s.Length is > 0 and <= 60 && s == PortalLegacy.Slugify(s)
            ? s
            : throw PortalException.Invalid("A slug is up to 60 lower-case letters, digits and single hyphens.");
    }

    private static JsonObject ParseRecord(PortalRow row)
    {
        try
        {
            return JsonNode.Parse(row.Record) as JsonObject ?? new JsonObject();
        }
        catch (JsonException)
        {
            return new JsonObject();
        }
    }

    private static string NameOf(PortalRow row) => PortalLegacy.Text(ParseRecord(row)["name"]);

    private string Url(PortalRow row, bool sharedNumber)
    {
        var baseUrl = _configuration["RepositoryShare:FrontendBaseUrl"]?.Trim().TrimEnd('/');
        if (string.IsNullOrEmpty(baseUrl))
            baseUrl = "https://cloud.ezofis.com";
        if (RequiresKey(row))
            return $"{baseUrl}/portals/{row.PortalId}";
        var url = $"{baseUrl}/portals/{row.Number}?tenantId={row.TenantId}";
        return sharedNumber ? $"{url}&userId={row.OwnerUserId}" : url;
    }

    private JsonObject Summary(PortalRow row, bool includeRecord, IReadOnlySet<long> shared)
    {
        var audience = AudienceOf(PortalLegacy.Embedded(ParseRecord(row), "settingsJson"));
        var summary = new JsonObject
        {
            ["portal_id"] = row.PortalId.ToString(),
            ["number"] = row.Number,
            ["owner_user_id"] = row.OwnerUserId.ToString(),
            ["name"] = NameOf(row),
            ["slug"] = row.Slug,
            ["audience"] = audience,
            ["reach"] = Reach(audience),
            ["state"] = row.State,
            ["live"] = row.IsPublished,
            ["url"] = Url(row, shared.Contains(row.Number)),
            ["etag"] = row.ETag,
        };
        if (includeRecord)
            summary["record"] = ParseRecord(row);
        return summary;
    }

    private JsonObject Detail(PortalRow row, IReadOnlySet<long> shared)
    {
        var portal = Summary(row, includeRecord: false, shared);
        portal["theme"] = ShortTheme(PortalLegacy.Embedded(ParseRecord(row), "settingsJson")["branding"] as JsonObject);
        var pages = new JsonArray();
        foreach (var page in Pages(row))
            pages.Add(PageJson(page));
        portal["pages"] = pages;
        return portal;
    }

    private const string KeptImage = "(image)";

    /// <summary>Logos are stored inline; answers name them instead of repeating the file.</summary>
    private static JsonObject ShortTheme(JsonObject? theme)
    {
        var result = new JsonObject();
        foreach (var (key, value) in theme ?? [])
            result[key] = PortalLegacy.Text(value).StartsWith("data:", StringComparison.OrdinalIgnoreCase) ? KeptImage : value?.DeepClone();
        return result;
    }

    /// <summary>Settings that are not sent stay, and an image named in an answer is not written over the image.</summary>
    private static JsonObject MergeTheme(JsonObject? current, JsonObject changes)
    {
        var result = current?.DeepClone().AsObject() ?? new JsonObject();
        foreach (var (key, value) in changes)
        {
            if (PortalLegacy.Text(value) != KeptImage)
                result[key] = value?.DeepClone();
        }

        return result;
    }

    /// <summary>What every change answers.</summary>
    private async Task<JsonObject> AnswerAsync(PortalRow row, CancellationToken ct)
    {
        var shared = await SharedNumbersAsync(row.TenantId, ct);
        return new JsonObject
        {
            ["portal"] = Detail(row, shared), ["etag"] = row.ETag, ["url"] = Url(row, shared.Contains(row.Number)),
        };
    }

    private async Task<JsonObject> SaveAsync(PortalRow row, CancellationToken ct)
    {
        if (!await _store.UpdateAsync(row, delete: false, ct))
            throw Stale();
        return await AnswerAsync(row with { Version = row.Version + 1 }, ct);
    }

    private async Task<PortalRow> RequireAsync(Guid tenantId, Guid portalId, CancellationToken ct)
    {
        await _store.EnsureMigratedAsync(tenantId, false, ct);
        return await _store.GetAsync(tenantId, portalId, ct) ?? throw PortalException.NotFound();
    }

    private async Task<PortalRow> RequireCurrentAsync(Guid tenantId, Guid portalId, string? ifMatch, CancellationToken ct)
    {
        var row = await RequireAsync(tenantId, portalId, ct);
        var etag = ifMatch?.Trim().Trim('"');
        if (string.IsNullOrEmpty(etag))
            throw new PortalException(428, "etag_required", "Send the etag you read as If-Match.");
        return etag == row.ETag ? row : throw Stale();
    }

    private static PortalException Stale() => new(412, "stale_etag", "The portal changed since you read it. Read it again.");
}
