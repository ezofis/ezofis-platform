"""Async repository over the ``agents`` schema (asyncpg, same style as the rest
of the service: a pool with ``fetch/fetchrow/execute`` and ``$n`` parameters).

One repository instance is bound to ONE tenant: every root-table query filters
on ``tenant_id`` and child tables are reached only through a tenant-checked
parent, so a wrong id from another tenant behaves like "not found".

JSONB values go in as ``json.dumps`` text and come back decoded; UUIDs come back
as strings.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Iterable, Optional, Union

import asyncpg

from app.agent_builder.definition import (
    AgentDefinition,
    DefinitionError,
    dump_definition,
    load_definition,
)
from app.agent_builder.definition.schema import content_hash as hash_definition

_JSON_COLS = frozenset(
    {
        "definition", "meta", "publish_policy", "columns", "authority_order", "key_columns", "extra", "data",
        "input_refs", "resource_revisions", "output", "request", "response", "inputs",
        "expected_accepted", "expected_raw", "summary", "scores", "diff",
    }
)
_US = "\x1f"


class NotFoundError(LookupError):
    pass


class ImmutableVersionError(RuntimeError):
    """A published/retired version was modified (blocked by the DB guard)."""


def _row(record: Optional[asyncpg.Record]) -> Optional[dict[str, Any]]:
    if record is None:
        return None
    out: dict[str, Any] = {}
    for k, v in dict(record).items():
        if k in _JSON_COLS and isinstance(v, str):
            v = json.loads(v)
        elif isinstance(v, uuid.UUID):
            v = str(v)
        out[k] = v
    return out


def _rows(records: Iterable[asyncpg.Record]) -> list[dict[str, Any]]:
    return [_row(r) for r in records]  # type: ignore[misc]


def _j(value: Any) -> Optional[str]:
    return None if value is None else json.dumps(value, ensure_ascii=False)


def _key_text(values: Iterable[Any]) -> str:
    return _US.join(str(v).strip().upper() for v in values)


def _slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:63] or "agent"


class AgentBuilderRepository:
    def __init__(self, pool: Any, tenant_id: str):
        if not tenant_id or not str(tenant_id).strip():
            raise ValueError("tenant_id is required")
        self._pool = pool
        self.tenant_id = str(tenant_id)

    # ------------------------------------------------------------- agents
    async def create_agent(
        self,
        *,
        name: str,
        slug: Optional[str] = None,
        description: str = "",
        kind: str = "extract",
        owner: Optional[str] = None,
        created_by: Optional[str] = None,
    ) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "INSERT INTO agents.agent (tenant_id, name, slug, description, kind, owner, created_by, updated_by) "
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *",
            self.tenant_id, name, slug or _slugify(name), description, kind, owner, created_by,
        )
        return _row(rec)  # type: ignore[return-value]

    async def get_agent(self, agent_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.agent WHERE id = $1::uuid AND tenant_id = $2", agent_id, self.tenant_id
        )
        if rec is None:
            raise NotFoundError(f"agent {agent_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def find_agent_by_slug(self, slug: str) -> Optional[dict[str, Any]]:
        return _row(
            await self._pool.fetchrow(
                "SELECT * FROM agents.agent WHERE slug = $1 AND tenant_id = $2", slug, self.tenant_id
            )
        )

    async def list_agents(self, *, status: Optional[str] = None) -> list[dict[str, Any]]:
        if status:
            recs = await self._pool.fetch(
                "SELECT * FROM agents.agent WHERE tenant_id = $1 AND status = $2 ORDER BY name", self.tenant_id, status
            )
        else:
            recs = await self._pool.fetch(
                "SELECT * FROM agents.agent WHERE tenant_id = $1 ORDER BY name", self.tenant_id
            )
        return _rows(recs)

    async def update_agent(self, agent_id: str, *, updated_by: Optional[str] = None, **fields: Any) -> dict[str, Any]:
        allowed = {"name", "description", "kind", "status", "owner"}
        bad = set(fields) - allowed
        if bad:
            raise ValueError(f"cannot update agent field(s) {sorted(bad)}")
        await self.get_agent(agent_id)
        sets, args = [], [agent_id, self.tenant_id, updated_by]
        for k, v in fields.items():
            args.append(v)
            sets.append(f"{k} = ${len(args)}")
        sets += ["updated_by = $3", "updated_at = now()"]
        rec = await self._pool.fetchrow(
            f"UPDATE agents.agent SET {', '.join(sets)} WHERE id = $1::uuid AND tenant_id = $2 RETURNING *", *args
        )
        return _row(rec)  # type: ignore[return-value]

    # ----------------------------------------------------------- versions
    async def get_version(self, version_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT v.* FROM agents.agent_version v JOIN agents.agent a ON a.id = v.agent_id "
            "WHERE v.id = $1::uuid AND a.tenant_id = $2",
            version_id, self.tenant_id,
        )
        if rec is None:
            raise NotFoundError(f"agent version {version_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def get_version_by_number(self, agent_id: str, number: int) -> dict[str, Any]:
        await self.get_agent(agent_id)
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid AND number = $2", agent_id, number
        )
        if rec is None:
            raise NotFoundError(f"version {number} of agent {agent_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def list_versions(self, agent_id: str) -> list[dict[str, Any]]:
        await self.get_agent(agent_id)
        return _rows(
            await self._pool.fetch(
                "SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid ORDER BY number DESC", agent_id
            )
        )

    async def save_draft(
        self,
        agent_id: str,
        definition: Union[AgentDefinition, dict[str, Any], str],
        *,
        created_by: Optional[str] = None,
        note: Optional[str] = None,
    ) -> dict[str, Any]:
        """Create the agent's draft version, or overwrite the existing draft."""
        d = definition if isinstance(definition, AgentDefinition) else load_definition(definition)
        await self.get_agent(agent_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.version:{agent_id}")
                draft = await conn.fetchrow(
                    "SELECT id, number FROM agents.agent_version WHERE agent_id = $1::uuid AND state = 'draft'",
                    agent_id,
                )
                if draft is not None:
                    number = draft["number"]
                    doc = {**d.to_dict(), "version": number}
                    rec = await conn.fetchrow(
                        "UPDATE agents.agent_version SET definition = $2::jsonb, content_hash = $3, "
                        "note = COALESCE($4, note) WHERE id = $1 RETURNING *",
                        draft["id"], _j(doc), hash_definition(doc), note,
                    )
                else:
                    number = await conn.fetchval(
                        "SELECT COALESCE(MAX(number), 0) + 1 FROM agents.agent_version WHERE agent_id = $1::uuid",
                        agent_id,
                    )
                    doc = {**d.to_dict(), "version": number}
                    rec = await conn.fetchrow(
                        "INSERT INTO agents.agent_version (agent_id, number, state, definition, content_hash, note, created_by) "
                        "VALUES ($1::uuid, $2, 'draft', $3::jsonb, $4, $5, $6) RETURNING *",
                        agent_id, number, _j(doc), hash_definition(doc), note, created_by,
                    )
        return _row(rec)  # type: ignore[return-value]

    async def publish_version(
        self, version_id: str, *, check: Optional[Callable[[Any, dict[str, Any]], Awaitable[list[Any]]]] = None,
        meta: Optional[dict[str, Any]] = None, expected_hash: Optional[str] = None,
    ) -> dict[str, Any]:
        """draft -> published (immutable from now on) and the agent's current version.

        ``check`` is an optional async hook ``(repo, version_row) -> list of issues`` (for example
        ``validators.adapter.publish_check``). When it returns issues, nothing is changed and
        ``DefinitionError`` is raised with them (readable, with paths).

        The previously published version of the same agent is retired in the same
        transaction (its row and definition are kept for roll-backs), so an agent
        has exactly one published version."""
        v = await self.get_version(version_id)
        if v["state"] != "draft":
            raise ImmutableVersionError(f"version {v['number']} is already {v['state']}")
        if check is not None:
            issues = await check(self, v)
            if issues:
                raise DefinitionError(list(issues))
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.version:{v['agent_id']}")
                if expected_hash is not None:  # the draft may have been edited since the caller verified it
                    now_hash = await conn.fetchval("SELECT content_hash FROM agents.agent_version WHERE id = $1::uuid AND state = 'draft'", version_id)
                    if now_hash != expected_hash:
                        raise ImmutableVersionError("the draft changed while it was being published; check it again")
                await conn.execute(
                    "UPDATE agents.agent_version SET state = 'retired', retired_at = now() "
                    "WHERE agent_id = $1::uuid AND state = 'published'",
                    v["agent_id"],
                )
                rec = await conn.fetchrow(
                    "UPDATE agents.agent_version SET state = 'published', published_at = now(), meta = meta || $2::jsonb "
                    "WHERE id = $1::uuid RETURNING *",
                    version_id, _j(meta or {}),
                )
                await conn.execute(
                    "UPDATE agents.agent SET current_version_id = $1::uuid, status = 'active', updated_at = now(), kind = COALESCE((SELECT definition->>'kind' FROM agents.agent_version WHERE id = $1::uuid), kind) WHERE id = $2::uuid",
                    version_id, v["agent_id"],
                )
        return _row(rec)  # type: ignore[return-value]

    async def rollback_to_version(
        self, agent_id: str, version_number: int, *, created_by: Optional[str] = None, note: Optional[str] = None,
        meta: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        """Roll back by publishing a NEW version (next number) that copies the
        definition of an earlier, retired version. The current version is retired,
        retired rows stay frozen and the history stays linear. The new version's
        ``meta`` records ``rolled_back_from``."""
        await self.get_agent(agent_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.version:{agent_id}")
                src = await conn.fetchrow(
                    "SELECT * FROM agents.agent_version WHERE agent_id = $1::uuid AND number = $2", agent_id, version_number
                )
                if src is None:
                    raise NotFoundError(f"version {version_number} of agent {agent_id} not found")
                if src["state"] == "draft":
                    raise ValueError("cannot roll back to a draft; publish it instead")
                if src["state"] == "published":
                    raise ValueError(f"version {version_number} is already the published version")
                number = await conn.fetchval(
                    "SELECT COALESCE(MAX(number), 0) + 1 FROM agents.agent_version WHERE agent_id = $1::uuid", agent_id
                )
                definition = json.loads(src["definition"]) if isinstance(src["definition"], str) else dict(src["definition"])
                definition["version"] = number
                await conn.execute(
                    "UPDATE agents.agent_version SET state = 'retired', retired_at = now() "
                    "WHERE agent_id = $1::uuid AND state = 'published'",
                    agent_id,
                )
                rec = await conn.fetchrow(
                    "INSERT INTO agents.agent_version (agent_id, number, state, definition, content_hash, note, meta, created_by, published_at) "
                    "VALUES ($1::uuid,$2,'published',$3::jsonb,$4,$5,$6::jsonb,$7,now()) RETURNING *",
                    agent_id, number, _j(definition), src["content_hash"],
                    note or f"rollback to version {version_number}", _j({**(meta or {}), "rolled_back_from": version_number}), created_by,
                )
                await conn.execute(
                    "UPDATE agents.agent SET current_version_id = $1, status = 'active', updated_at = now(), kind = COALESCE((SELECT definition->>'kind' FROM agents.agent_version WHERE id = $1), kind) WHERE id = $2::uuid",
                    rec["id"], agent_id,
                )
                # keep numbers increasing in publish order: move an open draft above the new version
                draft = await conn.fetchrow(
                    "SELECT id, definition FROM agents.agent_version WHERE agent_id = $1::uuid AND state = 'draft'", agent_id
                )
                if draft is not None:
                    d = json.loads(draft["definition"]) if isinstance(draft["definition"], str) else dict(draft["definition"])
                    d["version"] = number + 1
                    await conn.execute(
                        "UPDATE agents.agent_version SET number = $2, definition = $3::jsonb WHERE id = $1",
                        draft["id"], number + 1, _j(d),
                    )
        return _row(rec)  # type: ignore[return-value]

    async def retire_version(self, version_id: str) -> dict[str, Any]:
        v = await self.get_version(version_id)
        if v["state"] != "published":
            raise ImmutableVersionError(f"only a published version can be retired (this one is {v['state']})")
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                rec = await conn.fetchrow(
                    "UPDATE agents.agent_version SET state = 'retired', retired_at = now() WHERE id = $1::uuid RETURNING *",
                    version_id,
                )
                await conn.execute(
                    "UPDATE agents.agent SET current_version_id = NULL, updated_at = now() "
                    "WHERE id = $1::uuid AND current_version_id = $2::uuid",
                    v["agent_id"], version_id,
                )
        return _row(rec)  # type: ignore[return-value]

    async def delete_draft(self, version_id: str) -> None:
        v = await self.get_version(version_id)
        if v["state"] != "draft":
            raise ImmutableVersionError(f"version {v['number']} is {v['state']} and cannot be deleted")
        await self._pool.execute("DELETE FROM agents.agent_version WHERE id = $1::uuid", version_id)

    # ----------------------------------------------------- import / export
    async def import_definition(
        self,
        text_or_dict: Union[str, dict[str, Any]],
        *,
        fmt: Optional[str] = None,
        created_by: Optional[str] = None,
        publish: bool = False,
        note: Optional[str] = None,
        check: Optional[Callable[[Any, dict[str, Any]], Awaitable[list[Any]]]] = None,
    ) -> dict[str, Any]:
        """Parse a YAML/JSON definition, create the agent if the slug is new, and
        store it as the agent's draft version (optionally publishing it; ``check`` is the
        ``publish_version`` hook: when it reports issues the draft stays saved, nothing is published).
        Raises ``DefinitionError`` with readable messages when invalid."""
        d = load_definition(text_or_dict, fmt)  # type: ignore[arg-type]
        agent = await self.find_agent_by_slug(d.agent)
        if agent is None:
            agent = await self.create_agent(
                name=d.name or d.agent, slug=d.agent, description=d.description, kind=d.kind, created_by=created_by
            )
        version = await self.save_draft(agent["id"], d, created_by=created_by, note=note)
        if publish:
            version = await self.publish_version(version["id"], check=check)
        return version

    async def export_definition(self, version_id: str, fmt: str = "yaml") -> str:
        v = await self.get_version(version_id)
        return dump_definition(v["definition"], fmt)  # type: ignore[arg-type]

    # ---------------------------------------------------------- resources
    async def create_resource(
        self,
        agent_id: str,
        *,
        name: str,
        kind: str = "document",
        source_file_ref: Optional[str] = None,
        content_hash: Optional[str] = None,
        effective_from: Optional[datetime] = None,
        meta: Optional[dict[str, Any]] = None,
        created_by: Optional[str] = None,
        embedding_model: Optional[str] = None,
        embedding_dim: Optional[int] = None,
    ) -> dict[str, Any]:
        """New revision of resource ``name``, status 'pending'. The previous active
        revision stays active until ``activate_resource`` (after a successful parse)."""
        await self.get_agent(agent_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.resource:{agent_id}:{name}")
                rev = await conn.fetchval(
                    "SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.resource WHERE agent_id = $1::uuid AND name = $2",
                    agent_id, name,
                )
                rec = await conn.fetchrow(
                    "INSERT INTO agents.resource (tenant_id, agent_id, name, kind, source_file_ref, revision, "
                    "effective_from, status, content_hash, meta, created_by, embedding_model, embedding_dim) "
                    "VALUES ($1,$2::uuid,$3,$4,$5,$6,$7,'pending',$8,$9::jsonb,$10,$11,$12) RETURNING *",
                    self.tenant_id, agent_id, name, kind, source_file_ref, rev, effective_from,
                    content_hash, _j(meta or {}), created_by, embedding_model, embedding_dim,
                )
        return _row(rec)  # type: ignore[return-value]

    async def activate_resource(self, resource_id: str) -> dict[str, Any]:
        """Make this revision the single active one (supersedes the others). Call
        after parsing succeeded: "uploading a new one supersedes the old after
        parsing succeeds" (design section 3)."""
        r = await self.get_resource(resource_id)
        if r["parsed_state"] != "parsed":
            raise ValueError("a resource can only be activated after it was parsed")
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute(
                    "SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.resource:{r['agent_id']}:{r['name']}"
                )
                await conn.execute(
                    "UPDATE agents.resource SET status = 'superseded' "
                    "WHERE agent_id = $1::uuid AND name = $2 AND status = 'active' AND id <> $3::uuid",
                    r["agent_id"], r["name"], resource_id,
                )
                rec = await conn.fetchrow(
                    "UPDATE agents.resource SET status = 'active' WHERE id = $1::uuid RETURNING *", resource_id
                )
        return _row(rec)  # type: ignore[return-value]

    async def get_resource(self, resource_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.resource WHERE id = $1::uuid AND tenant_id = $2", resource_id, self.tenant_id
        )
        if rec is None:
            raise NotFoundError(f"resource {resource_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def get_active_resource(self, agent_id: str, name: str) -> Optional[dict[str, Any]]:
        return _row(
            await self._pool.fetchrow(
                "SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND name = $2 AND status = 'active' AND tenant_id = $3",
                agent_id, name, self.tenant_id,
            )
        )

    async def list_resources(self, agent_id: str, *, include_superseded: bool = False) -> list[dict[str, Any]]:
        q = "SELECT * FROM agents.resource WHERE agent_id = $1::uuid AND tenant_id = $2"
        if not include_superseded:
            q += " AND status = 'active'"
        return _rows(await self._pool.fetch(q + " ORDER BY name, revision DESC", agent_id, self.tenant_id))

    async def set_resource_parsed(self, resource_id: str, *, ok: bool, error: Optional[str] = None) -> dict[str, Any]:
        await self.get_resource(resource_id)
        rec = await self._pool.fetchrow(
            "UPDATE agents.resource SET parsed_state = $2, parse_error = $3 WHERE id = $1::uuid RETURNING *",
            resource_id, "parsed" if ok else "failed", None if ok else (error or "parse failed")[:500],
        )
        return _row(rec)  # type: ignore[return-value]

    async def add_chunks(self, resource_id: str, chunks: list[dict[str, Any]]) -> int:
        """chunks: ``[{text, page?, section?, meta?, embedding?: list[float]}]`` (embedding needs pgvector)."""
        res = await self.get_resource(resource_id)
        has_vec = await self._pool.fetchval(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='agents' "
            "AND table_name='resource_chunk' AND column_name='embedding')"
        )
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                base = await conn.fetchval(
                    "SELECT COALESCE(MAX(seq), -1) + 1 FROM agents.resource_chunk WHERE resource_id = $1::uuid", resource_id
                )
                for i, c in enumerate(chunks):
                    emb = c.get("embedding")
                    if emb is not None and res.get("embedding_dim") and len(emb) != res["embedding_dim"]:
                        raise ValueError(f"embedding has {len(emb)} dimensions, resource expects {res['embedding_dim']}")
                    if emb is not None and not has_vec:
                        raise RuntimeError("pgvector is not installed in this tenant database; cannot store embeddings")
                    if emb is not None:
                        await conn.execute(
                            "INSERT INTO agents.resource_chunk (resource_id, seq, page, section, text, meta, embedding) "
                            "VALUES ($1::uuid,$2,$3,$4,$5,$6::jsonb,$7::vector)",
                            resource_id, base + i, c.get("page"), c.get("section"), c["text"], _j(c.get("meta") or {}),
                            "[" + ",".join(repr(float(x)) for x in emb) + "]",
                        )
                    else:
                        await conn.execute(
                            "INSERT INTO agents.resource_chunk (resource_id, seq, page, section, text, meta) "
                            "VALUES ($1::uuid,$2,$3,$4,$5,$6::jsonb)",
                            resource_id, base + i, c.get("page"), c.get("section"), c["text"], _j(c.get("meta") or {}),
                        )
        return len(chunks)

    async def list_chunks(self, resource_id: str) -> list[dict[str, Any]]:
        await self.get_resource(resource_id)
        return _rows(
            await self._pool.fetch(
                "SELECT id, resource_id, seq, page, section, text, meta FROM agents.resource_chunk "
                "WHERE resource_id = $1::uuid ORDER BY seq",
                resource_id,
            )
        )

    # ----------------------------------------------------------- rulebooks
    async def create_rulebook(
        self,
        agent_id: str,
        *,
        name: str,
        rows: list[dict[str, Any]],
        resource_id: Optional[str] = None,
        columns: Optional[list[str]] = None,
        authority_order: Optional[list[str]] = None,
        effective_from: Optional[datetime] = None,
    ) -> dict[str, Any]:
        """New active revision of a rule book; the previous active one is superseded.
        rows: ``[{rule_key, category?, when_text?, then_text?, severity?, status?, extra?}]``."""
        await self.get_agent(agent_id)
        if resource_id:
            await self.get_resource(resource_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.rulebook:{agent_id}:{name}")
                rev = await conn.fetchval(
                    "SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.rulebook WHERE agent_id = $1::uuid AND name = $2",
                    agent_id, name,
                )
                await conn.execute(
                    "UPDATE agents.rulebook SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'",
                    agent_id, name,
                )
                rb = await conn.fetchrow(
                    "INSERT INTO agents.rulebook (tenant_id, agent_id, resource_id, name, columns, authority_order, revision, effective_from) "
                    "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb,$6::jsonb,$7,$8) RETURNING *",
                    self.tenant_id, agent_id, resource_id, name, _j(columns or []), _j(authority_order or []), rev, effective_from,
                )
                for i, r in enumerate(rows):
                    await conn.execute(
                        "INSERT INTO agents.rulebook_row (rulebook_id, seq, rule_key, category, when_text, then_text, severity, status, extra) "
                        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)",
                        rb["id"], i, r["rule_key"], r.get("category"), r.get("when_text"), r.get("then_text"),
                        r.get("severity", "info"), r.get("status", "active"), _j(r.get("extra") or {}),
                    )
        return _row(rb)  # type: ignore[return-value]

    async def get_active_rulebook(self, agent_id: str, name: str) -> Optional[dict[str, Any]]:
        return _row(
            await self._pool.fetchrow(
                "SELECT * FROM agents.rulebook WHERE agent_id = $1::uuid AND name = $2 AND status = 'active' AND tenant_id = $3",
                agent_id, name, self.tenant_id,
            )
        )

    async def get_rulebook_revision(self, agent_id: str, name: str, revision: int) -> Optional[dict[str, Any]]:
        return _row(
            await self._pool.fetchrow(
                "SELECT * FROM agents.rulebook WHERE agent_id = $1::uuid AND name = $2 AND revision = $3 AND tenant_id = $4",
                agent_id, name, revision, self.tenant_id,
            )
        )

    async def list_rulebook_rows(self, rulebook_id: str) -> list[dict[str, Any]]:
        return _rows(
            await self._pool.fetch(
                "SELECT r.* FROM agents.rulebook_row r JOIN agents.rulebook b ON b.id = r.rulebook_id "
                "WHERE r.rulebook_id = $1::uuid AND b.tenant_id = $2 ORDER BY r.seq",
                rulebook_id, self.tenant_id,
            )
        )

    async def get_rule(self, rulebook_id: str, rule_key: str) -> Optional[dict[str, Any]]:
        return _row(
            await self._pool.fetchrow(
                "SELECT r.* FROM agents.rulebook_row r JOIN agents.rulebook b ON b.id = r.rulebook_id "
                "WHERE r.rulebook_id = $1::uuid AND r.rule_key = $2 AND b.tenant_id = $3",
                rulebook_id, rule_key, self.tenant_id,
            )
        )

    async def search_chunks(
        self, agent_id: str, query: str, *, resource_names: Optional[list[str]] = None, top_k: int = 5
    ) -> list[dict[str, Any]]:
        """Keyword (tsvector) search over the chunks of the agent's ACTIVE resources. Any query
        word may match (OR); ``score`` is ``ts_rank`` normalised to 0..1, best first.
        Rows: ``{resource, revision, seq, page, section, text, score}``.
        Vector search is a later addition; this never needs pgvector."""
        if not query or not query.strip():
            return []
        top_k = max(1, min(int(top_k), 50))
        recs = await self._pool.fetch(
            "SELECT r.name AS resource, r.revision, c.seq, c.page, c.section, c.text, "
            "ts_rank(c.text_search, q.query, 32) AS score "
            "FROM agents.resource_chunk c JOIN agents.resource r ON r.id = c.resource_id, "
            "to_tsquery('english', replace(plainto_tsquery('english', $3)::text, '&', '|')) AS q(query) "
            "WHERE r.agent_id = $1::uuid AND r.tenant_id = $2 AND r.status = 'active' "
            "AND c.text_search @@ q.query AND ($4::text[] IS NULL OR r.name = ANY($4::text[])) "
            "ORDER BY score DESC, r.name, c.seq LIMIT $5",
            agent_id, self.tenant_id, query, resource_names, top_k,
        )
        return [{**_row(r), "score": float(r["score"])} for r in recs]  # type: ignore[arg-type]

    # -------------------------------------------------------------- lookups
    async def create_lookup_table(
        self,
        agent_id: str,
        *,
        name: str,
        key_columns: list[str],
        rows: list[dict[str, Any]],
        resource_id: Optional[str] = None,
        source_kind: str = "resource",
        source_ref: Optional[str] = None,
    ) -> dict[str, Any]:
        """New active revision; each row is a dict that must contain every key column."""
        if not key_columns:
            raise ValueError("key_columns must not be empty")
        await self.get_agent(agent_id)
        if resource_id:
            await self.get_resource(resource_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.lookup:{agent_id}:{name}")
                rev = await conn.fetchval(
                    "SELECT COALESCE(MAX(revision), 0) + 1 FROM agents.lookup_table WHERE agent_id = $1::uuid AND name = $2",
                    agent_id, name,
                )
                await conn.execute(
                    "UPDATE agents.lookup_table SET status = 'superseded' WHERE agent_id = $1::uuid AND name = $2 AND status = 'active'",
                    agent_id, name,
                )
                lt = await conn.fetchrow(
                    "INSERT INTO agents.lookup_table (tenant_id, agent_id, resource_id, name, key_columns, source_kind, source_ref, revision) "
                    "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb,$6,$7,$8) RETURNING *",
                    self.tenant_id, agent_id, resource_id, name, _j(key_columns), source_kind, source_ref, rev,
                )
                for i, r in enumerate(rows):
                    missing = [k for k in key_columns if k not in r]
                    if missing:
                        raise ValueError(f"lookup row {i} lacks key column(s) {missing}")
                    await conn.execute(
                        "INSERT INTO agents.lookup_row (lookup_table_id, key_text, data, seq) VALUES ($1,$2,$3::jsonb,$4)",
                        lt["id"], _key_text(r[k] for k in key_columns), _j(r), i,
                    )
        return _row(lt)  # type: ignore[return-value]

    async def get_lookup_table(self, agent_id: str, name: str, revision: Optional[int] = None) -> Optional[dict[str, Any]]:
        """The ACTIVE revision of a lookup table, or a pinned ``revision``."""
        if revision is None:
            rec = await self._pool.fetchrow(
                "SELECT * FROM agents.lookup_table WHERE agent_id = $1::uuid AND name = $2 AND status = 'active' AND tenant_id = $3",
                agent_id, name, self.tenant_id,
            )
        else:
            rec = await self._pool.fetchrow(
                "SELECT * FROM agents.lookup_table WHERE agent_id = $1::uuid AND name = $2 AND revision = $3 AND tenant_id = $4",
                agent_id, name, revision, self.tenant_id,
            )
        return _row(rec)

    async def lookup(
        self, agent_id: str, table: str, key: Union[Any, list[Any]], *, revision: Optional[int] = None
    ) -> Optional[dict[str, Any]]:
        """Exact lookup in the ACTIVE revision (or a pinned ``revision``). Returns
        ``{revision, row}`` or None. Key matching is case-insensitive and trims whitespace."""
        keys = key if isinstance(key, (list, tuple)) else [key]
        rec = await self._pool.fetchrow(
            "SELECT t.revision, r.data FROM agents.lookup_table t JOIN agents.lookup_row r ON r.lookup_table_id = t.id "
            "WHERE t.agent_id = $1::uuid AND t.name = $2 AND t.tenant_id = $3 AND r.key_text = $4 "
            "AND (CASE WHEN $5::int IS NULL THEN t.status = 'active' ELSE t.revision = $5::int END) "
            "ORDER BY r.seq LIMIT 1",
            agent_id, table, self.tenant_id, _key_text(keys), revision,
        )
        if rec is None:
            return None
        out = _row(rec)
        return {"revision": out["revision"], "row": out["data"]}  # type: ignore[index]

    async def list_lookup_rows(
        self, agent_id: str, table: str, *, revision: Optional[int] = None, limit: int = 20000
    ) -> Optional[dict[str, Any]]:
        """All rows of the ACTIVE revision (or a pinned ``revision``) in import order, for the keyword search tool.
        Returns ``{revision, key_columns, rows: [data...]}`` or None when the table does not exist. Read-only."""
        t = await self.get_lookup_table(agent_id, table, revision)
        if t is None:
            return None
        recs = await self._pool.fetch(
            "SELECT data FROM agents.lookup_row WHERE lookup_table_id = $1::uuid ORDER BY seq LIMIT $2", t["id"], limit
        )
        return {"revision": t["revision"], "key_columns": t["key_columns"], "rows": [_row(r)["data"] for r in recs]}  # type: ignore[index]

    # ------------------------------------------------------------ test sets
    async def create_test_set(self, agent_id: str, *, name: str, description: str = "", created_by: Optional[str] = None) -> dict[str, Any]:
        await self.get_agent(agent_id)
        return _row(  # type: ignore[return-value]
            await self._pool.fetchrow(
                "INSERT INTO agents.test_set (tenant_id, agent_id, name, description, created_by) "
                "VALUES ($1,$2::uuid,$3,$4,$5) RETURNING *",
                self.tenant_id, agent_id, name, description, created_by,
            )
        )

    async def find_test_set(self, agent_id: str, name: str) -> Optional[dict[str, Any]]:
        return _row(await self._pool.fetchrow(
            "SELECT * FROM agents.test_set WHERE agent_id = $1::uuid AND name = $2 AND tenant_id = $3", agent_id, name, self.tenant_id))

    async def list_test_sets(self, agent_id: str) -> list[dict[str, Any]]:
        """The agent's test sets with their case counts, by name."""
        recs = await self._pool.fetch(
            "SELECT s.*, (SELECT count(*) FROM agents.test_case c WHERE c.test_set_id = s.id) AS case_count "
            "FROM agents.test_set s WHERE s.agent_id = $1::uuid AND s.tenant_id = $2 ORDER BY s.name", agent_id, self.tenant_id)
        return _rows(recs)

    async def get_test_set(self, test_set_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.test_set WHERE id = $1::uuid AND tenant_id = $2", test_set_id, self.tenant_id
        )
        if rec is None:
            raise NotFoundError(f"test set {test_set_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def add_test_case(
        self,
        test_set_id: str,
        *,
        name: str,
        inputs: Optional[dict[str, Any]] = None,
        expected_accepted: Optional[dict[str, Any]] = None,
        expected_raw: Optional[dict[str, Any]] = None,
        tags: Optional[list[str]] = None,
        split: str = "dev",
        source: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> dict[str, Any]:
        await self.get_test_set(test_set_id)
        return _row(  # type: ignore[return-value]
            await self._pool.fetchrow(
                "INSERT INTO agents.test_case (test_set_id, name, tags, inputs, expected_accepted, expected_raw, split, source, notes) "
                "VALUES ($1::uuid,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9) RETURNING *",
                test_set_id, name, tags or [], _j(inputs or {}), _j(expected_accepted), _j(expected_raw), split, source, notes,
            )
        )

    async def list_test_cases(self, test_set_id: str, *, split: Optional[str] = None) -> list[dict[str, Any]]:
        await self.get_test_set(test_set_id)
        if split:
            recs = await self._pool.fetch(
                "SELECT * FROM agents.test_case WHERE test_set_id = $1::uuid AND split = $2 ORDER BY name", test_set_id, split
            )
        else:
            recs = await self._pool.fetch(
                "SELECT * FROM agents.test_case WHERE test_set_id = $1::uuid ORDER BY name", test_set_id
            )
        return _rows(recs)

    # ----------------------------------------------------------------- runs
    async def create_run(
        self,
        agent_version_id: str,
        *,
        workflow_id: Optional[str] = None,
        instance_id: Optional[str] = None,
        activity_id: Optional[str] = None,
        attempt: int = 1,
        correlation_id: Optional[str] = None,
        input_refs: Optional[dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
        model_ref: Optional[str] = None,
    ) -> tuple[dict[str, Any], bool]:
        """Returns ``(run, created)``. With an idempotency key already stored, the
        existing run is returned and ``created`` is False."""
        await self.get_version(agent_version_id)
        rec = await self._pool.fetchrow(
            "INSERT INTO agents.run (tenant_id, agent_version_id, workflow_id, instance_id, activity_id, attempt, "
            "correlation_id, input_refs, idempotency_key, model_ref, status) "
            "VALUES ($1,$2::uuid,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,'running') "
            "ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING *",
            self.tenant_id, agent_version_id, workflow_id, instance_id, activity_id, attempt, correlation_id,
            _j(input_refs or {}), idempotency_key, model_ref,
        )
        if rec is not None:
            run = _row(rec)
            await self._audit_run_start(run)  # type: ignore[arg-type]
            return run, True  # type: ignore[return-value]
        existing = await self._pool.fetchrow(
            "SELECT * FROM agents.run WHERE tenant_id = $1 AND idempotency_key = $2", self.tenant_id, idempotency_key
        )
        return _row(existing), False  # type: ignore[return-value]

    async def finish_run(
        self,
        run_id: str,
        *,
        status: str,
        outcome: Optional[str] = None,
        output: Optional[dict[str, Any]] = None,
        error: Optional[str] = None,
        tokens_in: int = 0,
        tokens_out: int = 0,
        latency_ms: Optional[int] = None,
        resource_revisions: Optional[dict[str, Any]] = None,
        credits: Optional[float] = None,
    ) -> dict[str, Any]:
        """``credits``: what the run was charged (credits.py), for Audit & Logs and Live Monitoring; None when not charged here."""
        rec = await self._pool.fetchrow(
            "UPDATE agents.run SET status = $3, outcome = $4, output = $5::jsonb, error = $6, tokens_in = $7, tokens_out = $8, "
            "latency_ms = $9, resource_revisions = COALESCE($10::jsonb, resource_revisions), finished_at = now() "
            "WHERE id = $1::uuid AND tenant_id = $2 RETURNING *",
            run_id, self.tenant_id, status, outcome, _j(output), error[:2000] if error else None, tokens_in, tokens_out,
            latency_ms, _j(resource_revisions),
        )
        if rec is None:
            raise NotFoundError(f"run {run_id} not found")
        run = _row(rec)
        await self._audit_run_end(run, credits=credits)  # type: ignore[arg-type]
        return run  # type: ignore[return-value]

    # ------------------------------------------------------ Audit & Logs
    # Builder runs go to the tenant's activitylog."AuditOutbox" (app/audit/outbox.py): best effort, never fails a run.

    async def _audit_agent(self, agent_version_id: Any) -> tuple[str, Optional[str]]:
        rec = await self._pool.fetchrow(
            "SELECT a.name, v.number FROM agents.agent_version v JOIN agents.agent a ON a.id = v.agent_id WHERE v.id = $1::uuid",
            str(agent_version_id),
        )
        if rec is None:
            return "Agent", None
        return str(rec["name"] or "Agent")[:128], (f"v{rec['number']}" if rec["number"] is not None else None)

    @staticmethod
    def _audit_subject(run: dict[str, Any]) -> tuple[Optional[str], Optional[str]]:
        if run.get("instance_id"):
            return "ticket", str(run["instance_id"])
        return None, None

    @staticmethod
    def _audit_test(run: dict[str, Any]) -> Optional[str]:
        """'evaluation' (a test set run), 'try' (Try it) or 'test' for a run on sample data, not on a ticket; None for real work.
        Test runs are kept out of Live Monitoring's numbers and named as tests in Audit & Logs."""
        corr = str(run.get("correlation_id") or "")
        if corr.startswith("eval-"):
            return "evaluation"
        if corr.startswith("try-"):
            return "try"
        refs = run.get("input_refs")
        if isinstance(refs, str):
            try:
                refs = json.loads(refs)
            except ValueError:
                refs = None
        source = refs.get("source") if isinstance(refs, dict) else None
        if isinstance(source, dict) and source.get("kind") == "test":
            return "try" if source.get("node") == "try" else "test"
        return None

    @classmethod
    def _audit_trigger(cls, run: dict[str, Any]) -> str:
        if cls._audit_test(run):
            return "test"
        return "workflow" if run.get("workflow_id") else "api"

    @staticmethod
    def _audit_title(agent: str, outcome: str, has_ticket: bool, ticket_no: Optional[str], test: Optional[str]) -> str:
        """The line in Audit & Logs. A test run says so (it has no ticket); real work names its ticket."""
        if test:
            what = {"evaluation": "test case", "try": "Try it run"}.get(test, "test run")
            done = f"{agent} answered in Try it" if test == "try" else f"{agent} answered a {what}"
            return {"review": f"{agent} {what} sent for review", "failed": f"{agent} {what} failed"}.get(outcome, done)
        if not has_ticket:
            return {"review": f"{agent} sent the work for review", "failed": f"{agent} failed"}.get(outcome, f"{agent} finished")
        on = f"ticket {ticket_no}" if ticket_no else "a ticket"
        return {"review": f"{agent} sent {on} for review", "failed": f"{agent} failed on {on}"}.get(outcome, f"{agent} finished {on}")

    async def _audit_ticket(self, run: dict[str, Any]) -> tuple[Optional[str], Optional[dict[str, str]]]:
        """The ticket's request number (what people see, not its id) and where to open it, for Audit & Logs."""
        instance_id, workflow_id = run.get("instance_id"), run.get("workflow_id")
        if not instance_id:
            return None, None
        link = {"instance_id": str(instance_id)} | ({"workflow_id": str(workflow_id)} if workflow_id else {})
        suffix = str(workflow_id or "").replace("-", "").lower()[:8]
        if len(suffix) != 8 or any(c not in "0123456789abcdef" for c in suffix):
            return None, link
        try:
            table = await self._pool.fetchval("SELECT to_regclass($1)::text", f"workflow.workflow_instances_{suffix}")
            if not table:
                return None, link
            number = await self._pool.fetchval(
                f"SELECT reference_number FROM workflow.workflow_instances_{suffix} WHERE CAST(id AS text) = $1",
                str(instance_id),
            )
        except Exception:  # noqa: BLE001 - no number: the log says "a ticket"
            return None, link
        number = str(number).strip() if number is not None else ""
        return (number[:128] or None), link

    async def _audit_run_start(self, run: dict[str, Any]) -> None:
        from app.audit import outbox
        from app.control import agent_request_log

        if not outbox.enabled():
            return
        try:
            # Inside a /chat run: this run's own rows stand for it, so the chat run writes none.
            chat_run = agent_request_log.current()
            if chat_run is not None:
                chat_run.audit_handled = True
            agent, version = await self._audit_agent(run.get("agent_version_id"))
            subject_type, subject_id = self._audit_subject(run)
            await outbox.add(self._pool, outbox.run_start(
                run_id=run["id"], agent=agent, agent_kind="builder", agent_version=version,
                started_at=run.get("started_at"), trigger_type=self._audit_trigger(run),
                subject_type=subject_type, subject_id=subject_id, model=run.get("model_ref"),
                context={"correlation_id": run.get("correlation_id")} if run.get("correlation_id") else None,
            ))
        except Exception:  # noqa: BLE001 - the audit trail never fails a run
            return

    async def _audit_step(self, run_id: str, step: dict[str, Any]) -> None:
        from app.audit import outbox

        if not outbox.enabled():
            return
        try:
            run = await self.get_run(run_id)
            agent, _ = await self._audit_agent(run.get("agent_version_id"))
            response = step.get("response") if isinstance(step.get("response"), dict) else {}
            request = step.get("request") if isinstance(step.get("request"), dict) else {}
            kind = str(step.get("kind") or "step")
            tool = request.get("tool") or request.get("name")
            name = (f"Tool: {tool}" if kind == "tool_call" and tool
                    else {"model_call": "AI call", "tool_call": "Tool call", "validator": "Check result",
                          "repair": "Fix result"}.get(kind, kind))
            seq = int(step.get("seq") or 0)
            summary, status, evidence = self._audit_step_view(kind, str(tool or ""), response, request)
            await outbox.add(self._pool, outbox.step(
                run_id=run_id, agent=agent, seq=seq, name=str(name)[:256], summary=summary, evidence=evidence,
                status=status, started_at=run.get("started_at"),
                duration_ms=step.get("ms"), input_tokens=step.get("tokens_in") or None,
                output_tokens=step.get("tokens_out") or None,
                step_id=uuid.uuid5(uuid.UUID(str(run_id)), f"step:{seq}"),
            ))
        except Exception:  # noqa: BLE001
            return

    @staticmethod
    def _audit_step_summary(kind: str, response: dict[str, Any]) -> Optional[str]:
        """One short line a customer can read under a step: what a tool found, or why it failed."""
        if kind != "tool_call":
            return None
        error = response.get("error")
        if error:
            text = str(error).strip().splitlines()[0] if str(error).strip() else ""
            if "timeout" in text.lower() or "timed out" in text.lower():
                return "Did not answer in time"
            return text[:160] or "Did not work"
        for key in ("page_count", "pages"):
            if isinstance(response.get(key), int):
                n = response[key]
                return f"{n} page" + ("" if n == 1 else "s")
        if response.get("found") is False:
            return "Nothing matching was found"
        for key, value in response.items():
            if isinstance(value, list) and key not in ("issues", "warnings", "errors"):
                words = key.replace("_", " ")
                if not value:
                    return f"No {words} found"
                return f"{len(value)} {words[:-1] if len(value) == 1 and words.endswith('s') else words} found"
        return None

    @staticmethod
    def _problems(items: Any) -> list[str]:
        """The messages of validator issues / submit errors, as people read them."""
        out: list[str] = []
        for i in items if isinstance(items, list) else []:
            text = str(i.get("message") or i.get("msg") or "").strip() if isinstance(i, dict) else str(i or "").strip()
            if text:
                out.append(text[:300])
        return out

    @staticmethod
    def _audit_search_view(tool: str, args: dict[str, Any], response: dict[str, Any]) -> Optional[tuple[str, Any]]:
        """What a ticket or master search looked for and what it found, in the customer's own field names and values:
        "2 earlier tickets have Invoice Number INV-1043: REQ-12, REQ-18", "PO Number 90004 is in PO Master". None when
        the step has no search to describe (an error, other tools)."""
        from app.agent_builder.step_sentences import _clip

        if response.get("error") or response.get("ok") is False:
            return None
        match = args.get("match") if isinstance(args.get("match"), dict) else {}
        pairs = [(_clip(k, 40), _clip(v)) for k, v in match.items()]
        what = " and ".join(f"{k} {v}" for k, v in pairs if k and v)
        if not what:
            return None
        source = _clip(args.get("source"))
        if tool == "search_tickets":
            if response.get("note"):
                return "A test run has no ticket, so there were no earlier tickets to compare", None
            tickets = [t for t in response.get("tickets") or [] if isinstance(t, dict)]
            if not tickets:
                return f"No earlier ticket has {what}", None
            numbers = [str(t.get("ticket")) for t in tickets if t.get("ticket")]
            n = len(tickets)
            head = f"{n} earlier ticket{'s have' if n != 1 else ' has'} {what}" + (" (and more)" if response.get("more") else "")
            listed = f": {', '.join(numbers[:5])}" + ("…" if len(numbers) > 5 else "") if numbers else ""
            evidence = [f"{t.get('ticket') or 'Ticket'}" + (f" ({t['status']})" if t.get("status") else "")
                        for t in tickets[:10]]
            return head + listed, {"tickets": evidence}
        if tool == "find_record":
            where = f" in {source}" if source else ""
            records = [r for r in response.get("records") or [] if isinstance(r, dict)]
            if not records:
                return f"No entry with {what}{where or ' in the master list'}", None
            first = {k: v for k, v in records[0].items() if k != "record_id" and isinstance(v, (str, int, float))}
            shown = [f"{_clip(k, 40)}: {_clip(v)}" for k, v in list(first.items())[:6]]
            more = f" ({len(records)} matching entries)" if len(records) > 1 else ""
            return f"Found {what}{where}{more}", ({"entry": shown} if shown else None)
        return None

    @classmethod
    def _audit_step_view(cls, kind: str, tool: str, response: dict[str, Any],
                         request: Optional[dict[str, Any]] = None) -> tuple[Optional[str], str, Any]:
        """(summary, status, evidence) of one step for Audit & Logs. The answer, its check and its fix say what was
        found and fixed ("1 problem found: Total does not match the PO lines"), and a search says what it looked for
        and found, not just that they happened."""
        def plural(n: int, word: str) -> str:
            return f"{n} {word}" + ("" if n == 1 else "s")

        if kind == "tool_call" and tool in ("search_tickets", "find_record"):
            args = (request or {}).get("arguments")
            seen = cls._audit_search_view(tool, args if isinstance(args, dict) else {}, response)
            if seen:
                return seen[0][:2000], "done", seen[1]

        if kind == "validator":
            issues = response.get("issues") if isinstance(response.get("issues"), list) else []
            errors = cls._problems([i for i in issues if not isinstance(i, dict) or i.get("severity") != "warn"])
            warns = cls._problems([i for i in issues if isinstance(i, dict) and i.get("severity") == "warn"])
            if errors and not response.get("accepted"):
                return (f"{plural(len(errors), 'problem')} found: {errors[0]}"[:2000], "review",
                        {"problems": errors[:10], **({"warnings": warns[:10]} if warns else {})})
            if warns:
                return f"Passed, with {plural(len(warns), 'warning')}: {warns[0]}"[:2000], "done", {"warnings": warns[:10]}
            return "All checks passed", "done", None
        if kind == "repair":
            errors = cls._problems(response.get("errors"))
            if errors:
                return f"Sent back to fix: {errors[0]}"[:2000], "done", {"to_fix": errors[:10]}
            return "Sent back to fix", "done", None
        if kind == "tool_call" and tool == "submit_output" and not response.get("error"):
            errors = cls._problems(response.get("errors"))
            if errors:
                return f"{plural(len(errors), 'problem')} in this answer: {errors[0]}"[:2000], "review", {"problems": errors[:10]}
            return "Answer accepted", "done", None
        return cls._audit_step_summary(kind, response), "failed" if response.get("error") else "done", None

    async def _audit_run_end(self, run: dict[str, Any], credits: Optional[float] = None) -> None:
        from app.audit import outbox

        if not outbox.enabled():
            return
        try:
            agent, version = await self._audit_agent(run.get("agent_version_id"))
            status = str(run.get("status") or "")
            outcome = {"succeeded": "finished", "review": "review"}.get(status, "failed")
            error = str(run.get("error") or "").strip() or None
            reason = run.get("outcome") if outcome == "review" else (error.split(":", 1)[0] if error and outcome == "failed" else None)
            subject_type, subject_id = self._audit_subject(run)
            ticket_no, ticket_link = await self._audit_ticket(run)
            test = self._audit_test(run)
            context = ({"correlation_id": run["correlation_id"]} if run.get("correlation_id") else {}) | (ticket_link or {}) \
                | ({"test": test} if test else {})
            rows = [outbox.run_end(
                run_id=run["id"], agent=agent, agent_kind="builder", agent_version=version,
                started_at=run.get("started_at"), finished_at=run.get("finished_at"), outcome=outcome,
                outcome_reason=str(reason) if reason else None, duration_ms=run.get("latency_ms"),
                model=run.get("model_ref"), input_tokens=run.get("tokens_in") or None,
                output_tokens=run.get("tokens_out") or None, credits=credits,
                error_code=(error.split(":", 1)[0][:64] if error and outcome == "failed" else None),
                trigger_type=self._audit_trigger(run),
                subject_type=subject_type, subject_id=subject_id, subject_name=ticket_no,
                context=context or None,
            )]
            title = self._audit_title(agent, outcome, bool(subject_id), ticket_no, test)
            rows.append(outbox.event(
                category="agent", action=f"agent.run_{outcome}", title=title, result=outbox.result_for(outcome),
                severity="warning" if outcome == "failed" and not test else "info", actor_name=agent, agent=agent,
                agent_kind="builder", run_id=run["id"], target_type=subject_type, target_id=subject_id,
                target_name=ticket_no, context=(ticket_link or {}) | ({"test": test} if test else {}) or None,
                correlation_id=run.get("correlation_id"), created_at=run.get("finished_at"),
            ))
            await outbox.add_many(self._pool, rows)
        except Exception:  # noqa: BLE001
            return

    async def get_run(self, run_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "SELECT * FROM agents.run WHERE id = $1::uuid AND tenant_id = $2", run_id, self.tenant_id
        )
        if rec is None:
            raise NotFoundError(f"run {run_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def add_run_step(
        self,
        run_id: str,
        *,
        kind: str,
        request: Optional[dict[str, Any]] = None,
        response: Optional[dict[str, Any]] = None,
        tokens_in: int = 0,
        tokens_out: int = 0,
        ms: Optional[int] = None,
    ) -> dict[str, Any]:
        await self.get_run(run_id)
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.run:{run_id}")
                seq = await conn.fetchval(
                    "SELECT COALESCE(MAX(seq), 0) + 1 FROM agents.run_step WHERE run_id = $1::uuid", run_id
                )
                rec = await conn.fetchrow(
                    "INSERT INTO agents.run_step (run_id, seq, kind, request, response, tokens_in, tokens_out, ms) "
                    "VALUES ($1::uuid,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8) RETURNING *",
                    run_id, seq, kind, _j(request), _j(response), tokens_in, tokens_out, ms,
                )
        step = _row(rec)
        await self._audit_step(run_id, step)  # type: ignore[arg-type]
        return step  # type: ignore[return-value]

    async def list_run_steps(self, run_id: str) -> list[dict[str, Any]]:
        await self.get_run(run_id)
        return _rows(await self._pool.fetch("SELECT * FROM agents.run_step WHERE run_id = $1::uuid ORDER BY seq", run_id))

    async def list_runs(
        self, *, agent_id: Optional[str] = None, version_id: Optional[str] = None, status: Optional[str] = None,
        outcome: Optional[str] = None, limit: int = 50, before: Optional[tuple[Any, str]] = None,
        instance_id: Optional[str] = None, activity_id: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        """Run summaries (no output, no steps), newest first, tenant-scoped. ``before`` is a ``(started_at, run_id)`` keyset
        cursor: only runs older than it are returned."""
        args: list[Any] = [self.tenant_id]
        where = ["r.tenant_id = $1"]

        def add(sql: str, value: Any) -> None:
            args.append(value)
            where.append(sql.replace("?", f"${len(args)}"))

        if agent_id:
            add("a.id = ?::uuid", agent_id)
        if version_id:
            add("r.agent_version_id = ?::uuid", version_id)
        if status:
            add("r.status = ?", status)
        if outcome:
            add("r.outcome = ?", outcome)
        if instance_id:  # one ticket's runs (the ticket's live progress); run_instance_idx
            add("r.instance_id = ?", instance_id)
        if activity_id:
            add("r.activity_id = ?", activity_id)
        if before is not None:
            args.extend([before[0], before[1]])
            where.append(f"(r.started_at, r.id) < (${len(args) - 1}::timestamptz, ${len(args)}::uuid)")
        args.append(max(1, min(int(limit), 200)))
        recs = await self._pool.fetch(
            "SELECT r.id, r.status, r.outcome, r.started_at, r.finished_at, r.model_ref, r.tokens_in, r.tokens_out, r.latency_ms, "
            "r.correlation_id, r.workflow_id, r.instance_id, r.activity_id, r.attempt, a.slug AS agent, a.id AS agent_id, "
            "r.input_refs->>'actor' AS actor, r.input_refs->'source'->>'kind' AS source_kind, "
            "v.number AS agent_version, v.id AS agent_version_id "
            "FROM agents.run r JOIN agents.agent_version v ON v.id = r.agent_version_id JOIN agents.agent a ON a.id = v.agent_id "
            f"WHERE {' AND '.join(where)} ORDER BY r.started_at DESC, r.id DESC LIMIT ${len(args)}",
            *args,
        )
        return _rows(recs)

    async def run_stats(self, *, stale_after_s: int = 3600) -> dict[str, Any]:
        """Counts for health: runs by status, and runs still 'running' longer than ``stale_after_s`` (likely orphaned)."""
        recs = await self._pool.fetch("SELECT status, count(*) AS n FROM agents.run WHERE tenant_id = $1 GROUP BY status", self.tenant_id)
        stale = await self._pool.fetchval(
            "SELECT count(*) FROM agents.run WHERE tenant_id = $1 AND status IN ('running','queued') "
            "AND started_at < now() - make_interval(secs => $2)", self.tenant_id, float(stale_after_s))
        return {"by_status": {r["status"]: int(r["n"]) for r in recs}, "stale_running": int(stale or 0)}

    # ---------------------------------------------------------------- evals
    async def create_eval_run(
        self, agent_version_id: str, test_set_id: str, *, repeat_n: int = 1, summary: Optional[dict[str, Any]] = None
    ) -> dict[str, Any]:
        """``summary`` is the initial JSON (the evaluation runner records its settings and holdout opens there)."""
        await self.get_version(agent_version_id)
        await self.get_test_set(test_set_id)
        return _row(  # type: ignore[return-value]
            await self._pool.fetchrow(
                "INSERT INTO agents.eval_run (tenant_id, agent_version_id, test_set_id, repeat_n, summary) "
                "VALUES ($1,$2::uuid,$3::uuid,$4,$5::jsonb) RETURNING *",
                self.tenant_id, agent_version_id, test_set_id, repeat_n, _j(summary or {}),
            )
        )

    async def get_eval_run(self, eval_run_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow("SELECT * FROM agents.eval_run WHERE id = $1::uuid AND tenant_id = $2", eval_run_id, self.tenant_id)
        if rec is None:
            raise NotFoundError(f"eval run {eval_run_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def set_publish_policy(self, agent_id: str, policy: dict[str, Any], *, actor: str) -> dict[str, Any]:
        """Replace the agent's publish thresholds; who/when is stored inside the policy."""
        await self.get_agent(agent_id)
        doc = {"min_critical_pass_rate": policy.get("min_critical_pass_rate"), "min_overall_match": policy.get("min_overall_match"),
               "updated_by": actor, "updated_at": datetime.now(timezone.utc).isoformat()}
        rec = await self._pool.fetchrow(
            "UPDATE agents.agent SET publish_policy = $3::jsonb, updated_at = now() WHERE id = $1::uuid AND tenant_id = $2 RETURNING publish_policy",
            agent_id, self.tenant_id, _j(doc))
        return _row(rec)["publish_policy"]  # type: ignore[index]

    async def list_eval_runs_for_version(self, version_id: str, *, limit: int = 20) -> list[dict[str, Any]]:
        await self.get_version(version_id)
        return _rows(await self._pool.fetch(
            "SELECT * FROM agents.eval_run WHERE tenant_id = $1 AND agent_version_id = $2::uuid "
            "ORDER BY started_at DESC, id DESC LIMIT $3", self.tenant_id, version_id, max(1, min(limit, 100))))

    async def abandon_stale_runs(self, older_than_s: float, *, limit: int = 200, engine_older_than_s: Optional[float] = None) -> list[str]:
        """Mark runs still running/queued after ``older_than_s`` seconds as failed ('abandoned'). Runs the workflow engine created
        (``input_refs.actor_role = workflow_engine``) use ``engine_older_than_s`` when given: a ticket waits on them. Safe with several
        instances: rows are claimed with FOR UPDATE SKIP LOCKED, so each stale run is handled exactly once. Returns the run ids."""
        limit_s = float(engine_older_than_s if engine_older_than_s is not None else older_than_s)
        recs = await self._pool.fetch(
            "WITH stale AS (SELECT id, CASE WHEN input_refs->>'actor_role' = 'workflow_engine' THEN $4::float8 ELSE $2::float8 END AS lim "
            "FROM agents.run WHERE tenant_id = $1 AND status IN ('running','queued') "
            "AND started_at < now() - make_interval(secs => CASE WHEN input_refs->>'actor_role' = 'workflow_engine' THEN $4::float8 ELSE $2::float8 END) "
            "ORDER BY started_at LIMIT $3 FOR UPDATE SKIP LOCKED) "
            "UPDATE agents.run r SET status = 'failed', finished_at = now(), "
            "error = 'abandoned: no result was recorded within ' || stale.lim::int || ' seconds; the service that started the run most likely stopped' "
            "FROM stale WHERE r.id = stale.id RETURNING r.id",
            self.tenant_id, float(older_than_s), max(1, limit), limit_s)
        return [str(r["id"]) for r in recs]

    async def list_eval_runs(self, test_set_id: str) -> list[dict[str, Any]]:
        await self.get_test_set(test_set_id)
        return _rows(await self._pool.fetch(
            "SELECT * FROM agents.eval_run WHERE test_set_id = $1::uuid AND tenant_id = $2 ORDER BY started_at, id", test_set_id, self.tenant_id))

    async def add_eval_result(
        self,
        eval_run_id: str,
        *,
        case_id: str,
        run_id: Optional[str] = None,
        repeat_index: int = 0,
        scores: Optional[dict[str, Any]] = None,
        passed: Optional[bool] = None,
        diff: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        owned = await self._pool.fetchval(
            "SELECT 1 FROM agents.eval_run WHERE id = $1::uuid AND tenant_id = $2", eval_run_id, self.tenant_id
        )
        if not owned:
            raise NotFoundError(f"eval run {eval_run_id} not found")
        return _row(  # type: ignore[return-value]
            await self._pool.fetchrow(
                "INSERT INTO agents.eval_result (eval_run_id, run_id, case_id, repeat_index, scores, passed, diff) "
                "VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5::jsonb,$6,$7::jsonb) RETURNING *",
                eval_run_id, run_id, case_id, repeat_index, _j(scores or {}), passed, _j(diff),
            )
        )

    async def finish_eval_run(self, eval_run_id: str, *, status: str = "completed", summary: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            "UPDATE agents.eval_run SET status = $3, summary = $4::jsonb, finished_at = now() "
            "WHERE id = $1::uuid AND tenant_id = $2 RETURNING *",
            eval_run_id, self.tenant_id, status, _j(summary or {}),
        )
        if rec is None:
            raise NotFoundError(f"eval run {eval_run_id} not found")
        return _row(rec)  # type: ignore[return-value]

    async def list_eval_results(self, eval_run_id: str) -> list[dict[str, Any]]:
        return _rows(
            await self._pool.fetch(
                "SELECT r.* FROM agents.eval_result r JOIN agents.eval_run e ON e.id = r.eval_run_id "
                "WHERE r.eval_run_id = $1::uuid AND e.tenant_id = $2 ORDER BY r.repeat_index, r.id",
                eval_run_id, self.tenant_id,
            )
        )

    # -------------------------------------------------------- number series
    async def create_number_series(
        self, *, name: str, format: str = "{seq}", start_value: int = 1, reset: str = "never"
    ) -> dict[str, Any]:
        """Stub: stores the definition only. Allocation arrives with the number-series service."""
        return _row(  # type: ignore[return-value]
            await self._pool.fetchrow(
                "INSERT INTO agents.number_series (tenant_id, name, format, start_value, next_value, reset) "
                "VALUES ($1,$2,$3,$4,$4,$5) RETURNING *",
                self.tenant_id, name, format, start_value, reset,
            )
        )

    async def get_number_series(self, name: str) -> Optional[dict[str, Any]]:
        return _row(
            await self._pool.fetchrow(
                "SELECT * FROM agents.number_series WHERE tenant_id = $1 AND name = $2", self.tenant_id, name
            )
        )
