"""Helpers for the evaluation runner tests: an in-memory repository with the eval/test-set surface, a scripted model client
that answers per CASE (so concurrent runs stay deterministic), and toy agent definitions. No database, no real model."""
from __future__ import annotations

import copy
import json
from typing import Any, Callable, Optional, Union

from app.agent_builder.runner import AgentRunner, ModelConfig, ResolvedModel, StaticModelResolver, tool_turn
from app.agent_builder.runner.fake import FakeModelClient
from app.agent_builder.store.repo import NotFoundError
from tests.agent_builder.runner_support import MemoryRepo


class EvalMemoryRepo(MemoryRepo):
    """MemoryRepo + the test set / eval run surface of the real repository (same names and behaviour)."""

    def __init__(self, tenant_id: str = "tenant-a"):
        super().__init__(tenant_id)
        self.test_sets: dict[str, dict] = {}
        self.test_cases: dict[str, dict] = {}
        self.eval_runs: dict[str, dict] = {}
        self.eval_results: list[dict] = []
        self.fail_store_for: set[str] = set()  # case names whose add_eval_result raises

    async def find_test_set(self, agent_id, name):
        return copy.deepcopy(next((t for t in self.test_sets.values() if t["agent_id"] == agent_id and t["name"] == name), None))

    async def create_test_set(self, agent_id, *, name, description="", created_by=None):
        if await self.find_test_set(agent_id, name):
            raise ValueError("duplicate test set")
        t = {"id": self._id(), "tenant_id": self.tenant_id, "agent_id": agent_id, "name": name, "description": description}
        self.test_sets[t["id"]] = t
        return copy.deepcopy(t)

    async def get_test_set(self, test_set_id):
        if test_set_id not in self.test_sets:
            raise NotFoundError(test_set_id)
        return copy.deepcopy(self.test_sets[test_set_id])

    async def add_test_case(self, test_set_id, *, name, inputs=None, expected_accepted=None, expected_raw=None, tags=None, split="dev", source=None, notes=None):
        await self.get_test_set(test_set_id)
        c = {"id": self._id(), "test_set_id": test_set_id, "name": name, "tags": tags or [], "inputs": copy.deepcopy(inputs or {}),
             "expected_accepted": copy.deepcopy(expected_accepted), "expected_raw": copy.deepcopy(expected_raw), "split": split, "source": source, "notes": notes}
        self.test_cases[c["id"]] = c
        return copy.deepcopy(c)

    async def list_test_cases(self, test_set_id, *, split=None):
        return [copy.deepcopy(c) for c in sorted(self.test_cases.values(), key=lambda c: c["name"]) if c["test_set_id"] == test_set_id and (not split or c["split"] == split)]

    async def create_eval_run(self, agent_version_id, test_set_id, *, repeat_n=1, summary=None):
        e = {"id": self._id(), "tenant_id": self.tenant_id, "agent_version_id": agent_version_id, "test_set_id": test_set_id, "repeat_n": repeat_n,
             "status": "running", "summary": copy.deepcopy(summary or {}), "seq": len(self.eval_runs)}
        self.eval_runs[e["id"]] = e
        return copy.deepcopy(e)

    async def get_eval_run(self, eval_run_id):
        if eval_run_id not in self.eval_runs:
            raise NotFoundError(eval_run_id)
        return copy.deepcopy(self.eval_runs[eval_run_id])

    async def list_eval_runs(self, test_set_id):
        return [copy.deepcopy(e) for e in sorted(self.eval_runs.values(), key=lambda e: e["seq"]) if e["test_set_id"] == test_set_id]

    async def add_eval_result(self, eval_run_id, *, case_id, run_id=None, repeat_index=0, scores=None, passed=None, diff=None):
        name = self.test_cases[case_id]["name"]
        if name in self.fail_store_for:
            raise RuntimeError("store down")
        r = {"id": self._id(), "eval_run_id": eval_run_id, "run_id": run_id, "case_id": case_id, "repeat_index": repeat_index,
             "scores": copy.deepcopy(scores or {}), "passed": passed, "diff": copy.deepcopy(diff)}
        self.eval_results.append(r)
        return copy.deepcopy(r)

    async def finish_eval_run(self, eval_run_id, *, status="completed", summary=None):
        e = self.eval_runs[eval_run_id]
        e.update(status=status, summary=copy.deepcopy(summary or {}))
        return copy.deepcopy(e)

    async def list_eval_results(self, eval_run_id):
        return [copy.deepcopy(r) for r in self.eval_results if r["eval_run_id"] == eval_run_id]


Entry = Union[dict[str, Any], Callable[[Any], dict[str, Any]]]


