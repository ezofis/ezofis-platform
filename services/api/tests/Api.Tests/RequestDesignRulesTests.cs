using System.Text.Json.Nodes;
using SaaSApp.Api.Services.Requests;

namespace SaaSApp.Api.Tests;

/// <summary>
/// MCP slice S8b: the request rules read from the stored designs. N-10 ways out, N-07 password rule (the connection's
/// "Password" switch, as the web's ActionPrompts), N-09 field edit rules (form settings first, then the step, as
/// stageFormAccess.ts / fieldRendering.isFieldReadOnly).
/// </summary>
public class RequestDesignRulesTests
{
    private static readonly Guid Me = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Other = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private const string Design = """
        {
          "blocks": [
            { "id": "start", "type": "START", "settings": { "label": "Start" } },
            { "id": "mgr", "type": "APPROVAL", "settings": { "label": "Manager approval", "users": ["11111111-1111-1111-1111-111111111111"] } },
            { "id": "fin", "type": "APPROVAL", "settings": { "label": "Finance", "users": [{ "id": "22222222-2222-2222-2222-222222222222" }], "groups": [7] } },
            { "id": "end", "type": "END", "settings": { "label": "End" } }
          ],
          "rules": [
            { "id": "r1", "fromBlockId": "start", "toBlockId": "mgr", "proceedAction": "Submit" },
            { "id": "r2", "fromBlockId": "mgr", "toBlockId": "fin", "proceedAction": "Approve", "passwordAccess": true, "remarks": true },
            { "id": "r3", "fromBlockId": "mgr", "toBlockId": "end", "proceedAction": "Reject" }
          ]
        }
        """;

    [Fact]
    public void Ways_out_list_each_connection_with_its_target_people_and_prompts()
    {
        var root = RequestDesignRules.Root(Design);
        var ways = RequestDesignRules.WaysOut(root, "mgr");

        Assert.Equal(2, ways.Count);
        var approve = ways[0];
        Assert.Equal("Approve", approve.Action);
        Assert.Equal("Finance", approve.ToStep);
        Assert.Equal(["22222222-2222-2222-2222-222222222222"], approve.UserIds);
        Assert.Single(approve.GroupIds);
        Assert.True(approve.AsksPassword);
        Assert.True(approve.AsksRemarks);
        Assert.False(approve.Ends);
        Assert.True(ways[1].Ends);
    }

    [Fact]
    public void Wrapped_design_is_read_too()
    {
        var root = RequestDesignRules.Root("{\"workflowJson\":" + Design + "}");
        Assert.Equal(2, RequestDesignRules.WaysOut(root, "mgr").Count);
    }

    [Theory]
    [InlineData("Approve", true)]
    [InlineData("approved", true)] // the same family, as move-next matches it
    [InlineData("Reject", false)]
    [InlineData(null, true)] // no action: any way out that asks
    public void Password_rule_follows_the_connection_of_the_action(string? action, bool asks)
    {
        Assert.Equal(asks, RequestDesignRules.AsksPassword(RequestDesignRules.Root(Design), "mgr", action));
    }

    [Fact]
    public void Password_rule_is_off_for_steps_without_it()
    {
        Assert.False(RequestDesignRules.AsksPassword(RequestDesignRules.Root(Design), "start", "Submit"));
        Assert.False(RequestDesignRules.AsksPassword(RequestDesignRules.Root(Design), "missing", "Approve"));
        Assert.False(RequestDesignRules.AsksPassword(RequestDesignRules.Root("not json"), "mgr", "Approve"));
    }

    private static JsonObject Stage(string json) => (JsonObject)JsonNode.Parse(json)!;

    private static readonly JsonObject PlainField = Stage("""{ "id": "amount", "type": "NUMBER", "settings": { "general": {} } }""");
    private static readonly JsonObject ReadOnlyField = Stage("""{ "id": "amount", "type": "NUMBER", "settings": { "general": { "readOnly": true } } }""");
    private static readonly JsonObject CalculatedField = Stage("""{ "id": "total", "type": "CALCULATED", "settings": {} }""");

