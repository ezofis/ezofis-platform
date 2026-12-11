using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Services.Requests;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Application.Workflows.Commands.PerformAction;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Api.Tests;

/// <summary>Multi-form stage option "Must complete": the API refuses approve-type actions while required fields are empty.</summary>
public sealed class FormCompletionGateTests
{
    private const string First = "first";
    private const string Health = "health";
    private const string Stage = "review";
    private static readonly Guid User = Guid.NewGuid();

    private static string Design(string access = """{ "formId": "health", "access": "EDIT", "whenNotFilled": "SHOW", "mustComplete": true }""") =>
        $$"""
        {
          "settings": { "general": { "multiForm": { "enabled": true, "forms": [ { "formId": "first" }, { "formId": "health" } ] } } },
          "blocks": [ { "id": "review", "type": "INTERNAL_ACTOR", "settings": { "formAccess": [ {{access}} ] } } ]
        }
        """;

    private static string Field(string id, string label, string type = "SHORT_TEXT", string extra = "") =>
        $$"""{ "id": "{{id}}", "label": "{{label}}", "type": "{{type}}", "settings": { "validation": { "fieldRule": "REQUIRED" } {{extra}} } }""";

    private static string Form(string fields, string rules = "[]") =>
        $$"""{ "settings": { "general": { "name": "Health details" } }, "rules": {{rules}}, "panels": [ { "id": "p1", "fields": [ {{fields}} ] } ] }""";

    private static IReadOnlyList<string> Missing(string formJson, string values = "{}", string stage = "{}", bool isFirst = false)
    {
        var sent = (JsonObject)JsonNode.Parse(values)!;
        return FormCompletionRules.Missing(
            formJson, (JsonObject)JsonNode.Parse(stage)!, User,
            names => names.Select(n => sent[n]).FirstOrDefault(v => v is not null), isFirst);
    }

