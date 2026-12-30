# Who sees a run's technical side (P4-7 e, decision D11)

An **Admin** (role claim `TenantAdmin` / `Admin` / `Administrator` on the token the API issued) and **EZOFIS staff** see everything: `run_id`, `usage`
(tokens, cached tokens, latency, tool calls), `correlation_id`, `model_ref`, `model_params`, the record's `model_ref` / `tokens_*` / `latency_ms` / ids, and
the raw trace (`model_calls`, `tool_calls`, `validator_results`, `repairs`, and `detail=full` request/response). Their responses are unchanged
(`run-envelope.schema.json`, `responses.schema.json#/$defs/runRecord`), plus the additive fields below.

`model_ref` is the model **selected** when the run started. `model_params.models_used` (`model`, `fallback`, `calls`) says which models answered, and
`model_params.models_skipped` (`model`, `error`, `calls`) why others did not: error type and HTTP status only. Runs stored before this was added have no reasons.

Everyone else gets the same endpoints with those fields **removed by the API** (not hidden by the browser):

| Endpoint | Restricted shape |
|---|---|
| `GET /api/agent-builder/runs/{id}` | `responses.schema.json#/$defs/runRecordRestricted`: `run` (`run-envelope.restricted.schema.json`), `record` (status, outcome, start/finish, attempt), `trace.narrative` + `trace.steps[]` (`seq, kind, at, ms, sentence`), and `restricted: true` |
| `GET /api/Workflows/{wf}/instances/{id}/agent-runs` | `#/$defs/instanceAgentRunsRestricted`: each `run` is the restricted envelope |
| `GET .../agent-runs/live` | `live.runId` removed |
| `POST .../agent/rerun` | `runId` removed; `run` is the restricted envelope |

The restricted envelope keeps `agent, agent_version, status, outcome, output, summary, insight, warnings, error, review, display`. A failed run's `error`
keeps its kind (`model_error: ...`) but, for kinds that can carry a model or deployment name, the message is replaced by "The agent could not finish this run."
The rule is an allow-list in `services/api/src/Api/AgentBuilder/AgentRunVisibility.cs`: a field added later stays hidden until it is added there on purpose.
If the agents answer cannot be parsed for filtering, the API answers 503 instead of passing it through.

## Run record in plain language (P4-7 d)

The agents service derives one sentence per stored step at read time (`services/agents/app/agent_builder/step_sentences.py`; no model call, nothing stored):

* `trace.steps[].sentence` (every step) and `trace.narrative[]` = `{seq, kind, text, tone}` (plain thinking rounds left out; a failed check ends with
  ", fixed on repair N" or ", not fixed"). Added to `runRecord` for admins too.
* The ticket's `agent-runs` items carry `narrative` (same lines) so a normal user needs no run id to read it.
* New tool kinds register their sentence with `register_tool_sentence(name, fn)`; one that does not gets "Used <tool name>".
