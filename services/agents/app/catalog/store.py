"""Postgres persistence for catalog_agents / catalog_models / catalog_tenant_models."""
from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Protocol

from app.catalog.defaults import BUILTIN_AGENTS, RESERVED_SLUGS
from app.catalog import key_seal
from app.llm.model_presets import resolve_api_base, resolve_api_key

logger = logging.getLogger("orchestrator.catalog")

_MIGRATIONS = (
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0005_create_catalog_tables.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0006_create_catalog_tenant_agent_models.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0007_add_agent_default_model.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0008_create_agent_pack_tables.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0009_create_ap_pipeline_tables.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0012_add_catalog_fallback2_model.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0014_add_catalog_model_api_style.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0015_create_prompt_agent_prompt.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0016_add_catalog_model_capabilities.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0017_create_catalog_system_agent_models.sql",
    Path(__file__).resolve().parents[2] / "db" / "migrations" / "0018_create_catalog_own_models.sql",
)
CAPABILITIES = ("text", "vision", "tools", "json")
API_STYLES = ("chat", "responses")
REASONING_EFFORTS = ("none", "low", "medium", "high")
# Preset ids include dots (gpt-4.1-nano). Letters, digits, dots, hyphens, underscores.
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")


class CatalogStoreUnavailableError(Exception):
    """Raised when a catalog read/write against Postgres fails."""


class CatalogConflictError(Exception):
    """Raised when a slug or tenant_id already exists."""


class DBExecutor(Protocol):
    async def execute(self, query: str, *args: Any) -> Any: ...
    async def fetch(self, query: str, *args: Any) -> list[Any]: ...
    async def fetchrow(self, query: str, *args: Any) -> Any: ...


def _row_get(row: Any, key: str) -> Any:
    if row is None:
        return None
    if isinstance(row, dict):
        return row.get(key)
    return row[key]


def _as_str_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, list):
        return [str(v) for v in value]
    if isinstance(value, tuple):
        return [str(v) for v in value]
    return [str(value)]


def normalize_slug(raw: str) -> str:
    slug = (raw or "").strip().lower()
    if not slug or not _SLUG_RE.match(slug):
        raise ValueError("slug must be lowercase letters, digits, dots, hyphens, or underscores (1–64 chars).")
    return slug


def agent_builder_model_key(agent_id: str) -> str:
    """``catalog_tenant_agent_models.agent_slug`` of one Agent Builder agent. By id, not slug: a new agent that reuses the slug of a
    deleted one must not inherit its model. The ``:`` can never be part of a catalog agent slug, so the two kinds cannot collide."""
    return f"agent-builder:{uuid.UUID(str(agent_id))}"


def _public_agent(row: Any) -> dict[str, Any]:
    return {
        "id": str(_row_get(row, "id")),
        "slug": _row_get(row, "slug"),
        "name": _row_get(row, "name"),
        "description": _row_get(row, "description") or "",
        "kind": _row_get(row, "kind"),
        "enabled": bool(_row_get(row, "enabled")),
        "system_prompt": _row_get(row, "system_prompt"),
        "trigger_phrases": _as_str_list(_row_get(row, "trigger_phrases")),
        "created_at": _fmt_dt(_row_get(row, "created_at")),
        "updated_at": _fmt_dt(_row_get(row, "updated_at")),
    }


