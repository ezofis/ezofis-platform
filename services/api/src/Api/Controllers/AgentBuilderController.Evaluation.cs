using System.Text.RegularExpressions;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Controllers;

// Agents module A1a: the evaluation API (contracts/agent-builder/evaluation-api.md). Test sets and cases, the estimate before a run, start / progress /
// results, the plain-language "why" of a case, and publish readiness. The agents service owns every rule; this file checks the permission, passes the
// call on, audits every write, and removes the technical side for people who may not see it.
//
// Who sees what: the agents service puts everything technical (token figures, cost basis, run ids, the model) under ONE key, "admin". It is removed here
// unless the caller is a Tenant Admin or EZOFIS staff (the same rule as AgentRunVisibility). Holdout cases are only requested for those callers.
public sealed partial class AgentBuilderController
{
    private const int EvaluationListMax = 50;

    // ------------------------------------------------------------------------------------------------ test sets

    /// <summary>Creates a test set for an agent.</summary>
    [HttpPost("agents/{slug}/test-sets")]
    public async Task<IActionResult> CreateTestSet(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"agents/{slug}/test-sets", request.GetRawText(), "test-sets.create", slug, cancellationToken);

    /// <summary>Renames a test set or changes its description.</summary>
    [HttpPatch("test-sets/{setId}")]
    public async Task<IActionResult> UpdateTestSet(string setId, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !Guid.TryParse(setId, out var id) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Patch, $"test-sets/{id:D}", request.GetRawText(), "test-sets.update", id.ToString("D"), cancellationToken);

    /// <summary>Deletes a test set that no evaluation used.</summary>
    [HttpDelete("test-sets/{setId}")]
    public async Task<IActionResult> DeleteTestSet(string setId, CancellationToken cancellationToken) =>
        !Guid.TryParse(setId, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Delete, $"test-sets/{id:D}", null, "test-sets.delete", id.ToString("D"), cancellationToken);

