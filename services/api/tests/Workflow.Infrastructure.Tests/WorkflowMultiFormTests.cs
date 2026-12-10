using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class WorkflowMultiFormTests
{
    private const string Applicant = "a1";
    private const string Health = "h1";
    private const string Motor = "m1";
    private const string Life = "l1";

    private static string Json(string multiForm, string blocks = "[]") =>
        $$"""{ "settings": { "general": { "name": "Insurance", "multiForm": {{multiForm}} } }, "blocks": {{blocks}} }""";

    private const string Forms = $$"""
        "forms": [
          { "formId": "{{Applicant}}", "required": true },
          { "formId": "{{Health}}", "required": false },
          { "formId": "{{Motor}}", "required": false },
          { "formId": "{{Life}}", "required": false }
        ]
        """;

    private static WorkflowMultiFormSettings Settings(string rest = "") =>
        WorkflowMultiForm.ReadSettings(Json($$"""{ "enabled": true, {{Forms}} {{rest}} }"""));

    [Fact]
    public void Old_workflow_without_multiForm_reads_as_disabled()
    {
        var settings = WorkflowMultiForm.ReadSettings("""{ "settings": { "general": { "name": "Old" } } }""");

        Assert.False(settings.Enabled);
        Assert.Null(WorkflowMultiForm.ValidateStartSelection(settings, []));
    }

    [Fact]
    public void Disabled_flag_or_no_forms_reads_as_disabled()
    {
        Assert.False(WorkflowMultiForm.ReadSettings(Json($$"""{ "enabled": false, {{Forms}} }""")).Enabled);
        Assert.False(WorkflowMultiForm.ReadSettings(Json("""{ "enabled": true, "forms": [] }""")).Enabled);
        Assert.False(WorkflowMultiForm.ReadSettings("not json").Enabled);
    }

    [Fact]
    public void Reads_forms_in_order_and_drops_duplicates()
    {
        var settings = WorkflowMultiForm.ReadSettings(Json("""
            { "enabled": true, "forms": [ { "formId": 12, "required": true }, { "formId": "x" }, { "formId": "12" } ],
              "pickMode": "CUSTOM", "maxPick": "2" }
            """));

        Assert.True(settings.Enabled);
        Assert.Equal(["12", "x"], settings.Forms.Select(f => f.FormId));
        Assert.True(settings.Forms[0].Required);
        Assert.Equal(2, settings.EffectiveMaxPick);
    }

    [Fact]
    public void Pick_mode_needs_must_fill_forms_and_at_least_one_optional_form()
    {
        var settings = Settings();

        Assert.Equal("Fill every form marked Must fill before you submit.",
            WorkflowMultiForm.ValidateStartSelection(settings, [Health]));
        Assert.Equal("Pick at least one form before you submit.",
            WorkflowMultiForm.ValidateStartSelection(settings, [Applicant]));
        Assert.Null(WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Health, Motor, Life]));
    }

    [Fact]
    public void Single_choice_allows_only_one_optional_form()
    {
        var settings = Settings(""", "pickMode": "SINGLE" """);

        Assert.Null(WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Motor]));
        Assert.Equal("You can pick only one form.",
            WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Motor, Health]));
        Assert.Equal("Pick one form before you submit.",
            WorkflowMultiForm.ValidateStartSelection(settings, [Applicant]));
    }

    [Fact]
    public void Custom_number_limits_optional_forms()
    {
        var settings = Settings(""", "pickMode": "CUSTOM", "maxPick": 2 """);

        Assert.Null(WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Health, Motor]));
        Assert.Equal("You can pick up to 2 forms.",
            WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Health, Motor, Life]));
    }

    [Fact]
    public void Fill_all_needs_every_form_and_ignores_pick_limits()
    {
        var settings = Settings(""", "initiateRule": "ALL", "pickMode": "SINGLE" """);

        Assert.Null(settings.EffectiveMaxPick);
        Assert.Equal("Fill every form in this workflow before you submit.",
            WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Health]));
        Assert.Null(WorkflowMultiForm.ValidateStartSelection(settings, [Applicant, Health, Motor, Life]));
    }

    [Fact]
    public void Unknown_form_is_refused()
    {
        Assert.Equal("Form zz is not connected to this workflow.",
            WorkflowMultiForm.ValidateStartSelection(Settings(), [Applicant, Health, "zz"]));
    }

    [Fact]
    public void Stage_access_reads_each_form_and_defaults_to_view_for_others()
    {
        var json = Json($$"""{ "enabled": true, {{Forms}} }""", $$"""
            [ { "id": "stage-1", "settings": { "formAccess": [
                { "formId": "{{Health}}", "access": "EDIT", "whenNotFilled": "SHOW", "mustComplete": true },
                { "formId": "{{Motor}}", "access": "HIDDEN" },
                { "formId": "{{Life}}", "access": "VIEW", "mustComplete": true } ] } } ]
            """);

        var access = WorkflowMultiForm.ReadStageAccess(json, "stage-1");

        var health = WorkflowMultiForm.AccessFor(access, Health);
        Assert.Equal(WorkflowFormAccessLevel.Edit, health.Access);
        Assert.True(health.ShowWhenNotFilled);
        Assert.True(health.MustComplete);
        Assert.Equal(WorkflowFormAccessLevel.Hidden, WorkflowMultiForm.AccessFor(access, Motor).Access);
        Assert.False(WorkflowMultiForm.AccessFor(access, Life).MustComplete); // must complete needs Edit
        var applicant = WorkflowMultiForm.AccessFor(access, Applicant);
        Assert.Equal(WorkflowFormAccessLevel.View, applicant.Access);
        Assert.False(applicant.ShowWhenNotFilled);
    }

    [Theory]
    [InlineData("ANY", "FILLED", true)]
    [InlineData("ALL", "FILLED", false)]
    [InlineData("ANY", "NOT_FILLED", true)]
    [InlineData("ALL", "NOT_FILLED", false)]
    public void Forms_condition_checks_filled_forms(string combine, string op, bool expected)
    {
        var json = Json($$"""{ "enabled": true, {{Forms}} }""", $$"""
            [ { "id": "cond-1", "settings": { "conditionMode": "FORMS",
                "formConditions": { "combine": "{{combine}}", "operator": "{{op}}", "forms": ["{{Health}}", "{{Motor}}"] } } } ]
            """);

        Assert.True(WorkflowMultiForm.TryReadFormsCondition(json, "cond-1", out var condition));
        var outcome = WorkflowMultiForm.EvaluateFormsCondition(condition!, [Applicant, Health], id => id == Health ? "Health" : "Motor");

        Assert.Equal(expected, outcome.Satisfied);
        Assert.Contains("Health is filled", outcome.Reason);
        Assert.Contains("Motor is not filled", outcome.Reason);
    }

    [Fact]
    public void Standard_condition_is_not_a_forms_condition()
    {
        var json = Json("""{ "enabled": true, "forms": [] }""", """
            [ { "id": "cond-1", "settings": { "standardCondition": true, "conditions": { "condition": [] } } } ]
            """);

        Assert.False(WorkflowMultiForm.TryReadFormsCondition(json, "cond-1", out _));
    }

    [Fact]
    public void Forms_condition_without_forms_is_a_setup_error()
    {
        var condition = new WorkflowFormsCondition(false, true, []);

        Assert.Throws<WorkflowConditionConfigException>(() => WorkflowMultiForm.EvaluateFormsCondition(condition, [Health]));
    }
}
