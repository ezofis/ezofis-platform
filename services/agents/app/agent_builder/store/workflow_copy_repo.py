"""Edit scope of an agent step: "this workflow only" is an OWN COPY of the agent (an ordinary agent with its own versions, tables, rule books and
documents). Nothing else in the Agent Builder knows about copies: runs, publish, evaluation, Save and the audit work on the copy as on any agent.

``agents.agent_workflow_copy`` links a copy to the shared agent (the base) and to the workflow. Rules:

* a copy is made from the base's LIVE version (else its head) and starts as its own live version 1; the base is never touched;
* the base changing later never reaches the copy by itself; ``update_available`` says it happened, and "update from shared" only writes a
  DRAFT on the copy for the tenant to review (workflow-only edits in that draft are replaced by the shared ones until the tenant re-applies them);
* promote writes the copy's content as a NEW live version of the base (and its tables as new active revisions): an explicit action;
* archive retires the copy (the agent row is archived, never deleted: its runs keep their history).
"""
from __future__ import annotations

import re
import uuid
from typing import Any, Optional

from app.agent_builder.store.draft_repo import DraftRepository, etag_of
from app.agent_builder.store.repo import AgentBuilderRepository, NotFoundError, _j, _row, _rows

SLUG_MAX = 80
COPY_SUFFIX = " - Copy {n}"  # "AP Invoice - Copy 1": one number per workflow that has a copy of the shared agent


def _canon(raw: dict[str, Any]) -> dict[str, Any]:
    """The definition as the import loader stores it (``version`` left out); a definition that does not load raises ``DefinitionError``."""
    from app.agent_builder.definition import definition_from_dict

    return {k: v for k, v in definition_from_dict(raw).to_dict().items() if k != "version"}


async def copy_agent_ids_of(repo: Any) -> set[str]:
    """Ids of the agents that are workflow copies. A repository without a database pool (the in-memory one of the runner tests) has none."""
    if getattr(repo, "_pool", None) is None:
        return set()
    return await WorkflowCopyRepository(repo).copy_agent_ids()


class CopyConflictError(Exception):
    """The request cannot be applied to this copy or base (the message is plain language)."""


def copy_slug(base_slug: str, workflow_id: str) -> str:
    tail = re.sub(r"[^a-z0-9]", "", workflow_id.lower())[:8] or uuid.uuid4().hex[:8]
    return f"{base_slug[: SLUG_MAX - 2 - len(tail)]}--{tail}"


def is_ezofis_built(agent: dict[str, Any]) -> bool:
    """Agents installed by EZOFIS staff (starter agents and bundles) are shared: a customer edits them in a copy, never in place."""
    return (agent.get("owner") or "").lower() == "ezofis" or (agent.get("created_by") or "") == "staff-console"