    /// <summary>The cases of a test set (inputs and expected decisions). Holdout cases are included for a Tenant Admin or EZOFIS staff only.</summary>
    [HttpGet("test-sets/{setId}/cases")]
    public async Task<IActionResult> TestSetCases(string setId, CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(setId, out var id))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsRead, cancellationToken);
        if (denied != null)
            return denied;
        var holdout = AgentRunVisibility.CanSeeInternals(caller!) ? "?include_holdout=true" : string.Empty;
        return EvaluationReply(caller!, await Send(caller!, HttpMethod.Get, $"test-sets/{id:D}/cases{holdout}", null, cancellationToken));
    }

    /// <summary>Adds one case to a test set.</summary>
    [HttpPost("test-sets/{setId}/cases")]
    public async Task<IActionResult> AddTestSetCase(string setId, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !Guid.TryParse(setId, out var id) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"test-sets/{id:D}/cases", request.GetRawText(), "test-cases.add", id.ToString("D"), cancellationToken);

    /// <summary>Imports cases from a pasted CSV or JSON list (<c>check: true</c> only reports what would be created).</summary>
    [HttpPost("test-sets/{setId}/import")]
    public async Task<IActionResult> ImportTestSetCases(string setId, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !Guid.TryParse(setId, out var id) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"test-sets/{id:D}/import", request.GetRawText(), "test-cases.import", id.ToString("D"), cancellationToken);

    /// <summary>One case with its inputs and expected decision.</summary>
    [HttpGet("test-cases/{caseId}")]
    public async Task<IActionResult> GetTestCase(string caseId, CancellationToken cancellationToken) =>
        !Guid.TryParse(caseId, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"test-cases/{id:D}", null, "test-cases.get", id.ToString("D"), cancellationToken);

    /// <summary>Changes a case (name, inputs, expected decision, tags, importance, notes).</summary>
    [HttpPatch("test-cases/{caseId}")]
    public async Task<IActionResult> UpdateTestCase(string caseId, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !Guid.TryParse(caseId, out var id) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Patch, $"test-cases/{id:D}", request.GetRawText(), "test-cases.update", id.ToString("D"), cancellationToken);

    /// <summary>Deletes a case that no evaluation used.</summary>
    [HttpDelete("test-cases/{caseId}")]
    public async Task<IActionResult> DeleteTestCase(string caseId, CancellationToken cancellationToken) =>
        !Guid.TryParse(caseId, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Delete, $"test-cases/{id:D}", null, "test-cases.delete", id.ToString("D"), cancellationToken);

    // ------------------------------------------------------------------------------------------------ evaluations

    /// <summary>How many cases and runs an evaluation would take and about how long. Only admins also get the token estimate.</summary>
    [HttpPost("agents/{slug}/evaluations/estimate")]
    public async Task<IActionResult> EstimateEvaluation(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Post, $"agents/{slug}/evaluations/estimate", request.GetRawText(), "evaluations.estimate", slug, cancellationToken);

    /// <summary>Starts an evaluation of the open draft (or the live version) as a background job and answers 202 with its id.</summary>
    [HttpPost("agents/{slug}/evaluations")]
    public async Task<IActionResult> StartEvaluation(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : IdempotencyKey() is { Valid: false } ? StatusCode(422, new { error = "invalid", issues = new[] { new { path = "Idempotency-Key", message = "8 to 200 letters, digits, '.', '_', ':' or '-'." } } })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"agents/{slug}/evaluations", request.GetRawText(), "evaluations.start", slug, cancellationToken,
                IdempotencyKey() is { Value: { } key } ? new Dictionary<string, string> { ["Idempotency-Key"] = key } : null);

    /// <summary>
    /// Gap G-04: the caller's <c>Idempotency-Key</c>. The same key within 10 minutes answers the evaluation it started (the agents keep a hash of it
    /// with the person's id). Absent: (true, null).
    /// </summary>
    private (bool Valid, string? Value) IdempotencyKey()
    {
        var raw = Request.Headers["Idempotency-Key"].FirstOrDefault()?.Trim();
        if (string.IsNullOrEmpty(raw))
            return (true, null);
        return IdempotencyKeyPattern().IsMatch(raw) ? (true, raw) : (false, null);
    }

    [GeneratedRegex("^[A-Za-z0-9._:-]{8,200}$")]
    private static partial Regex IdempotencyKeyPattern();

    /// <summary>The latest evaluations of an agent (state and progress; no case text).</summary>
    [HttpGet("agents/{slug}/evaluations")]
    public async Task<IActionResult> ListEvaluations(string slug, [FromQuery] int? limit, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.AgentsList, HttpMethod.Get, $"agents/{slug}/evaluations?limit={Math.Clamp(limit ?? 10, 1, EvaluationListMax)}", null, "evaluations.list", slug, cancellationToken);

    /// <summary>One evaluation: state, progress, the three meters and a row per case.</summary>
    [HttpGet("agents/{slug}/evaluations/{evaluationId}")]
    public async Task<IActionResult> GetEvaluation(string slug, string evaluationId, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(evaluationId, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/evaluations/{id:D}", null, "evaluations.get", id.ToString("D"), cancellationToken);

    /// <summary>Stops a running evaluation. A stopped evaluation never counts for publishing.</summary>
    [HttpPost("agents/{slug}/evaluations/{evaluationId}/cancel")]
    public async Task<IActionResult> CancelEvaluation(string slug, string evaluationId, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(evaluationId, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"agents/{slug}/evaluations/{id:D}/cancel", null, "evaluations.cancel", id.ToString("D"), cancellationToken);

    /// <summary>Why a case passed or failed, in plain language, with the steps the agent took and where to look.</summary>
    [HttpGet("agents/{slug}/evaluations/{evaluationId}/cases/{caseId}")]
    public async Task<IActionResult> EvaluationCase(string slug, string evaluationId, string caseId, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(evaluationId, out var eid) || !Guid.TryParse(caseId, out var cid) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/evaluations/{eid:D}/cases/{cid:D}", null, "evaluations.case", cid.ToString("D"), cancellationToken);

    /// <summary>Whether publishing is blocked or allowed, and why, in plain words. Computed by the same check the publish route uses.</summary>
    [HttpGet("agents/{slug}/publish-readiness")]
    public async Task<IActionResult> PublishReadiness(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.AgentsList, HttpMethod.Get, $"agents/{slug}/publish-readiness", null, "publish-readiness", slug, cancellationToken);

    // ------------------------------------------------------------------------------------------------ try it

    /// <summary>Tries the agent once on a typed input and sample files (the open draft by default, or the published version). A test run: no ticket.</summary>
    [HttpPost("agents/{slug}/draft/try")]
    public async Task<IActionResult> TryStart(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : TryBodyProblem(request) is { } bad ? bad
            : await EvaluationProxy(AgentBuilderRoutes.TestRuns, HttpMethod.Post, $"agents/{slug}/draft/try", request.GetRawText(), "try.start", slug, cancellationToken);

    /// <summary>A follow-up in the same try session.</summary>
    [HttpPost("agents/{slug}/draft/try/{session}/turns")]
    public async Task<IActionResult> TryTurn(string slug, string session, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(session, out var id) ? NotFound()
            : TryBodyProblem(request) is { } bad ? bad
            : await EvaluationProxy(AgentBuilderRoutes.TestRuns, HttpMethod.Post, $"agents/{slug}/draft/try/{id:D}/turns", request.GetRawText(), "try.turn", id.ToString("D"), cancellationToken);

    /// <summary>The session's current turn: running, or its answer. The screen reads this while a slow turn runs.</summary>
    [HttpGet("agents/{slug}/draft/try/{session}")]
    public async Task<IActionResult> TryRead(string slug, string session, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(session, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.TestRuns, HttpMethod.Get, $"agents/{slug}/draft/try/{id:D}", null, "try.read", id.ToString("D"), cancellationToken);

    /// <summary>Ends a try session.</summary>
    [HttpDelete("agents/{slug}/draft/try/{session}")]
    public async Task<IActionResult> TryEnd(string slug, string session, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(session, out var id) ? NotFound()
            : await EvaluationProxy(AgentBuilderRoutes.TestRuns, HttpMethod.Delete, $"agents/{slug}/draft/try/{id:D}", null, "try.end", id.ToString("D"), cancellationToken);

    /// <summary>Saves a turn of a try session as a test case (the answer the person marks as right is the expected decision).</summary>
    [HttpPost("agents/{slug}/draft/try/{session}/save-case")]
    public async Task<IActionResult> TrySaveCase(string slug, string session, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !Guid.TryParse(session, out var id) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await EvaluationProxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"agents/{slug}/draft/try/{id:D}/save-case", request.GetRawText(), "try.save-case", id.ToString("D"), cancellationToken);

    /// <summary>The body must be an object; sample files must be paths this API issued (<c>POST test-files</c>), at most <see cref="MaxTestFiles"/>.</summary>
    private IActionResult? TryBodyProblem(JsonElement request)
    {
        if (request.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "body_required" });
        if (request.TryGetProperty("files", out var files) && files.ValueKind != JsonValueKind.Null)
        {
            if (files.ValueKind != JsonValueKind.Array || files.GetArrayLength() > MaxTestFiles)
                return BadRequest(new { error = "files_invalid" });
            foreach (var f in files.EnumerateArray())
            {
                var path = f.ValueKind == JsonValueKind.Object && f.TryGetProperty("blob_path", out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;
                if (!IsTestFilePath(path))
                    return BadRequest(new { error = "files_invalid" });
            }
        }

        return null;
    }

    // ------------------------------------------------------------------------------------------------ plumbing

    private async Task<IActionResult> EvaluationProxy(
        string routeKey, HttpMethod method, string path, string? body, string auditRoute, string? target, CancellationToken cancellationToken,
        IReadOnlyDictionary<string, string>? headers = null)
    {
        var (caller, denied) = await Gate(routeKey, cancellationToken);
        if (denied != null)
            return denied;
        var reply = await Send(caller!, method, path, body, cancellationToken, headers);
        if (method != HttpMethod.Get)
            Audit(auditRoute, caller!, $"target={target} status={reply.Status}");
        return EvaluationReply(caller!, reply);
    }

    private IActionResult EvaluationReply(AgentBuilderCaller caller, AgentBuilderReply reply)
    {
        if (!reply.Ok || AgentRunVisibility.CanSeeInternals(caller) || string.IsNullOrWhiteSpace(reply.Body))
            return Reply(reply);
        try
        {
            var root = JsonNode.Parse(reply.Body);
            RemoveAdminBlocks(root);
            return new ContentResult { StatusCode = reply.Status, ContentType = "application/json", Content = root?.ToJsonString() ?? "null" };
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            _logger.LogWarning("Agent Builder: unexpected answer shape on an evaluation route");
            return StatusCode(503, new { error = "agents_unavailable" });
        }
    }

    /// <summary>Removes every property named <c>admin</c>, at any depth: the technical side of an evaluation (tokens, cost basis, run ids, model).</summary>
    public static void RemoveAdminBlocks(JsonNode? node)
    {
        switch (node)
        {
            case JsonObject o:
                o.Remove("admin");
                foreach (var child in o.Select(p => p.Value).ToList())
                    RemoveAdminBlocks(child);
                break;
            case JsonArray a:
                foreach (var child in a)
                    RemoveAdminBlocks(child);
                break;
        }
    }
}
