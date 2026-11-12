# Agent Builder tests

* `test_definition.py` – definition models, loader, YAML/JSON round trip, examples. No database.
* `test_store_*.py` – repository + migration + immutability guard. **Need a real PostgreSQL**
  (pgvector image for the embedding test). They skip unless `AGENT_BUILDER_TEST_DATABASE_URL` is set.

```bash
docker run -d --rm --name ab-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=agentbuilder_test \
  -p 55432:5432 pgvector/pgvector:pg16
export AGENT_BUILDER_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/agentbuilder_test
cd services/agents && pytest tests/agent_builder -q
```

The tests DROP and re-create schema `agents` in that database: use a scratch database.
