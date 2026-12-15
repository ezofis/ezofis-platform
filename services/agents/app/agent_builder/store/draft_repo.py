"""Draft / save persistence of the Agent Builder (P4-0). Works on the tenant-bound ``AgentBuilderRepository`` and its pool.

The unit an editor works on is the agent's HEAD: its newest version (a draft when one is open, else the live one). A Save

* is checked against the head's ETag inside the same transaction that writes (two editors can never overwrite each other silently),
* never edits a published or retired row: it inserts a NEW version, or updates the single open draft (the schema allows one),
* either publishes that version at once ("Save = live", the default) or leaves it as the draft (the tenant's evaluation gate is on),
* writes one audit row in the same transaction.

All writes of one agent serialise on the same advisory lock the repository's own version writes use.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Optional

from app.agent_builder.store.data_tables_repo import require_admin_for_new_links
from app.agent_builder.store.repo import AgentBuilderRepository, NotFoundError, _j, _row, _rows

SETTING_EVALUATION_GATE = "evaluation_gate"
SETTING_AGENT_GATE_PREFIX = "agent_gate:"  # + agent id: the agent started gated (created or imported through the Agents module); settings_api


class StaleEtagError(Exception):
    def __init__(self, current: str):
        super().__init__("the agent was changed by someone else")
        self.current = current


class PendingDraftError(Exception):
    """A rollback was asked while a draft is open and ``discard_pending_draft`` was not set."""


def etag_of(version: dict[str, Any]) -> str:
    """Opaque version of the head: its number and a prefix of its content hash (a draft edited in place changes the hash)."""
    return f"v{version['number']}-{str(version.get('content_hash') or '')[:16]}"


def _doc(value: Any) -> dict[str, Any]:
    return json.loads(value) if isinstance(value, str) else dict(value)


def _same_as(version: dict[str, Any], new_hash: str) -> bool:
    """Whether a definition with ``new_hash`` is that version. A row saved by an older release is also compared with the fields added since."""
    from app.agent_builder.definition import DefinitionError, definition_from_dict
    from app.agent_builder.definition.schema import content_hash as hash_definition

    if version["content_hash"] == new_hash:
        return True
    try:
        return hash_definition(definition_from_dict(_doc(version["definition"])).to_dict()) == new_hash
    except DefinitionError:
        return False


class DraftRepository:
    def __init__(self, repo: AgentBuilderRepository):
        self._repo = repo
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding
        self.tenant_id = repo.tenant_id

    # ------------------------------------------------------------------ reads
    async def head(self, agent_id: str) -> dict[str, Any]:
        """The newest version of the agent (any state)."""
        await self._repo.get_agent(agent_id)
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid ORDER BY number DESC LIMIT 1", agent_id)
        if rec is None:
            raise NotFoundError(f"agent {agent_id} has no version")
        return _row(rec)  # type: ignore[return-value]

    async def history(self, agent_id: str, *, limit: int = 100) -> list[dict[str, Any]]:
        await self._repo.get_agent(agent_id)
        return _rows(await self._pool.fetch(
            "SELECT id, agent_id, number, state, content_hash, note, meta, created_by, created_at, published_at, retired_at "
            "FROM agents.agent_version WHERE agent_id = $1::uuid ORDER BY number DESC LIMIT $2", agent_id, max(1, min(limit, 500))))

    async def audit(self, agent_id: str, *, limit: int = 50) -> list[dict[str, Any]]:
        await self._repo.get_agent(agent_id)
        rows = _rows(await self._pool.fetch(
            "SELECT * FROM agents.agent_edit_audit WHERE agent_id = $1::uuid AND tenant_id = $2 ORDER BY at DESC, id DESC LIMIT $3",
            agent_id, self.tenant_id, max(1, min(limit, 500))))
        for r in rows:  # ``detail`` is not in the shared JSON column list
            if isinstance(r.get("detail"), str):
                r["detail"] = json.loads(r["detail"])
        return rows

    async def get_setting(self, key: str) -> Optional[Any]:
        rec = await self._pool.fetchrow("SELECT value FROM agents.tenant_setting WHERE tenant_id = $1 AND key = $2", self.tenant_id, key)
        if rec is None:
            return None
        v = rec["value"]
        return json.loads(v) if isinstance(v, str) else v

    # ----------------------------------------------------------------- writes
    async def set_setting(self, agent_id: Optional[str], key: str, value: Any, *, actor: str, actor_role: str) -> None:
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                if value is None:
                    await conn.execute("DELETE FROM agents.tenant_setting WHERE tenant_id = $1 AND key = $2", self.tenant_id, key)
                else:
                    await conn.execute(
                        "INSERT INTO agents.tenant_setting (tenant_id, key, value, updated_by) VALUES ($1,$2,$3::jsonb,$4) "
                        "ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()",
                        self.tenant_id, key, _j(value), actor)
                if agent_id:
                    await self._audit(conn, agent_id, action="settings", section=key, actor=actor, actor_role=actor_role, outcome="settings",
                                      detail={"key": key, "value": value})

    async def save(
        self, agent_id: str, new_definition: dict[str, Any], *, expected_etag: str, actor: str, actor_role: str, section: str,
        note: Optional[str], publish: bool, publish_issues: Optional[list[str]] = None, may_link: bool = False,
    ) -> dict[str, Any]:
        """Store ``new_definition`` (already validated, ``version`` unset) as the agent's next version.

        ``publish`` False keeps it as the draft. ``publish_issues`` non-empty means the static publish check refused it: it is saved as
        the draft instead and the result says why. Returns ``{"version", "outcome", "before", "published"}``; ``outcome`` is
        ``published``, ``draft`` or ``unchanged`` (the definition equals the head: nothing is written). A save that brings an open draft
        back to what is live removes the draft: ``unchanged`` with ``draft_removed`` and the live version."""
        from app.agent_builder.definition.schema import content_hash as hash_definition

        await self._repo.get_agent(agent_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.version:{agent_id}")
                head = await conn.fetchrow("SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid ORDER BY number DESC LIMIT 1", agent_id)
                if head is None:
                    raise NotFoundError(f"agent {agent_id} has no version")
                head_row = _row(head)
                assert head_row is not None
                if etag_of(head_row) != expected_etag:
                    raise StaleEtagError(etag_of(head_row))
                require_admin_for_new_links(_doc(head_row["definition"]), new_definition, "tenant_admin" if may_link else actor_role)
                new_hash = hash_definition(new_definition)
                if new_hash == head_row["content_hash"]:
                    await self._audit(conn, agent_id, action="save", section=section, actor=actor, actor_role=actor_role, outcome="unchanged",
                                      note=note, version=head_row, before_hash=head_row["content_hash"], after_hash=new_hash)
                    return {"version": head_row, "outcome": "unchanged", "before": head_row, "published": publish and head_row["state"] == "published"}

                if head_row["state"] == "draft":
                    live = _row(await conn.fetchrow("SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid AND state = 'published'", agent_id))
                    if live is not None and _same_as(live, new_hash):  # the change was undone: nothing is waiting to be published
                        await self._delete_draft(conn, head_row["id"])
                        await self._audit(conn, agent_id, action="save", section=section, actor=actor, actor_role=actor_role, outcome="unchanged",
                                          note=note, version=live, before_hash=head_row["content_hash"], after_hash=live["content_hash"],
                                          detail={"discarded_draft": True})
                        return {"version": live, "outcome": "unchanged", "before": head_row, "published": False, "draft_removed": True}

                now = datetime.now(timezone.utc).isoformat()
                meta = {"saved_by": actor, "saved_by_role": actor_role, "saved_at": now, "saved_section": section}
                go_live = publish and not publish_issues
                if head_row["state"] == "draft":
                    number = head_row["number"]
                    doc = {**new_definition, "version": number}
                    rec = await conn.fetchrow(
                        "UPDATE agents.agent_version SET definition = $2::jsonb, content_hash = $3, note = $4, meta = meta || $5::jsonb "
                        "WHERE id = $1::uuid RETURNING *", head_row["id"], _j(doc), new_hash, note, _j(meta))
                else:
                    number = head_row["number"] + 1
                    doc = {**new_definition, "version": number}
                    rec = await conn.fetchrow(
                        "INSERT INTO agents.agent_version (agent_id, number, state, definition, content_hash, note, meta, created_by) "
                        "VALUES ($1::uuid,$2,'draft',$3::jsonb,$4,$5,$6::jsonb,$7) RETURNING *",
                        agent_id, number, _j(doc), new_hash, note, _j(meta), actor)
                if go_live:
                    await conn.execute("UPDATE agents.agent_version SET state = 'retired', retired_at = now() WHERE agent_id = $1::uuid AND state = 'published'", agent_id)
                    rec = await conn.fetchrow(
                        "UPDATE agents.agent_version SET state = 'published', published_at = now(), meta = meta || $2::jsonb WHERE id = $1::uuid RETURNING *",
                        rec["id"], _j({"published_by": actor, "published_by_role": actor_role, "publish_evidence": {"gate": "save_live"}}))
                    await conn.execute("UPDATE agents.agent SET current_version_id = $1::uuid, status = 'active', updated_at = now(), updated_by = $3, kind = COALESCE((SELECT definition->>'kind' FROM agents.agent_version WHERE id = $1::uuid), kind) WHERE id = $2::uuid",
                                       rec["id"], agent_id, actor)
                row = _row(rec)
                assert row is not None
                outcome = "published" if go_live else "draft"
                await self._audit(conn, agent_id, action="save", section=section, actor=actor, actor_role=actor_role, outcome=outcome, note=note,
                                  version=row, before_hash=head_row["content_hash"], after_hash=new_hash,
                                  detail={"publish_blocked": publish_issues[:10]} if publish and publish_issues else {})
                return {"version": row, "outcome": outcome, "before": head_row, "published": go_live}

    async def rollback(
        self, agent_id: str, version_number: int, *, expected_etag: str, actor: str, actor_role: str, note: Optional[str],
        discard_pending_draft: bool = False,
    ) -> dict[str, Any]:
        """Re-publish an earlier version as a NEW version (history stays linear). Earlier versions passed the gate when they were
        published, so this is not gated again. An open draft blocks it unless ``discard_pending_draft``: the draft is then deleted together with the Try it and evaluation runs that point at it
        (they are foreign keys on the version row, and a retired state is not allowed for a version that was never published)."""
        await self._repo.get_agent(agent_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.version:{agent_id}")
                head = _row(await conn.fetchrow("SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid ORDER BY number DESC LIMIT 1", agent_id))
                if head is None:
                    raise NotFoundError(f"agent {agent_id} has no version")
                if etag_of(head) != expected_etag:
                    raise StaleEtagError(etag_of(head))
                src = await conn.fetchrow("SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid AND number = $2", agent_id, version_number)
                if src is None:
                    raise NotFoundError(f"version {version_number} not found")
                if src["state"] == "draft":
                    raise ValueError("cannot roll back to a draft; save it live or publish it instead")
                if src["state"] == "published" and head["state"] != "draft":
                    raise ValueError(f"version {version_number} is already the live version")
                if head["state"] == "draft":
                    if not discard_pending_draft:
                        raise PendingDraftError()
                    await self._delete_draft(conn, head["id"])
                if src["state"] == "published":  # only the draft goes: the live version stays as it is, no new version
                    row = _row(src)
                    assert row is not None
                    await self._audit(conn, agent_id, action="rollback", section=None, actor=actor, actor_role=actor_role, outcome="rolled_back", note=note,
                                      version=row, before_hash=head["content_hash"], after_hash=row["content_hash"],
                                      detail={"rolled_back_from": version_number, "discarded_draft": True})
                    return {"version": row, "before": head}
                number = await conn.fetchval("SELECT COALESCE(MAX(number), 0) + 1 FROM agents.agent_version WHERE agent_id = $1::uuid", agent_id)
                definition = _doc(src["definition"])
                definition["version"] = number
                await conn.execute("UPDATE agents.agent_version SET state = 'retired', retired_at = now() WHERE agent_id = $1::uuid AND state = 'published'", agent_id)
                meta = {"rolled_back_from": version_number, "rolled_back_by": actor, "rolled_back_by_role": actor_role,
                        "saved_by": actor, "saved_by_role": actor_role, "saved_at": datetime.now(timezone.utc).isoformat(), "saved_section": "rollback"}
                rec = await conn.fetchrow(
                    "INSERT INTO agents.agent_version (agent_id, number, state, definition, content_hash, note, meta, created_by, published_at) "
                    "VALUES ($1::uuid,$2,'published',$3::jsonb,$4,$5,$6::jsonb,$7,now()) RETURNING *",
                    agent_id, number, _j(definition), src["content_hash"], note or f"Rolled back to version {version_number}", _j(meta), actor)
                await conn.execute("UPDATE agents.agent SET current_version_id = $1::uuid, status = 'active', updated_at = now(), updated_by = $3, kind = COALESCE((SELECT definition->>'kind' FROM agents.agent_version WHERE id = $1::uuid), kind) WHERE id = $2::uuid",
                                   rec["id"], agent_id, actor)
                row = _row(rec)
                assert row is not None
                await self._audit(conn, agent_id, action="rollback", section=None, actor=actor, actor_role=actor_role, outcome="rolled_back", note=note,
                                  version=row, before_hash=head["content_hash"], after_hash=row["content_hash"],
                                  detail={"rolled_back_from": version_number, "discarded_draft": head["state"] == "draft"})
                return {"version": row, "before": head}

    # ---------------------------------------------------------------- helpers
    async def _delete_draft(self, conn: Any, version_id: Any) -> None:
        """The draft goes with the Try it and evaluation runs that point at its row (foreign keys)."""
        await conn.execute("DELETE FROM agents.eval_run WHERE agent_version_id = $1::uuid", version_id)  # eval_result cascades
        await conn.execute("DELETE FROM agents.run WHERE agent_version_id = $1::uuid", version_id)  # run_step cascades
        await conn.execute("DELETE FROM agents.agent_version WHERE id = $1::uuid", version_id)

    async def _audit(
        self, conn: Any, agent_id: str, *, action: str, section: Optional[str], actor: str, actor_role: str, outcome: str,
        note: Optional[str] = None, version: Optional[dict[str, Any]] = None, before_hash: Optional[str] = None,
        after_hash: Optional[str] = None, detail: Optional[dict[str, Any]] = None,
    ) -> None:
        await conn.execute(
            "INSERT INTO agents.agent_edit_audit (tenant_id, agent_id, action, section, version_id, version_number, actor, actor_role, note, "
            "before_hash, after_hash, outcome, detail) VALUES ($1,$2::uuid,$3,$4,$5::uuid,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)",
            self.tenant_id, agent_id, action, section, str(version["id"]) if version else None, version["number"] if version else None,
            actor, actor_role, note, before_hash, after_hash, outcome, _j(detail or {}))
