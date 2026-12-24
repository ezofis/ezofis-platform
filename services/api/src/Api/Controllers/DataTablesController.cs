using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Data tables: user-defined tables filled by hand or synced from OneDrive or QuickBooks, used by
/// forms for lookups. Tenant admins and a table's creator have full access; other users get the
/// rights the table's access list grants.
/// </summary>
[ApiController]
[Route("api/data-tables")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class DataTablesController : ControllerBase
{
    private readonly IDataTableService _tables;
    private readonly ITenantProvider _tenantProvider;
    private readonly ITableAiService _ai;
    private readonly IActivityCreditCharger _credits;

    public DataTablesController(
        IDataTableService tables, ITenantProvider tenantProvider, ITableAiService ai, IActivityCreditCharger credits)
    {
        _tables = tables;
        _tenantProvider = tenantProvider;
        _ai = ai;
        _credits = credits;
    }

    [HttpGet]
    [ProducesResponseType(typeof(IReadOnlyList<DataTableListItemDto>), StatusCodes.Status200OK)]
    public Task<IActionResult> List(CancellationToken cancellationToken) =>
        Run(async () => Ok(await _tables.ListAsync(RequireTenantId(), Caller(), cancellationToken)));

    [HttpGet("{id:guid}")]
    [ProducesResponseType(typeof(DataTableDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> Get(Guid id, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.GetAsync(RequireTenantId(), Caller(), id, cancellationToken)));

    [HttpPost]
    [ProducesResponseType(typeof(DataTableDto), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public Task<IActionResult> Create([FromBody] DataTableUpsertDto? body, CancellationToken cancellationToken) =>
        Run(async () =>
        {
            if (body is null)
                return BadRequest(new { error = "Request body is required." });
            var result = await _tables.CreateAsync(RequireTenantId(), Caller(), body, cancellationToken);
            return CreatedAtAction(nameof(Get), new { id = result.Id }, result);
        });

    [HttpPut("{id:guid}")]
    [ProducesResponseType(typeof(DataTableDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> Update(Guid id, [FromBody] DataTableUpsertDto? body, CancellationToken cancellationToken) =>
        Run(async () => body is null
            ? BadRequest(new { error = "Request body is required." })
            : OkOrNotFound(await _tables.UpdateAsync(RequireTenantId(), Caller(), id, body, cancellationToken)));

    /// <summary>Changes only the name and/or description. Columns, source and access stay as they are.</summary>
    [HttpPatch("{id:guid}")]
    [ProducesResponseType(typeof(DataTableDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> Rename(Guid id, [FromBody] DataTableRenameDto? body, CancellationToken cancellationToken) =>
        Run(async () => body is null
            ? BadRequest(new { error = "Request body is required." })
            : OkOrNotFound(await _tables.RenameAsync(RequireTenantId(), Caller(), id, body, cancellationToken)));

    [HttpDelete("{id:guid}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public Task<IActionResult> Delete(Guid id, [FromQuery] bool force = false, CancellationToken cancellationToken = default) =>
        Run(async () => await _tables.DeleteAsync(RequireTenantId(), Caller(), id, force, cancellationToken) ? NoContent() : NotFound());

    /// <summary>Removes a deleted table and its rows for good. It cannot be restored afterwards.</summary>
    [HttpDelete("{id:guid}/permanent")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> Purge(Guid id, CancellationToken cancellationToken) =>
        Run(async () => await _tables.PurgeAsync(RequireTenantId(), Caller(), id, cancellationToken) ? NoContent() : NotFound());

    /// <summary>What uses the table: agents, workflows (SLA rules) and the agents allowed to change its rows.</summary>
    [HttpGet("{id:guid}/usage")]
    [ProducesResponseType(typeof(DataTableUsageDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> Usage(Guid id, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.UsageAsync(RequireTenantId(), Caller(), id, cancellationToken)));

    /// <summary>Deleted tables the caller manages. Their rows are kept, so a table can be brought back.</summary>
    [HttpGet("deleted")]
    [ProducesResponseType(typeof(IReadOnlyList<DataTableDeletedDto>), StatusCodes.Status200OK)]
    public Task<IActionResult> ListDeleted(CancellationToken cancellationToken) =>
        Run(async () => Ok(await _tables.ListDeletedAsync(RequireTenantId(), Caller(), cancellationToken)));

    /// <summary>One deleted table the caller manages (its name and row count), for the confirmation before bringing it back.</summary>
    [HttpGet("{id:guid}/deleted")]
    [ProducesResponseType(typeof(DataTableDeletedDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> GetDeleted(Guid id, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound((await _tables.ListDeletedAsync(RequireTenantId(), Caller(), cancellationToken)).FirstOrDefault(d => d.Id == id)));

    /// <summary>Brings a deleted table back with all its rows.</summary>
    [HttpPost("{id:guid}/restore")]
    [ProducesResponseType(typeof(DataTableDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> Restore(Guid id, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.RestoreAsync(RequireTenantId(), Caller(), id, cancellationToken)));

    /// <summary>
    /// The New Table chat: AI suggests the table's columns from a message. Nothing is saved; the caller then creates the
    /// table with POST /api/data-tables. 503 when it is turned off or the agents service cannot answer.
    /// </summary>
    [SaaSApp.Api.Filters.RequiresCredits]
    [HttpPost("ai/draft")]
    [ProducesResponseType(typeof(TableAiDraftResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task<IActionResult> AiDraft([FromBody] TableAiDraftRequest? body, CancellationToken cancellationToken) =>
        Run(async () =>
        {
            if (body is null)
                return BadRequest(new { error = "Request body is required." });
            var tenantId = RequireTenantId();
            var userId = RequireUserId();
            try
            {
                var draft = await _ai.DraftAsync(tenantId, userId, body, cancellationToken);
                // Charged once the AI answered; an unavailable AI (503 below) is free.
                await _credits.TryConsumeAsync(
                    tenantId, userId, ActivityCreditTypes.TableActivity, ActivityCreditTypes.TableDraftSubActivity,
                    "Table AI draft", draft.Usage, cancellationToken: cancellationToken);
                return Ok(draft);
            }
            catch (TableAiUnavailableException ex)
            {
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = ex.Message });
            }
        });

    /// <summary>Reads a source's fields with a sample value each, for mapping them to columns.</summary>
    [HttpPost("source-preview")]
    [ProducesResponseType(typeof(DataTableSourcePreviewDto), StatusCodes.Status200OK)]
    public Task<IActionResult> PreviewSource([FromBody] DataTableSourceDto? body, CancellationToken cancellationToken) =>
        Run(async () => body is null
            ? BadRequest(new { error = "Request body is required." })
            : Ok(await _tables.PreviewSourceAsync(body, cancellationToken)));

    /// <summary>Every connection type, and whether tables can read from it yet (others show as coming soon).</summary>
    [HttpGet("providers")]
    [ProducesResponseType(typeof(IReadOnlyList<DataTableProviderDto>), StatusCodes.Status200OK)]
    public IActionResult Providers() => Ok(DataTableProviders.All);

    /// <summary>Imports rows from an external connection into a manual table, mapping source fields to columns.</summary>
    [HttpPost("{id:guid}/import")]
    [ProducesResponseType(typeof(DataTableImportResultDto), StatusCodes.Status200OK)]
    public Task<IActionResult> Import(Guid id, [FromBody] DataTableImportRequestDto? body, CancellationToken cancellationToken) =>
        Run(async () => body is null
            ? BadRequest(new { error = "Request body is required." })
            : OkOrNotFound(await _tables.ImportAsync(RequireTenantId(), Caller(), id, body, cancellationToken)));

    /// <summary>Reads the field names of an uploaded Excel (.xlsx) or CSV file, for mapping them to columns.</summary>
    [HttpPost("file-preview")]
    [RequestSizeLimit(MaxUploadBytes)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxUploadBytes)]
    [ProducesResponseType(typeof(DataTableSourcePreviewDto), StatusCodes.Status200OK)]
    public Task<IActionResult> PreviewFile(IFormFile? file, [FromForm] string? sheetName, CancellationToken cancellationToken) =>
        Run(async () =>
        {
            if (file is null || file.Length == 0)
                return BadRequest(new { error = "Choose an Excel or CSV file." });
            await using var stream = file.OpenReadStream();
            return Ok(await _tables.PreviewFileAsync(stream, file.FileName, sheetName, cancellationToken));
        });

    /// <summary>Imports rows from an uploaded Excel (.xlsx) or CSV file. Form fields: file, sheetName, mode, mapping (JSON array of { columnKey, sourceField }). In an .xlsx file, a sheet named like a line-item (TABLE) column supplies that column's rows: it has the table's Unique column(s) to link each line to its main row, and one column per inner column.</summary>
    [HttpPost("{id:guid}/import-file")]
    [RequestSizeLimit(MaxUploadBytes)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxUploadBytes)]
    [ProducesResponseType(typeof(DataTableImportResultDto), StatusCodes.Status200OK)]
    public Task<IActionResult> ImportFile(
        Guid id,
        IFormFile? file,
        [FromForm] string? sheetName,
        [FromForm] string? mode,
        [FromForm] string? mapping,
        CancellationToken cancellationToken) =>
        Run(async () =>
        {
            if (file is null || file.Length == 0)
                return BadRequest(new { error = "Choose an Excel or CSV file." });
            List<DataTableFieldMapDto> map;
            try
            {
                map = JsonSerializer.Deserialize<List<DataTableFieldMapDto>>(mapping ?? "[]", MappingJson) ?? [];
            }
            catch (JsonException)
            {
                return BadRequest(new { error = "Column mapping is not valid." });
            }

            await using var stream = file.OpenReadStream();
            return OkOrNotFound(await _tables.ImportFileAsync(
                RequireTenantId(), Caller(), id, stream, file.FileName, sheetName, map, mode, cancellationToken));
        });

    private const long MaxUploadBytes = 500L * 1024 * 1024;
    private static readonly JsonSerializerOptions MappingJson = new(JsonSerializerDefaults.Web);

    /// <summary>The table's last import or sync: rows so far and whether it finished. 204 when it had none.</summary>
    [HttpGet("{id:guid}/job")]
    [ProducesResponseType(typeof(DataTableJobDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    public Task<IActionResult> Job(Guid id, CancellationToken cancellationToken) =>
        Run(async () => await _tables.GetJobAsync(RequireTenantId(), Caller(), id, cancellationToken) is { } job ? Ok(job) : NoContent());

    /// <summary>Replaces a synced table's rows with its source's current data.</summary>
    [HttpPost("{id:guid}/sync")]
    [ProducesResponseType(typeof(DataTableDto), StatusCodes.Status200OK)]
    public Task<IActionResult> Sync(Guid id, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.SyncAsync(RequireTenantId(), Caller(), id, cancellationToken)));

    [HttpGet("{id:guid}/rows")]
    [ProducesResponseType(typeof(DataTableRowPageDto), StatusCodes.Status200OK)]
    public Task<IActionResult> ListRows(
        Guid id,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 25,
        [FromQuery] string? search = null,
        [FromQuery] string? sortBy = null,
        [FromQuery] bool sortDesc = false,
        [FromQuery] string? filters = null,
        CancellationToken cancellationToken = default) =>
        Run(async () => OkOrNotFound(await _tables.ListRowsAsync(
            RequireTenantId(), Caller(), id,
            new DataTableRowQuery(page, pageSize, search, sortBy, sortDesc, ParseFilters(filters)), cancellationToken)));

    /// <summary>The <c>filters</c> query value: a JSON list such as <c>[{"key":"supplier","contains":"ever"}]</c>.</summary>
    private static IReadOnlyList<DataTableColumnFilter>? ParseFilters(string? filters)
    {
        if (string.IsNullOrWhiteSpace(filters))
            return null;
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<List<DataTableColumnFilter>>(
                filters, new System.Text.Json.JsonSerializerOptions { PropertyNameCaseInsensitive = true });
        }
        catch (System.Text.Json.JsonException)
        {
            throw new ArgumentException("The filters are not valid.");
        }
    }

    [HttpPost("{id:guid}/rows")]
    [ProducesResponseType(typeof(DataTableRowDto), StatusCodes.Status200OK)]
    public Task<IActionResult> AddRow(Guid id, [FromBody] DataTableRowRequest? body, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.AddRowAsync(
            RequireTenantId(), Caller(), id, body?.ToValues() ?? new Dictionary<string, object?>(), cancellationToken)));

    [HttpPut("{id:guid}/rows/{rowId:guid}")]
    [ProducesResponseType(typeof(DataTableRowDto), StatusCodes.Status200OK)]
    public Task<IActionResult> UpdateRow(Guid id, Guid rowId, [FromBody] DataTableRowRequest? body, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.UpdateRowAsync(
            RequireTenantId(), Caller(), id, rowId, body?.ToValues() ?? new Dictionary<string, object?>(), cancellationToken)));

    [HttpPost("{id:guid}/rows/delete")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    public Task<IActionResult> DeleteRows(Guid id, [FromBody] DataTableRowDeleteRequest? body, CancellationToken cancellationToken) =>
        Run(async () => await _tables.DeleteRowsAsync(RequireTenantId(), Caller(), id, body?.RowIds ?? [], cancellationToken)
            ? NoContent()
            : NotFound());

    /// <summary>The table's change log: who changed rows (a person, an agent or the system), how (web or MCP) and the old and new values.</summary>
    [HttpGet("{id:guid}/changes")]
    [ProducesResponseType(typeof(DataTableChangePageDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> ListChanges(
        Guid id, [FromQuery] int page = 1, [FromQuery] int pageSize = 50, CancellationToken cancellationToken = default) =>
        Run(async () => OkOrNotFound(await _tables.ListChangesAsync(RequireTenantId(), Caller(), id, null, page, pageSize, cancellationToken)));

    /// <summary>The history of one row, also after the row was deleted.</summary>
    [HttpGet("{id:guid}/rows/{rowId:guid}/history")]
    [ProducesResponseType(typeof(DataTableChangePageDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> RowHistory(
        Guid id, Guid rowId, [FromQuery] int page = 1, [FromQuery] int pageSize = 50, CancellationToken cancellationToken = default) =>
        Run(async () => OkOrNotFound(await _tables.ListChangesAsync(RequireTenantId(), Caller(), id, rowId, page, pageSize, cancellationToken)));

    /// <summary>The agents allowed to add and update this table's rows. For people who manage the table.</summary>
    [HttpGet("{id:guid}/agents")]
    [ProducesResponseType(typeof(IReadOnlyList<string>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> ListAgentWriters(Guid id, CancellationToken cancellationToken) =>
        Run(async () => OkOrNotFound(await _tables.ListAgentWritersAsync(RequireTenantId(), Caller(), id, cancellationToken)));

    /// <summary>Allows an agent to add and update this table's rows, or stops it. Agents never delete rows.</summary>
    [HttpPut("{id:guid}/agents/{agent}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public Task<IActionResult> SetAgentWriter(
        Guid id, string agent, [FromBody] DataTableAgentWriterRequest? body, CancellationToken cancellationToken) =>
        Run(async () => body is null
            ? BadRequest(new { error = "Request body is required." })
            : await _tables.SetAgentWriterAsync(RequireTenantId(), Caller(), id, agent, body.Allowed, cancellationToken)
                ? NoContent()
                : NotFound());

    private async Task<IActionResult> Run(Func<Task<IActionResult>> action)
    {
        try
        {
            return await action();
        }
        catch (DataTableForbiddenException ex)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { error = ex.Message });
        }
        catch (DataTableInUseException ex)
        {
            return Conflict(new { error = "table_in_use", message = ex.Message, usage = ex.Usage });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (NotSupportedException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("connector secret", StringComparison.OrdinalIgnoreCase))
        {
            // The connection's stored sign-in was encrypted with another server's key (e.g. a copied database).
            return BadRequest(new { error = "This connection's saved sign-in can't be read on this server. Reconnect it in Settings > Connections, then try again." });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not connected", StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest(new { error = "This connection isn't signed in. Open Settings > Connections, connect it, then try again." });
        }
        catch (HttpRequestException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = $"The connection did not respond: {ex.Message}" });
        }
    }

    private IActionResult OkOrNotFound(object? value) => value is null ? NotFound() : Ok(value);

    private DataTableCaller Caller() => new(RequireUserId(), IsAdmin());

    private bool IsAdmin() =>
        User.IsInRole("Admin")
        || User.HasClaim(ClaimTypes.Role, "Admin")
        || User.HasClaim("role", "Admin");

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId() ?? throw new InvalidOperationException("X-Tenant-Id header is required.");

    private Guid RequireUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue("sub")
            ?? User.FindFirstValue("userId");
        return Guid.TryParse(raw, out var id) ? id : throw new InvalidOperationException("User id is required.");
    }
}

public sealed record DataTableRowRequest(Dictionary<string, JsonElement>? Values)
{
    public IReadOnlyDictionary<string, object?> ToValues() =>
        (Values ?? []).ToDictionary(kv => kv.Key, kv => (object?)kv.Value);
}

public sealed record DataTableRowDeleteRequest(List<Guid>? RowIds);

public sealed record DataTableAgentWriterRequest(bool Allowed);
