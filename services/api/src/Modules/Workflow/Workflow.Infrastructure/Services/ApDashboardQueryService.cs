using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Caching.Memory;
using Npgsql;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// AP Command Center dashboard: aggregates invoice rows from workflow.agentDataValidation_* and ezfb form tables.
/// </summary>
public sealed class ApDashboardQueryService : IApDashboardQueryService
{
  private readonly ITenantContext _tenantContext;
  private readonly IWorkflowRepository _workflowRepository;
  private readonly IWorkflowEzfbFormDataLoader _formDataLoader;
  private readonly IApDashboardInsightsClient _insightsClient;
  private readonly IMemoryCache _cache;
  private readonly ILogger<ApDashboardQueryService> _logger;
  private readonly SaaSApp.Repository.Application.Contracts.IActivityCreditCharger? _credits;

  /// <summary>How long the loaded invoice list is reused, so filter changes do not hit the database again.</summary>
  internal static readonly TimeSpan InvoiceCacheTtl = TimeSpan.FromSeconds(60);

  /// <summary>How long AI insights are reused for identical dashboard content.</summary>
  internal static readonly TimeSpan InsightsCacheTtl = TimeSpan.FromMinutes(10);

  public ApDashboardQueryService(
    ITenantContext tenantContext,
    IWorkflowRepository workflowRepository,
    IWorkflowEzfbFormDataLoader formDataLoader,
    IApDashboardInsightsClient insightsClient,
    IMemoryCache cache,
    ILogger<ApDashboardQueryService> logger,
    SaaSApp.Repository.Application.Contracts.IActivityCreditCharger? credits = null)
  {
    _credits = credits;
    _cache = cache;
    _tenantContext = tenantContext;
    _workflowRepository = workflowRepository;
    _formDataLoader = formDataLoader;
    _insightsClient = insightsClient;
    _logger = logger;
  }

  public async Task<ApDashboardResult> GetDashboardAsync(
    Guid tenantId,
    ApDashboardRequest request,
    CancellationToken cancellationToken = default)
  {
    var result = await BuildResultAsync(tenantId, request, cancellationToken);
    if (!request.IncludeInsights)
      return result;

    var insights = await GetInsightsForResultAsync(tenantId, result, cancellationToken);
    return result with { Insights = insights };
  }

  public async Task<IReadOnlyList<string>> GetInsightsAsync(
    Guid tenantId,
    ApDashboardRequest request,
    CancellationToken cancellationToken = default)
  {
    // Insights only need the aggregates, not the invoice rows.
    var result = await BuildResultAsync(
      tenantId,
      request with { IncludeInvoiceDetails = false, IncludeInsights = false },
      cancellationToken);
    return await GetInsightsForResultAsync(tenantId, result, cancellationToken);
  }

  private async Task<IReadOnlyList<string>> GetInsightsForResultAsync(
    Guid tenantId,
    ApDashboardResult result,
    CancellationToken cancellationToken)
  {
    var key = InsightsCacheKey(tenantId, result);
    if (_cache.TryGetValue(key, out IReadOnlyList<string>? cached) && cached is not null)
      return cached;

    var answer = await _insightsClient.GetInsightsAsync(result, cancellationToken);
    var insights = answer.Insights;
    // Do not cache failures/empty answers: the next call should try again.
    if (insights.Count > 0)
    {
      _cache.Set(key, insights, InsightsCacheTtl);
      // 1 credit per 2,000 tokens of a fresh AI answer; a cached answer (same content within 10 minutes) and an empty answer are free.
      if (_credits is not null)
        await _credits.TryConsumeAsync(
          tenantId,
          null,
          SaaSApp.Repository.Application.Contracts.ActivityCreditTypes.InsightActivity,
          SaaSApp.Repository.Application.Contracts.ActivityCreditTypes.ApDashboardInsightSubActivity,
          "AP dashboard insights",
          SaaSApp.Repository.Application.Contracts.AiTokenUsage.FromAgentJson(answer.AgentBody),
          "reports.ap-dashboard",
          cancellationToken);
    }
    return insights;
  }

