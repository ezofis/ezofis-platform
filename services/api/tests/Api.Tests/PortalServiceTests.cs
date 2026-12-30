using System.Reflection;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Configuration;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Portals;
using SaaSApp.Security;

namespace SaaSApp.Api.Tests;

/// <summary>Portal building over an in-memory store: migration parsing, pages, publish checks, the public read.</summary>
public sealed class PortalServiceTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Me = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private const string Workflow = "aaaaaaaa-0000-0000-0000-000000000001";
    private const string Other = "aaaaaaaa-0000-0000-0000-000000000002";
    private static readonly PortalActor Actor = new(Tenant, Me, "me@example.com");

    private readonly MemoryStore _store = new();
    private readonly Lookup _workflows = new();
    private readonly Clock _clock = new();

    private PortalService Service() => new(_store, new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
        ["Files:LinkSigningKey"] = new string('k', 40),
        ["RepositoryShare:FrontendBaseUrl"] = "https://web.example.com",
    }).Build(), _clock);

    [Fact]
    public void Only_admins_build_and_only_the_public_read_is_open()
    {
        var type = typeof(PortalsController);
        Assert.Equal(AuthorizationPolicies.Admin, type.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        var open = type.GetMethods().Where(m => m.GetCustomAttribute<AllowAnonymousAttribute>() != null).Select(m => m.Name);
        Assert.Equal([nameof(PortalsController.Public)], open);
        Assert.DoesNotContain(type.GetMethods(), m => m.GetCustomAttribute<AuthorizeAttribute>() != null);
        Assert.Equal(AuthorizationPolicies.TenantUser, typeof(PortalLinksController).GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        Assert.Null(type.Assembly.GetType("SaaSApp.Api.Controllers.PortalJsonController"));
    }

    [Theory]
    [InlineData("""[{"id":1,"name":"A"},{"id":"2","name":"B"},{"id":3,"isDeleted":true},{"id":1,"name":"again"},{"name":"no id"},7]""", "1,2", 3)]
    [InlineData("""{"portals":[{"id":4}]}""", "4", 0)]
    [InlineData("""{"records":[{"id":5}]}""", "5", 0)]
    [InlineData("""{"id":6,"settingsJson":"{}"}""", "6", 0)]
    [InlineData("{}", "", 0)]
    [InlineData("not json", "", 1)]
    public void Reads_every_saved_shape(string blob, string numbers, int skipped)
    {
        var parsed = PortalLegacy.Parse(blob);
        Assert.Equal(numbers, string.Join(",", parsed.Portals.Select(p => p.Number)));
        Assert.Equal(skipped, parsed.Skipped);
    }

    [Fact]
    public void Slugs_are_clean_and_unique()
    {
        var taken = new HashSet<string>();
        Assert.Equal("customer-rfq", PortalLegacy.UniqueSlug("  Customer / RFQ! ", taken));
        Assert.Equal("customer-rfq-2", PortalLegacy.UniqueSlug("Customer RFQ", taken));
        Assert.Equal("portal", PortalLegacy.UniqueSlug("---", taken));
    }

    [Fact]
    public async Task A_new_portal_is_a_draft_that_the_public_cannot_see_until_published()
    {
        var service = Service();
        var created = await OldPortalAsync(service, new PortalCreateRequest { Name = "Vendors" });
        var id = Id(created);

        Assert.Equal("draft", (string)created["portal"]!["state"]!);
        Assert.Equal("public", (string)created["portal"]!["audience"]!);
        Assert.Equal($"https://web.example.com/portals/1?tenantId={Tenant}", (string)created["url"]!);
        Assert.Null(await service.GetPublicAsync(Tenant, Me, 1, null, default));
        Assert.Null(await service.GetOwnerJsonAsync(Tenant, Me));

        var refused = await Assert.ThrowsAsync<PortalException>(() => service.PublishAsync(Actor, id, Tag(created), false, _workflows, default));
        Assert.Equal("invalid_portal", refused.Code);

        var added = await service.AddPageAsync(Actor, id, Tag(created), Start(Workflow), _workflows, default);
        var published = await service.PublishAsync(Actor, id, Tag(added), false, _workflows, default);
        Assert.True((bool)published["portal"]!["live"]!);

        var seen = await service.GetPublicAsync(Tenant, Me, 1, null, default);
        Assert.Equal("Vendors", (string)seen!["record"]!["name"]!);
        Assert.False(seen["record"]!.AsObject().ContainsKey("createdByEmail"));
        Assert.Contains(Workflow, (string)seen["record"]!["contentJson"]!);
        Assert.Null(await service.GetPublicAsync(Guid.NewGuid(), Me, 1, null, default));

        await service.UnpublishAsync(Actor, id, Tag(published), default);
        Assert.Null(await service.GetPublicAsync(Tenant, Me, 1, null, default));
    }

    [Fact]
    public async Task A_link_needs_no_owner_unless_two_owners_have_the_number()
    {
        var service = Service();
        var id = Id(await OldPortalAsync(service, new PortalCreateRequest { Name = "Open" }));
        var url = (string)(await service.PreviewLinkAsync(Actor, id, default))["url"]!;
        var token = url[(url.IndexOf("&preview=", StringComparison.Ordinal) + 9)..];

        Assert.DoesNotContain("userId=", url);
        Assert.NotNull(await service.GetPublicAsync(Tenant, null, 1, token, default));
        Assert.Equal(Me, await service.FindOwnerAsync(Tenant, 1));

        // A second owner's portal with the same number, as older data can have.
        var other = Guid.NewGuid();
        _store.Add(_store.Rows[0] with { PortalId = Guid.NewGuid(), OwnerUserId = other, Slug = "other" });

        Assert.Null(await service.FindOwnerAsync(Tenant, 1));
        Assert.Null(await service.GetPublicAsync(Tenant, null, 1, token, default));
        Assert.NotNull(await service.GetPublicAsync(Tenant, Me, 1, token, default));
        Assert.Contains($"userId={Me}", (string)(await service.PreviewLinkAsync(Actor, id, default))["url"]!);
    }

    [Fact]
    public async Task A_preview_link_shows_a_draft_for_an_hour_and_no_longer()
    {
        var service = Service();
        var id = Id(await OldPortalAsync(service, new PortalCreateRequest { Name = "Draft" }));
        var url = (string)(await service.PreviewLinkAsync(Actor, id, default))["url"]!;
        var token = url[(url.IndexOf("&preview=", StringComparison.Ordinal) + 9)..];

        Assert.NotNull(await service.GetPublicAsync(Tenant, Me, 1, token, default));
        Assert.Null(await service.GetPublicAsync(Tenant, Me, 1, token + "0", default));
        _clock.Now = _clock.Now.AddMinutes(61);
        Assert.Null(await service.GetPublicAsync(Tenant, Me, 1, token, default));
    }

    [Fact]
    public async Task Changes_need_the_current_etag_and_stay_inside_the_organization()
    {
        var service = Service();
        var created = await service.CreateAsync(Actor, new PortalCreateRequest { Name = "One" }, default);
        var id = Id(created);

        Assert.Equal(428, (await Assert.ThrowsAsync<PortalException>(() => service.UpdateAsync(Actor, id, null, new(), default))).Status);
        await service.UpdateAsync(Actor, id, $"\"{Tag(created)}\"", new PortalUpdateRequest { Name = "Two" }, default);
        Assert.Equal("stale_etag", (await Assert.ThrowsAsync<PortalException>(() => service.DeleteAsync(Actor, id, Tag(created), default))).Code);

        var stranger = new PortalActor(Guid.NewGuid(), Me, null);
        Assert.Equal(404, (await Assert.ThrowsAsync<PortalException>(() => service.GetAsync(stranger, id, _workflows, default))).Status);
    }

    [Fact]
    public async Task The_editors_save_keeps_the_number_the_maker_and_settings_it_did_not_send()
    {
        var service = Service();
        _store.Add(new PortalRow(Guid.NewGuid(), Tenant, Me, 7, "old", PortalRow.Published,
            """{"id":7,"name":"Old","createdByEmail":"first@example.com","custom":"kept","contentJson":"{\"workflows\":[{\"id\":\"W\",\"processInfo\":[1]}]}","settingsJson":"{\"loginType\":\"masterLogin\"}"}""",
            "[]", 1));
        var row = _store.Rows.Single();

        await service.UpdateAsync(Actor, row.PortalId, row.ETag, new PortalUpdateRequest
        {
            Record = JsonNode.Parse("""{"id":99,"name":"New","createdByEmail":"x@example.com"}""")!.AsObject(),
        }, default);

        var record = JsonNode.Parse(_store.Rows.Single().Record)!;
        Assert.Equal(7, (int)record["id"]!);
        Assert.Equal("New", (string)record["name"]!);
        Assert.Equal("first@example.com", (string)record["createdByEmail"]!);
        Assert.Equal("kept", (string)record["custom"]!);
        Assert.True(_store.Rows.Single().IsPublished);
    }

    [Fact]
    public async Task Pages_follow_the_workflows_and_keep_what_the_editor_stored()
    {
        var service = Service();
        var created = await service.CreateAsync(Actor, new PortalCreateRequest
        {
            Name = "P",
            Record = JsonNode.Parse($$"""{"contentJson":"{\"workflows\":[{\"id\":\"{{Workflow}}\",\"name\":\"First\",\"processInfo\":[5]}]}"}""")!.AsObject(),
        }, default);
        var id = Id(created);
        Assert.Equal($"wf_{Workflow}", (string)created["portal"]!["pages"]![0]!["page_id"]!);

        var text = await service.AddPageAsync(Actor, id, Tag(created), new PortalPageRequest
        {
            Kind = "content", Title = "Welcome", Settings = new JsonObject { ["markdown"] = "Hello" },
        }, _workflows, default);
        var second = await service.AddPageAsync(Actor, id, Tag(text), Start(Other), _workflows, default);
        var moved = await service.MovePageAsync(Actor, id, $"wf_{Other}", Tag(second), new PortalPageRequest(), default);

        var content = JsonNode.Parse((string)JsonNode.Parse(_store.Rows.Single().Record)!["contentJson"]!)!;
        Assert.Equal([Other, Workflow], content["workflows"]!.AsArray().Select(w => (string)w!["id"]!));
        Assert.Equal(5, (int)content["workflows"]![1]!["processInfo"]![0]!);
        Assert.Equal(["start_request", "start_request", "content"], moved["portal"]!["pages"]!.AsArray().Select(p => (string)p!["kind"]!));

        var removed = await service.RemovePageAsync(Actor, id, $"wf_{Workflow}", Tag(moved), default);
        Assert.Equal(2, removed["portal"]!["pages"]!.AsArray().Count);
    }

    [Theory]
    [InlineData("documents", null, null, "kind_not_available")]
    [InlineData("link", "url", "javascript:alert(1)", "invalid")]
    [InlineData("link", "url", "http://example.com", "invalid")]
    [InlineData("start_request", "workflow_id", "aaaaaaaa-0000-0000-0000-00000000dead", "not_found")]
    public async Task Refuses_pages_the_portal_cannot_show(string kind, string? name, string? value, string code)
    {
        var service = Service();
        var created = await service.CreateAsync(Actor, new PortalCreateRequest { Name = "P" }, default);
        var settings = name == null ? null : new JsonObject { [name] = value };

        var error = await Assert.ThrowsAsync<PortalException>(() => service.AddPageAsync(Actor, Id(created), Tag(created),
            new PortalPageRequest { Kind = kind, Title = "T", Settings = settings }, _workflows, default));

        Assert.Equal(code, error.Code);
    }

    [Theory]
    [InlineData("signed_in", "applicationLogin", "APPLICATION_LOGIN")]
    [InlineData("portal_users", "masterLogin", "MASTER_LOGIN")]
    [InlineData("public", "emailOtp", "EMAIL_LOGIN")]
    public async Task The_audience_is_the_sign_in_method(string audience, string loginType, string authType)
    {
        var created = await Service().CreateAsync(Actor, new PortalCreateRequest { Name = "P", Audience = audience }, default);
        var settings = JsonNode.Parse((string)JsonNode.Parse(_store.Rows.Single().Record)!["settingsJson"]!)!;

        Assert.Equal(audience, (string)created["portal"]!["audience"]!);
        Assert.Equal(loginType, (string)settings["loginType"]!);
        Assert.Equal(authType, (string)settings["authentication"]!["loginType"]!);
    }

    [Fact]
    public async Task Links_are_only_the_callers_published_portals()
    {
        var service = Service();
        _store.Add(new PortalRow(Guid.NewGuid(), Tenant, Me, 1, "a", PortalRow.Published, """{"id":1,"name":"Mine","workflowId":"W"}""", "[]", 1));
        _store.Add(new PortalRow(Guid.NewGuid(), Tenant, Me, 2, "b", PortalRow.Draft, """{"id":2,"name":"Draft"}""", "[]", 1));
        _store.Add(new PortalRow(Guid.NewGuid(), Tenant, Guid.NewGuid(), 1, "c", PortalRow.Published, """{"id":1,"name":"Theirs"}""", "[]", 1));

        var link = Assert.Single((await service.LinksAsync(Actor, default))["portals"]!.AsArray());

        Assert.Equal("Mine", (string)link!["name"]!);
        Assert.Equal("W", (string)link["workflow_ids"]![0]!);
    }

    [Fact]
    public async Task The_organization_a_visitor_is_sent_to_is_never_taken_from_the_saved_settings()
    {
        var service = Service();
        var foreign = new JsonObject { ["settingsJson"] = $$"""{"tenantId":"{{Guid.NewGuid()}}"}""" };
        var created = await service.CreateAsync(Actor, new PortalCreateRequest { Name = "Vendors", Record = foreign }, default);
        var updated = await service.UpdateAsync(Actor, Id(created), Tag(created), new PortalUpdateRequest { Record = foreign.DeepClone().AsObject() }, default);
        await service.PublishAsync(Actor, Id(created), Tag(updated), true, _workflows, default);

        var seen = await service.GetPublicByKeyAsync(Id(created), null, default);

        var settings = JsonNode.Parse((string)seen!["record"]!["settingsJson"]!)!;
        Assert.Equal(Tenant.ToString(), (string)settings["tenantId"]!);
    }

    [Fact]
    public async Task A_new_portal_opens_by_its_key_and_not_by_its_number()
    {
        var service = Service();
        var created = await service.CreateAsync(Actor, new PortalCreateRequest { Name = "Vendors" }, default);
        var id = Id(created);
        await service.PublishAsync(Actor, id, Tag(created), true, _workflows, default);

        Assert.Equal($"https://web.example.com/portals/{id}", (string)created["url"]!);
        Assert.NotNull(await service.GetPublicByKeyAsync(id, null, default));
        Assert.Null(await service.GetPublicByKeyAsync(Guid.NewGuid(), null, default));
        Assert.Null(await service.GetPublicAsync(Tenant, Me, 1, null, default));
        Assert.Null(await service.GetPublicAsync(Tenant, null, 1, null, default));
        Assert.Equal(id, await service.RequiredKeyAsync(Tenant, Me, 1));
    }

    [Fact]
    public async Task A_draft_opens_by_key_only_with_a_preview_token()
    {
        var service = Service();
        var id = Id(await service.CreateAsync(Actor, new PortalCreateRequest { Name = "Draft" }, default));
        var url = (string)(await service.PreviewLinkAsync(Actor, id, default))["url"]!;

        Assert.StartsWith($"https://web.example.com/portals/{id}?preview=", url);
        Assert.Null(await service.GetPublicByKeyAsync(id, null, default));
        Assert.NotNull(await service.GetPublicByKeyAsync(id, url[(url.IndexOf("preview=", StringComparison.Ordinal) + 8)..], default));
    }

    [Fact]
    public async Task A_new_portal_cannot_be_signed_in_to_by_its_number()
    {
        var service = Service();
        var id = Id(await service.CreateAsync(Actor, new PortalCreateRequest { Name = "Vendors", Audience = "public" }, default));
        await service.PublishAsync(Actor, id, _store.Rows.Single().ETag, true, _workflows, default);
        // The key is checked before anything else is used, so the other services are never reached.
        var login = new PortalMasterLoginService(service, null!, null!, null!, null!, null!, null!);

        var refused = await Assert.ThrowsAsync<ArgumentException>(() => login.SendEmailOtpAsync(Tenant, Guid.Empty, 1, "v@example.com"));
        Assert.Equal("Portal not found.", refused.Message);
        await Assert.ThrowsAsync<ArgumentException>(() => login.SendEmailOtpAsync(Tenant, Me, 1, "v@example.com", Guid.NewGuid()));
        Assert.Equal(Me, await service.FindOwnerByKeyAsync(Tenant, id, 1));
        Assert.Null(await service.FindOwnerByKeyAsync(Guid.NewGuid(), id, 1));
    }

    /// <summary>A portal as made before the secure link: its number still opens it.</summary>
    private async Task<JsonObject> OldPortalAsync(PortalService service, PortalCreateRequest request)
    {
        var id = Id(await service.CreateAsync(Actor, request, default));
        return await service.UpdateAsync(Actor, id, _store.Rows.Single(r => r.PortalId == id).ETag,
            new PortalUpdateRequest { Record = new JsonObject { ["secureLink"] = false } }, default);
    }

    private static Guid Id(JsonObject answer) => Guid.Parse((string)answer["portal"]!["portal_id"]!);
    private static string Tag(JsonObject answer) => (string)answer["etag"]!;
    private static PortalPageRequest Start(string workflow) => new() { Kind = "start_request", Settings = new JsonObject { ["workflow_id"] = workflow } };

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2026, 12, 4, 12, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Lookup : IPortalWorkflowLookup
    {
        public Task<PortalWorkflowInfo?> GetAsync(string workflowId, CancellationToken cancellationToken) =>
            Task.FromResult(workflowId is Workflow or Other ? new PortalWorkflowInfo("Purchasing", true, true) : null);
    }

    private sealed class MemoryStore : IPortalStore
    {
        public List<PortalRow> Rows { get; } = [];

        public void Add(PortalRow row) => Rows.Add(row);

        public Task EnsureMigratedAsync(Guid tenantId, bool forWrite, CancellationToken cancellationToken) => Task.CompletedTask;

        public Task<IReadOnlyList<PortalRow>> ListAsync(Guid tenantId, Guid? ownerUserId, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<PortalRow>>(Rows.Where(r => r.TenantId == tenantId && (ownerUserId == null || r.OwnerUserId == ownerUserId))
                .OrderByDescending(r => r.Number).ToList());

        public Task<IReadOnlyList<Guid>> OwnersOfNumberAsync(Guid tenantId, long number, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<Guid>>(Rows.Where(r => r.TenantId == tenantId && r.Number == number).Select(r => r.OwnerUserId).ToList());

        public Task<IReadOnlySet<long>> SharedNumbersAsync(Guid tenantId, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlySet<long>>(Rows.Where(r => r.TenantId == tenantId).GroupBy(r => r.Number).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet());

        public Task<PortalRow?> GetAsync(Guid tenantId, Guid portalId, CancellationToken cancellationToken) =>
            Task.FromResult(Rows.FirstOrDefault(r => r.TenantId == tenantId && r.PortalId == portalId));

        public Task<PortalRow?> FindByKeyAsync(Guid portalId, CancellationToken cancellationToken) =>
            Task.FromResult(Rows.FirstOrDefault(r => r.PortalId == portalId));

        public Task<PortalRow> InsertAsync(PortalRow row, Func<long, string> recordFor, CancellationToken cancellationToken)
        {
            var number = Rows.Where(r => r.TenantId == row.TenantId).Select(r => r.Number).DefaultIfEmpty().Max() + 1;
            var stored = row with { Number = number, Record = recordFor(number) };
            Rows.Add(stored);
            return Task.FromResult(stored);
        }

        public Task<bool> UpdateAsync(PortalRow row, bool delete, CancellationToken cancellationToken)
        {
            var index = Rows.FindIndex(r => r.PortalId == row.PortalId && r.Version == row.Version);
            if (index < 0)
                return Task.FromResult(false);
            if (delete)
                Rows.RemoveAt(index);
            else
                Rows[index] = row with { Version = row.Version + 1 };
            return Task.FromResult(true);
        }
    }
}
