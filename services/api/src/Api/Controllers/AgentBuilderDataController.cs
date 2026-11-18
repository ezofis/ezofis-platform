using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;

namespace SaaSApp.Api.Controllers;

// Knowledge, tables and rules editor (P4-3). Contract: contracts/agent-builder/data-api.md. The agents service owns every rule (typed
// validation, ETag, revisions, history, audit rows, gate); this part of the controller checks the flag, tenant and action (same route keys as
// the draft API: reading and writing need "edit"), allows only the documented paths, and passes bodies and answers through unchanged.
public sealed partial class AgentBuilderController
{
    private const int DataBodyMaxBytes = 6_000_000;
    private const string DataName = @"[A-Za-z0-9][A-Za-z0-9_.\-]{0,62}";

    // (method, path pattern) the browser may call under agents/{slug}/data/. Anything else is 404 and never reaches the agents.
    private static readonly (string Method, Regex Pattern)[] DataRoutes = BuildDataRoutes();

    private static (string, Regex)[] BuildDataRoutes()
    {
        Regex R(string p) => new("^(?:" + p + @")\z", RegexOptions.CultureInvariant | RegexOptions.Compiled);
        var n = DataName;
        return new (string, Regex)[]
        {
            ("GET", R("overview|templates|tables|rules|documents")),
            ("POST", R("tables|rules")),
            ("GET", R($"(tables|rules)/{n}")), ("PUT", R($"(tables|rules)/{n}")), ("DELETE", R($"(tables|rules)/{n}")),
            ("GET", R($"tables/{n}/rows")), ("POST", R($"(tables|rules)/{n}/rows")),
            ("POST", R($"tables/{n}/(paste|rename)")),
            ("GET", R($"(tables|rules)/{n}/(history|diff)")), ("POST", R($"(tables|rules)/{n}/(rollback|publish)")),
            ("GET", R($"documents/{n}")), ("GET", R($"documents/{n}/revisions/\\d{{1,6}}/chunks")),
            ("POST", R("variant-rules/(preview|test)")),
        };
    }

    private static readonly string[] DataNumericQuery = { "offset", "limit", "from", "to" };

    /// <summary>The only way the browser reaches the data editor of the agents service (see the contract for the paths).</summary>
    [HttpGet("agents/{slug}/data/{**rest}")]
    [HttpPost("agents/{slug}/data/{**rest}")]
    [HttpPut("agents/{slug}/data/{**rest}")]
    [HttpDelete("agents/{slug}/data/{**rest}")]
    public async Task<IActionResult> Data(string slug, string rest, CancellationToken cancellationToken)
    {
        var method = Request.Method.ToUpperInvariant();
        rest = (rest ?? string.Empty).Trim('/');
        if (!IsSlug(slug) || !DataRoutes.Any(r => r.Method == method && r.Pattern.IsMatch(rest)))
            return NotFound();
        var write = method != "GET";
        var (caller, denied) = await Gate(write ? AgentBuilderRoutes.DraftsWrite : AgentBuilderRoutes.DraftsRead, cancellationToken);
        if (denied != null)
            return denied;

        var query = new List<string>();
        foreach (var key in new[] { "q", "offset", "limit", "from", "to" })
        {
            var value = Request.Query[key].FirstOrDefault();
            if (string.IsNullOrEmpty(value))
                continue;
            if (DataNumericQuery.Contains(key) && !(value.Length <= 6 && value.All(char.IsAsciiDigit)))
                return BadRequest(new { error = "invalid_query", detail = $"{key} must be a number." });
            if (key == "q" && value.Length > 100)
                return BadRequest(new { error = "invalid_query", detail = "q is at most 100 characters." });
            query.Add($"{key}={Uri.EscapeDataString(value)}");
        }

        var etag = ReadDataEtag();
        string? body = null;
        if (method is "POST" or "PUT")
        {
            if (Request.ContentLength > DataBodyMaxBytes)
                return StatusCode(413, new { error = "too_large" });
            JsonNode? node;
            try
            {
                using var ms = new MemoryStream();
                await Request.Body.CopyToAsync(ms, cancellationToken);
                if (ms.Length > DataBodyMaxBytes)
                    return StatusCode(413, new { error = "too_large" });
                node = ms.Length == 0 ? new JsonObject() : JsonNode.Parse(ms.ToArray());
            }
            catch (JsonException)
            {
                return BadRequest(new { error = "invalid_json" });
            }
            if (node is not JsonObject obj)
                return BadRequest(new { error = "invalid_json", detail = "Send a JSON object." });
            if (etag != null && !obj.ContainsKey("etag"))
                obj["etag"] = etag; // the If-Match header is the same thing as the body field
            body = obj.ToJsonString();
        }
        else if (method == "DELETE")
        {
            if (etag == null)
                return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read (If-Match header)." });
            query.Add($"etag={Uri.EscapeDataString(etag)}");
        }

        var path = $"agents/{slug}/data/{rest}" + (query.Count > 0 ? "?" + string.Join("&", query) : string.Empty);
        var reply = await _client.SendAsync(caller!, new HttpMethod(method), path, body, cancellationToken);
        if (write)
            Audit("data." + method.ToLowerInvariant(), caller!, $"agent={slug} path={rest} status={reply.Status}");
        return Reply(reply);
    }

    /// <summary>The data editor's ETag (<c>r&lt;n&gt;</c>) from <c>If-Match</c> (quotes and a weak prefix allowed); null when absent or malformed.</summary>
    private string? ReadDataEtag()
    {
        var raw = Request.Headers["If-Match"].FirstOrDefault();
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        var text = raw.Trim();
        if (text.StartsWith("W/", StringComparison.Ordinal))
            text = text[2..];
        text = text.Trim('"');
        return DataEtagPattern().IsMatch(text) ? text : null;
    }

    [GeneratedRegex(@"^r\d{1,9}$")]
    private static partial Regex DataEtagPattern();
}
