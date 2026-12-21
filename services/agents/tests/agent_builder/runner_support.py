"""Shared helpers for the runner and tool tests: an in-memory repository with the
same surface the runner uses (no database needed), definitions and scripts."""
from __future__ import annotations

import copy
import itertools
from typing import Any, Optional

from app.agent_builder.contracts import ValidationContext, ValidationIssue
from app.agent_builder.definition import definition_from_dict
from app.agent_builder.runner import AgentRunner, FakeModelClient, ModelConfig, ResolvedModel, StaticModelResolver, tool_turn
from app.agent_builder.store.repo import NotFoundError, _key_text


class MemoryRepo:
    def __init__(self, tenant_id: str = "tenant-a"):
        self.tenant_id = tenant_id
        self.agents: dict[str, dict] = {}
        self.versions: dict[str, dict] = {}
        self.runs: dict[str, dict] = {}
        self.steps: dict[str, list[dict]] = {}
        self.rulebooks: list[dict] = []
        self.rulebook_rows: dict[str, list[dict]] = {}
        self.tables: list[dict] = []
        self.table_rows: dict[str, list[dict]] = {}
        self.resources: list[dict] = []
        self.chunks: list[dict] = []
        self._ids = itertools.count(1)
        self.lookup_calls = 0

    def _id(self) -> str:
        return f"00000000-0000-0000-0000-{next(self._ids):012d}"

    # ---- setup helpers
    def add_agent_version(self, definition: dict) -> str:
        d = definition_from_dict(definition)
        aid = self._id()
        self.agents[aid] = {"id": aid, "slug": d.agent, "tenant_id": self.tenant_id, "current_version_id": None}
        vid = self._id()
        doc = {**d.to_dict(), "version": 1}
        self.versions[vid] = {"id": vid, "agent_id": aid, "number": 1, "definition": doc, "state": "published"}
        self.agents[aid]["current_version_id"] = vid
        return vid

    def add_rulebook(self, agent_id: str, name: str, rows: list[dict], revision: int = 1, status: str = "active") -> dict:
        rb = {"id": self._id(), "agent_id": agent_id, "name": name, "revision": revision, "status": status, "authority_order": ["rulebook", "skills"]}
        self.rulebooks.append(rb)
        self.rulebook_rows[rb["id"]] = [{"seq": i, "status": "active", "severity": "info", **r} for i, r in enumerate(rows)]
        return rb

    def add_table(self, agent_id: str, name: str, key_columns: list[str], rows: list[dict], revision: int = 1, status: str = "active") -> None:
        t = {"id": self._id(), "agent_id": agent_id, "name": name, "key_columns": key_columns, "revision": revision, "status": status}
        self.tables.append(t)
        self.table_rows[t["id"]] = [{"key_text": _key_text(r[k] for k in key_columns), "data": r, "seq": i} for i, r in enumerate(rows)]

    # ---- repository surface
    async def get_version(self, vid):
        if vid not in self.versions:
            raise NotFoundError(vid)
        return copy.deepcopy(self.versions[vid])

    async def get_agent(self, aid):
        return copy.deepcopy(self.agents[aid])

    async def find_agent_by_slug(self, slug):
        return next((copy.deepcopy(a) for a in self.agents.values() if a["slug"] == slug), None)

    async def create_run(self, version_id, *, workflow_id=None, instance_id=None, activity_id=None, attempt=1, correlation_id=None,
                         input_refs=None, idempotency_key=None, model_ref=None):
        if idempotency_key:
            for r in self.runs.values():
                if r["idempotency_key"] == idempotency_key:
                    return copy.deepcopy(r), False
        rid = self._id()
        run = {"id": rid, "tenant_id": self.tenant_id, "agent_version_id": version_id, "status": "running", "outcome": None, "output": None,
               "error": None, "tokens_in": 0, "tokens_out": 0, "latency_ms": None, "correlation_id": correlation_id, "model_ref": model_ref,
               "input_refs": copy.deepcopy(input_refs or {}), "resource_revisions": {}, "idempotency_key": idempotency_key, "attempt": attempt}
        self.runs[rid] = run
        self.steps[rid] = []
        return copy.deepcopy(run), True

    async def finish_run(self, run_id, *, status, outcome=None, output=None, error=None, tokens_in=0, tokens_out=0, latency_ms=None, resource_revisions=None, credits=None):
        r = self.runs[run_id]
        r.update(status=status, outcome=outcome, output=copy.deepcopy(output), error=error[:2000] if error else None, tokens_in=tokens_in,
                 tokens_out=tokens_out, latency_ms=latency_ms, resource_revisions=copy.deepcopy(resource_revisions or {}))
        return copy.deepcopy(r)

    async def get_run(self, run_id):
        return copy.deepcopy(self.runs[run_id])

    async def add_run_step(self, run_id, *, kind, request=None, response=None, tokens_in=0, tokens_out=0, ms=None):
        s = {"run_id": run_id, "seq": len(self.steps[run_id]) + 1, "kind": kind, "request": copy.deepcopy(request), "response": copy.deepcopy(response),
             "tokens_in": tokens_in, "tokens_out": tokens_out, "ms": ms}
        self.steps[run_id].append(s)
        return s

    async def list_run_steps(self, run_id):
        return copy.deepcopy(self.steps[run_id])

    async def get_active_rulebook(self, agent_id, name):
        return copy.deepcopy(next((r for r in self.rulebooks if r["agent_id"] == agent_id and r["name"] == name and r["status"] == "active"), None))

    async def get_rulebook_revision(self, agent_id, name, revision):
        return copy.deepcopy(next((r for r in self.rulebooks if r["agent_id"] == agent_id and r["name"] == name and r["revision"] == revision), None))

    async def list_rulebook_rows(self, rulebook_id):
        return copy.deepcopy(self.rulebook_rows[rulebook_id])

    async def get_rule(self, rulebook_id, rule_key):
        return copy.deepcopy(next((r for r in self.rulebook_rows[rulebook_id] if r["rule_key"] == rule_key), None))

    async def get_lookup_table(self, agent_id, name, revision=None):
        for t in self.tables:
            if t["agent_id"] == agent_id and t["name"] == name and ((t["status"] == "active") if revision is None else t["revision"] == revision):
                return copy.deepcopy(t)
        return None

    async def lookup(self, agent_id, table, key, *, revision=None):
        self.lookup_calls += 1
        t = await self.get_lookup_table(agent_id, table, revision)
        if t is None:
            return None
        keys = key if isinstance(key, (list, tuple)) else [key]
        for r in self.table_rows[t["id"]]:
            if r["key_text"] == _key_text(keys):
                return {"revision": t["revision"], "row": copy.deepcopy(r["data"])}
        return None

    async def list_lookup_rows(self, agent_id, table, *, revision=None, limit=20000):
        t = await self.get_lookup_table(agent_id, table, revision)
        if t is None:
            return None
        return {"revision": t["revision"], "key_columns": t["key_columns"],
                "rows": [copy.deepcopy(r["data"]) for r in self.table_rows[t["id"]]][:limit]}

    async def get_active_resource(self, agent_id, name):
        return next((r for r in self.resources if r["agent_id"] == agent_id and r["name"] == name and r["status"] == "active"), None)

    async def list_resources(self, agent_id, *, include_superseded=False):
        return [r for r in self.resources if r["agent_id"] == agent_id]

    async def search_chunks(self, agent_id, query, *, resource_names=None, top_k=5):
        return self.chunks[:top_k]


