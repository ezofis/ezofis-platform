"""A newer version of a shipped agent (starter, bundle or gallery template), offered to the tenant as a draft.

Three-way merge: ``base`` is what was shipped when the tenant got (or last took) it, ``shipped`` is what this release ships, ``yours`` is the
agent's head. What only EZOFIS changed is taken; what only the tenant changed is kept; what both changed is a conflict, where the tenant's
value stays unless the person picks EZOFIS's. Applying only ever writes a draft: publishing goes through the normal gate.

Only what the live agent's own history holds counts. An update the tenant took and then rolled back, or a draft they threw away, was not
received, and a part of ``base`` that no such version ever had was not removed by the tenant: both are offered again.
"""
from __future__ import annotations

import json
from typing import Any

SETTING_PREFIX = "starter:"  # tenant setting: the shipped definitions taken as updates, with the version number each was saved as
INSTALL_NOTE = "Starter agent"
_MISSING = object()
PREVIEW_CHARS = 200


def _named(v: Any) -> bool:
    return isinstance(v, list) and all(isinstance(x, dict) and isinstance(x.get("name"), str) for x in v)


def _preview(v: Any) -> str:
    if v is _MISSING:
        return "(not there)"
    text = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return text if len(text) <= PREVIEW_CHARS else text[: PREVIEW_CHARS - 1] + "…"


def merge(base: Any, yours: Any, shipped: Any, take: frozenset[str] = frozenset(), path: str = "") -> tuple[Any, list[str], list[dict[str, str]]]:
    """(merged, paths EZOFIS changed that merge cleanly, conflicts)."""
    if shipped == base or shipped == yours:
        return yours, [], []
    trio = (base, yours, shipped)
    changes: list[str] = []
    conflicts: list[dict[str, str]] = []
    if all(isinstance(v, dict) for v in trio):
        out: dict[str, Any] = {}
        for k in list(yours) + [k for k in shipped if k not in yours]:
            value, c, x = merge(base.get(k, _MISSING), yours.get(k, _MISSING), shipped.get(k, _MISSING), take, f"{path}.{k}" if path else k)
            changes, conflicts = changes + c, conflicts + x
            if value is not _MISSING:
                out[k] = value
        return out, changes, conflicts
    if all(_named(v) for v in trio):
        maps = [{x["name"]: x for x in v} for v in trio]
        items = []
        for name in list(maps[1]) + [n for n in maps[2] if n not in maps[1]]:
            value, c, x = merge(*[m.get(name, _MISSING) for m in maps], take, f"{path}[{name}]")
            changes, conflicts = changes + c, conflicts + x
            if value is not _MISSING:
                items.append(value)
        return items, changes, conflicts
    if yours == base:  # only EZOFIS changed this value
        return shipped, [path], []
    conflict = {"path": path, "yours": _preview(yours), "shipped": _preview(shipped)}
    return (shipped if path in take else yours), [], [conflict]


def never_had(base: Any, yours: Any, history: list[Any]) -> Any:
    """``base`` without the fields and named items the tenant's agent has never held, so ``merge`` offers them as new.

    Without this a part recorded as given but never applied reads as removed by the tenant and is never offered again."""
    if isinstance(base, dict) and isinstance(yours, dict):
        past = [h for h in history if isinstance(h, dict)]
        return {k: never_had(v, yours[k], [h[k] for h in past if k in h]) if k in yours else v
                for k, v in base.items() if k in yours or any(k in h for h in past)}
    if _named(base) and _named(yours):
        mine = {x["name"]: x for x in yours}
        past = [{x["name"]: x for x in h} for h in history if _named(h)]
        return [never_had(x, mine[x["name"]], [h[x["name"]] for h in past if x["name"] in h]) if x["name"] in mine else x
                for x in base if x["name"] in mine or any(x["name"] in h for h in past)]
    return base


