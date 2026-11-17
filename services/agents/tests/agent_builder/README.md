# Agent Builder tests

* `test_definition.py` – definition models, loader, YAML/JSON round trip, examples. No database.
* `test_store_*.py` – migration runner (versioned files, checksums, locking, pgvector), repository, immutability guard, publish/rollback, resources.
* `test_runner.py`, `test_tools.py`, `test_model_client.py` – runner, tools, OpenAI client and resolver with a scripted model and an in-memory repository (`runner_support.py`). No database, no real model.
* `test_runner_pg.py` – runner and real tools against PostgreSQL (tenant scoping, idempotency, pinned revisions, tsvector search, CLI). Skips without the DB URL.
* `test_validators_engine.py`, `test_validators_static.py` – the CEL engine, static publish checks, computed fields (no database).
* `test_validators_e2e.py` – runner + REAL CEL engine + scripted model on the in-memory repository: repair loop, review, errored validators, publish check, computed field, tenant isolation (`toy_quote.py` is the toy agent). `test_validators_e2e_pg.py` repeats them on PostgreSQL (real lookup rows, `publish_version(check=...)`).
* `test_resources_parsers.py`, `test_resources_embedder.py`, `test_resources_import.py` – resources package (parsers, chunker, embedder, rule-book and price-book extraction). No database, synthetic fixtures built in `resource_fixtures.py`.
* `test_resources_ingest_db.py` – ingestion pipeline on real Postgres (revisions, supersede, failure rollback, pinning, cascade delete). Skips without the DB URL.
* `test_resources_e2e_pg.py` – import an Excel rule book and price book (+ a docx manual) with the fake embedder, then run a toy agent with `lookup` / `has_rule` validators (real CEL engine, scripted model). Skips without the DB URL.
* `test_eval_scoring.py`, `test_eval_cases_harvest.py`, `test_eval_runner.py`, `test_eval_report_baseline_cli.py` – the evaluation runner (`app/agent_builder/evaluation/`, see its README): scorers, loader/harvest/dev inputs, runner with the scripted model and real CEL engine, golden-file reports, baseline, CLI. `test_eval_runner_pg.py` and one CLI test need the DB. Synthetic data only (`eval_data.py`, `eval_support.py`).
* `test_schema_startup.py` – tenant schema gate (lazy / startup / off), failure confinement and redaction, startup pass; two tests need the DB (concurrent instances, scratch databases).
* `test_run_api.py` – run API (auth, sync/async, record and trace, redaction, 429, shutdown, logs and metrics, health) on the in-memory repository; `test_run_api_pg.py` repeats the essentials on PostgreSQL (pagination, tenant isolation, stale runs).
* `test_p4_draft_unit.py` (no database) and `test_p4_draft_pg.py` – the draft/save API of P4-0 (ETag, validation, Save = live, evaluation gate, history, diff, rollback, audit, permissions); `P4_WRITE_FIXTURES=1 pytest tests/agent_builder/test_p4_draft_pg.py -k write_contract` regenerates `contracts/agent-builder/fixtures/draft/`.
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

The global `tests/conftest.py` imports the app and fakeredis lazily (inside its `client` fixture), so `pytest tests/agent_builder` works in a bare environment (needs `pytest`, `pytest-asyncio`, `jsonschema`, `pyyaml`, `pydantic`, `pydantic-settings`, `asyncpg`, `cel-expr-python`, `openai`, plus `openpyxl`, `python-docx`, `pymupdf`, `litellm` for the resources tests) without `--noconftest`.