class CaseClient:
    """Model client that picks its scripted answers by the CASE named in the user message (a key like ``alpha`` that appears as
    ``"alpha enquiry"`` / ``"alpha request"``), so concurrent runs and repeats stay deterministic. Records every request."""

    def __init__(self, plans: dict[str, list[Entry]], model: str = "fake-model"):
        self.plans = {k: list(v) for k, v in plans.items()}
        self.model = model
        self.requests: list[Any] = []
        self.calls_by_case: dict[str, int] = {k: 0 for k in plans}

    def _case(self, request) -> str:
        text = json.dumps(request.messages[1]["content"]) if len(request.messages) > 1 else ""
        for key in self.plans:
            if f"{key} enquiry" in text or f"{key} request" in text:
                return key
        raise AssertionError("no case marker in the request")

    async def complete(self, request):
        key = self._case(request)
        self.calls_by_case[key] += 1
        self.requests.append((key, request))
        plan = self.plans[key]
        if not plan:
            raise AssertionError(f"plan for {key} exhausted")
        entry = plan.pop(0) if len(plan) > 1 or not getattr(plan[0], "sticky", False) else plan[0]
        helper = FakeModelClient([entry], model=self.model)
        return await helper.complete(request)


def decide(decision: str, *, project_type: str = "modernization", items: Optional[list[dict]] = None, tokens=(100, 20)) -> dict[str, Any]:
    return tool_turn(("submit_output", {"output": {"decision": decision, "project_type": project_type, "matched_items": items or [], "summary": "s"}}), tokens=tokens)


def quote_turn(lines: list[tuple[str, float, float]], *, freight: float = 0.0, total: Optional[float] = None, tokens=(100, 20)) -> dict[str, Any]:
    sub = round(sum(q * p for _c, q, p in lines), 2)
    hst = round((sub + freight) * 0.13, 2)
    out = {"line_items": [{"product_code": c, "qty": q, "unit_price": p} for c, q, p in lines], "freight": freight, "subtotal": sub, "hst": hst,
           "total": round(sub + freight + hst, 2) if total is None else total}
    return tool_turn(("submit_output", {"output": out}), tokens=tokens)


TOY_QUALIFIER: dict[str, Any] = {
    "agent": "toy-qualifier", "instructions": "Decide whether the enquiry qualifies.", "tools": ["submit_output"],
    "model": {"source": "tenant_default", "params": {"temperature": 0.7, "max_tool_rounds": 3, "timeout_s": 5}},
    "output": {"json_schema": {"type": "object", "properties": {
        "decision": {"type": "string", "enum": ["qualify", "disqualify", "needs_review"]}, "project_type": {"type": "string"}, "summary": {"type": "string"},
        "matched_items": {"type": "array", "items": {"type": "object", "properties": {"item": {"type": "string"}, "catalog_ref": {"type": "string"}}}}},
        "required": ["decision", "project_type"]}},
    "validators": [{"id": "V-NEWCON", "applies_to": "decision", "expect": 'project_type != "new_construction" || decision == "disqualify"',
                    "message": "new construction must be disqualified"}],
    "on_failure": {"max_repairs": 1, "outcome": "needs_review", "reason": "validator_errors"},
}

TOY_QUOTE: dict[str, Any] = {
    "agent": "toy-quote-eval", "instructions": "Quote the request.", "tools": ["submit_output"],
    "model": {"source": "tenant_default", "params": {"temperature": 0, "max_tool_rounds": 3, "timeout_s": 5}},
    "output": {"json_schema": {"type": "object", "properties": {
        "line_items": {"type": "array", "items": {"type": "object", "properties": {"product_code": {"type": "string"}, "qty": {"type": "number"}, "unit_price": {"type": "number"}}}},
        "freight": {"type": "number"}, "subtotal": {"type": "number"}, "hst": {"type": "number"}, "total": {"type": "number"}}, "required": ["line_items"]}},
    "on_failure": {"max_repairs": 1, "outcome": "needs_review", "reason": "validator_errors"},
}


def world(definition: dict[str, Any], plans: dict[str, list[Entry]], *, tenant: str = "tenant-a", validators: bool = True):
    """(repo, version_id, client, agent runner) for a toy agent with the REAL CEL engine."""
    from app.agent_builder.validators.adapter import cel_validator_factory

    repo = EvalMemoryRepo(tenant)
    vid = repo.add_agent_version(definition)
    client = CaseClient(plans)
    resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model="fake-model", api_key="SECRET-KEY-123456"))
    runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: client, validator_factory=cel_validator_factory() if validators else None)
    return repo, vid, client, runner
