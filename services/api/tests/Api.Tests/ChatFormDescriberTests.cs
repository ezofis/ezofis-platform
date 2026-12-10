using SaaSApp.Api.Services.ChatForms;

namespace SaaSApp.Api.Tests;

/// <summary>What a chat agent is told about a form with the Conversational layout.</summary>
public class ChatFormDescriberTests
{
    private const string Form = """
    {"settings":{"general":{"layout":"CONVERSATIONAL","chatAgent":"buyer"}},
     "panels":[{"fields":[
       {"id":"dept","label":"Department","type":"SINGLE_SELECT","settings":{"general":{"required":true},"specific":{"customOptions":"Engineering, Design"}}},
       {"id":"decision","label":"Decision","type":"SHORT_TEXT","settings":{}},
       {"id":"total","label":"Total","type":"CALCULATED","settings":{}},
       {"id":"secret","label":"Hidden","type":"SHORT_TEXT","settings":{"general":{"visibility":"HIDDEN"}}},
       {"id":"sign","label":"Signature","type":"SIGNATURE","settings":{}},
       {"id":"items","label":"Items","type":"TABLE","settings":{"specific":{"tableColumns":[
         {"id":"desc","label":"Description","type":"SHORT_TEXT"},{"id":"sum","label":"Sum","type":"CALCULATED"}]}}}
     ]}]}
    """;

    private const string Workflow = """
    {"blocks":[{"id":"s","type":"START","settings":{"formEditAccess":"CUSTOM",
      "formEditControls":[{"formFields":["dept","items","total","sign","secret"]}]}}]}
    """;

    [Fact]
    public void OnlyFieldsThePersonMayFillAtTheStartStepAreDescribed()
    {
        var described = ChatFormDescriber.Describe(Form, """{"blocks":[{"id":"s","type":"START","settings":{}}]}""", Guid.NewGuid());

        Assert.NotNull(described);
        Assert.Equal("buyer", described!.AgentSlug);
        Assert.Equal(["dept", "decision", "items"], described.Fields.Select(f => f.Id));
        Assert.Equal(["Engineering", "Design"], described.Fields[0].Options!);
        Assert.True(described.Fields[0].Required);
        Assert.Equal(["desc"], described.Fields[2].Columns!.Select(c => c.Id));
    }

    [Fact]
    public void AFieldTheFormBuilderMarksRequiredIsRequired()
    {
        const string form = """
        {"settings":{"general":{"layout":"CONVERSATIONAL","chatAgent":"buyer"}},
         "panels":[{"fields":[
           {"id":"need","label":"Needed by","type":"DATE","settings":{"validation":{"fieldRule":"REQUIRED"}}},
           {"id":"why","label":"Why","type":"LONG_TEXT","settings":{"validation":{"fieldRule":"OPTIONAL"}}}
         ]}]}
        """;
        var described = ChatFormDescriber.Describe(form, null, Guid.NewGuid())!;

        Assert.Equal([true, false], described.Fields.Select(f => f.Required));
    }

    [Fact]
    public void AStageThatNamesTheEditableFieldsLimitsWhatIsDescribed() =>
        Assert.Equal(["dept", "items"], ChatFormDescriber.Describe(Form, Workflow, Guid.NewGuid())!.Fields.Select(f => f.Id));

    [Fact]
    public void AFormWithoutTheLayoutOrAnAgentIsNotConversational()
    {
        Assert.Null(ChatFormDescriber.Describe(Form.Replace("CONVERSATIONAL", "CLASSIC"), Workflow, Guid.NewGuid()));
        Assert.Null(ChatFormDescriber.Describe(Form.Replace("\"chatAgent\":\"buyer\"", "\"chatAgent\":\"\""), Workflow, Guid.NewGuid()));
        Assert.Null(ChatFormDescriber.Describe(null, Workflow, Guid.NewGuid()));
    }
}
