using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Licensing;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// A tenant administrator's own AI models for Agent Builder, on the Enterprise plan. The tenant always comes from the verified token, never from the request.
/// The agents service stores the keys encrypted and never returns them; bodies are passed on as sent and are not logged here.
/// </summary>
[ApiController]
[Route("api/agent-builder/models")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class AgentBuilderModelsController : ControllerBase
{
    private const int MaxBodyBytes = 16 * 1024;

    private readonly IAgentBuilderClient _client;
    private readonly IOptions<AgentBuilderOptions> _options;
    private readonly ITenantProvider _tenant;
    private readonly IOwnModelsPlan _plan;
    private readonly ILogger<AgentBuilderModelsController> _logger;

    public AgentBuilderModelsController(
        IAgentBuilderClient client,
        IOptions<AgentBuilderOptions> options,
        ITenantProvider tenant,
        IOwnModelsPlan plan,
        ILogger<AgentBuilderModelsController> logger)
    {
        _client = client;
        _options = options;
        _tenant = tenant;
        _plan = plan;
        _logger = logger;
    }

    [HttpGet]
    public Task<IActionResult> List(CancellationToken cancellationToken) =>
        Forward(HttpMethod.Get, "byo-models", null, cancellationToken);

    [HttpPost]
    [RequestSizeLimit(MaxBodyBytes)]
    public Task<IActionResult> Create([FromBody] JsonElement body, CancellationToken cancellationToken) =>
        Forward(HttpMethod.Post, "byo-models", body.GetRawText(), cancellationToken);

    [HttpPatch("{id:guid}")]
    [RequestSizeLimit(MaxBodyBytes)]
    public Task<IActionResult> Update(Guid id, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        Forward(HttpMethod.Patch, $"byo-models/{id:D}", body.GetRawText(), cancellationToken);

    [HttpDelete("{id:guid}")]
    public Task<IActionResult> Delete(Guid id, CancellationToken cancellationToken) =>
        Forward(HttpMethod.Delete, $"byo-models/{id:D}", null, cancellationToken);

    [HttpPost("{id:guid}/default")]
    public Task<IActionResult> MakeDefault(Guid id, CancellationToken cancellationToken) =>
        Forward(HttpMethod.Post, $"byo-models/{id:D}/default", null, cancellationToken);

    [HttpPost("clear-default")]
    public Task<IActionResult> ClearDefault(CancellationToken cancellationToken) =>
        Forward(HttpMethod.Post, "byo-models/clear-default", null, cancellationToken);

    [HttpPost("{id:guid}/test")]
    public Task<IActionResult> Test(Guid id, CancellationToken cancellationToken) =>
        Forward(HttpMethod.Post, $"byo-models/{id:D}/test", null, cancellationToken);

    private async Task<IActionResult> Forward(HttpMethod method, string path, string? body, CancellationToken cancellationToken)
    {
        var options = _options.Value;
        var claim = User.FindFirstValue("tid") ?? User.FindFirstValue("http://schemas.microsoft.com/identity/claims/tenantid");
        if (!options.Enabled || !Guid.TryParse(claim, out var tenantId) || !options.IsTenantAllowed(tenantId))
            return NotFound(new { error = "agent_builder_disabled" });
        var selected = _tenant.GetTenantId();
        if (selected != null && selected != tenantId)
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "tenant_mismatch" });
        var userId = AgentBuilderAuthorizer.UserId(User);
        if (userId == null)
            return Unauthorized();
        if (!await _plan.IsIncludedAsync(tenantId, cancellationToken))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "Your own AI models need the Enterprise plan." });

        var caller = new AgentBuilderCaller(
            tenantId, userId.Value.ToString("D"), IsStaff: false, [], HttpContext.TraceIdentifier, IsAdmin: true, AsTenantAdmin: true);
        var reply = await _client.SendAsync(caller, method, path, body, cancellationToken);
        if (reply.Ok && method != HttpMethod.Get)
            _logger.LogInformation("Own AI models: {Method} {Path} tenant={TenantId} user={UserId}", method.Method, path, tenantId, caller.UserId);
        return reply.Body.Length == 0
            ? StatusCode(reply.Status)
            : new ContentResult { StatusCode = reply.Status, Content = reply.Body, ContentType = "application/json" };
    }
}
