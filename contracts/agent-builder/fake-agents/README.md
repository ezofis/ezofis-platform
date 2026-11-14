# Fake agents server

Serves the contract 4.2 routes from `../fixtures` so .NET and web work can run end to end without the real service, a database or a model.

```bash
pip install fastapi uvicorn
uvicorn app:app --port 8011      # base URL: http://localhost:8011/internal/agent-builder/tenants/{tenant}
```
Point the API at it with the same setting that holds the real agents base URL (`AiGateway__BaseUrl` / the agents URL option) and any gateway key.

| Want | Do |
|---|---|
| a specific outcome | header `X-Fake-Scenario: needs_review` (names: `GET /fake/scenarios`; e.g. `qualify`, `needs_review`, `disqualify`, `review-after-repairs`, `failed`, `running`, and for document-preparation `prepared`, `partial`, `needs_ocr`, `nothing-readable`, `failed`) |
| scenario from the files | a file name containing `scan` gives needs_ocr (single file) / partial (Document Preparation) or needs_review (Qualify); `broken` gives nothing-readable; `newcon` gives disqualify |
| async polling | `mode: "async"` returns 202; the first `X-Fake-Polls` (default 1) GETs answer `running`, then the final envelope |
| idempotency | same `idempotency_key` returns the same run (`created: false`) |
| reset | `POST /fake/reset` |

Roles are checked loosely: `X-Gateway-Key` present, `X-Actor-Role` in `staff|tenant_admin|workflow_engine|tenant_user`, `X-Actor` present, `X-Tenant-Id` equal to the path tenant (except staff), `tenant_user` needs `X-Actor-Perms`, `workflow_engine` may only create/get/list runs. State is in memory.
