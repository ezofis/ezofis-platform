"""The few test-set and evaluation queries the Evaluation API needs on top of ``AgentBuilderRepository`` (slice A1a).

Kept in its own file so the shared repository is not edited. ``EvalStore`` wraps a repository: every method the repository already has is
forwarded, the others run here against the same tenant-bound pool. Tests pass a fake that has all of them (``eval_api.store_for``).
"""
from __future__ import annotations

import json
from typing import Any, Optional

from app.agent_builder.store.repo import AgentBuilderRepository, NotFoundError, _row, _rows


def _j(value: Any) -> Optional[str]:
    return None if value is None else json.dumps(value, default=str)


class EvalStore:
    def __init__(self, repo: AgentBuilderRepository):
        self._repo = repo
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding
        self.tenant_id = repo.tenant_id

    def __getattr__(self, name: str) -> Any:
        return getattr(self._repo, name)

    async def update_test_set(self, test_set_id: str, *, name: Optional[str] = None, description: Optional[str] = None) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "UPDATE agents.test_set SET name = COALESCE($3, name), description = COALESCE($4, description) "
            "WHERE id = $1::uuid AND tenant_id = $2 RETURNING *", test_set_id, self.tenant_id, name, description)
        if rec is None:
            raise NotFoundError(f"test set {test_set_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def test_set_used(self, test_set_id: str) -> bool:
        """True when an evaluation ran on the set (its results point at the cases, so the set stays as evidence)."""
        return bool(await self._pool.fetchval(
            "SELECT 1 FROM agents.eval_result r JOIN agents.test_case c ON c.id = r.case_id "
            "JOIN agents.test_set s ON s.id = c.test_set_id WHERE s.id = $1::uuid AND s.tenant_id = $2 LIMIT 1", test_set_id, self.tenant_id)
            or await self._pool.fetchval("SELECT 1 FROM agents.eval_run WHERE test_set_id = $1::uuid AND tenant_id = $2 LIMIT 1", test_set_id, self.tenant_id))

    async def delete_test_set(self, test_set_id: str) -> int:
        n = await self._pool.fetchval("SELECT count(*) FROM agents.test_case WHERE test_set_id = $1::uuid", test_set_id)
        rec = await self._pool.fetchrow("DELETE FROM agents.test_set WHERE id = $1::uuid AND tenant_id = $2 RETURNING id", test_set_id, self.tenant_id)
        if rec is None:
            raise NotFoundError(f"test set {test_set_id} not found")
        return int(n or 0)

    async def get_test_case(self, case_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT c.*, s.agent_id FROM agents.test_case c JOIN agents.test_set s ON s.id = c.test_set_id WHERE c.id = $1::uuid AND s.tenant_id = $2",
            case_id, self.tenant_id)
        if rec is None:
            raise NotFoundError(f"test case {case_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def update_test_case(self, case_id: str, **fields: Any) -> dict[str, Any]:
        """``name``, ``inputs``, ``expected_accepted``, ``tags``, ``notes``: only the keys given are changed."""
        await self.get_test_case(case_id)
        sets, args = [], [case_id]
        for key, cast in (("name", ""), ("tags", ""), ("notes", ""), ("inputs", "::jsonb"), ("expected_accepted", "::jsonb")):
            if key in fields:
                args.append(_j(fields[key]) if cast else fields[key])
                sets.append(f"{key} = ${len(args)}{cast}")
        if sets:
            await self._pool.execute(f"UPDATE agents.test_case SET {', '.join(sets)} WHERE id = $1::uuid", *args)
        return await self.get_test_case(case_id)

    async def used_case(self, case_id: str) -> bool:
        return bool(await self._pool.fetchval("SELECT 1 FROM agents.eval_result WHERE case_id = $1::uuid LIMIT 1", case_id))

    async def delete_test_case(self, case_id: str) -> None:
        await self.get_test_case(case_id)
        await self._pool.execute("DELETE FROM agents.test_case WHERE id = $1::uuid", case_id)

    async def list_eval_runs_for_agent(self, agent_id: str, *, limit: int = 20) -> list[dict[str, Any]]:
        return _rows(await self._pool.fetch(
            "SELECT e.* FROM agents.eval_run e JOIN agents.agent_version v ON v.id = e.agent_version_id "
            "WHERE e.tenant_id = $1 AND v.agent_id = $2::uuid ORDER BY e.started_at DESC, e.id DESC LIMIT $3",
            self.tenant_id, agent_id, max(1, min(limit, 100))))
