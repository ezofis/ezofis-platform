"""Agent releases: an agent EZOFIS builds and tests in its own tenant (the release source) is copied, as published, into a client tenant.

Design (decided 2 Dec 2026): EZOFIS builds and evaluates an agent in its own tenant. A release copies one published (or earlier, for a roll-back)
version of it into each client tenant under one fixed slug (``ap-invoice``), so v2, v3... land on the same agent everywhere. Every tenant keeps
its own copy (tenant data never mixes); the API runs the release for every client tenant and for a new tenant at signup.

``install_release(source_repo, target_repo, ..., apply=False)`` is a dry run: it reads both tenants and says what it WOULD do. ``apply=True``
does it. Idempotent. States of the client's agent:

* ``missing``: no agent with that slug: created and published;
* ``up_to_date``: its published version already has the released content;
* ``update_available``: an earlier release: the new content is published as the client's next version;
* ``tenant_edited``: released before, but the published version was changed by someone else (staff); kept unless ``overwrite_tenant_edits``,
  and the release is saved as a draft to review (unless someone else's draft is there: ``kept_tenant_draft``);
* ``slug_taken``: the client has its OWN agent with that slug (never released): nothing is written.

A released agent carries a marker (``agents.tenant_setting`` key ``release:<agent id>``): where it came from (source tenant, slug, version,
content hash), when and by whom. ``api.refuse_released_agent_access`` uses it: a client cannot change a released agent or read its instructions;
it changes the agent's behaviour through the workflow step's settings (master forms, step note, check severity), which survive every release.

Version 1 releases the definition only: an agent with tables or rule books (``resources`` / ``rulebooks``) is refused (``release_has_data``).
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone
from typing import Any, Optional

RELEASE_AUTHOR = "agent-release"  # created_by of every version a release writes; an agent with no other author is ours to update
RELEASE_OWNER = "ezofis"  # owner of a released agent row (``workflow_copy_repo.is_ezofis_built``)
SETTING_PREFIX = "release:"


class ReleaseError(ValueError):
    def __init__(self, code: str, message: str, status: int = 422):
        super().__init__(message)
        self.code = code
        self.status = status


async def release_marker(repo: Any, agent: dict[str, Any]) -> Optional[dict[str, Any]]:
    """The release marker of a client's agent, or None when it was never released into this tenant."""
    from app.agent_builder.store.draft_repo import DraftRepository

    value = await DraftRepository(repo).get_setting(SETTING_PREFIX + str(agent["id"]))
    return value if isinstance(value, dict) else None


async def source_version(repo: Any, slug: str, version: Optional[int] = None) -> tuple[dict[str, Any], dict[str, Any]]:
    """(agent, version row) to release from the source tenant: the published version, or version ``version`` (published or retired, for a
    roll-back). A draft is never released."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.store import NotFoundError

    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise ReleaseError("source_agent_not_found", f"The release source has no agent {slug!r}.", 404)
    try:
        if version is None:
            if not agent.get("current_version_id"):
                raise ReleaseError("source_not_published", f"Agent {slug!r} has no published version to release.")
            v = await repo.get_version(str(agent["current_version_id"]))
        else:
            v = await repo.get_version_by_number(str(agent["id"]), version)
    except NotFoundError:
        raise ReleaseError("source_version_not_found", f"Agent {slug!r} has no version {version}.", 404) from None
    if v["state"] not in ("published", "retired"):
        raise ReleaseError("source_not_published", f"Version {v['number']} of {slug!r} is a draft; publish it before releasing it.")
    d = definition_from_dict(v["definition"])
    if d.resources or d.rulebooks:
        raise ReleaseError("release_has_data", "This agent uses tables or rule books; releasing them is not supported yet.")
    return agent, v


def released_definition(definition: dict[str, Any], *, target_slug: str, name: Optional[str],
                        description: Optional[str] = None) -> dict[str, Any]:
    """The source definition under the client's slug, name and description (the text clients read; the source keeps its own notes).
    ``version`` is assigned by the client's database."""
    d = copy.deepcopy(definition)
    d.pop("version", None)
    d["agent"] = target_slug
    if name:
        d["name"] = name
    if description:
        d["description"] = description
    return d


