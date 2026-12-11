namespace SaaSApp.Api.Options;

/// <summary>
/// The New Table chat (Settings > Tables): the agents service suggests the columns; the person creates the table.
/// Set <c>TableAi__Enabled=false</c> to turn it off; tables can then only be built by hand.
/// </summary>
public sealed class TableAiOptions
{
    public const string SectionName = "TableAi";

    public bool Enabled { get; set; } = true;

    public int TimeoutSeconds { get; set; } = 90;
}
