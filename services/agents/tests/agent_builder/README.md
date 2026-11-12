# Agent Builder tests

* `test_definition.py` – definition models, loader, YAML/JSON round trip, examples. No database.
* `test_store_*.py` – migration runner (versioned files, checksums, locking, pgvector), repository, immutability guard, publish/rollback, resources.
* `test_runner.py`, `test_tools.py`, `test_model_client.py` – runner, tools, OpenAI client and resolver with a scripted model and an in-memory repository (`runner_support.py`). No database, no real model.
* `test_runner_pg.py` – runner and real tools against PostgreSQL (tenant scoping, idempotency, pinned revisions, tsvector search, CLI). Skips without the DB URL.
* `test_provision.py` – backfill helper; one test of it needs the DB, the rest do not.

The DB tests (the `test_store_*` files plus one in `test_provision.py`) need a real PostgreSQL
(the pgvector image, for the embedding tests). They skip unless `AGENT_BUILDER_TEST_DATABASE_URL` is set.

```bash
docker run -d --rm --name ab-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=agentbuilder_test \
  -p 55432:5432 pgvector/pgvector:pg16
export AGENT_BUILDER_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/agentbuilder_test
cd services/agents && pytest tests/agent_builder -q
```

The tests DROP and re-create schema `agents` in that database: use a scratch database.

CI (`pr-checks.yml`) has no Postgres, so the DB tests are skipped there; run them locally before merging changes to this package.

The tenant schema files live in `db/tenant/agents/` (`NNNN_*.sql`, never edit an applied file; `pgvector.sql` is a repeatable step). Backfill: `python scripts/apply_tenant_agents_schema.py --dry-run | --tenant ID | --all`.

Run an agent once from the command line (no model call with `--fake-script`):

```bash
cd services/agents
python -m app.agent_builder.runner app/agent_builder/definition/examples/toy-summarizer.yaml input.json \
  --database-url "$AGENT_BUILDER_TEST_DATABASE_URL" --tenant demo --fake-script script.json
```

Running the tests without the global `tests/conftest.py` (which imports the whole app and needs every service dependency) works with
`pytest --confcutdir=tests/agent_builder tests/agent_builder`.
