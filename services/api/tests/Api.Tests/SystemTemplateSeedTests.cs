using SaaSApp.Api.Services.Templates;

namespace SaaSApp.Api.Tests;

public sealed class SystemTemplateSeedTests
{
    [Fact]
    public void BuiltInRows_ReadBackAsTheBuiltInCards()
    {
        var rows = SystemTemplateStore.BuiltInRows();

        foreach (var module in TemplateModules.All)
        {
            var seeded = rows.Where(r => r.Module == module).OrderBy(r => r.SortOrder).ToList();
            var builtIn = SystemTemplateCatalog.ForModule(module);
            Assert.NotEmpty(builtIn);
            Assert.Equal(builtIn.Select(t => t.Id), seeded.Select(r => r.Key));
            foreach (var (expected, row) in builtIn.Zip(seeded))
            {
                var card = SystemTemplateStore.ToCard(row);
                Assert.Equal(expected.Category, card.Category);
                Assert.Equal(expected.Icon, card.Icon);
                Assert.Equal(expected.Strip, card.Strip);
                Assert.Equal(expected.Tags, card.Tags);
                Assert.Equal(expected.Badge, card.Badge);
                Assert.Null(SystemTemplateStore.Definition(row));
            }
        }
    }
}
