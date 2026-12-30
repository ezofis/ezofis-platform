"""One Agent Builder agent's own model (contract: contracts/agent-builder/agent-model-api.md).

Which model an agent runs on, first match wins:

    1. ``own_model``      the customer's own model from Settings (BYOM); it covers every agent
    2. ``agent``          the model chosen for this agent
    3. ``shared_agent``   a workflow copy without a model of its own uses the one of the agent it was copied from
    4. ``agent_builder``  the model staff set for all Agent Builder agents (catalog inference point ``agent-builder``)
    5. ``customer``       the customer's default model
    6. ``system``         the default of the environment

Where it is stored: the choice in ``catalog_tenant_agent_models`` (key: ``agent_builder_model_key``), the models an administrator of the
customer may choose from in ``agents.tenant_setting`` (``allowed_models``). Only staff write that list; it is empty until they do, and then
only staff can change a model. Taking a model off the list does not change the agents that already use it.
"""
from __future__ import annotations

from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.runner.model import capabilities_for
from app.agent_builder.store.draft_repo import DraftRepository
from app.agent_builder.store.workflow_copy_repo import WorkflowCopyRepository
from app.catalog.store import agent_builder_model_key

KEY_ALLOWED = "allowed_models"
CATALOG_SLUG = "agent-builder"


class ModelNotUsable(ValueError):
    """The model cannot be chosen for an agent (the message is plain language)."""


# ------------------------------------------------------------------------------------------------------------------------ resolution
def _has_model(row: Optional[dict[str, Any]]) -> bool:
    return bool(row and row.get("model_slug"))  # a catalog model that was deleted leaves a row without a model


def model_key_lookup(catalog: Any, repo: Any) -> Callable[[str, str], Awaitable[Optional[str]]]:
    """For ``TenantDefaultResolver(agent_model_key=...)``: the catalog key holding this agent's model, or its base agent's; None = neither."""

    async def lookup(tenant_id: str, slug: str) -> Optional[str]:
        agent = await repo.find_agent_by_slug(slug)
        if agent is None:
            return None
        key = agent_builder_model_key(agent["id"])
        if _has_model(await catalog.get_tenant_agent_model(tenant_id, key)):
            return key
        base = await WorkflowCopyRepository(repo).base_agent_id(str(agent["id"])) if getattr(repo, "_pool", None) is not None else None
        if base is None:
            return None
        key = agent_builder_model_key(base)
        return key if _has_model(await catalog.get_tenant_agent_model(tenant_id, key)) else None

    return lookup


# ---------------------------------------------------------------------------------------------------------------------- what can be chosen
def _choice(m: dict[str, Any]) -> dict[str, Any]:
    return {"id": str(m["id"]), "slug": m["slug"], "label": m.get("label") or m["slug"]}


async def usable_models(catalog: Any) -> list[dict[str, Any]]:
    """The catalog models an agent can run on: switched on, with a key, and able to call tools."""
    return [_choice(m) for m in await catalog.list_models()
            if m.get("enabled") and m.get("has_api_key") and capabilities_for(m.get("model") or "").tools]


async def allowed_ids(repo: Any) -> list[str]:
    value = await DraftRepository(repo).get_setting(KEY_ALLOWED)
    return [str(v) for v in value] if isinstance(value, list) else []


async def allowed_models(catalog: Any, repo: Any) -> list[dict[str, Any]]:
    """What an administrator of the customer may choose: the staff list, without models that were switched off or deleted since."""
    ids = set(await allowed_ids(repo))
    return [m for m in await usable_models(catalog) if m["id"] in ids] if ids else []


async def set_allowed(catalog: Any, repo: Any, ids: list[str], *, actor: str, actor_role: str) -> None:
    usable = {m["id"] for m in await usable_models(catalog)}
    wanted = list(dict.fromkeys(ids))
    if any(i not in usable for i in wanted):
        raise ModelNotUsable("One of these models cannot be used by an agent. It is switched off, has no key, or cannot call tools.")
    await DraftRepository(repo).set_setting(None, KEY_ALLOWED, wanted or None, actor=actor, actor_role=actor_role)


async def set_model(catalog: Any, tenant_id: str, agent: dict[str, Any], model_id: Optional[str], choices: list[dict[str, Any]]) -> dict[str, Any]:
    """Save the agent's model (None = back to the default). ``choices``: what this caller may choose. Returns ``{before, after}`` slugs."""
    if model_id is not None and model_id not in {m["id"] for m in choices}:
        raise ModelNotUsable("This model cannot be chosen for this agent.")
    before = await catalog.get_tenant_agent_model(tenant_id, agent_builder_model_key(agent["id"]))
    after = await catalog.set_agent_builder_agent_model(tenant_id=tenant_id, agent_id=str(agent["id"]), model_id=model_id)
    return {"before": (before or {}).get("model_slug"), "after": (after or {}).get("model_slug")}


# --------------------------------------------------------------------------------------------------------------------------- views
def _named(source: str, slug: Optional[str], label: Optional[str]) -> dict[str, Any]:
    return {"source": source, "slug": slug, "label": label or slug}


class ModelOverview:
    """Everything needed to say which model each agent of one tenant runs on (one read per source, however many agents)."""

    def __init__(self, rows: dict[str, dict[str, Any]], default: dict[str, Any], own_model: Optional[str], bases: dict[str, str]):
        self._rows, self.default, self.own_model, self._bases = rows, default, own_model, bases

    @classmethod
    async def load(cls, catalog: Any, repo: Any, tenant_id: str, own_model: Optional[str]) -> "ModelOverview":
        rows = {r["agent_slug"]: r for r in await catalog.list_tenant_agent_models(tenant_id)}
        shared, tenant = rows.get(CATALOG_SLUG), await catalog.get_tenant_models(tenant_id)
        if _has_model(shared):
            default = _named("agent_builder", shared["model_slug"], shared.get("model_label"))
        elif tenant and tenant.get("default_slug"):
            default = _named("customer", tenant["default_slug"], tenant.get("default_label"))
        else:
            from app.llm import model_presets

            preset = model_presets.get_preset(model_presets.DEFAULT_PRESET_ID) or {}
            default = _named("system", model_presets.DEFAULT_PRESET_ID, preset.get("label"))
        return cls(rows, default, own_model, await WorkflowCopyRepository(repo).base_agent_ids())

    def base_of(self, agent_id: str) -> Optional[str]:
        return self._bases.get(str(agent_id))

    def chosen(self, agent_id: str) -> Optional[dict[str, Any]]:
        """The model chosen for exactly this agent."""
        row = self._rows.get(agent_builder_model_key(agent_id))
        if not _has_model(row):
            return None
        return {"id": row["model_id"], "slug": row["model_slug"], "label": row.get("model_label") or row["model_slug"]}

    def effective(self, agent_id: str) -> dict[str, Any]:
        """The model the agent's next run uses, and why."""
        if self.own_model:
            return _named("own_model", None, self.own_model)
        mine = self.chosen(agent_id)
        return _named("agent", mine["slug"], mine["label"]) if mine else self.without_choice(agent_id)

    def without_choice(self, agent_id: str) -> dict[str, Any]:
        """The model the agent falls back to when none is chosen for it: a workflow copy follows its agent, others the default."""
        base = self.base_of(agent_id)
        theirs = self.chosen(base) if base else None
        return _named("shared_agent", theirs["slug"], theirs["label"]) if theirs else self.default