class WorkflowCopyRepository:
    def __init__(self, repo: AgentBuilderRepository):
        self._repo = repo
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding
        self.tenant_id = repo.tenant_id
        self._drafts = DraftRepository(repo)

    # ------------------------------------------------------------------ reads
    async def get_by_copy_slug(self, slug: str) -> Optional[dict[str, Any]]:
        agent = await self._repo.find_agent_by_slug(slug)
        if agent is None:
            return None
        return await self._link_for(agent["id"], by="copy_agent_id")

    async def copy_agent_ids(self) -> set[str]:
        """Ids of every agent that is a workflow copy (any state). Pickers list shared agents only; a copy is reached through its workflow."""
        recs = await self._pool.fetch("SELECT copy_agent_id FROM agents.agent_workflow_copy WHERE tenant_id = $1", self.tenant_id)
        return {str(r["copy_agent_id"]) for r in recs}

    async def base_agent_ids(self) -> dict[str, str]:
        """``{copy agent id: base agent id}`` for every workflow copy (any state)."""
        recs = await self._pool.fetch(
            "SELECT copy_agent_id, base_agent_id FROM agents.agent_workflow_copy WHERE tenant_id = $1 ORDER BY created_at", self.tenant_id)
        return {str(r["copy_agent_id"]): str(r["base_agent_id"]) for r in recs}

    async def base_agent_id(self, copy_agent_id: str) -> Optional[str]:
        """The shared agent behind a workflow copy; None when the agent is not a copy."""
        link = await self._link_for(copy_agent_id, by="copy_agent_id")
        return str(link["base_agent_id"]) if link else None

    async def archive_for_workflow(self, workflow_id: str, *, actor: str, actor_role: str, reason: str) -> int:
        """Archive every live copy made for ``workflow_id`` (the workflow was deleted). Returns how many."""
        recs = await self._pool.fetch(
            "SELECT * FROM agents.agent_workflow_copy WHERE tenant_id = $1 AND workflow_id = $2 AND state = 'active'", self.tenant_id, workflow_id)
        for rec in recs:
            await self.archive(_row(rec), actor=actor, actor_role=actor_role, reason=reason)  # type: ignore[arg-type]
        return len(recs)

    async def active_for(self, base_agent_id: str, workflow_id: str) -> Optional[dict[str, Any]]:
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.agent_workflow_copy WHERE tenant_id = $1 AND base_agent_id = $2::uuid AND workflow_id = $3 AND state = 'active'",
            self.tenant_id, base_agent_id, workflow_id)
        return _row(rec)

    async def list_for_base(self, base_agent_id: str, *, workflow_id: Optional[str] = None) -> list[dict[str, Any]]:
        sql = "SELECT * FROM agents.agent_workflow_copy WHERE tenant_id = $1 AND base_agent_id = $2::uuid AND state = 'active'"
        args: list[Any] = [self.tenant_id, base_agent_id]
        if workflow_id:
            sql += " AND workflow_id = $3"
            args.append(workflow_id)
        return _rows(await self._pool.fetch(sql + " ORDER BY created_at", *args))

    async def _link_for(self, agent_id: str, *, by: str) -> Optional[dict[str, Any]]:
        assert by in ("copy_agent_id", "base_agent_id")
        rec = await self._pool.fetchrow(
            f"SELECT * FROM agents.agent_workflow_copy WHERE tenant_id = $1 AND {by} = $2::uuid ORDER BY created_at DESC LIMIT 1", self.tenant_id, agent_id)
        return _row(rec)

    async def live_number(self, agent_id: str) -> Optional[int]:
        return await self._pool.fetchval(
            "SELECT number FROM agents.agent_version WHERE agent_id = $1::uuid AND state = 'published'", agent_id)

    async def describe(self, link: dict[str, Any]) -> dict[str, Any]:
        copy = await self._repo.get_agent(link["copy_agent_id"])
        base = await self._repo.get_agent(link["base_agent_id"])
        base_live = await self.live_number(base["id"])
        copy_live = await self.live_number(copy["id"])
        return {
            "copy_slug": copy["slug"], "copy_name": copy["name"], "base_slug": base["slug"], "base_name": base["name"],
            "workflow_id": link["workflow_id"], "state": link["state"], "based_on_version": link["base_version_number"],
            "shared_live_version": base_live, "copy_live_version": copy_live,
            "update_available": bool(link["state"] == "active" and base_live is not None and base_live > link["base_version_number"]),
            "created_by": link.get("created_by"), "created_at": link["created_at"].isoformat() if link.get("created_at") else None,
        }

    # ----------------------------------------------------------------- create
    async def create(self, base_agent_id: str, workflow_id: str, *, actor: str, actor_role: str, from_copy: Optional[str] = None) -> tuple[dict[str, Any], bool]:
        """The workflow's copy of ``base_agent_id`` (made now, or the existing one: ``created`` False).
        ``from_copy`` clones an existing copy's content (workflow copy / export) instead of the shared agent's live version."""
        from app.agent_builder.definition import definition_from_dict

        base = await self._repo.get_agent(base_agent_id)
        existing = await self.active_for(base_agent_id, workflow_id)
        if existing is not None:
            return existing, False
        if await self._link_for(base_agent_id, by="copy_agent_id") is not None:
            raise CopyConflictError("A copy of an agent cannot be copied again for another workflow from the shared agent; use the shared agent.")

        source_id = from_copy or base_agent_id
        src_version = await self._source_version(source_id)
        slug = copy_slug(base["slug"], workflow_id)
        if await self._repo.find_agent_by_slug(slug) is not None:
            slug = f"{slug}-{uuid.uuid4().hex[:4]}"
        raw = {k: v for k, v in src_version["definition"].items() if k != "version"}
        raw["agent"] = slug
        made = await self._pool.fetchval(
            "SELECT count(*) FROM agents.agent_workflow_copy WHERE tenant_id = $1 AND base_agent_id = $2::uuid", self.tenant_id, base_agent_id)
        raw["name"] = f"{base['name']}{COPY_SUFFIX.format(n=int(made or 0) + 1)}"[:120]
        definition_from_dict(raw)  # a definition that no longer loads is refused before anything is stored

        version = await self._repo.import_definition(raw, created_by=actor, publish=False, note="Own copy for this workflow")
        version = await self._repo.publish_version(version["id"], meta={"published_by": actor, "publish_evidence": {"gate": "workflow_copy"}})
        copy_agent = await self._repo.get_agent(version["agent_id"])
        base_live = await self.live_number(base_agent_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await self._copy_data(conn, source_id, copy_agent["id"], promote=False, actor=actor)
                link = _row(await conn.fetchrow(
                    "INSERT INTO agents.agent_workflow_copy (tenant_id, copy_agent_id, base_agent_id, workflow_id, base_version_number, created_by) "
                    "VALUES ($1,$2::uuid,$3::uuid,$4,$5,$6) RETURNING *",
                    self.tenant_id, copy_agent["id"], base_agent_id, workflow_id, base_live or src_version["number"], actor))
                assert link is not None
                await self._drafts._audit(  # noqa: SLF001
                    conn, copy_agent["id"], action="copy_clone" if from_copy else "copy_create", section=None, actor=actor, actor_role=actor_role,
                    outcome="created", version=version, detail={"base_agent": base["slug"], "workflow_id": workflow_id, "from_copy": bool(from_copy)})
        return link, True

    async def _source_version(self, agent_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid AND state = 'published'", agent_id)
        if rec is None:
            rec = await self._pool.fetchrow(
                "SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid ORDER BY number DESC LIMIT 1", agent_id)
        row = _row(rec)
        if row is None:
            raise NotFoundError(f"agent {agent_id} has no version")
        return row

    # ------------------------------------------------------- update / promote
    async def update_from_shared(self, link: dict[str, Any], *, actor: str, actor_role: str) -> dict[str, Any]:
        """Write the shared agent's live definition onto the copy as a DRAFT (never live): the tenant reviews it and saves. Returns the draft."""
        self._require_active(link)
        base = await self._repo.get_agent(link["base_agent_id"])
        copy = await self._repo.get_agent(link["copy_agent_id"])
        base_live = await self._source_version(base["id"])
        head = await self._drafts.head(copy["id"])
        raw = {k: v for k, v in base_live["definition"].items() if k != "version"}
        raw["agent"], raw["name"] = copy["slug"], copy["name"]
        result = await self._drafts.save(
            copy["id"], _canon(raw), expected_etag=etag_of(head), actor=actor, actor_role=actor_role, section="update_from_shared",
            note=f"Updated from the shared agent (version {base_live['number']})", publish=False)
        await self._pool.execute(
            "UPDATE agents.agent_workflow_copy SET base_version_number = $2, updated_at = now() WHERE id = $1::uuid", link["id"], base_live["number"])
        async with self._pool.acquire() as conn:
            await self._drafts._audit(  # noqa: SLF001
                conn, copy["id"], action="copy_update", section=None, actor=actor, actor_role=actor_role, outcome=result["outcome"],
                version=result["version"], detail={"base_agent": base["slug"], "shared_version": base_live["number"]})
        return result

    async def promote(self, link: dict[str, Any], *, actor: str, actor_role: str, note: Optional[str]) -> dict[str, Any]:
        """The copy's live content becomes a NEW live version of the shared agent; its tables become new active revisions there."""
        self._require_active(link)
        base = await self._repo.get_agent(link["base_agent_id"])
        copy = await self._repo.get_agent(link["copy_agent_id"])
        source = await self._source_version(copy["id"])
        if source["state"] != "published":
            raise CopyConflictError("The copy has no live version to promote. Save its changes first.")
        raw = {k: v for k, v in source["definition"].items() if k != "version"}
        raw["agent"], raw["name"] = base["slug"], base["name"]
        raw["description"] = base.get("description") or raw.get("description", "")
        head = await self._drafts.head(base["id"])
        result = await self._drafts.save(
            base["id"], _canon(raw), expected_etag=etag_of(head), actor=actor, actor_role=actor_role, section="promote_copy",
            note=note or f"Promoted from the copy for workflow {link['workflow_id']}", publish=True)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await self._copy_data(conn, copy["id"], base["id"], promote=True, actor=actor)
                await conn.execute(
                    "UPDATE agents.agent_workflow_copy SET base_version_number = $2, updated_at = now() WHERE id = $1::uuid",
                    link["id"], result["version"]["number"])
                await self._drafts._audit(  # noqa: SLF001
                    conn, base["id"], action="copy_promote", section=None, actor=actor, actor_role=actor_role, outcome=result["outcome"],
                    version=result["version"], note=note, detail={"copy_agent": copy["slug"], "workflow_id": link["workflow_id"]})
        return result

    async def archive(self, link: dict[str, Any], *, actor: str, actor_role: str, reason: str) -> dict[str, Any]:
        """Retire the copy (a workflow was deleted, or the step went back to the shared agent). The agent row is archived, never deleted."""
        if link["state"] == "archived":
            return link
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                rec = await conn.fetchrow(
                    "UPDATE agents.agent_workflow_copy SET state = 'archived', archived_at = now(), updated_at = now() WHERE id = $1::uuid RETURNING *", link["id"])
                await conn.execute(
                    "UPDATE agents.agent SET status = 'archived', updated_at = now(), updated_by = $2 WHERE id = $1::uuid", link["copy_agent_id"], actor)
                await self._drafts._audit(  # noqa: SLF001
                    conn, link["copy_agent_id"], action="copy_archive", section=None, actor=actor, actor_role=actor_role, outcome="archived",
                    detail={"reason": reason, "workflow_id": link["workflow_id"]})
        return _row(rec)  # type: ignore[return-value]

    @staticmethod
    def _require_active(link: dict[str, Any]) -> None:
        if link["state"] != "active":
            raise CopyConflictError("This copy was archived.")

    # ------------------------------------------------------------------- data
    async def _copy_data(self, conn: Any, src_agent: str, dst_agent: str, *, promote: bool, actor: str) -> None:
        """Copy the ACTIVE resources (with chunks), rule books and lookup tables of ``src_agent`` to ``dst_agent``.
        Fresh copy: same revision numbers (the definition may pin them). Promote: a new revision after the newest one, the previous active one superseded."""
        chunk_cols = [r["column_name"] for r in await conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'agents' AND table_name = 'resource_chunk' "
            "AND column_name NOT IN ('id', 'resource_id', 'text_search') AND is_generated = 'NEVER'")]
        cols = ", ".join(chunk_cols)
        resource_map: dict[str, str] = {}
        for res in await conn.fetch("SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND status = 'active' AND tenant_id = $2", src_agent, self.tenant_id):
            rev = res["revision"]
            if promote:
                rev = (await conn.fetchval("SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.resource WHERE agent_id = $1::uuid AND name = $2", dst_agent, res["name"]))
                await conn.execute("UPDATE agents.resource SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'", dst_agent, res["name"])
            new_id = await conn.fetchval(
                "INSERT INTO agents.resource (tenant_id, agent_id, name, kind, source_file_ref, revision, effective_from, status, content_hash, parsed_state, "
                "parse_error, embedding_model, embedding_dim, meta, created_by) SELECT tenant_id, $2::uuid, name, kind, source_file_ref, $3, effective_from, "
                "'active', content_hash, parsed_state, parse_error, embedding_model, embedding_dim, meta, $4 FROM agents.resource WHERE id = $1::uuid RETURNING id",
                res["id"], dst_agent, rev, actor)
            resource_map[str(res["id"])] = str(new_id)
            if chunk_cols:
                await conn.execute(
                    f"INSERT INTO agents.resource_chunk (resource_id, {cols}) SELECT $2::uuid, {cols} FROM agents.resource_chunk WHERE resource_id = $1::uuid",
                    res["id"], new_id)
        for book in await conn.fetch("SELECT * FROM agents.rulebook WHERE agent_id = $1::uuid AND status = 'active' AND tenant_id = $2", src_agent, self.tenant_id):
            rev = book["revision"]
            if promote:
                rev = await conn.fetchval("SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.rulebook WHERE agent_id = $1::uuid AND name = $2", dst_agent, book["name"])
                await conn.execute("UPDATE agents.rulebook SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'", dst_agent, book["name"])
            new_id = await conn.fetchval(
                "INSERT INTO agents.rulebook (tenant_id, agent_id, resource_id, name, columns, authority_order, revision, effective_from, status) "
                "SELECT tenant_id, $2::uuid, $3::uuid, name, columns, authority_order, $4, effective_from, 'active' FROM agents.rulebook WHERE id = $1::uuid RETURNING id",
                book["id"], dst_agent, resource_map.get(str(book["resource_id"])) if book["resource_id"] else None, rev)
            await conn.execute(
                "INSERT INTO agents.rulebook_row (rulebook_id, seq, rule_key, category, when_text, then_text, severity, status, extra) "
                "SELECT $2::uuid, seq, rule_key, category, when_text, then_text, severity, status, extra FROM agents.rulebook_row WHERE rulebook_id = $1::uuid",
                book["id"], new_id)
        for table in await conn.fetch("SELECT * FROM agents.lookup_table WHERE agent_id = $1::uuid AND status = 'active' AND tenant_id = $2", src_agent, self.tenant_id):
            rev = table["revision"]
            if promote:
                rev = await conn.fetchval("SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.lookup_table WHERE agent_id = $1::uuid AND name = $2", dst_agent, table["name"])
                await conn.execute("UPDATE agents.lookup_table SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'", dst_agent, table["name"])
            new_id = await conn.fetchval(
                "INSERT INTO agents.lookup_table (tenant_id, agent_id, resource_id, name, key_columns, source_kind, source_ref, revision, status) "
                "SELECT tenant_id, $2::uuid, $3::uuid, name, key_columns, source_kind, source_ref, $4, 'active' FROM agents.lookup_table WHERE id = $1::uuid RETURNING id",
                table["id"], dst_agent, resource_map.get(str(table["resource_id"])) if table["resource_id"] else None, rev)
            await conn.execute(
                "INSERT INTO agents.lookup_row (lookup_table_id, key_text, data, seq) SELECT $2::uuid, key_text, data, seq FROM agents.lookup_row WHERE lookup_table_id = $1::uuid",
                table["id"], new_id)