async def install_release(
    source_repo: Any, target_repo: Any, *, source_slug: str, target_slug: str, name: Optional[str] = None, version: Optional[int] = None,
    apply: bool, overwrite_tenant_edits: bool = False, released_by: str = "staff-console", description: Optional[str] = None,
) -> dict[str, Any]:
    from app.agent_builder.definition import load_definition
    from app.agent_builder.validators.adapter import publish_check

    if source_repo.tenant_id == target_repo.tenant_id:
        raise ReleaseError("same_tenant", "The release source and the client are the same tenant.")
    src_agent, src_version = await source_version(source_repo, source_slug, version)
    d = load_definition(released_definition(src_version["definition"], target_slug=target_slug, name=name or src_agent["name"],
                                            description=description))
    shipped_hash = d.content_hash()
    release = {"source_tenant": source_repo.tenant_id, "source_slug": source_slug, "source_version": src_version["number"],
               "content_hash": shipped_hash}
    out: dict[str, Any] = {"tenant_id": target_repo.tenant_id, "slug": target_slug, "apply": apply, "release": release, "issues": [], "warnings": []}

    agent = await target_repo.find_agent_by_slug(target_slug)
    marker = await release_marker(target_repo, agent) if agent is not None else None
    current = draft = None
    if agent is not None:
        versions = await target_repo.list_versions(str(agent["id"]))
        current = next((v for v in versions if v["id"] == agent.get("current_version_id")), None)
        draft = next((v for v in versions if v["state"] == "draft"), None)
    if agent is None:
        state = "missing"
    elif marker is None and agent.get("created_by") != RELEASE_AUTHOR:
        state = "slug_taken"  # the client's own agent: never taken over
    elif current is None:
        state = "unpublished"
    elif current["content_hash"] == shipped_hash:
        state = "up_to_date"
    elif current.get("created_by") == RELEASE_AUTHOR or overwrite_tenant_edits:
        state = "update_available"
    else:
        state = "tenant_edited"
    foreign_draft = draft is not None and draft.get("created_by") != RELEASE_AUTHOR and draft["content_hash"] != shipped_hash
    if foreign_draft and state in ("unpublished", "update_available", "tenant_edited") and not overwrite_tenant_edits:
        state = "kept_tenant_draft"
    out.update(state=state, published_version=current["number"] if current else None,
               released_version=(marker or {}).get("source_version"))

    if not apply:
        out["action"] = {"missing": "would_create", "unpublished": "would_publish", "update_available": "would_update",
                         "tenant_edited": "would_save_draft", "up_to_date": "none", "kept_tenant_draft": "kept", "slug_taken": "kept"}[state]
    elif state in ("up_to_date", "kept_tenant_draft", "slug_taken"):
        out["action"] = "none" if state == "up_to_date" else "kept"
        if state == "up_to_date" and marker is None:  # e.g. installed before markers existed
            await _mark(target_repo, agent, release, released_by)
    else:
        if agent is None:
            agent = await target_repo.create_agent(name=d.name or target_slug, slug=target_slug, description=d.description, kind=d.kind,
                                                   owner=RELEASE_OWNER, created_by=RELEASE_AUTHOR)
        new_draft = await target_repo.save_draft(str(agent["id"]), d, created_by=RELEASE_AUTHOR,
                                                 note=f"Release of {source_slug} v{src_version['number']}")
        out["draft_version"] = new_draft["number"]
        if state == "tenant_edited":
            out["action"] = "draft_saved"
            out["warnings"].append("The published agent was changed after the last release: kept. The release is saved as a draft to review.")
        else:
            try:
                v = await target_repo.publish_version(
                    new_draft["id"], check=publish_check, expected_hash=new_draft.get("content_hash"),
                    meta={"published_by": released_by, "published_by_role": "staff", "starter": True,
                          "publish_evidence": {"gate": "release"}, "release": release})
                out.update(action="created" if state == "missing" else "updated", published_version=v["number"],
                           released_version=src_version["number"], state="up_to_date")
                # The agent list shows the agent row: keep its name and description the released ones.
                await target_repo.update_agent(str(agent["id"]), updated_by=RELEASE_AUTHOR, name=d.name or target_slug, description=d.description)
                await _mark(target_repo, agent, release, released_by)
            except ValueError as exc:  # DefinitionError: the static check refused it here (e.g. a check needs a table)
                out["issues"] += [line.strip(" -")[:300] for line in str(exc).splitlines() if line.strip()][:20]
                out["action"] = "draft_saved"
    if state == "slug_taken":
        out["warnings"].append(f"This tenant has its own agent {target_slug!r}: nothing was released into it.")
    if state == "kept_tenant_draft":
        out["warnings"].append("Someone saved a draft of this agent: kept, nothing released.")
    return out


