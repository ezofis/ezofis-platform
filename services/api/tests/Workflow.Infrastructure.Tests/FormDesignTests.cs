using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Forms.Design;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class FormDesignTests
{
    private readonly FakeForms _forms = new();
    private readonly FakeStore _store = new();
    private readonly FormDesignService _service;

    public FormDesignTests() => _service = new FormDesignService(_forms, _forms, _store);

    private async Task<(string Id, string Etag)> NewForm(string name = "Purchase request")
    {
        var made = await _service.CreateAsync(new FormDesignCreateRequest(name));
        return ((string)made["form_id"]!, (string)made["etag"]!);
    }

    private Task<JsonObject> Change(string id, string etag, FormDesignChange change) => _service.ChangeAsync(id, etag, change);

    private async Task<(string FieldId, string Etag)> Add(string id, string etag, string type, string label, FormFieldSettingsInput? settings = null)
    {
        var answer = await Change(id, etag, new FormDesignChange { Op = "field_add", Type = type, Label = label, Settings = settings });
        return ((string)answer["field"]!["field_id"]!, (string)answer["etag"]!);
    }

    private static async Task<FormDesignException> Refused(Func<Task> act) => await Assert.ThrowsAsync<FormDesignException>(act);

    private void Publish(string id)
    {
        var root = JsonNode.Parse(_forms.Json[id])!;
        root["settings"]!["publish"]!["publishOption"] = "PUBLISHED";
        _forms.Json[id] = root.ToJsonString();
    }

    [Fact]
    public async Task Create_makes_a_draft_and_refuses_a_taken_name()
    {
        var (id, etag) = await NewForm();
        var design = await _service.GetAsync(id);
        Assert.False((bool)design["published"]!);
        Assert.False((bool)design["live"]!);
        Assert.Equal(etag, (string)design["etag"]!);
        Assert.Equal("name_conflict", (await Refused(() => NewForm())).Code);
    }

    [Fact]
    public async Task A_change_needs_the_current_etag()
    {
        var (id, etag) = await NewForm();
        var add = new FormDesignChange { Op = "field_add", Type = "SHORT_TEXT", Label = "Reason" };

        Assert.Equal("etag_required", (await Refused(() => _service.ChangeAsync(id, null, add))).Code);
        var next = (string)(await Change(id, $"\"{etag}\"", add))["etag"]!;

        var stale = await Refused(() => Change(id, etag, new FormDesignChange { Op = "panel_add", Title = "More" }));
        Assert.Equal((409, "stale_etag"), (stale.Status, stale.Code));
        Assert.Equal(next, (string)stale.Extra!["current_etag"]!);
        Assert.Equal(next, FormDesignDocument.Etag(_forms.Json[id]));
    }

    [Fact]
    public async Task Unknown_properties_of_the_builder_survive_a_change()
    {
        var (id, _) = await NewForm();
        var root = JsonNode.Parse(_forms.Json[id])!;
        root["settings"]!["theme"] = "kept";
        _forms.Json[id] = root.ToJsonString();

        await Add(id, FormDesignDocument.Etag(_forms.Json[id]), "SHORT_TEXT", "Reason");

        Assert.Equal("kept", (string)JsonNode.Parse(_forms.Json[id])!["settings"]!["theme"]!);
    }

    [Fact]
    public async Task Near_duplicate_labels_and_settings_of_another_type_are_refused()
    {
        var (id, etag) = await NewForm();
        (_, etag) = await Add(id, etag, "SHORT_TEXT", "Unit price");

        Assert.Equal("duplicate_label", (await Refused(() => Add(id, etag, "NUMBER", "unit-price"))).Code);
        Assert.Equal("invalid", (await Refused(() => Add(id, etag, "DATE", "When", new FormFieldSettingsInput { Options = ["a"] }))).Code);
        Assert.Equal(etag, FormDesignDocument.Etag(_forms.Json[id]));
    }

    [Fact]
    public async Task Formulas_are_computed_in_preview_and_cannot_loop_or_lose_a_field()
    {
        var (id, etag) = await NewForm();
        (var quantity, etag) = await Add(id, etag, "NUMBER", "Quantity");
        (_, etag) = await Add(id, etag, "NUMBER", "Price");
        (var total, etag) = await Add(id, etag, "CALCULATED", "Total", new FormFieldSettingsInput { Formula = "{Quantity} * ({Price} + 1)" });

        var preview = await _service.PreviewAsync(id, Values("""{"Quantity": 3, "Price": 4}"""));
        Assert.Equal(15m, (decimal)preview["computed"]!["Total"]!);

        var inUse = await Refused(() => Change(id, etag, new FormDesignChange { Op = "field_remove", FieldId = quantity }));
        Assert.Equal((409, "field_in_use"), (inUse.Status, inUse.Code));
        Assert.Equal("formula", (string)inUse.Extra!["uses"]![0]!["kind"]!);

        await Refused(() => Change(id, etag, new FormDesignChange { Op = "field_update", FieldId = total, Settings = new FormFieldSettingsInput { Formula = "{Total} + 1" } }));
    }

    [Fact]
    public async Task Rules_decide_visibility_and_required_fields()
    {
        var (id, etag) = await NewForm();
        (_, etag) = await Add(id, etag, "SINGLE_SELECT", "Priority", new FormFieldSettingsInput { Options = ["Low", "High"] });
        (_, etag) = await Add(id, etag, "SHORT_TEXT", "Reason");
        var rule = new FormRule([new("Priority", "equals", "High")], [new("show", "Reason"), new("require", "Reason")]);
        await Change(id, etag, new FormDesignChange { Op = "rules_set", Rules = [rule] });

        var low = await _service.PreviewAsync(id, Values("""{"Priority": "Low"}"""));
        Assert.DoesNotContain("Reason", Strings(low["visible_fields"]));
        var high = await _service.PreviewAsync(id, Values("""{"Priority": "High"}"""));
        Assert.Contains("Reason", Strings(high["required_fields"]));
        Assert.Single((JsonArray)high["errors"]!);
    }

    [Fact]
    public async Task All_of_these_rules_are_refused()
    {
        var (id, etag) = await NewForm();
        (_, etag) = await Add(id, etag, "SHORT_TEXT", "A");
        (_, etag) = await Add(id, etag, "SHORT_TEXT", "B");
        var rule = new FormRule([new("A", "not_empty"), new("A", "equals", "x")], [new("hide", "B")]);

        Assert.Equal("unsupported_rule", (await Refused(() => Change(id, etag, new FormDesignChange { Op = "rules_set", Rules = [rule] }))).Code);
    }

    [Fact]
    public async Task A_field_a_workflow_uses_cannot_be_removed_or_renamed_without_force()
    {
        var (id, etag) = await NewForm();
        (var amount, etag) = await Add(id, etag, "NUMBER", "Amount");
        _store.Workflows.Add(new FormDesignWorkflow(Guid.NewGuid(), "Purchasing", true, id,
            "{\"blocks\":[{\"settings\":{\"agent\":{\"mapping\":[{\"formFieldId\":\"" + amount + "\"}]}}}]}"));

        var design = await _service.GetAsync(id);
        Assert.True((bool)design["live"]!);
        Assert.Equal("Purchasing", (string)design["published_workflows"]!);

        var remove = await Refused(() => Change(id, etag, new FormDesignChange { Op = "field_remove", FieldId = amount }));
        Assert.Equal("agent_mapping", (string)remove.Extra!["uses"]![0]!["kind"]!);

        var rename = new FormDesignChange { Op = "field_update", FieldId = amount, Label = "Total amount" };
        Assert.Equal("rename_needs_force", (await Refused(() => Change(id, etag, rename))).Code);
        rename.ForceRename = true;
        Assert.Equal("Total amount", (string)(await Change(id, etag, rename))["field"]!["label"]!);
    }

    [Fact]
    public async Task Renaming_in_a_published_form_needs_force()
    {
        var (id, etag) = await NewForm();
        (var field, _) = await Add(id, etag, "SHORT_TEXT", "Reason");
        Publish(id);

        var refused = await Refused(() => Change(id, FormDesignDocument.Etag(_forms.Json[id]), new FormDesignChange { Op = "field_update", FieldId = field, Label = "Why" }));

        Assert.Equal("renamed_field_has_entries", (string)refused.Extra!["issues"]![0]!["code"]!);
    }

    [Fact]
    public async Task Validate_and_preview_store_nothing()
    {
        var (id, etag) = await NewForm();
        var before = _forms.Json[id];

        var result = await _service.ValidateAsync(id, new FormDesignValidateRequest([
            new FormDesignChange { Op = "field_add", Type = "SHORT_TEXT", Label = "Reason" },
            new FormDesignChange { Op = "field_add", Type = "NOPE", Label = "Other" },
        ]));
        await _service.PreviewAsync(id, new FormDesignPreviewRequest());

        Assert.False((bool)result["ok"]!);
        Assert.Equal(etag, (string)result["etag"]!);
        Assert.Equal(before, _forms.Json[id]);
        Assert.Equal(0, _forms.Updates);
    }

    [Theory]
    [InlineData("""{"fieldId":"f1"}""", true)]
    [InlineData("""{"note":"{{f1}}"}""", true)]
    [InlineData("""{"columns":["Amount"]}""", true)]
    [InlineData("""{"title":"Amount","id":"f10"}""", false)]
    public void Mentions_finds_ids_anywhere_and_names_only_under_field_keys(string json, bool expected) =>
        Assert.Equal(expected, FormDesignService.Mentions(json, "f1", ["Amount"], out _));

    private static FormDesignPreviewRequest Values(string json) => new(JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json));

    private static List<string> Strings(JsonNode? array) => ((JsonArray)array!).Select(v => (string)v!).ToList();

    private sealed class FakeStore : IFormDesignStore, IAsyncDisposable
    {
        public List<FormDesignWorkflow> Workflows { get; } = [];
        public Task<IAsyncDisposable> LockAsync(string formId, CancellationToken cancellationToken = default) => Task.FromResult<IAsyncDisposable>(this);
        public Task<IReadOnlyList<FormDesignWorkflow>> WorkflowsUsingAsync(string formId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<FormDesignWorkflow>>(Workflows);
        public Task<IReadOnlyList<FormDesignReport>> ReportsUsingAsync(string formId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<FormDesignReport>>([]);
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private sealed class FakeForms : IFormService, IFormJsonStorageService
    {
        public Dictionary<string, string> Json { get; } = [];
        private readonly Dictionary<string, string> _names = [];
        public int Updates { get; private set; }

        public Task<FormCreateResult> CreateFormAsync(FormJsonDto formJson, string rawJson, CancellationToken cancellationToken = default)
        {
            var name = (string)JsonNode.Parse(rawJson)!["settings"]!["general"]!["name"]!;
            if (_names.ContainsValue(name))
                return Task.FromResult(new FormCreateResult(FormCreateStatus.NameConflict, null, null));
            var id = Guid.NewGuid().ToString("D");
            _names[id] = name;
            Json[id] = rawJson;
            return Task.FromResult(new FormCreateResult(FormCreateStatus.Created, id, null));
        }

        public Task<FormUpdateResult> UpdateFormAsync(string formId, FormJsonDto formJson, string rawJson, CancellationToken cancellationToken = default)
        {
            Updates++;
            Json[formId] = rawJson;
            return Task.FromResult(new FormUpdateResult(FormUpdateStatus.Updated, formId, null));
        }

        public Task<FormByIdResult?> GetByIdAsync(string formId, CancellationToken cancellationToken = default) =>
            Task.FromResult(_names.TryGetValue(formId, out var name)
                ? new FormByIdResult(formId, name, null, "WORKFLOW", null, "DRAFT", "jordan@example.com", null, null, null)
                : null);

        public Task SaveFormJsonAsync(string formId, string json, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<string?> GetFormJsonAsync(string formId, CancellationToken cancellationToken = default) => Task.FromResult(Json.GetValueOrDefault(formId));
        public Task<FormControlsResult?> GetControlsAsync(string formId, CancellationToken cancellationToken = default) => Task.FromResult<FormControlsResult?>(null);
        public Task<FormListResponse> ListAsync(CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<FormAllResponse> QueryAllAsync(FormAllRequest request, Guid? currentUserId, bool isAdmin, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<FormAccessResult?> GetAccessAsync(string formId, Guid? currentUserId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<FormDeleteResult> DeleteFormAsync(string formId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
