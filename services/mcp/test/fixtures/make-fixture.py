"""Writes test/fixtures/tools.json: a small hand-written catalogue the server tests run against, so they do not depend on
which tools the generator (contracts/mcp) currently emits. Kept as a script so the fixture is reviewable.
Run: python3 test/fixtures/make-fixture.py"""
import json
import pathlib
import re

CONFIRM_INPUT = {"type": "string", "description": "The confirm_token from this tool's needs_confirmation answer. Only send it after the person agreed to the summary."}
ETAG = {"type": "string", "description": "ETag you last read; sent as If-Match. A stale value is refused with stale_etag."}

ANNOT = {
    "read": dict(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False),
    "test": dict(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False),
    "draft": dict(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False),
    "draft_or_live": dict(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    "live_if": dict(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    "live": dict(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    "destructive": dict(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
}

def tool(name, title, description, props, required, meta, open_world=False):
    props = dict(props)
    if meta["confirm"] != "never":
        props["confirm"] = CONFIRM_INPUT
    annotations = {"title": title, **ANNOT[meta["safety"]]}
    if open_world:
        annotations["openWorldHint"] = True
    meta.setdefault("uses_model_tokens", False)
    meta.setdefault("idempotency", "none")
    return {
        "name": name, "title": title, "description": description,
        "inputSchema": {"type": "object", "properties": props, "required": required, "additionalProperties": False},
        "annotations": annotations,
        "_meta": {"ezofis/mcp": meta},
    }

S = lambda d: {"type": "string", "description": d}
I = lambda d: {"type": "integer", "description": d}

tools = [
    # account
    tool("notifications_list", "My notifications", "The person's notifications, newest first.",
         {"page": I("Page, from 1."), "unread_only": {"type": "boolean", "description": "Only unread ones."}}, [],
         {"method": "GET", "route": "/api/notifications", "toolset": "account", "safety": "read", "confirm": "never",
          "query_params": ["page", "unread_only"], "untrusted_paths": ["items[].text"], "tags": ["alerts", "messages"]}),
    tool("support_ticket_create", "Ask EZOFIS support", "Sends a ticket to EZOFIS support with a subject and a description. Needs confirmation: the summary shows the text.",
         {"subject": S("Short subject."), "description": S("What happened.")}, ["subject", "description"],
         {"method": "POST", "route": "/api/support-tickets", "toolset": "account", "safety": "live", "confirm": "always",
          "confirm_summary": "Send a support ticket to EZOFIS: \"{args.subject}\".", "idempotency": "required", "tags": ["help", "ticket", "support"]},
         open_world=True),
    # agents
    tool("agents_overview", "List agents", "One row per agent: name, purpose, status, versions, last run.",
         {"filter": {"type": "string", "enum": ["all", "live", "draft", "needs_attention", "archived"], "default": "all"}, "q": S("Search in name and purpose.")}, [],
         {"method": "GET", "route": "/api/agent-builder/agents/overview", "toolset": "agents", "safety": "read", "confirm": "never",
          "query_params": ["filter", "q"], "required_action": "view", "tags": ["bots", "ai"]}),
    tool("agent_section_set", "Save one section", "Replaces a whole section of the agent and saves a new version. With the evaluation gate off it is live at once, so the server asks for confirmation then.",
         {"slug": S("The agent's slug."), "section": {"type": "string", "enum": ["instructions", "skills", "rules", "checks", "formula_tools"]},
          "value": {"type": ["string", "array"], "description": "New content."}, "etag": ETAG}, ["slug", "section", "value", "etag"],
         {"method": "PUT", "route": "/api/agent-builder/agents/{slug}/draft/sections/{section}", "toolset": "agents", "safety": "draft_or_live", "confirm": "if_live",
          "path_params": ["slug", "section"], "body_param": None,
          "live_check": {"route": "GET /api/agent-builder/agents/{slug}/draft/settings", "field": "mode", "live_values": ["live"]},
          "confirm_summary": "This saves the {args.section} of {args.slug} straight to live: the evaluation gate is off for this agent.",
          "required_action": "edit", "tags": ["instructions", "prompt"]}),
    tool("evaluation_start", "Start an evaluation", "Starts a background evaluation and answers its id; wait with job_wait {kind: \"evaluation\"}. Uses model tokens.",
         {"slug": S("The agent's slug."), "repeats": {"type": "integer", "minimum": 1, "maximum": 5, "default": 1}}, ["slug"],
         {"method": "POST", "route": "/api/agent-builder/agents/{slug}/evaluations", "toolset": "agents", "safety": "test", "confirm": "never",
          "poll": "evaluation", "uses_model_tokens": True, "required_action": "edit", "idempotency": "supported", "tags": ["test", "evaluate"]}),
    tool("agent_publish", "Publish an agent", "Makes the draft version live for every workflow that uses the agent. Needs confirmation.",
         {"slug": S("The agent's slug."), "version_id": S("version.id from agent_publish_readiness.")}, ["slug", "version_id"],
         {"method": "POST", "route": "/api/agent-builder/agent-versions/{id}/publish", "toolset": "agents", "safety": "live", "confirm": "always",
          "path_params": ["id"], "rename_params": {"id": "version_id"},
          "confirm_facts": [{"as": "readiness", "route": "GET /api/agent-builder/agents/{slug}/publish-readiness"}],
          "confirm_summary": "Publish version {readiness.version.number} of {readiness.agent.name}. {readiness.used_by} workflows use it; new requests use it at once.",
          "required_action": "edit", "tags": ["release", "go live"]}),
    tool("agent_delete", "Delete a never-live agent", "Deletes an agent that was never live. Cannot be undone. Needs confirmation.",
         {"slug": S("The agent's slug.")}, ["slug"],
         {"method": "DELETE", "route": "/api/agent-builder/agents/{slug}", "toolset": "agents", "safety": "destructive", "confirm": "always",
          "confirm_summary": "Delete the agent {args.slug} with its drafts, tables and tests.", "required_action": "delete", "tags": ["remove"]}),
    # requests
    tool("request_inbox", "My inbox", "Requests waiting for the person, newest first.",
         {"workflow_id": I("Only this workflow."), "page": I("Page, from 1.")}, [],
         {"method": "GET", "route": "/api/workflows/inbox", "toolset": "requests", "safety": "read", "confirm": "never",
          "query_params": ["workflow_id", "page"], "untrusted_paths": ["items[].title"], "tags": ["tasks", "approvals", "pending"]}),
    tool("request_get", "Read a request", "One request: workflow, step, form values, who has it.",
         {"workflow_id": I("Workflow id."), "request_id": I("Request id.")}, ["workflow_id", "request_id"],
         {"method": "GET", "route": "/api/workflows/{id}/instances/{instanceId}", "toolset": "requests", "safety": "read", "confirm": "never",
          "rename_params": {"id": "workflow_id", "instanceId": "request_id"}, "untrusted_paths": ["title", "fields[].value"]}),
    tool("request_approve", "Approve a request", "Approves the request at its current step, with an optional comment. The request moves on at once. Needs confirmation.",
         {"workflow_id": I("Workflow id."), "request_id": I("Request id."), "comment": S("Comment shown in the history.")}, ["workflow_id", "request_id"],
         {"method": "POST", "route": "/api/workflows/{id}/instances/{instanceId}/approve", "toolset": "requests", "safety": "live", "confirm": "always",
          "rename_params": {"id": "workflow_id", "instanceId": "request_id"},
          "confirm_facts": [{"as": "request", "route": "GET /api/workflows/{id}/instances/{instanceId}"}],
          "confirm_summary": "Approve request {request.number} \"{request.title}\" in {request.workflow_name} at step {request.step}.",
          "idempotency": "required", "tags": ["accept", "sign off", "invoice"]}),
    tool("request_start", "Start a request", "Start a new request in a workflow with form field values. It goes to the first step's people at once. Check requests_sent before trying again after a timeout.",
         {"workflow_id": I("Workflow id."), "fields": {"type": "object", "description": "Form field values.", "additionalProperties": True}}, ["workflow_id"],
         {"method": "POST", "route": "/api/workflows/{id}/start/json", "toolset": "requests", "safety": "live", "confirm": "always",
          "rename_params": {"id": "workflow_id"}, "hidden_params": ["tenantId"],
          "confirm_facts": ["GET /api/workflows/{id}"],
          "confirm_summary": "Start a request in {workflow.name}. It goes to {workflow.first_step.assignees} at once.",
          "idempotency": "required", "tags": ["new", "create", "submit", "ticket"]}),
    tool("request_ap_agent_run", "Run the AP agent on a request", "Runs the AP invoice agent on the request's document in the background; wait with job_wait {kind: \"ap_agent_job\"}. Needs confirmation.",
         {"workflow_id": I("Workflow id."), "request_id": I("Request id.")}, ["workflow_id", "request_id"],
         {"method": "POST", "route": "/api/workflows/{id}/instances/{instanceId}/ap-agent/run", "toolset": "requests", "safety": "live", "confirm": "always",
          "rename_params": {"id": "workflow_id", "instanceId": "request_id"},
          "confirm_summary": "Run the AP agent again on request {args.request_id}; it may change the request's fields.",
          "poll": "ap_agent_job", "uses_model_tokens": True, "tags": ["invoice", "ap"]}),
    # documents
    tool("docs_query", "Search documents", "Search documents in a repository by metadata and text.",
         {"repository_id": I("Repository id."), "query": S("Words to look for."), "filters": {"type": "array", "items": {"type": "object"}}}, ["repository_id"],
         {"method": "POST", "route": "/api/repositories/{id}/items/query", "toolset": "documents", "safety": "read", "confirm": "never",
          "rename_params": {"id": "repository_id"}, "untrusted_paths": ["items[].name"], "tags": ["find", "files", "search"]}),
    tool("doc_get", "Read a document", "One document's metadata and text.",
         {"repository_id": I("Repository id."), "item_id": I("Document id.")}, ["repository_id", "item_id"],
         {"method": "GET", "route": "/api/repositories/{id}/items/{itemId}", "toolset": "documents", "safety": "read", "confirm": "never",
          "rename_params": {"id": "repository_id", "itemId": "item_id"}, "untrusted_paths": ["name", "content"], "tags": ["file", "pdf"]}),
    tool("repository_delete_permanently", "Delete a repository permanently", "Deletes a repository in the bin with all its documents. Cannot be undone. Needs confirmation.",
         {"repository_id": I("Repository id.")}, ["repository_id"],
         {"method": "DELETE", "route": "/api/repositories/{id}/permanent", "toolset": "documents", "safety": "destructive", "confirm": "always",
          "rename_params": {"id": "repository_id"}, "admin_only": True,
          "confirm_facts": [{"as": "repository", "route": "GET /api/repositories/{id}"}],
          "confirm_summary": "Permanently delete the repository {repository.name} and its {repository.item_count} documents.", "tags": ["remove", "folder"]}),
    # admin
    tool("users_list", "List users", "Users of the organization (administrators only).",
         {"q": S("Search in name and email.")}, [],
         {"method": "GET", "route": "/api/users", "toolset": "admin", "safety": "read", "confirm": "never",
          "query_params": ["q"], "admin_only": True, "tags": ["people", "members"]}),
]

# Two tools in the S2 generator's own shape (params/body, #616 confirm words, boolean confirm), so the loader's
# normalizer is tested before the generator's file replaces this one.
s2_tools = [
    {
        "name": "agent_use_attach", "title": "Attach an agent to a workflow",
        "description": "Adds an agent step to a workflow after a step. A live workflow needs confirmation.",
        "inputSchema": {"type": "object", "properties": {
            "slug": S("The agent's slug."), "workflowId": I("Workflow id."), "afterStepId": S("Step to add it after."),
            "confirm": {"type": "boolean", "description": "Old #616 boolean."}},
            "required": ["slug", "workflowId", "afterStepId"], "additionalProperties": False},
        "annotations": {"title": "Attach an agent to a workflow", **ANNOT["live_if"]},
        "_meta": {
            "ezofis/agent-builder": {"method": "POST", "route": "/api/agent-builder/agents/{slug}/use/attach", "action": "view + workflow Admin",
                                     "safety": "live_if", "confirm": "when_target_is_live", "query_params": []},
            "ezofis/mcp": {"toolset": "agents", "safety": "live_if", "confirm": "when_target_is_live", "source": "agent-builder",
                           "method": "POST", "route": "/api/agent-builder/agents/{slug}/use/attach", "uses_model_tokens": False}},
    },
    {
        "name": "agent_data_get", "title": "Read a table or rule set", "description": "One table or rule set of the agent.",
        "inputSchema": {"type": "object", "properties": {"slug": S("Slug."), "kind": {"type": "string", "enum": ["table", "rules"]}, "name": S("Name.")},
                        "required": ["slug", "kind", "name"], "additionalProperties": False},
        "annotations": {"title": "Read a table or rule set", **ANNOT["read"]},
        "_meta": {
            "ezofis/agent-builder": {"method": "GET", "route": "/api/agent-builder/agents/{slug}/data/{tables|rules}/{name}", "action": "view", "safety": "read", "confirm": "never", "query_params": []},
            "ezofis/mcp": {"toolset": "agents", "safety": "read", "confirm": "never", "source": "agent-builder",
                           "method": "GET", "route": "/api/agent-builder/agents/{slug}/data/{tables|rules}/{name}", "uses_model_tokens": False}},
    },
    {
        "name": "request_comment_add", "title": "Comment on a request", "description": "Adds a comment others see on the request.",
        "inputSchema": {"type": "object", "properties": {"instanceId": I("Request id."), "comments": S("The comment.")},
                        "required": ["instanceId", "comments"], "additionalProperties": False},
        "annotations": {"title": "Comment on a request", **ANNOT["live"]},
        "_meta": {"ezofis/mcp": {"toolset": "requests", "safety": "live", "confirm": "always", "source": "openapi",
                                 "method": "POST", "route": "/api/Workflows/instances/{instanceId}/comments",
                                 "params": [{"name": "instanceId", "in": "path", "api_name": "instanceId"}],
                                 "body": {"content_type": "application/json", "mode": "fields", "fields": ["comments"]},
                                 "uses_model_tokens": False, "idempotency": "required",
                                 "confirm_summary": "Comment on request {instanceId}: \"{comments}\"."}},
    },
]

for t in tools:
    m = t["_meta"]["ezofis/mcp"]
    if m.get("body_param") is None:
        m.pop("body_param", None)
    m.setdefault("path_params", re.findall(r"\{([A-Za-z0-9_]+)\}", m["route"]))

doc = {
    "$comment": "HAND-WRITTEN TEST FIXTURE for services/mcp tests (design 5.1 format plus S2-format tools). Not the real catalogue (that is generated/tools.json). Edit test/fixtures/make-fixture.py, not this file.",
    "version": "fixture-0.1.0",
    "tools": tools + s2_tools,
    "polls": {
        "evaluation": {"route": "GET /api/agent-builder/agents/{slug}/evaluations/{id}", "state_field": "evaluation.state",
                       "done_states": ["completed", "failed", "cancelled", "stopped"], "progress_field": "evaluation.progress.done", "total_field": "evaluation.progress.total"},
        "ap_agent_job": {"route": "GET /api/workflows/ap-agent/jobs/{id}", "state_field": "status", "done_states": ["done", "failed"]},
    },
}
out = pathlib.Path(__file__).resolve().parent / "tools.json"
out.write_text(json.dumps(doc, indent=2) + "\n")
print(f"wrote {out} ({len(tools)} tools)")