def _lineage(versions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The versions the live agent comes from, newest first: a rollback continues from the version it restored, so what was
    published in between is left out. Drafts are not part of it."""
    by_number = {v["number"]: v for v in versions if v["state"] in ("published", "retired")}
    number = max(by_number, default=None)
    out = []
    while number is not None:
        version = by_number[number]
        out.append(version)
        restored = (version.get("meta") or {}).get("rolled_back_from")
        number = restored if restored in by_number and restored < number else max((n for n in by_number if n < number), default=None)
    return out


def _canonical(definition: dict[str, Any]) -> dict[str, Any]:
    from app.agent_builder.definition import definition_from_dict

    d = definition_from_dict(definition).to_dict()
    d.pop("version", None)
    return d


def _bundle(slug: str):
    """The Staff console bundle that installs this agent, if any."""
    from app.agent_builder.builtin.bundles import BUNDLES

    return next((b for b in BUNDLES.values() if b.agent_slug == slug), None)


def _install_notes(slug: str) -> frozenset[str]:
    """The version notes that mark a version as a copy EZOFIS installed: a catalogue starter, or a bundle (Staff console or its command)."""
    bundle = _bundle(slug)
    return frozenset({INSTALL_NOTE, *([f"{bundle.label} install", *bundle.import_notes] if bundle else [])})


def shipped_definition(slug: str) -> dict[str, Any] | None:
    from app.agent_builder.builtin import builtin_definition
    from app.agent_builder.catalog_api import STARTER_SLUGS

    if slug not in STARTER_SLUGS and _bundle(slug) is None:
        return None
    d = builtin_definition(slug).to_dict()  # a built-in may be one file or a directory
    d.pop("version", None)
    return d


async def _taken(repo: Any, agent_id: str) -> list[dict[str, Any]]:
    from app.agent_builder.store.draft_repo import DraftRepository

    value = await DraftRepository(repo).get_setting(SETTING_PREFIX + agent_id)
    return value if isinstance(value, list) else []


def _template_install(versions: list[dict[str, Any]]) -> tuple[str, dict[str, Any]] | tuple[None, None]:
    """(template id, the installed version row) of a copy made from the template gallery, found by its version note."""
    from app.agent_builder.templates_api import TEMPLATES, install_note

    notes = {install_note(t): t for t in TEMPLATES}
    made = max((v for v in versions if v.get("note") in notes), key=lambda v: v["number"], default=None)
    return (notes[made["note"]], made) if made is not None else (None, None)


async def shipped_for(repo: Any, agent: dict[str, Any]) -> dict[str, Any] | None:
    """What this release ships for the agent: its template (for a gallery copy, under the copy's own name), else its starter or bundle."""
    from app.agent_builder.templates_api import load_template

    template, made = _template_install(await repo.list_versions(str(agent["id"])))
    if template is None:
        return shipped_definition(agent["slug"])
    installed = (await repo.get_version(str(made["id"])))["definition"]
    d = _canonical(load_template(template))
    return {**d, "agent": installed["agent"], "name": installed["name"]}


async def _base(repo: Any, agent_id: str, slug: str) -> dict[str, Any] | None:
    """What the tenant last got from EZOFIS: the newer of the last taken update that is in the live agent's history and the last
    install there."""
    versions = await repo.list_versions(agent_id)
    lineage = _lineage(versions)
    numbers = {v["number"] for v in lineage}
    ids = {str(v["id"]) for v in lineage}
    # entries written before the version id was kept are matched by number
    taken = next((e for e in reversed(await _taken(repo, agent_id)) if (e["id"] in ids if "id" in e else e["version"] in numbers)), None)
    template, made = _template_install(versions)
    notes = _install_notes(slug) if template is None else frozenset({made["note"]})
    installed = max((v for v in lineage if v.get("note") in notes), key=lambda v: v["number"], default=None)
    if installed is None and template is not None:
        installed = made
    if installed is not None and (taken is None or installed["number"] > taken["version"]):
        return (await repo.get_version(str(installed["id"])))["definition"]
    return taken["definition"] if taken else None


async def compare(repo: Any, agent: dict[str, Any], head_definition: dict[str, Any], take: frozenset[str] = frozenset()) -> tuple[Any, dict[str, Any]]:
    """(merged definition or None, the view of the section)."""
    view: dict[str, Any] = {"available": False, "changes": [], "conflicts": []}
    shipped = await shipped_for(repo, agent)
    base = await _base(repo, str(agent["id"]), agent["slug"]) if shipped is not None else None
    if shipped is None or base is None:
        return None, view
    yours = _canonical(head_definition)
    history = [v["definition"] for v in _lineage(await repo.list_versions(str(agent["id"])))]
    merged, changes, conflicts = merge(never_had(_canonical(base), yours, history), yours, shipped, take)
    view.update(available=bool(changes or conflicts), changes=changes, conflicts=conflicts)
    return merged, view


async def record_taken(repo: Any, agent_id: str, version: dict[str, Any], *, actor: str, actor_role: str, shipped: dict[str, Any]) -> None:
    from app.agent_builder.store.draft_repo import DraftRepository

    entries = [e for e in await _taken(repo, agent_id) if e["version"] != version["number"]][-4:]
    entry = {"id": str(version["id"]), "version": version["number"], "definition": shipped}
    await DraftRepository(repo).set_setting(agent_id, SETTING_PREFIX + agent_id, entries + [entry], actor=actor, actor_role=actor_role)