async def _mark(repo: Any, agent: dict[str, Any], release: dict[str, Any], released_by: str) -> None:
    from app.agent_builder.store.draft_repo import DraftRepository

    value = {**release, "released_at": datetime.now(timezone.utc).isoformat(), "released_by": released_by}
    await DraftRepository(repo).set_setting(str(agent["id"]), SETTING_PREFIX + str(agent["id"]), value, actor=released_by, actor_role="staff")


async def list_released(repo: Any) -> list[dict[str, Any]]:
    """The released agents of this tenant: slug, name, the client's published version and the release it came from."""
    out: list[dict[str, Any]] = []
    for agent in await repo.list_agents():
        marker = await release_marker(repo, agent)
        if marker is None:
            continue
        current = await repo.get_version(str(agent["current_version_id"])) if agent.get("current_version_id") else None
        out.append({"slug": agent["slug"], "name": agent["name"], "status": agent["status"],
                    "published_version": current["number"] if current else None,
                    "matches_release": bool(current and current["content_hash"] == marker.get("content_hash")),
                    "release": {k: marker.get(k) for k in ("source_slug", "source_version", "released_at", "released_by")}})
    return out


# ------------------------------------------------------------------------------------------------ the current releases (source tenant)
CURRENT_KEY = "releases:current"  # agents.tenant_setting of the SOURCE tenant: what a new client gets at signup
MAX_CURRENT = 50


async def current_releases(repo: Any) -> list[dict[str, Any]]:
    """The agents released to clients, one entry per client slug: ``{source_slug, target_slug, name, version, released_at, released_by}``."""
    from app.agent_builder.store.draft_repo import DraftRepository

    value = await DraftRepository(repo).get_setting(CURRENT_KEY)
    return [e for e in value if isinstance(e, dict)] if isinstance(value, list) else []


async def set_current_release(repo: Any, *, source_slug: str, target_slug: str, name: Optional[str], version: Optional[int],
                              released_by: str, description: Optional[str] = None) -> dict[str, Any]:
    """Record (in the source tenant) that ``target_slug`` is now released from ``source_slug`` version ``version`` (None = the published one,
    stored as its number). A release, a roll-back and a new client's signup all read this. Checks the version exists and is not a draft."""
    from app.agent_builder.store.draft_repo import DraftRepository

    agent, v = await source_version(repo, source_slug, version)
    entry = {"source_slug": source_slug, "target_slug": target_slug, "name": name or agent["name"], "version": v["number"],
             "released_at": datetime.now(timezone.utc).isoformat(), "released_by": released_by}
    if description:
        entry["description"] = description
    entries = [e for e in await current_releases(repo) if e.get("target_slug") != target_slug]
    if len(entries) >= MAX_CURRENT:
        raise ReleaseError("too_many_releases", f"At most {MAX_CURRENT} agents can be released.")
    await DraftRepository(repo).set_setting(str(agent["id"]), CURRENT_KEY, [*entries, entry], actor=released_by, actor_role="staff")
    return entry
