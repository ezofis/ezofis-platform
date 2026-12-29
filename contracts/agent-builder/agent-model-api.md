# Model of one agent

Each Agent Builder agent can run on its own model. Nothing changes for an agent until someone chooses one.

## 1. Which model runs
First match wins:

| # | `source` | Meaning |
|---|---|---|
| 1 | `own_model` | the customer's own model (Settings). It covers every agent, so a model chosen for one agent has no effect while it is on |
| 2 | `agent` | the model chosen for this agent |
| 3 | `shared_agent` | a workflow copy without its own model uses the model chosen for the agent it was copied from |
| 4 | `agent_builder` | the model staff set for all Agent Builder agents (inference point `agent-builder`) |
| 5 | `customer` | the customer's default model |
| 6 | `system` | the default of the environment |

* Only the main model is chosen per agent. The fallbacks stay the ones of the inference point `agent-builder` (or of the customer default).
* A chosen model that was switched off or lost its key fails the run with `model_resolution`; a selection that cannot be read fails it with `service_unavailable`. A run never moves to another model silently. A model deleted from the catalog puts the agent back on the default.
* The choice belongs to the agent, not to a version: it applies from the next run, needs no publish, and does not travel with an export or a release.
* The publish gate does not know which model an evaluation ran on. Run the evaluation again after a change.

## 2. Who may change it
* **EZOFIS staff**: any usable model, for every customer.
* **Admins of the customer** (role Admin **and** the action `manage`): only models that staff opened for the account. The list is **empty until staff fill it**, and then only staff can change a model. Taking a model off the list does not change the agents that use it.
* Everyone else with `view` reads which model an agent uses.

A usable model is switched on, has a key, and can call tools.

## 3. Customer routes
| Web route (`/api/agent-builder/...`) | Route key (default) | Agents service (`/internal/agent-builder/tenants/{tenant}/...`) | Route key |
|---|---|---|---|
| `GET agents/{slug}/model` | `model.read` (`view`) | `GET agents/{slug}/model` | `agent_model_read` |
| `PUT agents/{slug}/model` | `model.write` (`manage`, and Admin or staff) | `PUT agents/{slug}/model` | `agent_model_write` |

**GET** (`fixtures/agent-model/agent-model.get.json`): `chosen` (`{id, slug, label}` or null: set for exactly this agent), `effective` (`{source, slug, label}`: what the next run uses), `default` (the same shape: what it falls back to when nothing is chosen), `can_change`, `choices` (empty when the caller may not change it).

**PUT** `{"model_id": "<id>" | null}`; null = back to the default. The field is required. Answer: the same as GET.

| Status | `error` | When |
|---|---|---|
| 403 | `forbidden` | not an Admin, or no `manage` |
| 409 | `models_not_open` | staff have not opened any model for this account |
| 422 | `model_not_allowed` | the model is not one of `choices` |

## 4. Staff routes
Policy `PlatformStaff`, under `/api/admin/ai-gateway/tenants/{tenantId}/agent-builder/` (agents service: `/internal/gateway/tenants/{tenant}/agent-builder/`). All three answer the same view (`fixtures/agent-model/staff.agent-models.json`).

| Route | Body |
|---|---|
| `GET agent-models` | |
| `PUT agent-models/{agentSlug}` | `{"model_id": "<id>" \| null}` |
| `PUT allowed-models` | `{"model_ids": ["<id>", ...]}`; `[]` closes the choice for the customer |

The view: `models` (usable), `allowed_model_ids`, `own_model` (label or null), `default`, `agents` (`{slug, name, status, copy_of, chosen, effective}`).

## 5. Storage
* The choice: catalog table `catalog_tenant_agent_models`, `agent_slug` = `agent-builder:<agent id>`. By id, so a new agent with the slug of a deleted one starts without a model. No migration.
* The allowed list: `agents.tenant_setting`, key `allowed_models`.
* Each change of an agent's model writes one `agents.agent_lifecycle_audit` row (action `model`).