    [Theory]
    [InlineData("Approve", true)]
    [InlineData("Submit", true)]
    [InlineData("Send to Finance", true)]
    [InlineData("Reject", false)]
    [InlineData("Forward", false)]
    [InlineData("Return", false)]
    [InlineData("Send back", false)]
    [InlineData("Cancel", false)]
    [InlineData("Save", false)]
    [InlineData("Hold", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Only_approve_type_actions_are_checked(string? action, bool expected) =>
        Assert.Equal(expected, FormCompletionRules.IsChecked(action));

    [Fact]
    public void Empty_required_fields_are_listed()
    {
        var form = Form(Field("a", "Blood group") + "," + Field("b", "Doctor") + "," + Field("t", "I agree", "YES_NO_TOGGLE")
            + "," + Field("m", "Plans", "MULTI_SELECT") + "," + Field("r", "Members", "TABLE"));

        Assert.Equal(["Doctor", "I agree", "Plans", "Members"],
            Missing(form, """{ "a": "O+", "b": " ", "t": "No", "m": "[]", "r": "[{\"id\":\"1\",\"name\":\"\"}]" }"""));
        Assert.Empty(Missing(form, """{ "a": "O+", "b": "Rao", "t": true, "m": ["Basic"], "r": [{ "name": "Anu" }] }"""));
    }

    [Fact]
    public void Fields_the_person_cannot_fill_are_not_required()
    {
        var form = Form(Field("hidden", "Hidden", extra: """, "general": { "hidden": true }""")
            + "," + Field("ro", "Locked", extra: """, "general": { "readOnly": true }""")
            + "," + Field("file", "Scan", "FILE_UPLOAD") + "," + Field("calc", "Total", "CALCULATED"));

        Assert.Empty(Missing(form));
        Assert.Empty(Missing(Form(Field("a", "Blood group")), stage: """{ "formEditAccess": "NONE" }"""));
        Assert.Empty(Missing(Form(Field("a", "Blood group")), stage: """{ "formVisibilityAccess": "NONE" }"""));
    }

    [Fact]
    public void Fields_a_form_rule_can_change_are_left_to_the_web_app()
    {
        var fields = Field("kind", "Kind") + "," + Field("other", "Other detail");
        var declarative = Form(fields, """[ { "id": "r", "conditions": [ { "fieldId": "kind" } ], "actions": [ { "type": "HIDE", "targetFieldId": "other" } ] } ]""");
        var logic = Form(Field("kind", "Kind") + "," + Field("other", "Other detail", extra: """, "logic": [ { "action": "SHOW" } ]"""));
        var enable = Form(Field("kind", "Kind", extra: "").Replace("\"REQUIRED\"", """ "REQUIRED", "enableSettings": [ { "controls": ["other"] } ] """)
            + "," + Field("other", "Other detail"));

        foreach (var form in new[] { declarative, logic, enable })
            Assert.Equal(["Kind"], Missing(form));
    }

    [Fact]
    public void Stage_mandatory_fields_count_per_form()
    {
        var form = Form("""{ "id": "note", "label": "Note", "type": "SHORT_TEXT" }""");
        var stage = (JsonObject)JsonNode.Parse("""{ "mandatoryFields": ["x"], "formFieldAccess": { "health": { "mandatoryFields": ["note"] } } }""")!;

        var forHealth = FormCompletionRules.StageSettingsFor(stage, Health, isFirstForm: false);

        Assert.Equal(["Note"], FormCompletionRules.Missing(form, forHealth, User, _ => null, false));
    }

    // ------------------------------------------------------------------------------------------------ the gate

    private static WorkflowFormCompletionGate Gate(
        string? design = null, string? healthValues = null, bool filled = false, string? entry = null)
    {
        var rows = healthValues is null
            ? []
            : new List<WorkflowInstanceFormRow> { new(Health, filled, healthValues, 1, DateTimeOffset.UtcNow, null) };
        return new WorkflowFormCompletionGate(
            Fake<IWorkflowJsonStorageService>((_, _) => Task.FromResult<string?>(design ?? Design())),
            Fake<IWorkflowInstanceFormStore>((_, _) => Task.FromResult<IReadOnlyList<WorkflowInstanceFormRow>>(rows)),
            Fake<IFormJsonStorageService>((_, _) => Task.FromResult<string?>(Form(Field("a", "Blood group")))),
            Fake<IWorkflowEzfbFormDataLoader>((_, _) => Task.FromResult<string?>(entry)),
            Fake<IWorkflowLegacyMailboxSyncService>((_, _) =>
                Task.FromResult<(string? FormId, Guid? FormEntryId)?>((First, Guid.NewGuid()))));
    }

    private static Task<string?> Check(WorkflowFormCompletionGate gate, string action = "Approve", WorkflowSubmittedForm? sent = null) =>
        gate.GetIncompleteFormMessageAsync(Guid.NewGuid(), Guid.NewGuid(), Stage, action, User, sent);

    [Fact]
    public async Task Approve_is_refused_while_a_must_complete_form_is_empty()
    {
        Assert.Equal("Please complete \"Blood group\" in Health details before continuing.", await Check(Gate()));
        Assert.Null(await Check(Gate(), "Reject"));
        Assert.Null(await Check(Gate(healthValues: """{ "a": "O+" }""", filled: true)));
    }

    [Fact]
    public async Task Forms_the_stage_cannot_fill_do_not_block()
    {
        // Not filled and not shown to the stage: the person has no tab to fill it in.
        Assert.Null(await Check(Gate(Design("""{ "formId": "health", "access": "EDIT", "mustComplete": true }"""))));
        Assert.Null(await Check(Gate(Design("""{ "formId": "health", "access": "VIEW", "whenNotFilled": "SHOW", "mustComplete": true }"""))));
        Assert.Null(await Check(Gate(Design("""{ "formId": "health", "access": "EDIT", "whenNotFilled": "SHOW" }"""))));
    }

    [Fact]
    public async Task First_form_counts_what_is_sent_and_what_is_on_the_entry()
    {
        var design = Design("""{ "formId": "first", "access": "EDIT", "whenNotFilled": "SHOW", "mustComplete": true }""");

        Assert.NotNull(await Check(Gate(design)));
        Assert.Null(await Check(Gate(design, entry: """{ "a": "O+" }""")));
        Assert.Null(await Check(Gate(design), sent: new WorkflowSubmittedForm(FormDataJson: """{ "a": "O+" }""")));
        // Sending the field empty clears it, whatever is stored.
        Assert.NotNull(await Check(Gate(design, entry: """{ "a": "O+" }"""), sent: new WorkflowSubmittedForm(FormDataJson: """{ "a": "" }""")));
    }

    // ------------------------------------------------------------------------------------------------ the act commands

    private static (WorkflowInstance Instance, Workflow.Domain.Entities.Workflow Workflow) Request()
    {
        var workflow = Workflow.Domain.Entities.Workflow.Create(Guid.NewGuid(), "Insurance", null, TriggerType.Manual, User);
        var step = WorkflowStep.Create(workflow.Id, "Review", StepType.Approval, 1, activityId: Stage);
        workflow.AddStep(step);
        var instance = WorkflowInstance.Create(workflow.TenantId, workflow.Id, workflow.Name, 1, User);
        var running = WorkflowStepInstance.Create(instance.Id, step.Id, step.Name, step.StepType, 1);
        running.Start();
        instance.AddStepInstance(running);
        return (instance, workflow);
    }

    [Fact]
    public async Task MoveNext_refuses_before_anything_is_written()
    {
        var (instance, workflow) = Request();
        var calls = new List<string>();
        var checkedBlock = string.Empty;
        var gate = Fake<IWorkflowFormCompletionGate>((_, args) =>
        {
            checkedBlock = (string)args![2]!;
            return Task.FromResult<string?>("Please complete it.");
        });
        var constructor = typeof(MoveToNextStepCommandHandler).GetConstructors().Single();
        var arguments = constructor.GetParameters().Select(p => p.ParameterType switch
        {
            var t when t == typeof(IWorkflowRepository) => Fake<IWorkflowRepository>((m, _) =>
            {
                calls.Add(m.Name);
                return m.Name == "GetInstanceByIdAsync"
                    ? Task.FromResult<WorkflowInstance?>(instance)
                    : Task.FromResult<Workflow.Domain.Entities.Workflow?>(workflow);
            }),
            var t when t == typeof(ICurrentUserProvider) => Fake<ICurrentUserProvider>((_, _) => (Guid?)User),
            var t when t == typeof(IWorkflowFormCompletionGate) => gate,
            var t when t == typeof(IWorkflowLegacyMailboxSyncService) => Fake<IWorkflowLegacyMailboxSyncService>((_, _) =>
                Task.FromResult<(string? FormId, Guid? FormEntryId)?>(null)),
            var t when t == typeof(IWorkflowAttachmentSignGate) => null,
            var t when t.IsInterface => FakeOf(t, (m, _) =>
            {
                calls.Add(m.Name);
                return null;
            }),
            _ => null,
        }).ToArray();
        arguments[Array.FindIndex(constructor.GetParameters(), p => p.Name == "logger")] =
            NullLogger<MoveToNextStepCommandHandler>.Instance;
        var handler = (MoveToNextStepCommandHandler)constructor.Invoke(arguments);

        var refused = await Assert.ThrowsAsync<WorkflowFormIncompleteException>(
            () => handler.Handle(
                new MoveToNextStepCommand(instance.Id, workflow.Steps.Single().Id.ToString("N"), "Approve"), CancellationToken.None));

        Assert.Equal("Please complete it.", refused.Message);
        Assert.Equal(["GetInstanceByIdAsync", "GetByIdWithStepsAsync"], calls);
        // Naming the step by its own id still checks the designer block.
        Assert.Equal(Stage, checkedBlock);
    }

    [Theory]
    [InlineData(WorkflowAction.Approve)]
    [InlineData(WorkflowAction.Complete)]
    public async Task PerformAction_refuses_approve_and_complete(WorkflowAction action)
    {
        var (instance, workflow) = Request();
        var handler = new PerformActionCommandHandler(
            Fake<IWorkflowRepository>((m, _) => m.Name == "GetInstanceByIdAsync"
                ? Task.FromResult<WorkflowInstance?>(instance)
                : Task.FromResult<Workflow.Domain.Entities.Workflow?>(workflow)),
            null!,
            null!,
            Fake<ICurrentUserProvider>((_, _) => (Guid?)User),
            Fake<IWorkflowFormCompletionGate>((_, _) => Task.FromResult<string?>("Please complete it.")));

        await Assert.ThrowsAsync<WorkflowFormIncompleteException>(
            () => handler.Handle(new PerformActionCommand(instance.Id, action, null), CancellationToken.None));

        Assert.Equal(StepInstanceStatus.InProgress, instance.StepInstances.Single().Status);
    }

    // ------------------------------------------------------------------------------------------------ fakes

    private static T Fake<T>(Func<MethodInfo, object?[]?, object?> answer) where T : class => (T)FakeOf(typeof(T), answer);

    private static object FakeOf(Type type, Func<MethodInfo, object?[]?, object?> answer)
    {
        var fake = typeof(DispatchProxy).GetMethod(nameof(DispatchProxy.Create), 2, Type.EmptyTypes)!
            .MakeGenericMethod(type, typeof(Proxy))
            .Invoke(null, null)!;
        ((Proxy)fake).Answer = answer;
        return fake;
    }

    public class Proxy : DispatchProxy
    {
        public Func<MethodInfo, object?[]?, object?> Answer { get; set; } = null!;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => Answer(targetMethod!, args);
    }
}