# ---------------------------------------------------------------- builders
def definition(params: Optional[dict] = None, **over: Any) -> dict:
    d: dict[str, Any] = {
        "agent": "toy", "instructions": "You qualify requests.", "tools": ["submit_output"],
        "model": {"source": "tenant_default", "params": {"temperature": 0, "max_tool_rounds": 3, "timeout_s": 5, **(params or {})}},
        "output": {"json_schema": {"type": "object", "properties": {"summary": {"type": "string"}, "decision": {"type": "string", "enum": ["ok", "needs_review"]}},
                                   "required": ["summary", "decision"]},
                   "routing": {"field": "decision", "map": {"ok": "DONE", "needs_review": "NEEDS_REVIEW"}}},
        "on_failure": {"max_repairs": 2, "outcome": "needs_review", "reason": "validator_errors"},
    }
    d.update(over)
    return d


GOOD = {"summary": "All fine.", "decision": "ok"}


def submit(output: dict, **kw: Any) -> dict:
    return tool_turn(("submit_output", {"output": output}), **kw)


def make_runner(repo: MemoryRepo, script: list, *, validator_factory=None, model="fake-model", **kw: Any):
    fake = FakeModelClient(script, model=model)
    resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model=model, api_key="SECRET-KEY-123456"))
    return AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: fake, validator_factory=validator_factory, **kw), fake


class RuleValidator:
    """Stand-in for the CEL engine: fails while the output decision is 'ok' and the summary lacks a marker."""

    def __init__(self, fn):
        self.fn = fn
        self.calls = 0

    def validate(self, output: dict, context: ValidationContext):
        self.calls += 1
        return self.fn(output, context)


def err(msg="bad", id="V-1", path="decision") -> ValidationIssue:
    return ValidationIssue(id, msg, "error", path)