def _fmt_dt(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    return str(value)


def _key_last4(api_key: Optional[str]) -> Optional[str]:
    if not api_key:
        return None
    return api_key[-4:] if len(api_key) >= 4 else api_key


def _public_model(row: Any) -> dict[str, Any]:
    stored = _row_get(row, "api_key") or ""
    api_key = key_seal.open_key(stored, str(_row_get(row, "id")))
    return {
        "id": str(_row_get(row, "id")),
        "slug": _row_get(row, "slug"),
        "label": _row_get(row, "label"),
        "model": _row_get(row, "model"),
        "api_base": _row_get(row, "api_base") or "",
        "api_version": _row_get(row, "api_version") or None,
        "region": _row_get(row, "region"),
        "model_version": _row_get(row, "model_version"),
        "api_style": _row_get(row, "api_style") or "chat",
        "reasoning_effort": _row_get(row, "reasoning_effort") or None,
        "enabled": bool(_row_get(row, "enabled")),
        "sort_order": int(_row_get(row, "sort_order") or 0),
        "has_api_key": bool(stored),
        "api_key_last4": _key_last4(api_key),
        "key_encrypted": key_seal.is_sealed(stored),
        "created_at": _fmt_dt(_row_get(row, "created_at")),
        "updated_at": _fmt_dt(_row_get(row, "updated_at")),
    }


def _internal_preset(row: Any) -> dict[str, Any]:
    """Preset dict for model_presets cache — includes api_key, never sent on the wire."""
    return {
        "id": _row_get(row, "slug"),
        "label": _row_get(row, "label"),
        "model": _row_get(row, "model"),
        "model_version": _row_get(row, "model_version"),
        "region": _row_get(row, "region"),
        "api_base": _row_get(row, "api_base") or "",
        "api_key": key_seal.open_key(_row_get(row, "api_key") or "", str(_row_get(row, "id"))),
        "api_version": _row_get(row, "api_version") or "",
        "api_style": _row_get(row, "api_style") or "chat",
        "reasoning_effort": _row_get(row, "reasoning_effort") or None,
    }


def validate_api_style(value: Optional[str]) -> str:
    style = (value or "chat").strip().lower()
    if style not in API_STYLES:
        raise ValueError(f"api_style must be one of: {', '.join(API_STYLES)}.")
    return style


def validate_reasoning_effort(value: Optional[str]) -> Optional[str]:
    effort = (value or "").strip().lower()
    if not effort:
        return None
    if effort not in REASONING_EFFORTS:
        raise ValueError(f"reasoning_effort must be one of: {', '.join(REASONING_EFFORTS)}.")
    return effort


def _split_sql(sql: str) -> list[str]:
    statements: list[str] = []
    buf: list[str] = []
    for raw_line in sql.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("--"):
            continue
        buf.append(raw_line)
        if line.endswith(";"):
            stmt = "\n".join(buf).strip().rstrip(";")
            if stmt:
                statements.append(stmt)
            buf = []
    tail = "\n".join(buf).strip().rstrip(";")
    if tail:
        statements.append(tail)
    return statements


class CatalogStore:
    def __init__(self, db: DBExecutor):
        self._db = db

    async def fetch_tenant_connection_string(self, tenant_id: str) -> Optional[str]:
        """Read catalog.Tenants.ConnectionString via the same asyncpg pool as Catalog UI."""
        tid = (tenant_id or "").strip()
        if not tid:
            return None
        queries = (
            """
            SELECT "ConnectionString" AS connection_string
            FROM catalog."Tenants"
            WHERE "Id" = $1::uuid
              AND coalesce("IsActive", true) = true
            LIMIT 1
            """,
            """
            SELECT "ConnectionString" AS connection_string
            FROM catalog."Tenants"
            WHERE replace(lower("Id"::text), '-', '') = replace(lower($1::text), '-', '')
            LIMIT 1
            """,
        )
        for query in queries:
            try:
                row = await self._db.fetchrow(query, tid)
            except Exception as exc:
                logger.warning(
                    "catalog_tenant_cs_query_failed",
                    extra={"error_type": type(exc).__name__},
                )
                continue
            if not row:
                continue
            raw = _row_get(row, "connection_string")
            if raw is None:
                raw = _row_get(row, "ConnectionString")
            if raw is None and not isinstance(row, dict):
                try:
                    raw = row[0]
                except Exception:
                    raw = None
            text = str(raw or "").strip()
            if text:
                return text
        return None

    async def fetch_tenant_environment(self, tenant_id: str) -> Optional[str]:
        """Read catalog.Tenants.Environment ("live" or "sandbox"). None when unknown or the column is missing."""
        tid = (tenant_id or "").strip()
        if not tid:
            return None
        try:
            row = await self._db.fetchrow(
                """
                SELECT "Environment" AS environment
                FROM catalog."Tenants"
                WHERE replace(lower("Id"::text), '-', '') = replace(lower($1::text), '-', '')
                LIMIT 1
                """,
                tid,
            )
        except Exception as exc:
            logger.warning(
                "catalog_tenant_environment_failed",
                extra={"error_type": type(exc).__name__},
            )
            return None
        if not row:
            return None
        value = _row_get(row, "environment")
        if value is None:
            value = _row_get(row, "Environment")
        text = str(value or "").strip().lower()
        return text or None

    async def list_tenant_directory(self) -> list[dict[str, str]]:
        """Best-effort Name/Email lookup from ezofis catalog.Tenants.

        Used to label Catalog / Chat tenant pickers when Ezofis login list
        is empty or a saved catalog_tenant_models row only has a UUID.
        Returns [] when the table is missing or the query fails.
        """
        try:
            rows = await self._db.fetch(
                """
                SELECT "Id"::text AS id, "Name" AS name, "Email" AS email
                FROM catalog."Tenants"
                WHERE coalesce("IsActive", true) = true
                ORDER BY "Name" ASC NULLS LAST
                """
            )
        except Exception as exc:
            logger.warning(
                "catalog_tenant_directory_failed",
                extra={"error_type": type(exc).__name__},
            )
            return []
        out: list[dict[str, str]] = []
        for row in rows or []:
            tenant_id = str(_row_get(row, "id") or "").strip()
            if not tenant_id:
                continue
            name = str(_row_get(row, "name") or "").strip()
            email = str(_row_get(row, "email") or "").strip()
            display = name or email or tenant_id
            out.append({"id": tenant_id, "name": display, "email": email})
        return out

    async def connected_database(self) -> Optional[str]:
        try:
            row = await self._db.fetchrow("SELECT current_database() AS db")
        except Exception:
            return None
        if not row:
            return None
        value = _row_get(row, "db")
        return str(value) if value is not None else None

    async def _run(self, method: str, query: str, *args: Any) -> Any:
        try:
            fn = getattr(self._db, method)
            return await fn(query, *args)
        except CatalogStoreUnavailableError:
            raise
        except CatalogConflictError:
            raise
        except ValueError:
            raise
        except Exception as exc:
            logger.warning(
                "catalog_store_failed",
                extra={"error_type": type(exc).__name__, "error": str(exc)[:200]},
            )
            raise CatalogStoreUnavailableError("Catalog store is currently unavailable.") from exc

    async def ensure_schema(self) -> None:
        for migration in _MIGRATIONS:
            sql = migration.read_text(encoding="utf-8")
            for stmt in _split_sql(sql):
                await self._run("execute", stmt)

    async def get_prompt_agent_prompt(self, tenant_id: str, workflow_id: str, step: str) -> Optional[dict[str, Any]]:
        """The active Prompt agent prompt for this tenant, workflow and step, or None."""
        row = await self._run(
            "fetchrow",
            """
            SELECT prompt, model FROM prompt_agent_prompt
            WHERE lower(tenant_id) = lower($1) AND lower(workflow_id) = lower($2) AND lower(step) = lower($3) AND active
            ORDER BY updated_at DESC LIMIT 1
            """,
            tenant_id,
            workflow_id,
            step,
        )
        if row is None:
            return None
        return {"prompt": _row_get(row, "prompt"), "model": _row_get(row, "model")}

    async def save_prompt_agent_prompt(
        self, tenant_id: str, workflow_id: str, step: str, prompt: str, model: Optional[str] = None
    ) -> None:
        """Saves the active prompt for this tenant, workflow and step (updates it, or adds it when there is none)."""
        result = await self._run(
            "execute",
            """
            UPDATE prompt_agent_prompt SET prompt = $4, model = $5, updated_at = now()
            WHERE lower(tenant_id) = lower($1) AND lower(workflow_id) = lower($2) AND lower(step) = lower($3) AND active
            """,
            tenant_id, workflow_id, step, prompt, model,
        )
        if str(result).strip().endswith(" 0"):
            await self._run(
                "execute",
                "INSERT INTO prompt_agent_prompt (tenant_id, workflow_id, step, prompt, model) VALUES ($1, $2, lower($3), $4, $5)",
                tenant_id, workflow_id, step, prompt, model,
            )

    async def seed_defaults(self, presets: list[dict[str, Any]], settings: Any) -> None:
        now = datetime.now(timezone.utc)
        for agent in BUILTIN_AGENTS:
            agent_id = uuid.uuid4()
            await self._run(
                "execute",
                "INSERT INTO catalog_agents (id, slug, name, description, kind, enabled, system_prompt, trigger_phrases) "
                "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) "
                "ON CONFLICT (slug) DO UPDATE SET "
                "name = EXCLUDED.name, description = EXCLUDED.description, enabled = TRUE, updated_at = now()",
                agent_id,
                agent["slug"],
                agent["name"],
                agent["description"],
                "builtin",
                True,
                None,
                [],
            )
        _ = settings  # resolve_api_key/resolve_api_base read Settings via get_settings() (lru_cached)
        for index, preset in enumerate(presets):
            # Code-review finding #16 (and ultrareview reuse fix): reuse
            # the same literal-or-Settings resolution app/llm/model_presets
            # .py already defines for every other preset consumer
            # (list_presets_public, apply_preset, resolve_preset_overrides)
            # instead of hand-rolling a duplicate copy here that could
            # silently drift from it.
            seed_id = uuid.uuid4()
            api_key = key_seal.seal(resolve_api_key(preset) or "", str(seed_id))
            api_base = resolve_api_base(preset)
            await self._run(
                "execute",
                "INSERT INTO catalog_models (id, slug, label, model, api_base, api_key, api_version, region, model_version, enabled, sort_order, "
                "api_style, reasoning_effort) "
                "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) "
                # Existing rows keep every admin edit. The one exception: a preset that needs the Responses API fills in the style
                # and effort on a row that was never edited (updated_at = created_at) and still has the column defaults, so a row
                # seeded before these columns existed is corrected without overwriting a deliberate choice.
                "ON CONFLICT (slug) DO UPDATE SET api_style = EXCLUDED.api_style, "
                "reasoning_effort = COALESCE(catalog_models.reasoning_effort, EXCLUDED.reasoning_effort) "
                "WHERE EXCLUDED.api_style <> 'chat' AND catalog_models.api_style = 'chat' "
                "AND catalog_models.reasoning_effort IS NULL AND catalog_models.updated_at = catalog_models.created_at",
                seed_id,
                preset["id"],
                preset["label"],
                preset["model"],
                api_base,
                api_key,
                preset.get("api_version") or None,
                preset.get("region"),
                preset.get("model_version"),
                True,
                index,
                validate_api_style(preset.get("api_style")),
                validate_reasoning_effort(preset.get("reasoning_effort")),
            )
        _ = now  # timestamps come from DB defaults

    async def list_agents(self) -> list[dict[str, Any]]:
        rows = await self._run(
            "fetch",
            "SELECT id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at "
            "FROM catalog_agents ORDER BY kind ASC, name ASC",
        )
        return [_public_agent(row) for row in rows]

    async def get_agent_by_slug(self, slug: str) -> Optional[dict[str, Any]]:
        slug = (slug or "").strip()
        if not slug:
            return None
        row = await self._run(
            "fetchrow",
            "SELECT id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at "
            "FROM catalog_agents WHERE slug = $1",
            slug,
        )
        return _public_agent(row) if row else None

    async def get_enabled_custom(self, slug: str) -> Optional[dict[str, Any]]:
        row = await self._run(
            "fetchrow",
            "SELECT id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at "
            "FROM catalog_agents WHERE slug = $1 AND kind = 'custom' AND enabled = TRUE",
            slug,
        )
        return _public_agent(row) if row else None

    async def list_enabled_custom(self) -> list[dict[str, Any]]:
        rows = await self._run(
            "fetch",
            "SELECT id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at "
            "FROM catalog_agents WHERE kind = 'custom' AND enabled = TRUE ORDER BY name ASC",
        )
        return [_public_agent(row) for row in rows]

    async def create_custom_agent(
        self,
        *,
        slug: str,
        name: str,
        description: str = "",
        system_prompt: str,
        trigger_phrases: Optional[list[str]] = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        slug = normalize_slug(slug)
        if slug in RESERVED_SLUGS:
            raise ValueError(f"slug '{slug}' is reserved for a built-in agent.")
        name = (name or "").strip()
        if not name:
            raise ValueError("name is required.")
        prompt = (system_prompt or "").strip()
        if not prompt:
            raise ValueError("system_prompt is required for a custom agent.")
        phrases = [p.strip() for p in (trigger_phrases or []) if p and str(p).strip()]
        existing = await self._run(
            "fetchrow",
            "SELECT id FROM catalog_agents WHERE slug = $1",
            slug,
        )
        if existing:
            raise CatalogConflictError(f"An agent with slug '{slug}' already exists.")
        agent_id = uuid.uuid4()
        row = await self._run(
            "fetchrow",
            "INSERT INTO catalog_agents (id, slug, name, description, kind, enabled, system_prompt, trigger_phrases) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) "
            "RETURNING id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at",
            agent_id,
            slug,
            name,
            description or "",
            "custom",
            enabled,
            prompt,
            phrases,
        )
        return _public_agent(row)

    async def update_agent(
        self,
        agent_id: str,
        *,
        name: Optional[str] = None,
        description: Optional[str] = None,
        enabled: Optional[bool] = None,
        system_prompt: Optional[str] = None,
        trigger_phrases: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        row = await self._run(
            "fetchrow",
            "SELECT id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at "
            "FROM catalog_agents WHERE id = $1",
            uuid.UUID(str(agent_id)),
        )
        if row is None:
            raise KeyError("agent not found")
        kind = _row_get(row, "kind")
        new_name = _row_get(row, "name") if name is None else name.strip()
        if not new_name:
            raise ValueError("name is required.")
        new_description = _row_get(row, "description") if description is None else description
        new_enabled = bool(_row_get(row, "enabled") if enabled is None else enabled)
        new_prompt = _row_get(row, "system_prompt") if system_prompt is None else system_prompt
        new_phrases = _as_str_list(_row_get(row, "trigger_phrases") if trigger_phrases is None else trigger_phrases)
        if kind == "custom":
            if not (new_prompt or "").strip():
                raise ValueError("system_prompt is required for a custom agent.")
        else:
            # Built-ins stay enabled — disabling chat/ap breaks workflow and OCR callers.
            new_prompt = _row_get(row, "system_prompt")
            new_phrases = _as_str_list(_row_get(row, "trigger_phrases"))
            new_name = _row_get(row, "name")
            new_enabled = True
        updated = await self._run(
            "fetchrow",
            "UPDATE catalog_agents SET name = $1, description = $2, enabled = $3, system_prompt = $4, "
            "trigger_phrases = $5, updated_at = now() WHERE id = $6 "
            "RETURNING id, slug, name, description, kind, enabled, system_prompt, trigger_phrases, created_at, updated_at",
            new_name,
            new_description or "",
            new_enabled,
            new_prompt,
            [p.strip() for p in new_phrases if p and str(p).strip()],
            uuid.UUID(str(agent_id)),
        )
        return _public_agent(updated)

    async def delete_custom_agent(self, agent_id: str) -> None:
        row = await self._run(
            "fetchrow",
            "DELETE FROM catalog_agents WHERE id = $1 AND kind = 'custom' RETURNING id",
            uuid.UUID(str(agent_id)),
        )
        if row is None:
            raise KeyError("custom agent not found")

    async def list_models(self) -> list[dict[str, Any]]:
        rows = await self._run(
            "fetch",
            "SELECT id, slug, label, model, api_base, api_key, api_version, region, model_version, api_style, reasoning_effort, enabled, sort_order, created_at, updated_at "
            "FROM catalog_models ORDER BY sort_order ASC, label ASC",
        )
        return [_public_model(row) for row in rows]

    async def list_model_presets_internal(self) -> list[dict[str, Any]]:
        rows = await self._run(
            "fetch",
            "SELECT id, slug, label, model, api_base, api_key, api_version, region, model_version, api_style, reasoning_effort, enabled, sort_order, created_at, updated_at "
            "FROM catalog_models WHERE enabled = TRUE ORDER BY sort_order ASC, label ASC",
        )
        return [_internal_preset(row) for row in rows]

    async def create_model(
        self,
        *,
        slug: str,
        label: str,
        model: str,
        api_base: str = "",
        api_key: str = "",
        api_version: Optional[str] = None,
        region: Optional[str] = None,
        model_version: Optional[str] = None,
        api_style: str = "chat",
        reasoning_effort: Optional[str] = None,
        enabled: bool = True,
        sort_order: int = 100,
    ) -> dict[str, Any]:
        slug = normalize_slug(slug)
        api_style = validate_api_style(api_style)
        reasoning_effort = validate_reasoning_effort(reasoning_effort)
        label = (label or "").strip()
        model = (model or "").strip()
        if not label:
            raise ValueError("label is required.")
        if not model:
            raise ValueError("model is required.")
        existing = await self._run(
            "fetchrow",
            "SELECT id FROM catalog_models WHERE slug = $1",
            slug,
        )
        if existing:
            raise CatalogConflictError(f"A model with slug '{slug}' already exists.")
        new_id = uuid.uuid4()
        row = await self._run(
            "fetchrow",
            "INSERT INTO catalog_models (id, slug, label, model, api_base, api_key, api_version, region, model_version, enabled, sort_order, "
            "api_style, reasoning_effort) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) "
            "RETURNING id, slug, label, model, api_base, api_key, api_version, region, model_version, api_style, reasoning_effort, enabled, sort_order, created_at, updated_at",
            new_id,
            slug,
            label,
            model,
            api_base or "",
            key_seal.seal(api_key or "", str(new_id)),
            api_version or None,
            region or None,
            model_version or None,
            enabled,
            sort_order,
            api_style,
            reasoning_effort,
        )
        return _public_model(row)

    async def update_model(
        self,
        model_id: str,
        *,
        label: Optional[str] = None,
        model: Optional[str] = None,
        api_base: Optional[str] = None,
        api_key: Optional[str] = None,
        api_version: Optional[str] = None,
        region: Optional[str] = None,
        model_version: Optional[str] = None,
        enabled: Optional[bool] = None,
        sort_order: Optional[int] = None,
        api_style: Optional[str] = None,
        reasoning_effort: Optional[str] = None,
        clear_api_version: bool = False,
        clear_reasoning_effort: bool = False,
    ) -> dict[str, Any]:
        row = await self._run(
            "fetchrow",
            "SELECT id, slug, label, model, api_base, api_key, api_version, region, model_version, api_style, reasoning_effort, enabled, sort_order, created_at, updated_at "
            "FROM catalog_models WHERE id = $1",
            uuid.UUID(str(model_id)),
        )
        if row is None:
            raise KeyError("model not found")
        new_label = _row_get(row, "label") if label is None else label.strip()
        new_model = _row_get(row, "model") if model is None else model.strip()
        if not new_label:
            raise ValueError("label is required.")
        if not new_model:
            raise ValueError("model is required.")
        new_api_base = _row_get(row, "api_base") if api_base is None else api_base
        # Empty api_key on PATCH means keep the existing key.
        new_api_key = _row_get(row, "api_key") if not api_key else key_seal.seal(api_key, str(uuid.UUID(str(model_id))))
        if api_key == "":
            new_api_key = _row_get(row, "api_key")
        new_api_version = _row_get(row, "api_version") if api_version is None else api_version
        if clear_api_version:
            new_api_version = None
        new_region = _row_get(row, "region") if region is None else region
        new_model_version = _row_get(row, "model_version") if model_version is None else model_version
        new_enabled = bool(_row_get(row, "enabled") if enabled is None else enabled)
        new_sort = int(_row_get(row, "sort_order") or 0) if sort_order is None else int(sort_order)
        new_api_style = validate_api_style(_row_get(row, "api_style")) if api_style is None else validate_api_style(api_style)
        new_effort = validate_reasoning_effort(_row_get(row, "reasoning_effort") if reasoning_effort is None else reasoning_effort)
        if clear_reasoning_effort:
            new_effort = None
        updated = await self._run(
            "fetchrow",
            "UPDATE catalog_models SET label = $1, model = $2, api_base = $3, api_key = $4, api_version = $5, "
            "region = $6, model_version = $7, enabled = $8, sort_order = $9, api_style = $10, reasoning_effort = $11, "
            "updated_at = now() WHERE id = $12 "
            "RETURNING id, slug, label, model, api_base, api_key, api_version, region, model_version, api_style, reasoning_effort, enabled, sort_order, created_at, updated_at",
            new_label,
            new_model,
            new_api_base or "",
            new_api_key or "",
            new_api_version or None,
            new_region or None,
            new_model_version or None,
            new_enabled,
            new_sort,
            new_api_style,
            new_effort,
            uuid.UUID(str(model_id)),
        )
        return _public_model(updated)

    async def delete_model(self, model_id: str) -> None:
        in_use = await self._run(
            "fetchrow",
            "SELECT tenant_id FROM catalog_tenant_models "
            "WHERE default_model_id = $1 OR fallback_model_id = $1 OR fallback2_model_id = $1",
            uuid.UUID(str(model_id)),
        )
        if in_use:
            raise ValueError("Cannot delete a model that is assigned to a tenant.")
        row = await self._run(
            "fetchrow",
            "DELETE FROM catalog_models WHERE id = $1 RETURNING id",
            uuid.UUID(str(model_id)),
        )
        if row is None:
            raise KeyError("model not found")

    # ---- Staff console: Master models (capabilities, provider keys, encryption of stored keys) ----

    @staticmethod
    def provider_of(model: str) -> str:
        """The provider of a catalog model: the part before the slash of its LiteLLM name (azure/gpt-4.1 -> azure), openai when none."""
        text = (model or "").strip().lower()
        return text.split("/", 1)[0] if "/" in text else "openai"

    async def list_models_with_capabilities(self) -> list[dict[str, Any]]:
        """Every model as list_models gives it, plus its ``capabilities`` and ``provider``."""
        models = await self.list_models()
        rows = await self._run("fetch", "SELECT id, capabilities FROM catalog_models")
        caps = {str(_row_get(r, "id")): list(_row_get(r, "capabilities") or ["text"]) for r in rows}
        for m in models:
            m["capabilities"] = caps.get(m["id"], ["text"])
            m["provider"] = self.provider_of(str(m.get("model") or ""))
        return models

    async def set_capabilities(self, model_id: str, capabilities: list[str]) -> list[str]:
        wanted = {str(c).strip().lower() for c in capabilities or []}
        unknown = wanted - set(CAPABILITIES)
        if unknown:
            raise ValueError("Unknown capability: " + ", ".join(sorted(unknown)) + ".")
        ordered = [c for c in CAPABILITIES if c == "text" or c in wanted]
        await self._run(
            "execute", "UPDATE catalog_models SET capabilities = $1, updated_at = now() WHERE id = $2",
            ordered, uuid.UUID(str(model_id)),
        )
        return ordered

    async def reorder_models(self, ids: list[str]) -> None:
        """The catalog order (the fallback order when Burgr does not choose): the given ids first, in that order. Others keep their place after them."""
        wanted = [uuid.UUID(str(x)) for x in ids or []]
        if len(set(wanted)) != len(wanted):
            raise ValueError("Each model can be listed once.")
        known = {_row_get(r, "id") for r in await self._run("fetch", "SELECT id FROM catalog_models")}
        if any(w not in known for w in wanted):
            raise ValueError("One of the models is not known.")
        for position, model_id in enumerate(wanted):
            await self._run("execute", "UPDATE catalog_models SET sort_order = $1 WHERE id = $2", position, model_id)

    # ---- Our own models: staff changes on top of private_models.json (see app.llm.private_models) ----

    async def list_own_model_rows(self) -> list[dict[str, Any]]:
        """Every staff row with the usable key (internal use only; never sent on the wire)."""
        rows = await self._run("fetch", "SELECT entry_key, model, api_base, api_key, enabled, custom FROM catalog_own_models")
        return [
            {
                "entry_key": _row_get(r, "entry_key"), "model": _row_get(r, "model") or "", "api_base": _row_get(r, "api_base") or "",
                "api_key": key_seal.open_key(_row_get(r, "api_key") or "", "own:" + str(_row_get(r, "entry_key"))),
                "has_key": bool(_row_get(r, "api_key")), "enabled": bool(_row_get(r, "enabled")), "custom": bool(_row_get(r, "custom")),
            }
            for r in rows
        ]

    async def upsert_own_model(
        self, entry_key: str, *, model: Optional[str] = None, api_base: Optional[str] = None, api_key: Optional[str] = None,
        enabled: Optional[bool] = None, custom: bool = False,
    ) -> None:
        """Creates or changes one row. None leaves a field as it is; an empty key keeps the saved one."""
        entry_key = (entry_key or "").strip()
        existing = await self._run("fetchrow", "SELECT entry_key, model, api_base, api_key, enabled, custom FROM catalog_own_models WHERE entry_key = $1", entry_key)
        sealed = key_seal.seal(api_key, "own:" + entry_key) if api_key else (_row_get(existing, "api_key") if existing else "")
        await self._run(
            "execute",
            "INSERT INTO catalog_own_models (entry_key, model, api_base, api_key, enabled, custom) VALUES ($1, $2, $3, $4, $5, $6) "
            "ON CONFLICT (entry_key) DO UPDATE SET model = EXCLUDED.model, api_base = EXCLUDED.api_base, api_key = EXCLUDED.api_key, "
            "enabled = EXCLUDED.enabled, updated_at = now()",
            entry_key,
            model if model is not None else (_row_get(existing, "model") if existing else None),
            api_base if api_base is not None else (_row_get(existing, "api_base") if existing else None),
            sealed or "",
            enabled if enabled is not None else (bool(_row_get(existing, "enabled")) if existing else True),
            bool(_row_get(existing, "custom")) if existing else custom,
        )

    async def delete_own_model(self, entry_key: str) -> None:
        await self._run("execute", "DELETE FROM catalog_own_models WHERE entry_key = $1", (entry_key or "").strip())

    async def key_status(self) -> dict[str, Any]:
        """How many models have a key, how many of those are still plain text, and whether keys can be encrypted here."""
        rows = await self._run("fetch", "SELECT api_key FROM catalog_models WHERE api_key <> ''")
        plain = sum(1 for r in rows if not key_seal.is_sealed(_row_get(r, "api_key")))
        return {"can_encrypt": key_seal.can_seal(), "keys": len(rows), "plain": plain}

    async def encrypt_plain_keys(self) -> int:
        """Seals every key still stored in plain text. Safe to repeat: sealed keys are left alone. Returns how many were sealed."""
        if not key_seal.can_seal():
            raise ValueError("No master key is configured (BYO_MODEL_MASTER_KEYS), so keys cannot be encrypted.")
        rows = await self._run("fetch", "SELECT id, api_key FROM catalog_models WHERE api_key <> '' AND api_key NOT LIKE 'enc:v1:%'")
        done = 0
        for row in rows:
            row_id = _row_get(row, "id")
            plain = _row_get(row, "api_key")
            sealed = key_seal.seal(plain, str(row_id))
            if sealed == plain:
                continue
            await self._run(
                "execute", "UPDATE catalog_models SET api_key = $1 WHERE id = $2 AND api_key = $3", sealed, row_id, plain,
            )
            done += 1
        return done

    async def set_provider_key(self, provider: str, api_key: str) -> int:
        """Gives every model of one provider the same key (stored encrypted). Returns how many models were changed."""
        key = (api_key or "").strip()
        if not key:
            raise ValueError("Enter the key.")
        if not key_seal.can_seal():
            raise ValueError("No master key is configured (BYO_MODEL_MASTER_KEYS), so a key cannot be stored safely.")
        rows = await self._run("fetch", "SELECT id, model FROM catalog_models")
        count = 0
        for row in rows:
            if self.provider_of(str(_row_get(row, "model"))) != (provider or "").strip().lower():
                continue
            row_id = _row_get(row, "id")
            await self._run(
                "execute", "UPDATE catalog_models SET api_key = $1, updated_at = now() WHERE id = $2",
                key_seal.seal(key, str(row_id)), row_id,
            )
            count += 1
        if count == 0:
            raise ValueError("No model uses this provider.")
        return count

    async def get_model_connection(self, model_id: str) -> Optional[dict[str, Any]]:
        """What a connection test needs for one model (the usable key included). Internal use only, never sent on the wire."""
        row = await self._run(
            "fetchrow",
            "SELECT id, slug, label, model, api_base, api_key, api_version, api_style FROM catalog_models WHERE id = $1",
            uuid.UUID(str(model_id)),
        )
        if row is None:
            return None
        return {
            "id": str(_row_get(row, "id")), "label": _row_get(row, "label"), "model": _row_get(row, "model"),
            "api_base": _row_get(row, "api_base") or "", "api_version": _row_get(row, "api_version") or "",
            "api_key": key_seal.open_key(_row_get(row, "api_key") or "", str(_row_get(row, "id"))),
        }

    async def list_tenant_models(self) -> list[dict[str, Any]]:
        rows = await self._run(
            "fetch",
            "SELECT t.tenant_id, t.default_model_id, t.fallback_model_id, t.fallback2_model_id, t.updated_at, "
            "d.slug AS default_slug, d.label AS default_label, "
            "f.slug AS fallback_slug, f.label AS fallback_label, "
            "f2.slug AS fallback2_slug, f2.label AS fallback2_label "
            "FROM catalog_tenant_models t "
            "JOIN catalog_models d ON d.id = t.default_model_id "
            "LEFT JOIN catalog_models f ON f.id = t.fallback_model_id "
            "LEFT JOIN catalog_models f2 ON f2.id = t.fallback2_model_id "
            "ORDER BY t.tenant_id ASC",
        )
        return [_public_tenant(row) for row in rows]

    async def get_tenant_models(self, tenant_id: str) -> Optional[dict[str, Any]]:
        tenant_id = (tenant_id or "").strip()
        if not tenant_id:
            return None
        row = await self._run(
            "fetchrow",
            "SELECT t.tenant_id, t.default_model_id, t.fallback_model_id, t.fallback2_model_id, t.updated_at, "
            "d.slug AS default_slug, d.label AS default_label, "
            "f.slug AS fallback_slug, f.label AS fallback_label, "
            "f2.slug AS fallback2_slug, f2.label AS fallback2_label "
            "FROM catalog_tenant_models t "
            "JOIN catalog_models d ON d.id = t.default_model_id "
            "LEFT JOIN catalog_models f ON f.id = t.fallback_model_id "
            "LEFT JOIN catalog_models f2 ON f2.id = t.fallback2_model_id "
            "WHERE t.tenant_id = $1",
            tenant_id,
        )
        return _public_tenant(row) if row else None

    async def upsert_tenant_models(
        self,
        *,
        tenant_id: str,
        default_model_id: str,
        fallback_model_id: Optional[str] = None,
        fallback2_model_id: Optional[str] = None,
    ) -> dict[str, Any]:
        tenant_id = (tenant_id or "").strip()
        if not tenant_id:
            raise ValueError("tenant_id is required.")
        default_uuid = uuid.UUID(str(default_model_id))
        fallback_uuid = uuid.UUID(str(fallback_model_id)) if fallback_model_id else None
        fallback2_uuid = uuid.UUID(str(fallback2_model_id)) if fallback2_model_id else None
        default_row = await self._run(
            "fetchrow",
            "SELECT id FROM catalog_models WHERE id = $1",
            default_uuid,
        )
        if default_row is None:
            raise ValueError("default_model_id is not a known model.")
        if fallback_uuid is not None:
            fallback_row = await self._run(
                "fetchrow",
                "SELECT id FROM catalog_models WHERE id = $1",
                fallback_uuid,
            )
            if fallback_row is None:
                raise ValueError("fallback_model_id is not a known model.")
        if fallback2_uuid is not None:
            fallback2_row = await self._run(
                "fetchrow",
                "SELECT id FROM catalog_models WHERE id = $1",
                fallback2_uuid,
            )
            if fallback2_row is None:
                raise ValueError("fallback2_model_id is not a known model.")
        await self._run(
            "execute",
            "INSERT INTO catalog_tenant_models "
            "(tenant_id, default_model_id, fallback_model_id, fallback2_model_id) "
            "VALUES ($1, $2, $3, $4) "
            "ON CONFLICT (tenant_id) DO UPDATE SET default_model_id = EXCLUDED.default_model_id, "
            "fallback_model_id = EXCLUDED.fallback_model_id, "
            "fallback2_model_id = EXCLUDED.fallback2_model_id, updated_at = now()",
            tenant_id,
            default_uuid,
            fallback_uuid,
            fallback2_uuid,
        )
        row = await self._run(
            "fetchrow",
            "SELECT t.tenant_id, t.default_model_id, t.fallback_model_id, t.fallback2_model_id, t.updated_at, "
            "d.slug AS default_slug, d.label AS default_label, "
            "f.slug AS fallback_slug, f.label AS fallback_label, "
            "f2.slug AS fallback2_slug, f2.label AS fallback2_label "
            "FROM catalog_tenant_models t "
            "JOIN catalog_models d ON d.id = t.default_model_id "
            "LEFT JOIN catalog_models f ON f.id = t.fallback_model_id "
            "LEFT JOIN catalog_models f2 ON f2.id = t.fallback2_model_id "
            "WHERE t.tenant_id = $1",
            tenant_id,
        )
        return _public_tenant(row)

    async def list_tenant_agent_models(self, tenant_id: str) -> list[dict[str, Any]]:
        tenant_id = (tenant_id or "").strip()
        if not tenant_id:
            return []
        rows = await self._run(
            "fetch",
            "SELECT t.tenant_id, t.agent_slug, t.model_id, t.fallback_model_id, t.fallback2_model_id, t.updated_at, "
            "m.slug AS model_slug, m.label AS model_label, "
            "f.slug AS fallback_slug, f.label AS fallback_label, "
            "f2.slug AS fallback2_slug, f2.label AS fallback2_label "
            "FROM catalog_tenant_agent_models t "
            "LEFT JOIN catalog_models m ON m.id = t.model_id "
            "LEFT JOIN catalog_models f ON f.id = t.fallback_model_id "
            "LEFT JOIN catalog_models f2 ON f2.id = t.fallback2_model_id "
            "WHERE t.tenant_id = $1 "
            "ORDER BY t.agent_slug ASC",
            tenant_id,
        )
        return [_public_tenant_agent(row) for row in rows]

    async def get_tenant_agent_model(self, tenant_id: str, agent_slug: str) -> Optional[dict[str, Any]]:
        tenant_id = (tenant_id or "").strip()
        agent_slug = (agent_slug or "").strip()
        if not tenant_id or not agent_slug:
            return None
        row = await self._run(
            "fetchrow",
            "SELECT t.tenant_id, t.agent_slug, t.model_id, t.fallback_model_id, t.fallback2_model_id, t.updated_at, "
            "m.slug AS model_slug, m.label AS model_label, "
            "f.slug AS fallback_slug, f.label AS fallback_label, "
            "f2.slug AS fallback2_slug, f2.label AS fallback2_label "
            "FROM catalog_tenant_agent_models t "
            "LEFT JOIN catalog_models m ON m.id = t.model_id "
            "LEFT JOIN catalog_models f ON f.id = t.fallback_model_id "
            "LEFT JOIN catalog_models f2 ON f2.id = t.fallback2_model_id "
            "WHERE t.tenant_id = $1 AND t.agent_slug = $2",
            tenant_id,
            agent_slug,
        )
        return _public_tenant_agent(row) if row else None

    async def upsert_tenant_agent_model(
        self,
        *,
        tenant_id: str,
        agent_slug: str,
        model_id: Optional[str],
        fallback_model_id: Optional[str] = None,
        fallback2_model_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        tenant_id = (tenant_id or "").strip()
        agent_slug = normalize_slug(agent_slug)
        if not tenant_id:
            raise ValueError("tenant_id is required.")
        agent_row = await self.get_agent_by_slug(agent_slug)
        if agent_row is None:
            raise ValueError(f"Unknown agent slug: {agent_slug}")
        return await self._write_tenant_agent_model(tenant_id, agent_slug, model_id, fallback_model_id, fallback2_model_id)

    async def set_agent_builder_agent_model(self, *, tenant_id: str, agent_id: str, model_id: Optional[str]) -> Optional[dict[str, Any]]:
        """The model of ONE Agent Builder agent of this tenant (no model = remove it). Same table as the catalog agents, keyed by the
        agent's id: these agents live in the tenant database, so there is no ``catalog_agents`` row to check against."""
        tenant_id = (tenant_id or "").strip()
        if not tenant_id:
            raise ValueError("tenant_id is required.")
        return await self._write_tenant_agent_model(tenant_id, agent_builder_model_key(agent_id), model_id)

    async def _write_tenant_agent_model(
        self,
        tenant_id: str,
        agent_slug: str,
        model_id: Optional[str],
        fallback_model_id: Optional[str] = None,
        fallback2_model_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        if not model_id:
            await self._run(
                "execute",
                "DELETE FROM catalog_tenant_agent_models WHERE tenant_id = $1 AND agent_slug = $2",
                tenant_id,
                agent_slug,
            )
            return None
        model_uuid = uuid.UUID(str(model_id))
        fallback_uuid = uuid.UUID(str(fallback_model_id)) if fallback_model_id else None
        fallback2_uuid = uuid.UUID(str(fallback2_model_id)) if fallback2_model_id else None
        model_row = await self._run(
            "fetchrow",
            "SELECT id FROM catalog_models WHERE id = $1",
            model_uuid,
        )
        if model_row is None:
            raise ValueError("model_id is not a known model.")
        if fallback_uuid is not None:
            fallback_row = await self._run(
                "fetchrow",
                "SELECT id FROM catalog_models WHERE id = $1",
                fallback_uuid,
            )
            if fallback_row is None:
                raise ValueError("fallback_model_id is not a known model.")
        if fallback2_uuid is not None:
            fallback2_row = await self._run(
                "fetchrow",
                "SELECT id FROM catalog_models WHERE id = $1",
                fallback2_uuid,
            )
            if fallback2_row is None:
                raise ValueError("fallback2_model_id is not a known model.")
        await self._run(
            "execute",
            "INSERT INTO catalog_tenant_agent_models "
            "(tenant_id, agent_slug, model_id, fallback_model_id, fallback2_model_id) "
            "VALUES ($1, $2, $3, $4, $5) "
            "ON CONFLICT (tenant_id, agent_slug) DO UPDATE SET "
            "model_id = EXCLUDED.model_id, fallback_model_id = EXCLUDED.fallback_model_id, "
            "fallback2_model_id = EXCLUDED.fallback2_model_id, updated_at = now()",
            tenant_id,
            agent_slug,
            model_uuid,
            fallback_uuid,
            fallback2_uuid,
        )
        return await self.get_tenant_agent_model(tenant_id, agent_slug)

    async def resolve_tenant_agent_llm_slugs(
        self,
        tenant_id: str,
        agent_slug: str,
    ) -> dict[str, Optional[str]]:
        """Per-agent mapping first, then tenant-wide default/fallback/2nd fallback."""
        tenant = await self.get_tenant_models(tenant_id)
        per_agent = await self.get_tenant_agent_model(tenant_id, agent_slug)
        if per_agent and per_agent.get("model_slug"):
            return {
                "default_slug": per_agent.get("model_slug"),
                "fallback_slug": per_agent.get("fallback_slug") or (tenant or {}).get("fallback_slug"),
                "fallback2_slug": per_agent.get("fallback2_slug") or (tenant or {}).get("fallback2_slug"),
            }
        if tenant:
            return {
                "default_slug": tenant.get("default_slug"),
                "fallback_slug": tenant.get("fallback_slug"),
                "fallback2_slug": tenant.get("fallback2_slug"),
            }
        system = await self.get_system_default(agent_slug)
        if system and system.get("model_slug"):
            return {
                "default_slug": system.get("model_slug"),
                "fallback_slug": system.get("fallback_slug"),
                "fallback2_slug": system.get("fallback2_slug"),
            }
        return {"default_slug": None, "fallback_slug": None, "fallback2_slug": None}

    # ---- System defaults (Staff console): what an inference point uses when the customer sets nothing ----

    _SYSTEM_SELECT = (
        "SELECT s.agent_slug, s.model_id, s.fallback_model_id, s.fallback2_model_id, s.updated_at, "
        "m.slug AS model_slug, f1.slug AS fallback_slug, f2.slug AS fallback2_slug "
        "FROM catalog_system_agent_models s "
        "LEFT JOIN catalog_models m ON m.id = s.model_id "
        "LEFT JOIN catalog_models f1 ON f1.id = s.fallback_model_id "
        "LEFT JOIN catalog_models f2 ON f2.id = s.fallback2_model_id"
    )

    @staticmethod
    def _system_row(row: Any) -> dict[str, Any]:
        def ident(key: str) -> Optional[str]:
            value = _row_get(row, key)
            return str(value) if value else None

        return {
            "agent_slug": _row_get(row, "agent_slug"),
            "model_id": ident("model_id"),
            "fallback_model_id": ident("fallback_model_id"),
            "fallback2_model_id": ident("fallback2_model_id"),
            "model_slug": _row_get(row, "model_slug"),
            "fallback_slug": _row_get(row, "fallback_slug"),
            "fallback2_slug": _row_get(row, "fallback2_slug"),
        }

    async def list_system_defaults(self) -> list[dict[str, Any]]:
        rows = await self._run("fetch", self._SYSTEM_SELECT)
        return [self._system_row(r) for r in rows]

    async def get_system_default(self, agent_slug: str) -> Optional[dict[str, Any]]:
        row = await self._run("fetchrow", self._SYSTEM_SELECT + " WHERE s.agent_slug = $1", (agent_slug or "").strip())
        return self._system_row(row) if row else None

    async def set_system_default(
        self,
        agent_slug: str,
        model_id: Optional[str],
        fallback_model_id: Optional[str] = None,
        fallback2_model_id: Optional[str] = None,
    ) -> None:
        """Sets, or with no model removes, the system default of one inference point."""
        agent_slug = normalize_slug(agent_slug)
        if await self.get_agent_by_slug(agent_slug) is None:
            raise ValueError(f"Unknown agent slug: {agent_slug}")
        if not model_id:
            await self._run("execute", "DELETE FROM catalog_system_agent_models WHERE agent_slug = $1", agent_slug)
            return
        chosen = [uuid.UUID(str(x)) if x else None for x in (model_id, fallback_model_id, fallback2_model_id)]
        named = [c for c in chosen if c is not None]
        if len(set(named)) != len(named):
            raise ValueError("Use a different model for each choice.")
        for item in named:
            if await self._run("fetchrow", "SELECT id FROM catalog_models WHERE id = $1", item) is None:
                raise ValueError("One of the models is not known.")
        await self._run(
            "execute",
            "INSERT INTO catalog_system_agent_models (agent_slug, model_id, fallback_model_id, fallback2_model_id) "
            "VALUES ($1, $2, $3, $4) ON CONFLICT (agent_slug) DO UPDATE SET model_id = EXCLUDED.model_id, "
            "fallback_model_id = EXCLUDED.fallback_model_id, fallback2_model_id = EXCLUDED.fallback2_model_id, updated_at = now()",
            agent_slug, *chosen,
        )


def _public_tenant_agent(row: Any) -> dict[str, Any]:
    model_id = _row_get(row, "model_id")
    fallback_id = _row_get(row, "fallback_model_id")
    fallback2_id = _row_get(row, "fallback2_model_id")
    return {
        "tenant_id": _row_get(row, "tenant_id"),
        "agent_slug": _row_get(row, "agent_slug"),
        "model_id": str(model_id) if model_id else None,
        "fallback_model_id": str(fallback_id) if fallback_id else None,
        "fallback2_model_id": str(fallback2_id) if fallback2_id else None,
        "model_slug": _row_get(row, "model_slug"),
        "model_label": _row_get(row, "model_label"),
        "fallback_slug": _row_get(row, "fallback_slug"),
        "fallback_label": _row_get(row, "fallback_label"),
        "fallback2_slug": _row_get(row, "fallback2_slug"),
        "fallback2_label": _row_get(row, "fallback2_label"),
        "updated_at": _fmt_dt(_row_get(row, "updated_at")),
    }


def _public_tenant(row: Any) -> dict[str, Any]:
    fallback_id = _row_get(row, "fallback_model_id")
    fallback2_id = _row_get(row, "fallback2_model_id")
    return {
        "tenant_id": _row_get(row, "tenant_id"),
        "default_model_id": str(_row_get(row, "default_model_id")),
        "fallback_model_id": str(fallback_id) if fallback_id else None,
        "fallback2_model_id": str(fallback2_id) if fallback2_id else None,
        "default_slug": _row_get(row, "default_slug"),
        "default_label": _row_get(row, "default_label"),
        "fallback_slug": _row_get(row, "fallback_slug"),
        "fallback_label": _row_get(row, "fallback_label"),
        "fallback2_slug": _row_get(row, "fallback2_slug"),
        "fallback2_label": _row_get(row, "fallback2_label"),
        "updated_at": _fmt_dt(_row_get(row, "updated_at")),
    }
