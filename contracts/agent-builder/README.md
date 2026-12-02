# Agent Builder contracts (Phase 2, package P2-0)

Frozen agreements between the Phase 2 packages so they can be built in parallel against fixtures. Nothing in this folder has behaviour except the tiny fake agents server.

| File | What | Who builds against it |
|---|---|---|
| `node-settings.schema.json` | Agent node settings (`Blocks[].Settings.agentNode` in the workflow JSON) | P2-B (parser, engine), P2-C (mapping), P2-F (editor) |
| `display.schema.json` | `display` block, node `display`, `x-display` hints | P2-A (definition validation), P2-F, P2-G |
| `run-envelope.schema.json` | run result of the agents service (Phase 1 shape + `display`) | P2-A, P2-B, P2-G |
| `responses.schema.json` | response bodies of 4.2/4.3 | P2-A, P2-D, P2-F, P2-G |
| `agents-service-additions.md` | 4.2: routes, headers/roles, run request/response changes | P2-A (provider), P2-B, P2-D (consumers) |
| `dotnet-endpoints.md` | 4.3: .NET endpoints for the web, permission check | P2-D, P2-B (two routes), P2-F, P2-G |
| `releases-api.md` | Agent releases: an agent built and tested in the EZOFIS tenant is copied, published, into client tenants (staff routes, states, the client lock) | API release job, staff console |
| `draft-api.md` | Phase 4 (P4-0): draft and Save API for instructions, skills and rules (ETag, versions, rollback, audit, evaluation gate); fixtures in `fixtures/draft/` | P4-1/P4-2 (node panel), `AgentBuilderController` |
| `checks-api.md` | Phase 4 (P4-4): Checks editor - writable `checks` section, plain-language builder compiled to CEL, tester with explanations; fixtures in `fixtures/checks/` | node panel Checks section, `AgentBuilderController` |
| `tools-api.md` | Phase 4 (P4-6a, b, c): tools registry, user-defined formula tools (sandboxed CEL, table lookup, rule tables), web-service tools (allow-list, deny-list, secrets by reference) and agent-as-tool, all stored in the agent version; tester equals run | node panel Tools section, `AgentBuilderController` |
| `run-panel-api.md` | Phase 4 (P4-10): run panel and trace viewer - test run on a typed message or a real ticket, run history, save a run as a test case | node panel Run tab, `AgentBuilderController` |
| `evaluation-api.md` | Agents module A1a: test-set and case CRUD and import, estimate, start/progress/results, per-case "why", publish readiness in plain language | Agents module Evaluation tab and gate bar, `AgentBuilderController.Evaluation.cs` |
| `lifecycle-api.md` | Agents module (slice A0): create a blank agent, import with a check step, export, rename / archive / restore / delete, the agents list with last run and review rate, tenant-facing templates, `features.agentsModule`; fixtures in `fixtures/lifecycle/` | Agents list and New agent screens (`apps/web`), `AgentBuilderController.Lifecycle.cs`, MCP tools later |
| `use-api.md` | Agents module (slice A2): start a new draft workflow with an agent (start form from its inputs, the agent step, a person's review, end), add the agent step to an existing workflow after a chosen step without changing the existing steps, and where the agent is used; fixtures in `fixtures/use/` | Use it tab (`apps/web`, W3), `AgentBuilderController.Use.cs`, `Workflow.Application/Workflows/AgentUse/*`, MCP tools later |
| `mcp-tools.md`, `mcp-tools.json` | Agents module (slice M0): the MCP tools contract. One tool per Agent Builder route (84 tools, `tools/list` shape with the route, route key, action and confirmation rule each maps to), API-key auth and tenant scoping, confirmation of live changes, polling of evaluations, a worked example and the backlog of API gaps. Document only; no server yet | the MCP server (later), every new Agent Builder route |
| `summary-table.sql` | 4.5: `workflow.agent_ticket_summary` | P2-E (provider), P2-B/P2-G (consumers) |
| `fixtures/` | envelopes (document-preparation: prepared, partial, needs_ocr, nothing-readable, failed; ftl-qualify: qualify, needs_review, disqualify, review-after-repairs, failed, running), output schemas with `x-display`, display blocks, node settings (RFQ clone: prep + qualify + workflow excerpt with rule ids), response bodies | everyone |
| `fake-agents/` | FastAPI server returning the fixtures for 4.2 | P2-B, P2-D (client tests), P2-F, P2-G |
| C# `Workflow.Application/Contracts/Agent*.cs` | 4.4 interfaces and records, plus `AddAgent<Name>()` DI stubs | all .NET packages |

All data is synthetic (`example.com`, invented codes). Fixtures are the contract: if a provider must differ, change the fixture and the doc in the same commit.

## Tests
* `services/agents/tests/agent_builder/test_p2_contracts.py` (runs in the Agents CI job; `contracts/**` triggers it): every fixture validates against its schema; the output-schema fixtures equal the built-in YAML schemas minus `x-display`; the fixture outputs validate against the built-in schemas; Document Preparation `needs_ocr` routes to review in the sample node settings; every node-settings rule id exists in the workflow excerpt; the fake server returns the fixtures.
* C#: `dotnet build services/api/SaaSApp.sln` (the contracts only need to compile) and `services/api/tests/Workflow.Infrastructure.Tests/AgentContractsTests.cs` (the node-settings fixtures deserialize into `AgentNodeSettings` and the envelope fixtures into `AgentRunEnvelope`).

## Run the fake agents server
```bash
cd contracts/agent-builder/fake-agents
pip install fastapi uvicorn   # already in services/agents/requirements.txt
uvicorn app:app --port 8011
```
See `fake-agents/README.md` for headers and scenarios.

## Decisions baked in (Seth, 2026-11-14)
No OCR dependency (scanned PDFs give `needs_ocr`, which the sample node settings route to review); large attachments by tenant blob path; role actions with permissive defaults; `workflow_engine` identity limited to run create/get/list; publish needs no extra permission (the evaluation gate applies).
