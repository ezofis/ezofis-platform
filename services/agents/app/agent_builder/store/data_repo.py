"""Persistence of the knowledge / tables / rules editor (P4-3). Works on the tenant-bound ``AgentBuilderRepository`` and its pool.

Every Save of a table or a rule set writes ONE new, immutable resource revision (``agents.resource`` plus its derived ``lookup_table`` /
``rulebook`` and rows) in one transaction, under the same advisory lock the upload pipeline uses, after checking the caller's ETag (the
newest revision number). With the evaluation gate off the new revision is ``active`` at once (agents read ``latest-active``); with it on
the revision is stored as ``pending`` (a draft of the data) until it is published. Older revisions are never edited or deleted, so history,
diff and rollback (a rollback is a NEW revision copied from an old one) are always available. One audit row per Save, same transaction.
"""
from __future__ import annotations

import hashlib
from typing import Any, Optional

from app.agent_builder.resources.chunker import DEFAULT_CHUNK_WORDS, chunk_lines
from app.agent_builder.store.repo import AgentBuilderRepository, NotFoundError, _j, _key_text, _row, _rows
from app.agent_builder.store.resources_repo import ResourcesRepository


class StaleDataError(Exception):
    def __init__(self, current: int):
        super().__init__("the data was changed by someone else")
        self.current = current


class KindMismatchError(Exception):
    def __init__(self, existing: str):
        super().__init__(f"a resource with this name already exists as {existing}")
        self.existing = existing


COUNTS_SQL = (
    "SELECT r.*, "
    "(SELECT count(*) FROM agents.lookup_row lr JOIN agents.lookup_table lt ON lt.id = lr.lookup_table_id "
    " WHERE lt.resource_id = r.id AND NOT (lr.data ? '_alias_of')) AS table_rows, "
    "(SELECT count(*) FROM agents.rulebook_row rr JOIN agents.rulebook rb ON rb.id = rr.rulebook_id WHERE rb.resource_id = r.id) AS rule_rows, "
    "(SELECT count(*) FROM agents.resource_chunk c WHERE c.resource_id = r.id) AS chunk_count "
    "FROM agents.resource r WHERE r.agent_id = $1::uuid AND r.tenant_id = $2"
)


def _like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


