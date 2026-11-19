using System.Text.Json.Nodes;
using SaaSApp.Api.Controllers.Playground;
using SaaSApp.Api.Services.Playground;

namespace SaaSApp.Api.Tests;

/// <summary>The public openapi.json and llms.txt: public endpoints only, nothing private.</summary>
public class PublicApiDocumentTests
{
    // A small "filtered" document like PlaygroundController.FilteredOpenApiJson returns.
    private const string Filtered = """
        {
          "openapi": "3.0.1",
          "info": { "title": "SaaSApp API", "version": "v1", "description": "Ezofis login: POST /api/auth/ezofis/login ..." },
          "servers": [ { "url": "/" } ],
          "paths": {
            "/api/workflows/{id}": {
              "get": {
                "tags": [ "Workflows" ],
                "summary": "Get a workflow by ID. Loads the designer JSON from blob storage.",
                "parameters": [
                  { "name": "id", "in": "path", "required": true, "schema": { "type": "string", "format": "uuid" },
                    "x-ezofis-lookup": { "list": "/api/workflows", "value": "id", "label": "name", "items": "items" } },
                  { "name": "X-Tenant-Id", "in": "header", "schema": { "type": "string" } }
                ],
                "security": [ { "Bearer": [] } ],
                "responses": { "200": { "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Workflow" } } } } }
              }
            }
          },
          "components": {
            "schemas": {
              "Workflow": { "type": "object", "properties": { "steps": { "type": "array", "items": { "$ref": "#/components/schemas/Step" } } } },
              "Step": { "type": "object", "properties": { "name": { "type": "string" } } },
              "AdminStaffDto": { "type": "object", "properties": { "password": { "type": "string" } } }
            },
            "securitySchemes": { "Bearer": { "type": "http", "scheme": "bearer" } }
          },
          "security": [ { "Bearer": [] } ]
        }
        """;

    [Fact]
    public void Only_schemas_used_by_public_endpoints_are_kept()
    {
        var doc = Parse(PublicApiDocument.Strip(Filtered));
        var schemas = doc["components"]!["schemas"]!.AsObject().Select(p => p.Key).Order().ToList();
        Assert.Equal(new[] { "Step", "Workflow" }, schemas); // Step only through Workflow; AdminStaffDto is unused
    }

    [Fact]
    public void The_only_security_scheme_is_the_api_key_header()
    {
        var json = PublicApiDocument.Strip(Filtered);
        var doc = Parse(json);
        var schemes = doc["components"]!["securitySchemes"]!.AsObject();
        Assert.Equal("ApiKey", Assert.Single(schemes).Key);
        Assert.Equal("X-API-Key", schemes["ApiKey"]!["name"]!.GetValue<string>());
        Assert.DoesNotContain("Bearer", json);
        Assert.Null(doc["paths"]!["/api/workflows/{id}"]!["get"]!["security"]);
    }

    [Fact]
    public void No_tenant_header_and_no_sign_in_notes()
    {
        var json = PublicApiDocument.Strip(Filtered);
        Assert.DoesNotContain("X-Tenant-Id", json);
        Assert.DoesNotContain("/api/auth", json);
        Assert.DoesNotContain("SaaSApp", json);
        Assert.Equal(PublicApiDocument.Title, Parse(json)["info"]!["title"]!.GetValue<string>());
        // The id input itself stays, with its dropdown hint.
        var parameters = Parse(json)["paths"]!["/api/workflows/{id}"]!["get"]!["parameters"]!.AsArray();
        Assert.Equal("id", Assert.Single(parameters)!["name"]!.GetValue<string>());
    }

    [Fact]
    public void The_site_address_is_added_per_request_not_stored()
    {
        var stripped = PublicApiDocument.Strip(Filtered);
        Assert.Null(Parse(stripped)["servers"]);

        var withServer = Parse(PublicApiDocument.WithServer(stripped, "https://dev.example.com/"));
        Assert.Equal("https://dev.example.com", withServer["servers"]![0]!["url"]!.GetValue<string>());
    }

    [Fact]
    public void Llms_txt_explains_keys_and_lists_the_public_endpoints()
    {
        var text = PublicApiDocument.BuildLlmsTxt(PublicApiDocument.Strip(Filtered), "https://dev.example.com", 60);

        Assert.StartsWith("# EZOFIS API", text);
        Assert.Contains("https://dev.example.com/api/playground/openapi.json", text);
        Assert.Contains("X-API-Key: <key>", text);
        Assert.Contains("60 calls a minute", text);
        Assert.Contains("- `GET /api/workflows/{id}`: Get a workflow by ID.", text);
        Assert.Contains("`id` (path, required): id from `GET /api/workflows`", text);
        // First sentence only; no header the caller must not send.
        Assert.DoesNotContain("blob storage", text);
        Assert.DoesNotContain("X-Tenant-Id", text);
    }

    [Theory]
    [InlineData("Start a workflow. Does not enqueue the internal job.", "Start a workflow.")]
    [InlineData("**Bold** summary\nwith a line break", "Bold summary with a line break")]
    [InlineData("v1.2 is fine", "v1.2 is fine")]
    public void Summaries_keep_the_first_sentence(string summary, string expected)
    {
        Assert.Equal(expected, PublicApiDocument.OneLine(summary));
    }

    [Fact]
    public void Both_files_need_no_sign_in()
    {
        foreach (var action in new[] { nameof(PlaygroundController.GetPublicOpenApi), nameof(PlaygroundController.GetLlmsTxt) })
        {
            var method = typeof(PlaygroundController).GetMethod(action)!;
            Assert.NotEmpty(method.GetCustomAttributes(typeof(Microsoft.AspNetCore.Authorization.AllowAnonymousAttribute), false));
        }
    }

    private static JsonObject Parse(string json) => JsonNode.Parse(json)!.AsObject();
}
