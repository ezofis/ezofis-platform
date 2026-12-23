using System.Text.Json;
using Azure.Storage.Blobs;
using MediatR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Catalog.Entities;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The real <see cref="IAgentStepEnvironment"/>: workflow repository, stored workflow JSON, ticket attachments (tenant blob container),
/// form values, MediatR move-next and the pilot comment author. Thin glue; the step logic is in <see cref="AgentStepService"/>.
/// Blob and pilot lookups follow the FTL pipeline's approach (copied, not shared: FtlAgentPipelineService is not edited in Phase 2).
/// </summary>
public sealed class AgentStepEnvironment : IAgentStepEnvironment
{
    private const string DefaultPilotEmail = "pilot@ezofis.com";

    private readonly IWorkflowRepository _repository;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IDynamicTableRepository _attachments;
    private readonly IWorkflowLegacyMailboxSyncService _mailbox;
    private readonly IWorkflowEzfbFormDataLoader _formData;
    private readonly IMediator _mediator;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IConfiguration _configuration;
    private readonly ILogger<AgentStepEnvironment> _logger;
    private readonly IAgentFormStore? _forms;
    private readonly IDbContextFactory<CatalogDbContext>? _catalog;
    private readonly IRepositoryAgentFileLinks? _storageLinks;
    private readonly IRepositoryItemQueryService? _items;

    public AgentStepEnvironment(
        IWorkflowRepository repository,
        IWorkflowJsonStorageService workflowJson,
        IDynamicTableRepository attachments,
        IWorkflowLegacyMailboxSyncService mailbox,
        IWorkflowEzfbFormDataLoader formData,
        IMediator mediator,
        ITenantConnectionProvider connectionProvider,
        IConfiguration configuration,
        ILogger<AgentStepEnvironment> logger,
        IAgentFormStore? forms = null,
        IDbContextFactory<CatalogDbContext>? catalog = null,
        IRepositoryAgentFileLinks? storageLinks = null,
        IRepositoryItemQueryService? items = null)
    {
        _storageLinks = storageLinks;
        _items = items;
        _catalog = catalog;
        _forms = forms;
        _repository = repository;
        _workflowJson = workflowJson;
        _attachments = attachments;
        _mailbox = mailbox;
        _formData = formData;
        _mediator = mediator;
        _connectionProvider = connectionProvider;
        _configuration = configuration;
        _logger = logger;
    }

    public async Task<AgentStepContext?> LoadAsync(Guid workflowId, Guid instanceId, string activityId, string? formIdHint, CancellationToken cancellationToken)
    {
        var workflow = await _repository.GetByIdWithStepsAsync(workflowId, cancellationToken);
        if (workflow == null)
            return null;
        var step = workflow.Steps.FirstOrDefault(s =>
            string.Equals(s.ActivityId, activityId, StringComparison.OrdinalIgnoreCase)
            || string.Equals(s.Id.ToString("D"), activityId, StringComparison.OrdinalIgnoreCase));
        if (step == null)
            return null;

        var json = await _workflowJson.GetWorkflowJsonAsync(workflowId, cancellationToken);
        var key = AgentStepDetector.ActivityIdOf(step);
        WorkflowAgentNodeJson.TryRead(json, key, out var settings);
        var nodeName = WorkflowAgentNodeJson.ReadBlockName(json, key) ?? step.Name;

        var identity = await _mailbox.TryGetProcessFormIdentityAsync(workflowId, instanceId, cancellationToken);
        var formId = formIdHint;
        if (string.IsNullOrWhiteSpace(formId))
            formId = workflow.FormId;
        if (string.IsNullOrWhiteSpace(formId))
            formId = identity?.FormId;

        return new AgentStepContext(step, workflow.Steps.OrderBy(s => s.Order).ToList(), settings, nodeName, formId, identity?.FormEntryId, workflow.RepositoryId);
    }

