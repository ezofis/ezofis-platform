"""Transactional resource ingestion store (additive; ``repo.py`` is untouched).

The key operation is ``activate_ingested``: chunks, derived rule-book / lookup rows,
the ``parsed`` flag and the active/superseded flip are written in ONE transaction, so
a failure at any point leaves the previous revision active and nothing half-written.
Superseded revisions keep their chunks and rows (old benchmark runs can be replayed).

Tenant scoping is inherited from ``AgentBuilderRepository`` (every id is checked
against the tenant first).
"""
from __future__ import annotations

from typing import Any, Optional

from app.agent_builder.store.repo import AgentBuilderRepository, NotFoundError, _j, _key_text, _row, _rows


def _vec(v: list[float]) -> str:
    return "[" + ",".join(repr(float(x)) for x in v) + "]"


class ResourcesRepository:
    def __init__(self, pool: Any, tenant_id: str):
        self._pool = pool
        self.base = AgentBuilderRepository(pool, tenant_id)
        self.tenant_id = self.base.tenant_id

    # -------------------------------------------------------- lifecycle
    async def create_pending(self, agent_id: str, *, name: str, kind: str, source_file_ref: Optional[str] = None,
                             content_hash: Optional[str] = None, effective_from: Any = None,
                             meta: Optional[dict[str, Any]] = None, created_by: Optional[str] = None,
                             embedding_model: Optional[str] = None, embedding_dim: Optional[int] = None) -> dict[str, Any]:
        """New revision (previous max + 1) with status 'pending'; the active one is untouched."""
        return await self.base.create_resource(
            agent_id, name=name, kind=kind, source_file_ref=source_file_ref, content_hash=content_hash,
            effective_from=effective_from, meta=meta, created_by=created_by,
            embedding_model=embedding_model, embedding_dim=embedding_dim,
        )

    async def mark_failed(self, resource_id: str, reason: str, meta: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        await self.base.get_resource(resource_id)
        rec = await self._pool.fetchrow(
            "UPDATE agents.resource SET parsed_state = 'failed', parse_error = $2, "
            "meta = meta || $3::jsonb WHERE id = $1::uuid AND status <> 'active' RETURNING *",
            resource_id, (reason or "ingestion failed")[:500], _j(meta or {}),
        )
        if rec is None:
            raise ValueError("an active revision cannot be marked failed")
        return _row(rec)  # type: ignore[return-value]

    async def activate_ingested(
        self,
        resource_id: str,
        *,
        chunks: list[dict[str, Any]],
        embedding_model: Optional[str] = None,
        embedding_dim: Optional[int] = None,
        rulebook_rows: Optional[list[dict[str, Any]]] = None,
        rulebook_columns: Optional[list[str]] = None,
        lookup_rows: Optional[list[dict[str, Any]]] = None,
        lookup_key_columns: Optional[list[str]] = None,
        meta: Optional[dict[str, Any]] = None,
        activate: bool = True,
    ) -> dict[str, Any]:
        """chunks: ``[{text, page?, section?, meta?, embedding?}]``; rulebook_rows as for
        ``create_rulebook``; lookup_rows: ``[{"key": [values], "data": {...}}]`` (alias rows
        simply carry the alias as their key). Returns the now-active resource. ``activate=False`` (documents only) keeps the
        revision pending (a parsed draft) and leaves the active one alone."""
        res = await self.base.get_resource(resource_id)
        if res["status"] != "pending":
            raise ValueError(f"resource revision is '{res['status']}', only a pending revision can be ingested")
        dim = embedding_dim if embedding_dim is not None else res.get("embedding_dim")
        has_vec = await self._has_vector()
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.resource:{res['agent_id']}:{res['name']}")
                for i, c in enumerate(chunks):
                    emb = c.get("embedding")
                    if emb is not None:
                        if not has_vec:
                            raise RuntimeError("pgvector is not installed in this tenant database; cannot store embeddings")
                        if dim and len(emb) != dim:
                            raise ValueError(f"chunk {i}: embedding has {len(emb)} dimensions, expected {dim}")
                if has_vec:
                    await conn.executemany(
                        "INSERT INTO agents.resource_chunk (resource_id, seq, page, section, text, meta, embedding) "
                        "VALUES ($1::uuid,$2,$3,$4,$5,$6::jsonb,$7::vector)",
                        [(resource_id, i, c.get("page"), c.get("section"), c["text"], _j(c.get("meta") or {}),
                          _vec(c["embedding"]) if c.get("embedding") is not None else None) for i, c in enumerate(chunks)],
                    )
                else:
                    await conn.executemany(
                        "INSERT INTO agents.resource_chunk (resource_id, seq, page, section, text, meta) "
                        "VALUES ($1::uuid,$2,$3,$4,$5,$6::jsonb)",
                        [(resource_id, i, c.get("page"), c.get("section"), c["text"], _j(c.get("meta") or {}))
                         for i, c in enumerate(chunks)],
                    )
                if rulebook_rows is not None:
                    await self._insert_rulebook(conn, res, rulebook_rows, rulebook_columns or [])
                if lookup_rows is not None:
                    await self._insert_lookup(conn, res, lookup_rows, lookup_key_columns or [])
                if activate:
                    await conn.execute(
                        "UPDATE agents.resource SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 "
                        "AND status = 'active' AND id <> $3::uuid",
                        res["agent_id"], res["name"], resource_id,
                    )
                rec = await conn.fetchrow(
                    "UPDATE agents.resource SET status = $5, parsed_state = 'parsed', parse_error = NULL, "
                    "embedding_model = $2, embedding_dim = $3, meta = meta || $4::jsonb WHERE id = $1::uuid RETURNING *",
                    resource_id, embedding_model if any(c.get("embedding") is not None for c in chunks) else None,
                    dim if any(c.get("embedding") is not None for c in chunks) else None, _j(meta or {}),
                    "active" if activate else "pending",
                )
        return _row(rec)  # type: ignore[return-value]

    async def _insert_rulebook(self, conn: Any, res: dict[str, Any], rows: list[dict[str, Any]], columns: list[str]) -> None:
        rev = await conn.fetchval(
            "SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.rulebook WHERE agent_id = $1::uuid AND name = $2",
            res["agent_id"], res["name"],
        )
        await conn.execute(
            "UPDATE agents.rulebook SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'",
            res["agent_id"], res["name"],
        )
        rb = await conn.fetchrow(
            "INSERT INTO agents.rulebook (tenant_id, agent_id, resource_id, name, columns, revision, effective_from) "
            "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb,$6,$7) RETURNING id",
            self.tenant_id, res["agent_id"], res["id"], res["name"], _j(columns), rev, res.get("effective_from"),
        )
        await conn.executemany(
            "INSERT INTO agents.rulebook_row (rulebook_id, seq, rule_key, category, when_text, then_text, severity, status, extra) "
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)",
            [(rb["id"], i, r["rule_key"], r.get("category"), r.get("when_text"), r.get("then_text"),
              r.get("severity", "info"), r.get("status", "active"), _j(r.get("extra") or {})) for i, r in enumerate(rows)],
        )

    async def _insert_lookup(self, conn: Any, res: dict[str, Any], rows: list[dict[str, Any]], key_columns: list[str]) -> None:
        if not key_columns:
            raise ValueError("key_columns must not be empty")
        rev = await conn.fetchval(
            "SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.lookup_table WHERE agent_id = $1::uuid AND name = $2",
            res["agent_id"], res["name"],
        )
        await conn.execute(
            "UPDATE agents.lookup_table SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'",
            res["agent_id"], res["name"],
        )
        lt = await conn.fetchrow(
            "INSERT INTO agents.lookup_table (tenant_id, agent_id, resource_id, name, key_columns, source_kind, source_ref, revision) "
            "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb,'resource',$6,$7) RETURNING id",
            self.tenant_id, res["agent_id"], res["id"], res["name"], _j(key_columns), res.get("source_file_ref"), rev,
        )
        await conn.executemany(
            "INSERT INTO agents.lookup_row (lookup_table_id, key_text, data, seq) VALUES ($1,$2,$3::jsonb,$4)",
            [(lt["id"], _key_text(r["key"]), _j(r["data"]), i) for i, r in enumerate(rows)],
        )

    async def _has_vector(self) -> bool:
        return bool(await self._pool.fetchval(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='agents' "
            "AND table_name='resource_chunk' AND column_name='embedding')"
        ))

    # ----------------------------------------------------------- pinning
    async def pin_revision(self, agent_id: str, name: str, revision: int) -> dict[str, Any]:
        """Make an older (superseded, parsed) revision the active one again, together with the
        rule book / lookup table that was derived from it. Data of the others is kept."""
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await self.base.get_agent(agent_id)
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.resource:{agent_id}:{name}")
                target = await conn.fetchrow(
                    "SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND name = $2 AND revision = $3 AND tenant_id = $4",
                    agent_id, name, revision, self.tenant_id,
                )
                if target is None:
                    raise NotFoundError(f"resource '{name}' has no revision {revision}")
                if target["parsed_state"] != "parsed":
                    raise ValueError(f"revision {revision} was not parsed successfully and cannot be activated")
                await conn.execute(
                    "UPDATE agents.resource SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 "
                    "AND status = 'active' AND id <> $3",
                    agent_id, name, target["id"],
                )
                for table in ("rulebook", "lookup_table"):
                    await conn.execute(
                        f"UPDATE agents.{table} SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 "
                        f"AND status = 'active' AND resource_id IS DISTINCT FROM $3",
                        agent_id, name, target["id"],
                    )
                    await conn.execute(
                        f"UPDATE agents.{table} SET status = 'active' WHERE resource_id = $1",
                        target["id"],
                    )
                rec = await conn.fetchrow(
                    "UPDATE agents.resource SET status = 'active' WHERE id = $1 RETURNING *", target["id"]
                )
        return _row(rec)  # type: ignore[return-value]

    # ------------------------------------------------------------ delete
    async def delete_resource(self, resource_id: str) -> None:
        """Delete one revision with its chunks, rule book and lookup rows (cascade). If it was the
        active revision, no revision is active afterwards (pin an older one if wanted)."""
        res = await self.base.get_resource(resource_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                # lookup_table.resource_id is ON DELETE SET NULL, so delete derived tables explicitly
                await conn.execute("DELETE FROM agents.lookup_table WHERE resource_id = $1::uuid AND tenant_id = $2", resource_id, self.tenant_id)
                await conn.execute("DELETE FROM agents.resource WHERE id = $1::uuid AND tenant_id = $2", res["id"], self.tenant_id)

    async def delete_resource_by_name(self, agent_id: str, name: str) -> int:
        """Delete every revision of ``name``. Returns how many revisions were deleted."""
        revs = [r["id"] for r in await self.list_revisions(agent_id, name)]
        for rid in revs:
            await self.delete_resource(rid)
        return len(revs)

    # ------------------------------------------------------------- reads
    async def list_revisions(self, agent_id: str, name: Optional[str] = None) -> list[dict[str, Any]]:
        await self.base.get_agent(agent_id)
        q = "SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND tenant_id = $2"
        args: list[Any] = [agent_id, self.tenant_id]
        if name:
            q += " AND name = $3"
            args.append(name)
        return _rows(await self._pool.fetch(q + " ORDER BY name, revision DESC", *args))

    async def counts(self, resource_id: str) -> dict[str, Any]:
        await self.base.get_resource(resource_id)
        has_vec = await self._has_vector()
        chunks = await self._pool.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE resource_id = $1::uuid", resource_id)
        embedded = (
            await self._pool.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE resource_id = $1::uuid AND embedding IS NOT NULL", resource_id)
            if has_vec else 0
        )
        rules = await self._pool.fetchval(
            "SELECT count(*) FROM agents.rulebook_row r JOIN agents.rulebook b ON b.id = r.rulebook_id WHERE b.resource_id = $1::uuid", resource_id)
        lookups = await self._pool.fetchval(
            "SELECT count(*) FROM agents.lookup_row r JOIN agents.lookup_table t ON t.id = r.lookup_table_id WHERE t.resource_id = $1::uuid", resource_id)
        return {"chunks": chunks, "chunks_embedded": embedded, "rulebook_rows": rules, "lookup_rows": lookups}

    async def rulebook_for_resource(self, resource_id: str) -> Optional[dict[str, Any]]:
        await self.base.get_resource(resource_id)
        return _row(await self._pool.fetchrow("SELECT * FROM agents.rulebook WHERE resource_id = $1::uuid", resource_id))

    async def lookup_table_for_resource(self, resource_id: str) -> Optional[dict[str, Any]]:
        await self.base.get_resource(resource_id)
        return _row(await self._pool.fetchrow("SELECT * FROM agents.lookup_table WHERE resource_id = $1::uuid", resource_id))