class DataRepository:
    def __init__(self, repo: AgentBuilderRepository):
        self._repo = repo
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding
        self.tenant_id = repo.tenant_id

    # ------------------------------------------------------------------ reads
    async def revisions(self, agent_id: str, name: Optional[str] = None) -> list[dict[str, Any]]:
        """Every revision (newest first per name) with its row / chunk counts."""
        await self._repo.get_agent(agent_id)
        q, args = COUNTS_SQL, [agent_id, self.tenant_id]
        if name is not None:
            q += " AND r.name = $3"
            args.append(name)
        return _rows(await self._pool.fetch(q + " ORDER BY r.name, r.revision DESC", *args))

    async def revision(self, agent_id: str, name: str, revision: int) -> Optional[dict[str, Any]]:
        await self._repo.get_agent(agent_id)
        return _row(await self._pool.fetchrow(COUNTS_SQL + " AND r.name = $3 AND r.revision = $4", agent_id, self.tenant_id, name, revision))

    async def newest_parsed(self, agent_id: str, name: str) -> Optional[dict[str, Any]]:
        """The revision an editor continues from: the newest one that parsed (a pending draft of the data when one exists, else the active one)."""
        await self._repo.get_agent(agent_id)
        return _row(await self._pool.fetchrow(
            "SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND name = $2 AND tenant_id = $3 AND parsed_state = 'parsed' "
            "ORDER BY revision DESC LIMIT 1", agent_id, name, self.tenant_id))

    async def newest_number(self, agent_id: str, name: str) -> int:
        return int(await self._pool.fetchval(
            "SELECT COALESCE(MAX(revision), 0) FROM agents.resource WHERE agent_id = $1::uuid AND name = $2 AND tenant_id = $3", agent_id, name, self.tenant_id))

    async def mark_removed(self, agent_id: str, name: str) -> None:
        """A person removed it: the editor stops listing it. The revisions stay, so an earlier version of the agent can still use it."""
        await self._pool.execute(
            "UPDATE agents.resource SET meta = meta || jsonb_build_object('removed', true) "
            "WHERE agent_id = $1::uuid AND name = $2 AND tenant_id = $3 "
            "AND revision = (SELECT MAX(revision) FROM agents.resource WHERE agent_id = $1::uuid AND name = $2 AND tenant_id = $3)",
            agent_id, name, self.tenant_id)

    async def table_rows_all(self, resource_id: str) -> tuple[list[dict[str, Any]], list[str]]:
        """All stored rows (alias rows included) of the revision, in order, and its key columns."""
        lt = await self._pool.fetchrow("SELECT * FROM agents.lookup_table WHERE resource_id = $1::uuid AND tenant_id = $2", resource_id, self.tenant_id)
        if lt is None:
            return [], []
        recs = await self._pool.fetch("SELECT data FROM agents.lookup_row WHERE lookup_table_id = $1::uuid ORDER BY seq", lt["id"])
        return [_row(r)["data"] for r in recs], list(_row(lt)["key_columns"])  # type: ignore[index]

    async def table_rows_page(self, resource_id: str, *, q: Optional[str], offset: int, limit: int) -> dict[str, Any]:
        lt = await self._pool.fetchrow("SELECT id FROM agents.lookup_table WHERE resource_id = $1::uuid AND tenant_id = $2", resource_id, self.tenant_id)
        if lt is None:
            return {"total": 0, "rows": []}
        pat = _like(q) if q else None
        where = "lookup_table_id = $1::uuid AND NOT (data ? '_alias_of') AND ($2::text IS NULL OR data::text ILIKE $2)"
        total = await self._pool.fetchval(f"SELECT count(*) FROM agents.lookup_row WHERE {where}", lt["id"], pat)
        recs = await self._pool.fetch(f"SELECT data FROM agents.lookup_row WHERE {where} ORDER BY seq OFFSET $3 LIMIT $4", lt["id"], pat, offset, limit)
        return {"total": total, "rows": [_row(r)["data"] for r in recs]}  # type: ignore[index]

    async def rules_all(self, resource_id: str) -> list[dict[str, Any]]:
        return _rows(await self._pool.fetch(
            "SELECT r.* FROM agents.rulebook_row r JOIN agents.rulebook b ON b.id = r.rulebook_id "
            "WHERE b.resource_id = $1::uuid AND b.tenant_id = $2 ORDER BY r.seq", resource_id, self.tenant_id))

    async def chunks_page(self, resource_id: str, *, offset: int, limit: int) -> dict[str, Any]:
        total = await self._pool.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE resource_id = $1::uuid", resource_id)
        recs = await self._pool.fetch(
            "SELECT seq, page, section, text FROM agents.resource_chunk WHERE resource_id = $1::uuid ORDER BY seq OFFSET $2 LIMIT $3", resource_id, offset, limit)
        return {"total": total, "chunks": _rows(recs)}

    async def get_resource_checked(self, agent_id: str, resource_id: str) -> dict[str, Any]:
        r = await self._repo.get_resource(resource_id)
        if str(r["agent_id"]) != str(agent_id):
            raise NotFoundError("resource not found")
        return r

    # ----------------------------------------------------------------- writes
    async def save_revision(
        self, agent_id: str, name: str, kind: str, *, expected: int, activate: bool, content_hash: str, meta: dict[str, Any],
        actor: str, actor_role: str, note: Optional[str], lookup_rows: Optional[list[dict[str, Any]]] = None, key_columns: Optional[list[str]] = None,
        rulebook_rows: Optional[list[dict[str, Any]]] = None, rulebook_columns: Optional[list[str]] = None,
        chunk_source: Optional[list[tuple[str, int]]] = None, chunk_origin: str = "rows", keep_prose_of: Optional[str] = None,
        audit_action: str = "save", audit_detail: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        """Write the next revision of ``name``. ``expected`` is the newest revision number the caller read (0 when it creates the resource).
        Returns ``{"resource", "outcome", "previous"}``; ``outcome`` is ``published``, ``draft`` or ``unchanged`` (same content as the newest
        revision: nothing is written). ``keep_prose_of``: id of a revision whose prose chunks (``origin = text``) are carried over (rule books)."""
        await self._repo.get_agent(agent_id)
        has_vec = await ResourcesRepository(self._pool, self.tenant_id)._has_vector()  # noqa: SLF001
        status = "active" if activate else "pending"
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.resource:{agent_id}:{name}")
                newest = _row(await conn.fetchrow(
                    "SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND name = $2 AND tenant_id = $3 ORDER BY revision DESC LIMIT 1",
                    agent_id, name, self.tenant_id))
                cur = newest["revision"] if newest else 0
                if cur != expected:
                    raise StaleDataError(cur)
                if newest and newest["kind"] != kind and not (newest["kind"] in ("table", "catalog") and kind in ("table", "catalog")):
                    raise KindMismatchError(newest["kind"])
                if newest and newest["parsed_state"] == "parsed" and newest["content_hash"] == content_hash and (newest["status"] == status or (newest["status"] == "active" and not activate)):
                    await self._audit(conn, agent_id, name, kind, newest["revision"], actor, actor_role, note, "unchanged", audit_action, audit_detail)
                    return {"resource": newest, "outcome": "unchanged", "previous": newest}
                rev = cur + 1
                res = _row(await conn.fetchrow(
                    "INSERT INTO agents.resource (tenant_id, agent_id, name, kind, source_file_ref, revision, status, content_hash, parsed_state, meta, created_by) "
                    "VALUES ($1,$2::uuid,$3,$4,'editor',$5,'pending',$6,'parsed',$7::jsonb,$8) RETURNING *",
                    self.tenant_id, agent_id, name, kind, rev, content_hash, _j({**meta, "note": note, "saved_by": actor, "saved_by_role": actor_role, "base_revision": cur or None}), actor))
                assert res is not None
                if lookup_rows is not None:
                    await self._insert_lookup(conn, res, lookup_rows, key_columns or [], activate)
                if rulebook_rows is not None:
                    await self._insert_rulebook(conn, res, rulebook_rows, rulebook_columns or [], activate)
                seq = 0
                carried_embeddings = 0
                if keep_prose_of:
                    emb = ", embedding" if has_vec else ""
                    await conn.execute(
                        f"INSERT INTO agents.resource_chunk (resource_id, seq, page, section, text, meta{emb}) "
                        f"SELECT $1::uuid, seq, page, section, text, meta{emb} FROM agents.resource_chunk "
                        "WHERE resource_id = $2::uuid AND meta->>'origin' = 'text'", res["id"], keep_prose_of)
                    seq = int(await conn.fetchval("SELECT COALESCE(MAX(seq), -1) + 1 FROM agents.resource_chunk WHERE resource_id = $1::uuid", res["id"]))
                    if has_vec:
                        carried_embeddings = int(await conn.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE resource_id = $1::uuid AND embedding IS NOT NULL", res["id"]))
                        if carried_embeddings:
                            await conn.execute(
                                "UPDATE agents.resource SET embedding_model = s.embedding_model, embedding_dim = s.embedding_dim FROM agents.resource s "
                                "WHERE agents.resource.id = $1::uuid AND s.id = $2::uuid", res["id"], keep_prose_of)
                if chunk_source:
                    chunks = chunk_lines(chunk_source, section="rules" if chunk_origin == "rules" else None, size=DEFAULT_CHUNK_WORDS)
                    for c in chunks:
                        c["meta"]["origin"] = chunk_origin
                    await conn.executemany(
                        "INSERT INTO agents.resource_chunk (resource_id, seq, page, section, text, meta) VALUES ($1::uuid,$2,$3,$4,$5,$6::jsonb)",
                        [(res["id"], seq + i, c.get("page"), c.get("section"), c["text"], _j(c.get("meta") or {})) for i, c in enumerate(chunks)])
                if activate:
                    await conn.execute("UPDATE agents.resource SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active' AND id <> $3::uuid",
                                       agent_id, name, res["id"])
                    res = _row(await conn.fetchrow("UPDATE agents.resource SET status = 'active' WHERE id = $1::uuid RETURNING *", res["id"]))
                assert res is not None
                await self._audit(conn, agent_id, name, kind, rev, actor, actor_role, note, "published" if activate else "draft", audit_action, audit_detail)
                return {"resource": res, "outcome": "published" if activate else "draft", "previous": newest}

    async def publish(self, agent_id: str, name: str, revision: int, *, actor: str, actor_role: str, note: Optional[str]) -> dict[str, Any]:
        """Make a pending (draft) revision the active one. Older revisions stay."""
        target = await self.revision(agent_id, name, revision)
        if target is None:
            raise NotFoundError(f"'{name}' has no revision {revision}")
        if target["status"] == "active":
            return target
        rec = await ResourcesRepository(self._pool, self.tenant_id).pin_revision(agent_id, name, revision)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await self._audit(conn, agent_id, name, rec["kind"], revision, actor, actor_role, note, "published", "save", {"published_draft": True})
        return rec

    async def audit_upload(self, agent_id: str, name: str, revision: int, *, actor: str, actor_role: str, outcome: str, detail: dict[str, Any]) -> None:
        async with self._pool.acquire() as conn:
            await self._audit(conn, agent_id, name, "document", revision, actor, actor_role, None, outcome, "upload", detail)

    async def _audit(self, conn: Any, agent_id: str, name: str, kind: str, revision: int, actor: str, actor_role: str, note: Optional[str],
                     outcome: str, action: str, detail: Optional[dict[str, Any]]) -> None:
        await conn.execute(
            "INSERT INTO agents.agent_edit_audit (tenant_id, agent_id, action, section, actor, actor_role, note, outcome, detail) "
            "VALUES ($1,$2::uuid,'save',$3,$4,$5,$6,$7,$8::jsonb)",
            self.tenant_id, agent_id, f"{ {'rulebook': 'rules', 'document': 'document'}.get(kind, 'table') }:{name}", actor, actor_role, note, outcome,
            _j({"resource": name, "kind": kind, "revision": revision, "operation": action, **(detail or {})}))

    async def _insert_lookup(self, conn: Any, res: dict[str, Any], rows: list[dict[str, Any]], key_columns: list[str], activate: bool) -> None:
        if not key_columns:
            raise ValueError("key_columns must not be empty")
        rev = await conn.fetchval("SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.lookup_table WHERE agent_id = $1::uuid AND name = $2", res["agent_id"], res["name"])
        if activate:
            await conn.execute("UPDATE agents.lookup_table SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'", res["agent_id"], res["name"])
        lt = await conn.fetchrow(
            "INSERT INTO agents.lookup_table (tenant_id, agent_id, resource_id, name, key_columns, source_kind, source_ref, revision, status) "
            "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb,'resource','editor',$6,$7) RETURNING id",
            self.tenant_id, res["agent_id"], res["id"], res["name"], _j(key_columns), rev, "active" if activate else "superseded")
        await conn.executemany("INSERT INTO agents.lookup_row (lookup_table_id, key_text, data, seq) VALUES ($1,$2,$3::jsonb,$4)",
                               [(lt["id"], _key_text(r["key"]), _j(r["data"]), i) for i, r in enumerate(rows)])

    async def _insert_rulebook(self, conn: Any, res: dict[str, Any], rows: list[dict[str, Any]], columns: list[str], activate: bool) -> None:
        rev = await conn.fetchval("SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.rulebook WHERE agent_id = $1::uuid AND name = $2", res["agent_id"], res["name"])
        if activate:
            await conn.execute("UPDATE agents.rulebook SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'", res["agent_id"], res["name"])
        rb = await conn.fetchrow(
            "INSERT INTO agents.rulebook (tenant_id, agent_id, resource_id, name, columns, revision, effective_from, status) "
            "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb,$6,$7,$8) RETURNING id",
            self.tenant_id, res["agent_id"], res["id"], res["name"], _j(columns), rev, res.get("effective_from"), "active" if activate else "superseded")
        await conn.executemany(
            "INSERT INTO agents.rulebook_row (rulebook_id, seq, rule_key, category, when_text, then_text, severity, status, extra) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)",
            [(rb["id"], i, r["rule_key"], r.get("category"), r.get("when_text"), r.get("then_text"), r.get("severity", "info"), r.get("status", "active"), _j(r.get("extra") or {}))
             for i, r in enumerate(rows)])


def etag_of(revision: int) -> str:
    return f"r{revision}"


def parse_etag(value: Optional[str]) -> Optional[int]:
    v = (value or "").strip()
    if v.startswith("W/"):
        v = v[2:]
    v = v.strip('"')
    return int(v[1:]) if len(v) > 1 and v[0] == "r" and v[1:].isdigit() else None


def hash_text(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()