    public async Task<IReadOnlyList<AgentInputFile>> ListFilesAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken)
    {
        var rows = await _attachments.GetAttachmentsAsync(workflowId, instanceId, cancellationToken);
        return rows
            .Where(r => !string.IsNullOrWhiteSpace(r.FilePath))
            .Select(r => new AgentInputFile(r.Id, r.FileName ?? "attachment", r.FilePath!, r.FileSize, r.ContentType, r.CreatedAtUtc, r.RepositoryId, r.ItemId))
            .ToList();
    }

    public async Task<byte[]?> TryReadSmallFileAsync(Guid tenantId, string blobPath, long maxBytes, CancellationToken cancellationToken)
    {
        var connectionString = _configuration["EzofisBlobStorage:ConnectionString"]
            ?? _configuration["WorkflowJsonStorage:Blob:ConnectionString"]
            ?? _configuration["WorkflowJsonStorage:ConnectionString"];
        if (string.IsNullOrWhiteSpace(connectionString))
            return null;
        var prefix = (_configuration["EzofisBlobStorage:ContainerPrefix"]
            ?? _configuration["WorkflowJsonStorage:Blob:ContainerPrefix"]
            ?? "ezts").ToLowerInvariant();
        try
        {
            var blob = new BlobServiceClient(connectionString)
                .GetBlobContainerClient($"{prefix}{tenantId:N}")
                .GetBlobClient(blobPath);
            var props = await blob.GetPropertiesAsync(cancellationToken: cancellationToken);
            if (props.Value.ContentLength > maxBytes)
                return null;
            var download = await blob.DownloadContentAsync(cancellationToken);
            return download.Value.Content.ToArray();
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Not fatal: the file then travels as a blob path and the agents read it themselves.
            _logger.LogWarning("Small attachment could not be read for inline sending ({Error}); sending its blob path.", ex.GetType().Name);
            return null;
        }
    }

    public async Task<byte[]?> TryReadConnectedFileAsync(Guid tenantId, AgentInputFile file, long maxBytes, CancellationToken cancellationToken)
    {
        if (_storageLinks == null || _items == null || file.RepositoryId is not { } repositoryId || file.ItemId is not { } itemId)
            return null;
        try
        {
            if (!await _storageLinks.IsOutsideEzofisAsync(tenantId, repositoryId, itemId, cancellationToken))
                return null;
            var content = await _items.OpenItemFileAsync(repositoryId, tenantId, itemId, cancellationToken);
            if (content == null)
                return null;
            await using var stream = content.Stream;
            using var buffer = new MemoryStream();
            var chunk = new byte[81920];
            int read;
            while ((read = await stream.ReadAsync(chunk, cancellationToken)) > 0)
            {
                // Stop as soon as the file is over the limit: a provider's reported length is not relied on.
                if (buffer.Length + read > maxBytes)
                {
                    _logger.LogWarning("Attachment {FileId} in connected storage is over {MaxBytes} bytes; it is not sent.", file.Id, maxBytes);
                    return null;
                }

                buffer.Write(chunk, 0, read);
            }

            return buffer.ToArray();
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Attachment {FileId} could not be read from connected storage.", file.Id);
            return null;
        }
    }

    public async Task<IReadOnlyDictionary<string, string>> LoadTicketValuesAsync(
        AgentStepContext context,
        Guid instanceId,
        IReadOnlyCollection<string> sources,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var wantsForm = sources.Any(s => s.StartsWith("form.", StringComparison.OrdinalIgnoreCase));
        var wantsTicket = sources.Any(s => s.StartsWith("ticket.", StringComparison.OrdinalIgnoreCase));

        if (wantsForm && !string.IsNullOrWhiteSpace(context.FormId) && context.FormEntryId is { } entryId && entryId != Guid.Empty)
        {
            var formJson = await _formData.LoadFormDataJsonAsync(context.FormId!, entryId, cancellationToken);
            foreach (var (jsonId, value) in ReadFlatObject(formJson))
            {
                if (sources.Contains("form." + jsonId, StringComparer.OrdinalIgnoreCase))
                    result["form." + jsonId] = value;
            }
        }

        if (wantsTicket)
        {
            var instance = await _repository.GetInstanceByIdAsync(instanceId, cancellationToken);
            var bag = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var json in new[] { instance?.CustomFieldsJson, instance?.Context })
            {
                foreach (var (k, v) in ReadFlatObject(json))
                    bag.TryAdd(k, v);
            }

            foreach (var name in new[] { "subject", "body", "from", "receivedAt" })
            {
                if (sources.Contains("ticket." + name, StringComparer.OrdinalIgnoreCase) && bag.TryGetValue(name, out var v) && v.Length > 0)
                    result["ticket." + name] = v;
            }
        }

        return result;
    }

    public async Task<IReadOnlyList<AgentFormAnswer>> LoadFormAnswersAsync(AgentStepContext context, Guid workflowId, CancellationToken cancellationToken)
    {
        if (_forms == null || string.IsNullOrWhiteSpace(context.FormId) || context.FormEntryId is not { } entryId || entryId == Guid.Empty)
            return [];

        var formJson = await _formData.LoadFormDataJsonAsync(context.FormId!, entryId, cancellationToken);
        if (string.IsNullOrWhiteSpace(formJson))
            return [];

        var controls = await _forms.LoadControlsAsync(context.FormId!, cancellationToken);
        var workflowJson = await _workflowJson.GetWorkflowJsonAsync(workflowId, cancellationToken);
        var agentWritten = AgentFormNote.AgentWrittenControls(WorkflowAgentNodeJson.ReadAll(workflowJson).Values);
        return AgentFormNote.Answers(controls, AgentFormText.ParseFormData(formJson), agentWritten);
    }

    public async Task<bool> IsSandboxAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        if (_catalog is null)
            return false;
        await using var catalog = await _catalog.CreateDbContextAsync(cancellationToken);
        return await catalog.Tenants.AsNoTracking()
            .AnyAsync(t => t.Id == tenantId && t.Environment == TenantEnvironment.Sandbox, cancellationToken);
    }

    public async Task<bool> IsTicketOnActivityAsync(Guid instanceId, string activityId, CancellationToken cancellationToken)
    {
        var instance = await _repository.GetInstanceByIdAsync(instanceId, cancellationToken);
        if (instance == null || instance.Status is WorkflowInstanceStatus.Completed or WorkflowInstanceStatus.Cancelled)
            return false;
        var current = instance.CurrentStepInstanceId is { } id
            ? instance.StepInstances.FirstOrDefault(s => s.Id == id)
            : null;
        // Unknown current step (not loaded): assume the ticket is on the node rather than silently skipping the agent.
        return current?.ActivityId is not { Length: > 0 } actual
            || string.Equals(actual, activityId, StringComparison.OrdinalIgnoreCase);
    }

    public Task<MoveToNextStepCommandResult> MoveAsync(MoveToNextStepCommand command, CancellationToken cancellationToken) =>
        _mediator.Send(command, cancellationToken);

    public Task AddCommentAsync(Guid workflowId, Guid instanceId, string comment, Guid createdBy, CancellationToken cancellationToken) =>
        _attachments.AddCommentAsync(workflowId, instanceId, comment, createdBy, cancellationToken: cancellationToken);

    public async Task<Guid?> ResolveCommentAuthorAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs) || tenantId == Guid.Empty)
            return null;
        var pilotEmail = _configuration["TenantPilotUser:Email"]?.Trim();
        if (string.IsNullOrWhiteSpace(pilotEmail))
            pilotEmail = DefaultPilotEmail;
        try
        {
            await using var connection = new NpgsqlConnection(tenantCs);
            await connection.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand("""
                SELECT "Id"
                FROM users."Users"
                WHERE "TenantId" = @TenantId
                  AND LOWER("Email") = LOWER(@Email)
                  AND "IsDeleted" = false
                LIMIT 1
                """, connection);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Email", pilotEmail);
            var value = await cmd.ExecuteScalarAsync(cancellationToken);
            return value is Guid id && id != Guid.Empty ? id : null;
        }
        catch (PostgresException ex)
        {
            _logger.LogWarning(ex, "Pilot user lookup failed for tenant {TenantId}; the agent comment falls back to the job user.", tenantId);
            return null;
        }
    }

    private static IEnumerable<(string Key, string Value)> ReadFlatObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            yield break;
        JsonDocument? doc = null;
        try
        {
            doc = JsonDocument.Parse(json);
        }
        catch (JsonException)
        {
            yield break;
        }

        using (doc)
        {
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                yield break;
            foreach (var p in doc.RootElement.EnumerateObject())
            {
                var text = p.Value.ValueKind switch
                {
                    JsonValueKind.String => p.Value.GetString() ?? string.Empty,
                    JsonValueKind.Null or JsonValueKind.Undefined => string.Empty,
                    _ => p.Value.GetRawText(),
                };
                yield return (p.Name, text);
            }
        }
    }
}
