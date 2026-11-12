# Agent Builder tests

* `test_definition.py` – definition models, loader, YAML/JSON round trip, examples. No database.
* `test_store_*.py` – migration runner (versioned files, checksums, locking, pgvector), repository, immutability guard, publish/rollback, resources.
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
