using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Proxies repository assistant search/chatbot to agents <c>/chat</c>.
/// </summary>
[ApiController]
[Route("api/repositories/assistant")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class RepositoryAssistantController : ControllerBase
{
    private readonly IRepositoryPythonAssistantClient _client;
    private readonly ITenantProvider _tenantProvider;

    public RepositoryAssistantController(
        IRepositoryPythonAssistantClient client,
        ITenantProvider tenantProvider)
    {
        _client = client;
        _tenantProvider = tenantProvider;
    }

    /// <summary>
    /// Proxies to <c>Agents:ChatUrl</c> with <c>intent=global_search</c>.
    /// Response body is only the agents <c>global_search_result</c> object (not the full chat envelope).
    /// Example: <c>{"actionFrom":"Repository","query":"po","specificId":"...","tenantId":"..."}</c>
    /// </summary>
    [HttpPost("search")]
    [Produces("application/json")]
    public async Task<IActionResult> Search(
        [FromBody] RepositoryAssistantSearchRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new RepositoryAssistantSearchRequest();
        if (string.IsNullOrWhiteSpace(request.Query))
            return BadRequest(new { error = "query is required." });

        ApplyDefaults(request);
        try
        {
            var result = await _client.SearchAsync(request, cancellationToken);
            return ToUnwrappedActionResult(result, "global_search_result");
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
    }

    /// <summary>
    /// Proxies to <c>Agents:ChatUrl</c> with <c>intent=chatbot</c>.
    /// Response body is only the agents <c>chatbot_result</c> object (not the full chat envelope).
    /// Example: <c>{"message":"3101","tenantId":"...","sessionId":"console-..."}</c>
    /// </summary>
    [HttpPost("chatbot")]
    [Produces("application/json")]
    public async Task<IActionResult> Chatbot(
        [FromBody] RepositoryAssistantChatbotRequest? request,
        CancellationToken cancellationToken = default)
    {
        request ??= new RepositoryAssistantChatbotRequest();
        if (string.IsNullOrWhiteSpace(request.Message))
            return BadRequest(new { error = "message is required." });

        ApplyDefaults(request);

        // The AI acts as this caller, so the forwarded token is the one this request was authenticated with.
        // A token pasted into the body is only used when the request carries no Authorization header.
        request.Token = ForwardedUserToken(Request.Headers.Authorization.ToString(), request.Token);

        try
        {
            var result = await _client.ChatbotAsync(request, cancellationToken);
            return ToUnwrappedActionResult(result, "chatbot_result");
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
    }

    /// <summary>
    /// Runs a chatbot action after the user pressed Confirm. Forwards the user's own
    /// token, so the workflow, upload or user is created as that user and checked
    /// by the API's normal permissions.
    /// </summary>
    [HttpPost("actions/{actionId}/confirm")]
    [Produces("application/json")]
    public async Task<IActionResult> ConfirmAction(
        string actionId,
        [FromBody] RepositoryAssistantConfirmRequest? request,
        CancellationToken cancellationToken = default)
    {
        var id = (actionId ?? string.Empty).Trim();
        if (id.Length == 0 || id.Length > 64 || !id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            return BadRequest(new { error = "actionId is invalid." });

        var sessionId = ScopeSessionId(request?.SessionId);
        if (sessionId is null)
            return BadRequest(new { error = "sessionId is required." });

        try
        {
            var result = await _client.ConfirmActionAsync(
                id,
                sessionId,
                Request.Headers.Authorization.ToString(),
                cancellationToken);
            return ToActionResult(result);
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
    }

    /// <summary>
    /// The user token to forward to the AI service: the authenticated caller's own Authorization header wins;
    /// the body token is a fallback for clients that send none. Returns the bare token (no <c>Bearer</c> prefix).
    /// </summary>
    public static string? ForwardedUserToken(string? authorizationHeader, string? bodyToken)
    {
        static string? Bare(string? value)
        {
            var v = value?.Trim();
            if (string.IsNullOrEmpty(v))
                return null;
            if (string.Equals(v, "Bearer", StringComparison.OrdinalIgnoreCase))
                return null;   // a scheme with no token after it
            return v.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? v[7..].Trim() : v;
        }

        return Bare(authorizationHeader) ?? Bare(bodyToken);
    }

    private void ApplyDefaults(RepositoryAssistantSearchRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.ActionFrom))
            request.ActionFrom = "Repository";
        request.TenantId ??= _tenantProvider.GetTenantId();
    }

    private void ApplyDefaults(RepositoryAssistantChatbotRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.ActionFrom))
            request.ActionFrom = "Repository";
        request.TenantId ??= _tenantProvider.GetTenantId();
        request.SessionId = ScopeSessionId(request.SessionId);
    }

    /// <summary>
    /// Ties the browser's conversation id to the signed-in user, so one user can never
    /// continue another user's agents session (history and active document).
    /// Returns null when there is no usable id; the client then starts a new session.
    /// </summary>
    private string? ScopeSessionId(string? clientSessionId)
    {
        var safe = new string((clientSessionId ?? string.Empty)
            .Trim()
            .Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_')
            .Take(64)
            .ToArray());
        if (safe.Length == 0)
            return null;

        var userId = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue("sub")
            ?? User.FindFirstValue("oid");
        if (string.IsNullOrWhiteSpace(userId))
            return null;

        return $"repo-assistant-{userId.Trim()}-{safe}";
    }

    private static IActionResult ToActionResult(RepositoryPythonProxyResult result)
    {
        if (string.IsNullOrWhiteSpace(result.Body))
            return new StatusCodeResult(result.StatusCode);

        return new ContentResult
        {
            StatusCode = result.StatusCode,
            Content = result.Body,
            ContentType = IsLikelyJson(result.Body)
                ? "application/json"
                : (result.ContentType ?? "text/plain")
        };
    }

    /// <summary>
    /// Unwrap a named property from the agents chat envelope (e.g. global_search_result / chatbot_result).
    /// Falls back to the raw body when the property is missing or the payload is not JSON.
    /// </summary>
    private static IActionResult ToUnwrappedActionResult(RepositoryPythonProxyResult result, string propertyName)
    {
        if (string.IsNullOrWhiteSpace(result.Body))
            return new StatusCodeResult(result.StatusCode);

        if (result.StatusCode is >= 200 and < 300
            && TryExtractNamedResult(result.Body, propertyName, out var extracted))
        {
            return new ContentResult
            {
                StatusCode = result.StatusCode,
                Content = extracted,
                ContentType = "application/json"
            };
        }

        return ToActionResult(result);
    }

    private static bool TryExtractNamedResult(string body, string propertyName, out string extracted)
    {
        extracted = string.Empty;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return false;

            if (!TryGetPropertyIgnoreCase(doc.RootElement, propertyName, out var resultEl)
                || resultEl.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
                return false;

            extracted = resultEl.GetRawText();
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool TryGetPropertyIgnoreCase(JsonElement obj, string name, out JsonElement value)
    {
        if (obj.TryGetProperty(name, out value))
            return true;

        foreach (var prop in obj.EnumerateObject())
        {
            if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = prop.Value;
                return true;
            }
        }

        value = default;
        return false;
    }

    private static bool IsLikelyJson(string body)
    {
        var trimmed = body.TrimStart();
        return trimmed.StartsWith('{') || trimmed.StartsWith('[');
    }
}
