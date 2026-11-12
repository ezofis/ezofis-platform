# Agent Builder (Phase 1 core)

Agents are **data** (a definition) run by one **generic runner**. Nothing here imports or depends on the
hard-coded agents (`app/ftl`, ...) or on routes and tables outside the `agents` schema.

```
definition/   YAML/JSON -> AgentDefinition (pydantic), loader with readable errors, content hash
store/        tenant-DB schema (versioned SQL in db/tenant/agents/), AgentBuilderRepository (tenant-scoped)
runner/       AgentRunner: model client, prompt, tool loop, repair loop, run trace, result envelope
tools/        submit_output, calculate, lookup, search_rules, get_rule, load_skill, load_rule, read_document, search_memory
validators/   CEL engine (cel-expr-python), static publish checks, computed fields, adapter for the runner
contracts.py  the seam between runner/tools and the validator engine (Validator, ValidationContext, ...)
```

## How a run flows

1. `definition` -> `store`: a definition is imported as a **draft** version; `publish_version` makes it immutable and
   current (and retires the previous one). Rule books and lookup tables (rows) are uploaded per agent, with revisions.
2. `AgentRunner.run_version(version_id, inputs)` resolves the model, creates the run row (idempotent per
   `instance:activity:attempt`), runs a **preflight** (tools implemented, output schema valid, validators compile,
   rule books / tables / resources exist) and builds the prompt.
3. Bounded **tool loop**: the model calls tools (`lookup`, `calculate`, `search_rules` ...); every call is a trace step.
4. The model must finish with `submit_output`. The tool checks the JSON Schema, then the **validators**:
   * `CelValidator.validate` evaluates every validator over the output. Sources: the output itself, tenant-scoped
     `lookup("table", key)` over **prefetched** rows (the engine is synchronous; rows are fetched through the run's
     tenant-bound repository and the evaluation repeats until nothing is missing), and `has_rule` against the run's
     rule-book ids. A **failed or errored** validator of severity `error` blocks; `warn` is recorded only.
   * Blocking results go back to the model as `{id (rule id), path, message}` for a **repair round**
     (`on_failure.max_repairs`). Still failing -> status `review` (outcome from `on_failure`), never a guessed output.
     A token-budget overrun also ends as `review`.
   * When validation passes, `CelValidator.finalize` fills the schema's `computed` fields (platform-computed, never by the
     model) and that output is what is stored.
5. The envelope (status, outcome, output, warnings, review info, usage) is rebuilt from the stored run.

A definition that has validators but no engine configured, or whose validators do not compile, is **refused**
(`failed`, `validators_unavailable`, before any model call): rules are never silently skipped.

## Plugging the engine in

```python
from app.agent_builder.runner import AgentRunner
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check

runner = AgentRunner(repo, resolver, validator_factory=cel_validator_factory())

# publish with the static checks (syntax/types, unknown output fields, unknown rule ids / tables, non-boolean
# when/expect, invalid computed); on issues nothing is published and DefinitionError lists them with paths
await repo.publish_version(version_id, check=publish_check)
await repo.import_definition(text, publish=True, check=publish_check)   # draft is saved, publish refused
```

The hook is opt-in: `publish_version(version_id)` without `check` behaves as before.

## Run from the command line (fake model, real engine)

No model call, no network; needs a scratch PostgreSQL (see `tests/agent_builder/README.md` for the docker command).
The CLI wires the real CEL engine.

```bash
cd services/agents
python -m app.agent_builder.runner app/agent_builder/definition/examples/toy-summarizer.yaml input.json \
  --database-url "$AGENT_BUILDER_TEST_DATABASE_URL" --tenant demo --fake-script script.json
```

`script.json` is the list of assistant turns the fake model plays, e.g.
`[{"tool_calls":[{"name":"submit_output","arguments":{"output":{"summary":"..","decision":"ok"}}}]}]`.
To see a repair round with the real engine, add a validator to the toy definition
(`validators: [{id: V-LEN, expect: "size(summary) <= 30", message: "summary must be at most 30 characters", applies_to: summary}]`)
and give the fake script a too-long summary first, then a short one: the trace shows
`model_call, tool_call, validator, repair, model_call, tool_call, validator` and the run succeeds.
The toy agent of the end-to-end tests (three validators, a lookup table and a computed field) is in
`tests/agent_builder/toy_quote.py`.

## Tests

```bash
cd services/agents
pytest tests/agent_builder -q          # no database, no network; DB tests skip
```

With a database (also runs the repository, migration and PostgreSQL end-to-end tests):

```bash
docker run -d --rm --name ab-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=agentbuilder_test \
  -p 55432:5432 pgvector/pgvector:pg16
export AGENT_BUILDER_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/agentbuilder_test
pytest tests/agent_builder -q
```

Details per file: `tests/agent_builder/README.md`. The validator language and limits: `validators/README.md`.