  /// <summary>Same dashboard content gives the same key. Time-dependent range end and the insights themselves are left out.</summary>
  internal static string InsightsCacheKey(Guid tenantId, ApDashboardResult result)
  {
    var normalized = result with { RangeEndUtc = default, Insights = null, Invoices = null };
    var json = JsonSerializer.Serialize(normalized);
    var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json)));
    return $"ap-dashboard:insights:{tenantId:N}:{hash}";
  }

  private async Task<ApDashboardResult> BuildResultAsync(
    Guid tenantId,
    ApDashboardRequest request,
    CancellationToken cancellationToken)
  {
    var (rangeStart, rangeEnd) = ResolveRange(request);
    var (prevStart, prevEnd) = ResolvePreviousRange(request.Period, rangeStart, rangeEnd);

    var allInvoices = await GetAllInvoicesCachedAsync(tenantId, request, cancellationToken);

    // Build dropdown options from the selected period (before extra filters),
    // so UI still shows available departments/suppliers for the day/month window.
    // period "all" keeps every invoice, including rows with no date.
    IReadOnlyList<ApDashboardInvoiceDto> inPeriod = request.Period == ApDashboardPeriod.All
      ? allInvoices
      : allInvoices
        .Where(i => InRange(ResolvePeriodDate(i, request.Period), rangeStart, rangeEnd))
        .ToList();
    var filterOptions = ApDashboardFilterSupport.BuildFilterOptions(inPeriod);
    var current = ApDashboardFilterSupport.ApplyFilters(inPeriod, request);
    var previous = request.Period == ApDashboardPeriod.All
      ? current
      : ApDashboardFilterSupport.ApplyFilters(
        allInvoices.Where(i => InRange(ResolvePeriodDate(i, request.Period), prevStart, prevEnd)).ToList(),
        request);

    var result = ApDashboardBuilder.Build(
      request,
      rangeStart,
      rangeEnd,
      prevStart,
      prevEnd,
      current,
      previous,
      filterOptions);

    return result;
  }

  private async Task<IReadOnlyList<ApDashboardInvoiceDto>> GetAllInvoicesCachedAsync(
    Guid tenantId,
    ApDashboardRequest request,
    CancellationToken cancellationToken)
  {
    var connectionString = _tenantContext.ConnectionString
      ?? throw new InvalidOperationException("Tenant connection string not resolved.");
    var key = $"ap-dashboard:invoices:{tenantId:N}:{request.WorkflowId:N}";

    if (request.ForceRefresh)
      _cache.Remove(key);

    if (_cache.TryGetValue(key, out List<ApDashboardInvoiceDto>? cached) && cached is not null)
      return cached;

    // Only a finished load is cached (the load uses scoped services and the caller's token).
    var loaded = await LoadAllInvoicesAsync(tenantId, connectionString, request.WorkflowId, cancellationToken);
    _cache.Set(key, loaded, InvoiceCacheTtl);
    return loaded;
  }

  private async Task<List<ApDashboardInvoiceDto>> LoadAllInvoicesAsync(
    Guid tenantId,
    string connectionString,
    Guid? requestedWorkflowId,
    CancellationToken cancellationToken)
  {
    var workflows = await _workflowRepository.ListAsync(cancellationToken);
    var workflowBySuffix = workflows.ToDictionary(
      w => w.Id.ToString("N")[..8],
      w => w,
      StringComparer.OrdinalIgnoreCase);

    var allInvoices = new List<ApDashboardInvoiceDto>();
    await using var connection = new NpgsqlConnection(connectionString);
    await connection.OpenAsync(cancellationToken);

    var agentTables = await DiscoverAgentValidationTablesAsync(connection, cancellationToken);
    if (agentTables.Count == 0)
    {
      _logger.LogWarning(
        "AP dashboard: no workflow.agentDataValidation_* tables found for tenant {TenantId}.",
        tenantId);
    }

    foreach (var agentTable in agentTables)
    {
      var suffix = AgentTableSuffix(agentTable);
      if (requestedWorkflowId is Guid wfId
          && !string.Equals(suffix, wfId.ToString("N")[..8], StringComparison.OrdinalIgnoreCase))
        continue;

      workflowBySuffix.TryGetValue(suffix, out var workflow);
      var workflowId = workflow?.Id ?? requestedWorkflowId ?? Guid.Empty;
      if (workflowId == Guid.Empty)
      {
        workflowId = workflows.FirstOrDefault(w =>
            w.Id.ToString("N").StartsWith(suffix, StringComparison.OrdinalIgnoreCase))?.Id
          ?? Guid.Empty;
      }

      var workflowName = workflow?.Name ?? $"AP Workflow ({suffix})";

      try
      {
        var rows = await LoadAgentTableInvoicesAsync(
          connection,
          agentTable,
          suffix,
          workflowId,
          workflowName,
          cancellationToken);
        _logger.LogInformation(
          "AP dashboard loaded {RowCount} invoice row(s) from workflow.{AgentTable}.",
          rows.Count,
          agentTable);
        allInvoices.AddRange(rows);
      }
      catch (Exception ex) when (ex is not OperationCanceledException)
      {
        _logger.LogWarning(ex, "AP dashboard skipped agent table {AgentTable}.", agentTable);
      }
    }

    if (allInvoices.Count == 0)
      _logger.LogWarning(
        "AP dashboard loaded 0 invoices for tenant {TenantId} from {AgentTableCount} agent table(s).",
        tenantId,
        agentTables.Count);

    return allInvoices;
  }

  private async Task<List<ApDashboardInvoiceDto>> LoadAgentTableInvoicesAsync(
    NpgsqlConnection connection,
    string agentTable,
    string suffix,
    Guid workflowId,
    string workflowName,
    CancellationToken cancellationToken)
  {
    // Core source: latest AgentResponse per instance — no joins required.
    var sql = $"""
SELECT
    a.process_id AS instance_id,
    a.agent_response,
    a.created_at AS agent_created_at
FROM (
    SELECT process_id, MAX(id) AS max_id
    FROM workflow.{agentTable}
    WHERE is_deleted = false
    GROUP BY process_id
) latest
INNER JOIN workflow.{agentTable} a ON a.id = latest.max_id
WHERE a.is_deleted = false;
""";

    var list = new List<RawAgentRow>();
    await using (var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 60 })
    {
      await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
      {
        list.Add(new RawAgentRow(
          reader.GetGuid(0),
          reader.IsDBNull(1) ? null : reader.GetString(1),
          reader.IsDBNull(2) ? (DateTime?)null : reader.GetDateTime(2)));
      }
    }

    // One query per table for all instances (was 3 to 5 queries per invoice).
    var ids = list.Select(r => r.InstanceId).Distinct().ToArray();
    var instances = await TryLoadInstancesBulkAsync(connection, suffix, ids, cancellationToken);
    var transactions = await TryLoadLatestTransactionsBulkAsync(connection, suffix, ids, cancellationToken);
    var hasProcessForm = await TableExistsAsync(connection, $"process_form_{suffix}", cancellationToken);

    var invoices = new List<ApDashboardInvoiceDto>(list.Count);
    foreach (var row in list)
    {
      var fields = ParseAgentFields(row.AgentJson);
      ApplyApFieldAliases(fields);

      if (hasProcessForm && NeedsFormFallback(fields))
      {
        try
        {
          await TryMergeFormFieldsFromProcessFormAsync(
            connection,
            suffix,
            row.InstanceId,
            fields,
            cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
          _logger.LogDebug(ex, "AP dashboard form fallback skipped for instance {InstanceId}.", row.InstanceId);
        }
      }

      instances.TryGetValue(row.InstanceId, out var inst);
      transactions.TryGetValue(row.InstanceId, out var tx);

      invoices.Add(MapInvoice(
        workflowId,
        workflowName,
        row.InstanceId,
        inst?.Reference,
        fields,
        inst?.InstanceStatus,
        tx?.Review,
        tx?.StageType,
        tx?.Accepted ?? false,
        inst?.StartedAt,
        inst?.CompletedAt,
        row.AgentCreatedAt));
    }

    return invoices;
  }

  private sealed record InstanceRow(
    string? Reference,
    string? InstanceStatus,
    DateTime? StartedAt,
    DateTime? CompletedAt);

  internal sealed record TransactionRow(string? Review, string? StageType, bool Accepted = false);

  /// <summary>
  /// Where a request stands, from its history rows ordered newest first. A finished request ends on an
  /// END row that carries no review, so the decision (approve, reject, paid) is read from the row
  /// before it. Forward rows only record a reassignment and are not decisions.
  /// </summary>
  internal static TransactionRow LatestState(IReadOnlyList<TransactionRow> newestFirst)
  {
    var accepted = newestFirst.Any(row =>
      row.Review?.Contains("approv", StringComparison.OrdinalIgnoreCase) == true
      || row.Review?.Contains("verif", StringComparison.OrdinalIgnoreCase) == true);
    var latest = newestFirst[0] with { Accepted = accepted };
    if (!string.IsNullOrWhiteSpace(latest.Review)
        || !string.Equals(latest.StageType?.Trim(), "END", StringComparison.OrdinalIgnoreCase))
      return latest;

    var decision = newestFirst.FirstOrDefault(row =>
      !string.IsNullOrWhiteSpace(row.Review)
      && !WorkflowLegacyTransactionSyncService.IsForwardReview(row.Review));
    return latest with { Review = decision?.Review };
  }

  private async Task<Dictionary<Guid, InstanceRow>> TryLoadInstancesBulkAsync(
    NpgsqlConnection connection,
    string suffix,
    Guid[] ids,
    CancellationToken cancellationToken)
  {
    var result = new Dictionary<Guid, InstanceRow>();
    try
    {
      var table = $"workflow_instances_{suffix}";
      if (ids.Length == 0 || !await TableExistsAsync(connection, table, cancellationToken))
        return result;

      var sql = $"""
SELECT i.id, i.reference_number, i.status, i.started_at_utc, i.completed_at_utc
FROM workflow.{table} i
WHERE i.id = ANY(@Ids);
""";
      await using var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 60 };
      cmd.Parameters.AddWithValue("@Ids", ids);
      await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
      {
        result[reader.GetGuid(0)] = new InstanceRow(
          ReadScalarString(reader, 1),
          MapInstanceStatus(ReadScalarString(reader, 2)),
          reader.IsDBNull(3) ? null : reader.GetDateTime(3),
          reader.IsDBNull(4) ? null : reader.GetDateTime(4));
      }
    }
    catch (Exception ex) when (ex is not OperationCanceledException)
    {
      _logger.LogDebug(ex, "AP dashboard instance enrichment skipped for suffix {Suffix}.", suffix);
    }

    return result;
  }

  private async Task<Dictionary<Guid, TransactionRow>> TryLoadLatestTransactionsBulkAsync(
    NpgsqlConnection connection,
    string suffix,
    Guid[] ids,
    CancellationToken cancellationToken)
  {
    var result = new Dictionary<Guid, TransactionRow>();
    try
    {
      var table = $"transaction_{suffix}";
      if (ids.Length == 0 || !await TableExistsAsync(connection, table, cancellationToken))
        return result;

      var sql = $"""
SELECT t.workflow_instance_id, t.review, t.stage_type
FROM workflow.{table} t
WHERE t.is_deleted = false AND t.workflow_instance_id = ANY(@Ids)
ORDER BY t.workflow_instance_id, t.created_at DESC, t.id DESC;
""";
      await using var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 60 };
      cmd.Parameters.AddWithValue("@Ids", ids);
      await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
      var rows = new List<(Guid InstanceId, TransactionRow Row)>();
      while (await reader.ReadAsync(cancellationToken))
        rows.Add((reader.GetGuid(0), new TransactionRow(ReadScalarString(reader, 1), ReadScalarString(reader, 2))));

      // GroupBy keeps the newest-first order inside each request.
      foreach (var request in rows.GroupBy(r => r.InstanceId, r => r.Row))
        result[request.Key] = LatestState(request.ToList());
    }
    catch (Exception ex) when (ex is not OperationCanceledException)
    {
      _logger.LogDebug(ex, "AP dashboard transaction enrichment skipped for suffix {Suffix}.", suffix);
    }

    return result;
  }

  private sealed record RawAgentRow(Guid InstanceId, string? AgentJson, DateTime? AgentCreatedAt);

  private static bool NeedsFormFallback(IReadOnlyDictionary<string, string> fields) =>
    fields.Count == 0
    || (!fields.ContainsKey("Amount") && !fields.ContainsKey("InvoiceAmount") && !fields.ContainsKey("Total Due"))
    || (!fields.ContainsKey("Supplier") && !fields.ContainsKey("Vendor Name") && !fields.ContainsKey("Supplier Name"));

  private static void ApplyApFieldAliases(Dictionary<string, string> fields)
  {
    CopyAlias(fields, "Supplier Name", "Supplier");
    CopyAlias(fields, "Vendor Name", "Supplier");
    CopyAlias(fields, "Total Due", "Amount");
    CopyAlias(fields, "Invoice Amount", "Amount");
    CopyAlias(fields, "Invoice Date", "DocumentDate");
    CopyAlias(fields, "decision", "MatchedStatus");
  }

  private static void CopyAlias(Dictionary<string, string> fields, string sourceKey, string targetKey)
  {
    if (fields.ContainsKey(targetKey))
      return;
    if (fields.TryGetValue(sourceKey, out var value) && !string.IsNullOrWhiteSpace(value))
      fields[targetKey] = value;
  }

  private async Task TryMergeFormFieldsFromProcessFormAsync(
    NpgsqlConnection connection,
    string suffix,
    Guid instanceId,
    Dictionary<string, string> fields,
    CancellationToken cancellationToken)
  {
    var processFormTable = $"process_form_{suffix}";
    if (!await TableExistsAsync(connection, processFormTable, cancellationToken))
      return;

    // PHASE 4: workflow.process_form_{suffix} always has a fixed w_form_id column on Postgres
    // (see WorkflowTableCreator.cs) -- no WFormId/FormId column-name drift to detect.
    var sql = $"""
SELECT
    pf.w_form_id AS form_id,
    pf.form_entry_id
FROM workflow.{processFormTable} pf
WHERE pf.is_deleted = false AND pf.workflow_instance_id = @InstanceId
ORDER BY pf.created_at DESC, pf.id DESC
LIMIT 1;
""";

    await using var cmd = new NpgsqlCommand(sql, connection);
    cmd.Parameters.AddWithValue("@InstanceId", instanceId);
    await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
    if (!await reader.ReadAsync(cancellationToken))
      return;

    var formId = ReadScalarString(reader, 0);
    var formEntryId = EzfbEntryIdReader.ReadOrNull(reader, 1);
    if (string.IsNullOrWhiteSpace(formId) || formEntryId is not { } entryId || entryId == Guid.Empty)
      return;

    var formJson = await _formDataLoader.LoadFormDataJsonAsync(formId, entryId, cancellationToken);
    MergeFormFields(fields, formJson);
    ApplyApFieldAliases(fields);
  }

  private static string? ReadScalarString(NpgsqlDataReader reader, int ordinal)
  {
    if (reader.IsDBNull(ordinal))
      return null;

    return Convert.ToString(reader.GetValue(ordinal), CultureInfo.InvariantCulture);
  }

  private static string? MapInstanceStatus(string? raw)
  {
    if (string.IsNullOrWhiteSpace(raw))
      return null;

    if (int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var code)
        && Enum.IsDefined(typeof(WorkflowInstanceStatus), code))
      return Enum.GetName(typeof(WorkflowInstanceStatus), code);

    return raw;
  }

  private static async Task<IReadOnlyList<string>> DiscoverAgentValidationTablesAsync(
    NpgsqlConnection connection,
    CancellationToken cancellationToken)
  {
    const string sql = """
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'workflow'
        AND table_name LIKE 'agent\_data\_validation\_%' ESCAPE '\'
      ORDER BY table_name
      """;
    var tables = new List<string>();
    await using var cmd = new NpgsqlCommand(sql, connection);
    await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
      tables.Add(reader.GetString(0));
    return tables;
  }

  private static string AgentTableSuffix(string tableName)
  {
    const string prefix = "agent_data_validation_";
    return tableName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
      ? tableName[prefix.Length..]
      : tableName;
  }

  private const string DuplicateFlagField = "__duplicate_invoice";

  internal static bool IsFlaggedDuplicate(JsonElement agentResponse) =>
    agentResponse.ValueKind == JsonValueKind.Object
    && TryGetPropertyIgnoreCase(agentResponse, "invoice_errors", out var errors)
    && errors.ValueKind == JsonValueKind.Object
    && string.Equals(ReadJsonString(errors, "severity"), "DUPLICATE", StringComparison.OrdinalIgnoreCase);

  private static Dictionary<string, string> ParseAgentFields(string? agentJson)
  {
    var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    if (string.IsNullOrWhiteSpace(agentJson))
      return fields;

    try
    {
      using var doc = JsonDocument.Parse(agentJson);
      try
      {
        var (parsed, _) = ApAgentMetadataParser.ParseFieldsPayload(doc.RootElement);
        foreach (var (k, v) in parsed)
          fields[k] = v;
      }
      catch (JsonException)
      {
        FlattenScalarJsonProperties(doc.RootElement, fields);
      }

      MergeMatchingAgentDebugFields(doc.RootElement, fields);
      ApplyApFieldAliases(fields);
      if (IsFlaggedDuplicate(doc.RootElement))
        fields[DuplicateFlagField] = "true";
    }
    catch (JsonException)
    {
      // ignore invalid json
    }

    return fields;
  }

  private static void FlattenScalarJsonProperties(JsonElement root, Dictionary<string, string> fields)
  {
    if (root.ValueKind != JsonValueKind.Object)
      return;

    foreach (var prop in root.EnumerateObject())
    {
      if (prop.Value.ValueKind is not (JsonValueKind.String or JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False))
        continue;
      var val = prop.Value.ToString();
      if (!string.IsNullOrWhiteSpace(val))
        fields[prop.Name] = val;
    }
  }

  private static void MergeFormFields(Dictionary<string, string> target, string? formJson)
  {
    if (string.IsNullOrWhiteSpace(formJson))
      return;

    try
    {
      using var doc = JsonDocument.Parse(formJson);
      if (doc.RootElement.ValueKind != JsonValueKind.Object)
        return;

      foreach (var prop in doc.RootElement.EnumerateObject())
      {
        if (prop.Value.ValueKind is not (JsonValueKind.String or JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False))
          continue;
        var val = prop.Value.ToString();
        if (string.IsNullOrWhiteSpace(val))
          continue;
        if (!target.ContainsKey(prop.Name))
          target[prop.Name] = val;
      }
    }
    catch (JsonException)
    {
      // ignore
    }
  }

  private static ApDashboardInvoiceDto MapInvoice(
    Guid workflowId,
    string workflowName,
    Guid instanceId,
    string? reference,
    IReadOnlyDictionary<string, string> fields,
    string? instanceStatus,
    string? review,
    string? stageType,
    bool accepted,
    DateTime? startedAt,
    DateTime? completedAt,
    DateTime? agentCreatedAt)
  {
    var supplier = FirstField(fields, "Supplier", "Supplier Name", "Vendor Name", "VendorName", "Vendor");
    var invoiceNumber = FirstField(fields, "Invoice Number", "Invoice No", "InvoiceNo", "Invoice #", "InvoiceNumber");
    var amount = ParseDecimal(FirstField(fields, "Amount", "Invoice Amount", "InvoiceAmount", "Total Amount", "Total Due", "PO Amount"));
    var currency = FirstField(fields, "Currency") ?? "USD";
    var invoiceDate = ParseDate(FirstField(fields, "DocumentDate", "Invoice Date", "InvoiceDate", "PO Date"));
    var dueDate = ParseDate(FirstField(fields, "DueDate", "Due Date", "Payment Due Date"))
      ?? invoiceDate?.AddDays(ParseTermsDays(FirstField(fields, "Terms", "TERMS")));
    var department = FirstField(fields, "Department", "Cost Center", "CostCenter", "GL Category", "GlCategory") ?? "General";
    var matchedStatus = FirstField(fields, "MatchedStatus", "Matched Status", "decision", "AiStatus");
    var country = ResolveCountry(fields, currency);
    // A flagged duplicate is not owed until someone verifies or approves it anyway.
    var heldAsDuplicate = fields.ContainsKey(DuplicateFlagField) && !accepted;
    var paymentStatus = ResolvePaymentStatus(instanceStatus, review, stageType, dueDate, heldAsDuplicate);
    var approvalStatus = ApDashboardFilterSupport.ResolveApprovalStatus(paymentStatus, matchedStatus, review);
    var requestStatus = ApDashboardFilterSupport.ResolveRequestStatus(instanceStatus);
    var processingDays = ComputeProcessingDays(startedAt, completedAt, agentCreatedAt);
    var riskLevel = ResolveInvoiceRiskLevel(paymentStatus, matchedStatus, amount, dueDate);

    return new ApDashboardInvoiceDto(
      workflowId,
      workflowName,
      instanceId,
      reference,
      string.IsNullOrWhiteSpace(supplier) ? "Unknown" : supplier,
      amount,
      currency,
      invoiceDate,
      dueDate,
      department,
      country,
      paymentStatus,
      approvalStatus,
      requestStatus,
      matchedStatus,
      riskLevel,
      agentCreatedAt ?? startedAt,
      processingDays,
      string.IsNullOrWhiteSpace(invoiceNumber) ? reference : invoiceNumber);
  }

  private static string ResolveInvoiceRiskLevel(
    string paymentStatus,
    string? matchedStatus,
    decimal amount,
    DateTime? dueDate)
  {
    var score = 0;
    var matched = matchedStatus ?? string.Empty;

    if (string.Equals(paymentStatus, "overdue", StringComparison.OrdinalIgnoreCase))
      score += 3;
    else if (string.Equals(paymentStatus, "due_today", StringComparison.OrdinalIgnoreCase))
      score += 2;
    else if (string.Equals(paymentStatus, "pending", StringComparison.OrdinalIgnoreCase))
      score += 1;

    if (matched.Contains("reject", StringComparison.OrdinalIgnoreCase)
        || matched.Contains("unmatch", StringComparison.OrdinalIgnoreCase)
        || matched.Contains("mismatch", StringComparison.OrdinalIgnoreCase))
      score += 3;
    else if (matched.Contains("partial", StringComparison.OrdinalIgnoreCase))
      score += 2;
    else if (matched.Contains("match", StringComparison.OrdinalIgnoreCase)
             || matched.Contains("approv", StringComparison.OrdinalIgnoreCase))
      score -= 1;

    if (amount >= 100_000m)
      score += 2;
    else if (amount >= 10_000m)
      score += 1;

    if (dueDate.HasValue)
    {
      var daysPastDue = (DateTime.UtcNow.Date - dueDate.Value.Date).TotalDays;
      if (daysPastDue > 30)
        score += 2;
      else if (daysPastDue > 0)
        score += 1;
    }

    if (score >= 4)
      return "high";
    if (score >= 2)
      return "medium";
    return "low";
  }

  internal static string ResolvePaymentStatus(
    string? instanceStatus,
    string? review,
    string? stageType,
    DateTime? dueDate,
    bool heldAsDuplicate = false)
  {
    var reviewNorm = review?.Trim() ?? string.Empty;
    var stageNorm = stageType?.Trim() ?? string.Empty;
    var statusNorm = instanceStatus?.Trim() ?? string.Empty;

    // A rejected invoice ends on an END step too, but no money moves for it.
    if (reviewNorm.Contains("reject", StringComparison.OrdinalIgnoreCase))
      return "rejected";

    if (reviewNorm.Contains("paid", StringComparison.OrdinalIgnoreCase)
        || statusNorm.Equals("Completed", StringComparison.OrdinalIgnoreCase)
        && stageNorm.Equals("END", StringComparison.OrdinalIgnoreCase))
      return "paid";

    if (heldAsDuplicate)
      return "duplicate";

    if (dueDate.HasValue)
    {
      var today = DateTime.UtcNow.Date;
      if (dueDate.Value.Date < today)
        return "overdue";
      if (dueDate.Value.Date == today)
        return "due_today";
    }

    if (reviewNorm.Contains("approv", StringComparison.OrdinalIgnoreCase)
        || reviewNorm.Contains("verified", StringComparison.OrdinalIgnoreCase))
      return "approved";

    return "pending";
  }

  private static decimal? ComputeProcessingDays(
    DateTime? startedAt,
    DateTime? completedAt,
    DateTime? agentCreatedAt)
  {
    var start = startedAt ?? agentCreatedAt;
    var end = completedAt ?? agentCreatedAt;
    if (!start.HasValue || !end.HasValue)
      return null;
    return (decimal)Math.Max(0, (end.Value - start.Value).TotalDays);
  }

  private static string ResolveCountry(IReadOnlyDictionary<string, string> fields, string? currency)
  {
    var explicitCountry = FirstField(
      fields,
      "Country",
      "CountryCode",
      "Supplier Country",
      "SupplierCountry",
      "Vendor Country",
      "VendorCountry",
      "Nation",
      "Billing Country",
      "Ship Country");
    var mapped = MapCountryToken(explicitCountry);
    if (mapped != null)
      return mapped;

    foreach (var address in EnumerateAddressCandidates(fields))
    {
      mapped = InferCountryFromAddress(address);
      if (mapped != null)
        return mapped;
    }

    mapped = InferCountryFromCurrency(currency);
    return mapped ?? "UN";
  }

  private static IEnumerable<string> EnumerateAddressCandidates(IReadOnlyDictionary<string, string> fields)
  {
    foreach (var key in new[]
             {
               "SupplierAddress", "Supplier Address", "Vendor Address", "VendorAddress",
               "ShipToAddress", "Ship To Address", "Ship-To Address",
               "PayToAddress", "Pay To Address", "Buyer Address", "Billing Address",
               "Remit Address", "RemitToAddress"
             })
    {
      var value = FirstField(fields, key);
      if (!string.IsNullOrWhiteSpace(value))
        yield return value;
    }
  }

  private static string? InferCountryFromAddress(string address)
  {
    if (string.IsNullOrWhiteSpace(address))
      return null;

    var normalized = address.Trim();
    var mappedWhole = MapCountryToken(normalized);
    if (mappedWhole != null)
      return mappedWhole;

    // Canada postal: A1A 1A1 (optional space)
    if (Regex.IsMatch(normalized, @"\b[A-CEGHJ-NPR-TVXY]\d[A-Z]\s?\d[A-Z]\d\b", RegexOptions.IgnoreCase))
      return "CA";

    // US ZIP: 12345 or 12345-6789
    if (Regex.IsMatch(normalized, @"\b\d{5}(?:-\d{4})?\b"))
    {
      // Prefer US when a US state code also appears; otherwise still likely US for AP invoices.
      if (ContainsUsState(normalized) || ContainsUsStateCode(normalized))
        return "US";
    }

    if (ContainsCanadianProvince(normalized))
      return "CA";

    if (ContainsUsState(normalized) || ContainsUsStateCode(normalized))
      return "US";

    foreach (var part in normalized.Split(
                 new[] { ',', '|', ';', '/' },
                 StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
    {
      mappedWhole = MapCountryToken(part);
      if (mappedWhole != null)
        return mappedWhole;

      // "ON M5V 2T6" / "Toronto ON"
      if (ContainsCanadianProvince(part) ||
          Regex.IsMatch(part, @"\b[A-CEGHJ-NPR-TVXY]\d[A-Z]\s?\d[A-Z]\d\b", RegexOptions.IgnoreCase))
        return "CA";
    }

    // Scan known country names embedded anywhere in the address (any ISO country via RegionInfo).
    foreach (var (token, code) in ApCountryCatalog.NameTokensLongestFirst)
    {
      if (normalized.Contains(token, StringComparison.OrdinalIgnoreCase))
        return code;
    }

    return null;
  }

  private static string? InferCountryFromCurrency(string? currency)
  {
    if (string.IsNullOrWhiteSpace(currency))
      return null;

    return currency.Trim().ToUpperInvariant() switch
    {
      "CAD" => "CA",
      "INR" or "RS" or "₹" => "IN",
      "GBP" or "£" => "GB",
      "AUD" => "AU",
      "NZD" => "NZ",
      "JPY" or "¥" => "JP",
      "CNY" or "RMB" => "CN",
      "MXN" => "MX",
      "BRL" => "BR",
      "SGD" => "SG",
      "AED" => "AE",
      "CHF" => "CH",
      "SEK" => "SE",
      "NOK" => "NO",
      "DKK" => "DK",
      "ZAR" => "ZA",
      "KRW" => "KR",
      "TRY" or "TL" => "TR",
      "PLN" => "PL",
      "THB" => "TH",
      "MYR" => "MY",
      "PHP" => "PH",
      "IDR" => "ID",
      "VND" => "VN",
      "HKD" => "HK",
      "TWD" => "TW",
      "SAR" => "SA",
      "QAR" => "QA",
      "KWD" => "KW",
      "EGP" => "EG",
      "NGN" => "NG",
      "KES" => "KE",
      "RUB" => "RU",
      // USD/EUR are too ambiguous globally — do not invent a country from them alone.
      _ => null
    };
  }

  private static string? MapCountryToken(string? raw) => ApCountryCatalog.MapToCode(raw);

  private static readonly HashSet<string> CanadianProvinces = new(StringComparer.OrdinalIgnoreCase)
  {
    "AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT",
    "Alberta", "British Columbia", "Manitoba", "New Brunswick", "Newfoundland",
    "Nova Scotia", "Ontario", "Prince Edward Island", "Quebec", "Saskatchewan",
    "Northwest Territories", "Nunavut", "Yukon"
  };

  private static readonly HashSet<string> UsStateCodes = new(StringComparer.OrdinalIgnoreCase)
  {
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA",
    "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
    "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT",
    "VA", "WA", "WV", "WI", "WY", "DC"
  };

  private static readonly string[] UsStateNames =
  [
    "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware",
    "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky",
    "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi",
    "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico",
    "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon", "Pennsylvania",
    "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont",
    "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming", "District of Columbia"
  ];

  private static bool ContainsCanadianProvince(string text)
  {
    // Word-boundary check so "ON" in "Toronto ON M9L" matches, but not random mid-words.
    foreach (var province in CanadianProvinces)
    {
      if (province.Length == 2)
      {
        if (Regex.IsMatch(text, $@"\b{province}\b", RegexOptions.IgnoreCase))
          return true;
      }
      else if (text.Contains(province, StringComparison.OrdinalIgnoreCase))
      {
        return true;
      }
    }

    return false;
  }

  private static bool ContainsUsStateCode(string text) =>
    UsStateCodes.Any(code => Regex.IsMatch(text, $@"\b{code}\b", RegexOptions.IgnoreCase));

  private static bool ContainsUsState(string text) =>
    UsStateNames.Any(name => text.Contains(name, StringComparison.OrdinalIgnoreCase));

  private static (DateTime Start, DateTime End) ResolveRange(ApDashboardRequest request)
  {
    if (request.Period == ApDashboardPeriod.Custom
        && request.FromUtc.HasValue
        && request.ToUtc.HasValue)
      return (request.FromUtc.Value, request.ToUtc.Value);

    var now = DateTime.UtcNow;
    return request.Period switch
    {
      ApDashboardPeriod.Today => DayRange(now),
      ApDashboardPeriod.Tomorrow => DayRange(now.AddDays(1)),
      ApDashboardPeriod.ThisWeek => WeekRange(now),
      ApDashboardPeriod.LastMonth => MonthRange(now.AddMonths(-1)),
      ApDashboardPeriod.ThisQuarter => QuarterRange(now),
      ApDashboardPeriod.ThisYear => (new DateTime(now.Year, 1, 1, 0, 0, 0, DateTimeKind.Utc), now),
      ApDashboardPeriod.All => (DateTime.SpecifyKind(DateTime.MinValue, DateTimeKind.Utc), DateTime.SpecifyKind(DateTime.MaxValue, DateTimeKind.Utc)),
      _ => MonthRange(now)
    };
  }

  private static (DateTime Start, DateTime End) ResolvePreviousRange(
    ApDashboardPeriod period,
    DateTime currentStart,
    DateTime currentEnd)
  {
    // Align previous window to the same calendar shape as the selected period.
    return period switch
    {
      ApDashboardPeriod.Today or ApDashboardPeriod.Tomorrow => DayRange(currentStart.AddDays(-1)),
      ApDashboardPeriod.ThisWeek => WeekRange(currentStart.AddDays(-7)),
      ApDashboardPeriod.ThisMonth or ApDashboardPeriod.LastMonth => MonthRange(currentStart.AddMonths(-1)),
      ApDashboardPeriod.ThisQuarter => PreviousQuarterRange(currentStart),
      ApDashboardPeriod.ThisYear => (
        new DateTime(currentStart.Year - 1, 1, 1, 0, 0, 0, DateTimeKind.Utc),
        new DateTime(currentStart.Year - 1, 12, 31, 23, 59, 59, DateTimeKind.Utc).AddTicks(9999999)),
      ApDashboardPeriod.All => (currentStart, currentEnd),
      _ => SameLengthPriorWindow(currentStart, currentEnd)
    };
  }

  private static (DateTime Start, DateTime End) SameLengthPriorWindow(DateTime currentStart, DateTime currentEnd)
  {
    var span = currentEnd - currentStart;
    return (currentStart - span, currentStart.AddTicks(-1));
  }

  private static (DateTime Start, DateTime End) PreviousQuarterRange(DateTime currentStart)
  {
    var prior = currentStart.AddMonths(-3);
    var quarter = (prior.Month - 1) / 3;
    var startMonth = quarter * 3 + 1;
    var start = new DateTime(prior.Year, startMonth, 1, 0, 0, 0, DateTimeKind.Utc);
    var end = start.AddMonths(3).AddTicks(-1);
    return (start, end);
  }

  private static (DateTime Start, DateTime End) MonthRange(DateTime anchor)
  {
    var start = new DateTime(anchor.Year, anchor.Month, 1, 0, 0, 0, DateTimeKind.Utc);
    var end = start.AddMonths(1).AddTicks(-1);
    return (start, end);
  }

  private static (DateTime Start, DateTime End) DayRange(DateTime anchor)
  {
    var start = new DateTime(anchor.Year, anchor.Month, anchor.Day, 0, 0, 0, DateTimeKind.Utc);
    var end = start.AddDays(1).AddTicks(-1);
    return (start, end);
  }

  /// <summary>Monday 00:00 UTC through Sunday 23:59:59.999 UTC of the week containing <paramref name="anchor"/>.</summary>
  private static (DateTime Start, DateTime End) WeekRange(DateTime anchor)
  {
    var day = new DateTime(anchor.Year, anchor.Month, anchor.Day, 0, 0, 0, DateTimeKind.Utc);
    // Monday = start of week (ISO-style)
    var diff = ((int)day.DayOfWeek + 6) % 7; // Sunday=6, Monday=0, ...
    var start = day.AddDays(-diff);
    var end = start.AddDays(7).AddTicks(-1);
    return (start, end);
  }

  private static (DateTime Start, DateTime End) QuarterRange(DateTime anchor)
  {
    var quarter = (anchor.Month - 1) / 3;
    var startMonth = quarter * 3 + 1;
    var start = new DateTime(anchor.Year, startMonth, 1, 0, 0, 0, DateTimeKind.Utc);
    return (start, anchor);
  }

  /// <summary>
  /// Period date for filtering.
  /// Today / Tomorrow / ThisWeek prefer due date (cash / AP calendar); other periods prefer agent CreatedAt.
  /// </summary>
  private static DateTime? ResolvePeriodDate(ApDashboardInvoiceDto invoice, ApDashboardPeriod period) =>
    period is ApDashboardPeriod.Today or ApDashboardPeriod.Tomorrow or ApDashboardPeriod.ThisWeek
      ? invoice.DueDate ?? invoice.CreatedAtUtc ?? invoice.InvoiceDate
      : invoice.CreatedAtUtc ?? invoice.InvoiceDate ?? invoice.DueDate;

  private static bool InRange(DateTime? value, DateTime start, DateTime end)
  {
    if (!value.HasValue)
      return false;

    var normalized = value.Value.Kind == DateTimeKind.Unspecified
      ? DateTime.SpecifyKind(value.Value, DateTimeKind.Utc)
      : value.Value.ToUniversalTime();

    return normalized >= start && normalized <= end;
  }

  private static void MergeMatchingAgentDebugFields(JsonElement root, Dictionary<string, string> fields)
  {
    if (!TryGetPropertyIgnoreCase(root, "debug", out var debug) || debug.ValueKind != JsonValueKind.Object)
      return;

    foreach (var prop in debug.EnumerateObject())
    {
      if (prop.Value.ValueKind != JsonValueKind.Array
          || !prop.Name.Contains("Field Matching", StringComparison.OrdinalIgnoreCase))
        continue;

      foreach (var row in prop.Value.EnumerateArray())
      {
        if (row.ValueKind != JsonValueKind.Object)
          continue;

        var label = ReadJsonString(row, "Field");
        var invoiceValue = ReadJsonString(row, "Invoice Value");
        if (string.IsNullOrWhiteSpace(label) || string.IsNullOrWhiteSpace(invoiceValue))
          continue;

        if (!fields.ContainsKey(label))
          fields[label] = invoiceValue.Trim();
      }
    }
  }

  private static bool TryGetPropertyIgnoreCase(JsonElement obj, string name, out JsonElement value)
  {
    foreach (var prop in obj.EnumerateObject())
    {
      if (!string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase))
        continue;

      value = prop.Value;
      return true;
    }

    value = default;
    return false;
  }

  private static string? ReadJsonString(JsonElement obj, string name)
  {
    if (!TryGetPropertyIgnoreCase(obj, name, out var value))
      return null;

    return value.ValueKind switch
    {
      JsonValueKind.String => value.GetString(),
      JsonValueKind.Number => value.GetRawText(),
      JsonValueKind.True => "true",
      JsonValueKind.False => "false",
      _ => null
    };
  }

  private static string? FirstField(IReadOnlyDictionary<string, string> fields, params string[] keys)
  {
    foreach (var key in keys)
    {
      if (fields.TryGetValue(key, out var val) && !string.IsNullOrWhiteSpace(val))
        return val.Trim();
    }
    return null;
  }

  private static decimal ParseDecimal(string? value)
  {
    if (string.IsNullOrWhiteSpace(value))
      return 0;
    var cleaned = value.Replace("$", "", StringComparison.Ordinal).Replace(",", "", StringComparison.Ordinal).Trim();
    return decimal.TryParse(cleaned, NumberStyles.Any, CultureInfo.InvariantCulture, out var d) ? d : 0;
  }

  private static DateTime? ParseDate(string? value)
  {
    if (string.IsNullOrWhiteSpace(value))
      return null;
    if (DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var d))
      return d;
    if (DateTime.TryParse(value, CultureInfo.CurrentCulture, DateTimeStyles.AssumeUniversal, out d))
      return d;
    return null;
  }

  private static int ParseTermsDays(string? terms)
  {
    if (string.IsNullOrWhiteSpace(terms))
      return 30;
    var digits = new string(terms.Where(char.IsDigit).ToArray());
    return int.TryParse(digits, out var days) && days > 0 ? days : 30;
  }

  private static async Task<bool> TableExistsAsync(
    NpgsqlConnection connection,
    string tableName,
    CancellationToken cancellationToken)
  {
    const string sql = """
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'workflow' AND table_name = @TableName
      """;
    await using var cmd = new NpgsqlCommand(sql, connection);
    cmd.Parameters.AddWithValue("@TableName", tableName);
    var result = await cmd.ExecuteScalarAsync(cancellationToken);
    return result != null && result != DBNull.Value;
  }
}