    [Fact]
    public void All_fields_step_leaves_form_settings_in_force()
    {
        var stage = Stage("""{ "formEditAccess": "ALL" }""");
        Assert.Null(RequestDesignRules.FieldLockReason(stage, PlainField, "amount", Me));
        Assert.NotNull(RequestDesignRules.FieldLockReason(stage, ReadOnlyField, "amount", Me));
        Assert.NotNull(RequestDesignRules.FieldLockReason(null, ReadOnlyField, "amount", Me)); // unset = All
    }

    [Fact]
    public void None_step_locks_every_field()
    {
        var stage = Stage("""{ "formEditAccess": "NONE" }""");
        Assert.NotNull(RequestDesignRules.FieldLockReason(stage, PlainField, "amount", Me));
    }

    [Fact]
    public void Custom_step_allows_only_the_users_rule_and_opens_a_field_the_form_locks()
    {
        var stage = Stage("""
            { "formEditAccess": "CUSTOM", "users": ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"],
              "formEditControls": [
                { "userId": "11111111-1111-1111-1111-111111111111", "formFields": ["amount"] },
                { "userId": "22222222-2222-2222-2222-222222222222", "formFields": ["note"] } ] }
            """);
        Assert.Null(RequestDesignRules.FieldLockReason(stage, ReadOnlyField, "amount", Me));
        Assert.NotNull(RequestDesignRules.FieldLockReason(stage, PlainField, "note", Me));
        Assert.NotNull(RequestDesignRules.FieldLockReason(stage, PlainField, "amount", Other));
        // A user with no rule under CUSTOM edits nothing.
        Assert.NotNull(RequestDesignRules.FieldLockReason(stage, PlainField, "amount", Guid.NewGuid()));
    }

    [Fact]
    public void Custom_step_shared_rule_and_single_user_rule_apply_as_in_the_web()
    {
        var shared = Stage("""{ "formEditAccess": "CUSTOM", "formEditControls": [ { "formFields": ["amount"] } ] }""");
        Assert.Null(RequestDesignRules.FieldLockReason(shared, PlainField, "amount", Other));

        var single = Stage("""
            { "formEditAccess": "CUSTOM", "users": ["11111111-1111-1111-1111-111111111111"],
              "formEditControls": [ { "userId": "33333333-3333-3333-3333-333333333333", "formFields": ["amount"] } ] }
            """);
        Assert.Null(RequestDesignRules.FieldLockReason(single, PlainField, "amount", Me));
    }

    [Fact]
    public void Calculated_and_stage_hidden_fields_are_always_locked()
    {
        var custom = Stage("""{ "formEditAccess": "CUSTOM", "formEditControls": [ { "formFields": ["total", "amount"] } ] }""");
        Assert.NotNull(RequestDesignRules.FieldLockReason(custom, CalculatedField, "total", Me));

        var hidden = Stage("""
            { "formVisibilityAccess": "CUSTOM", "formSecureControls": [ { "formFields": ["amount"], "visibilityMode": "HIDE" } ] }
            """);
        Assert.NotNull(RequestDesignRules.FieldLockReason(hidden, PlainField, "amount", Me));
        Assert.Null(RequestDesignRules.FieldLockReason(hidden, PlainField, "note", Me));
    }

    [Theory]
    [InlineData("""{ "settings": { "specific": { "isReadOnly": true } } }""")]
    [InlineData("""{ "settings": { "validation": { "readonlySettings": { "state": true } } } }""")]
    [InlineData("""{ "settings": { "general": { "visibility": "DISABLE" } } }""")]
    [InlineData("""{ "readOnly": true }""")]
    public void Form_read_only_settings_match_the_web(string field)
    {
        Assert.True(RequestDesignRules.FormMakesReadOnly(Stage(field)));
    }

    [Fact]
    public void Form_fields_are_found_anywhere_in_the_form_design()
    {
        var fields = RequestDesignRules.FormFields("""
            { "panels": [ { "id": "p1", "fields": [ { "id": "amount", "type": "NUMBER", "settings": {} } ] } ],
              "secondaryPanels": [ { "fields": [ { "id": "note", "type": "TEXT" } ] } ] }
            """);
        Assert.Contains("amount", fields.Keys);
        Assert.Contains("note", fields.Keys);
        Assert.Empty(RequestDesignRules.FormFields("{"));
    }
}
