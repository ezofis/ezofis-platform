"""The resource revisions a version resolves to RIGHT NOW (rule books, lookup tables / price books, documents).

Same resolution as the runner's preflight: ``latest-active`` follows the active revision, a pinned revision stays fixed. The
evaluation runner stores this at its start and end; the publish gate compares it with the current value, so an evaluation made
before a rule book / price book / document was re-uploaded cannot publish the version.
Shape (same as ``run.resource_revisions``): ``{"rulebooks": {name: revision|None}, "resources": {name: revision|None}}``.
"""
from __future__ import annotations

from typing import Any


async def resolve_resource_revisions(repo: Any, version: dict[str, Any]) -> dict[str, dict[str, Any]]:
    from app.agent_builder.definition import definition_from_dict

    d = definition_from_dict(version["definition"])
    aid = str(version["agent_id"])
    books: dict[str, Any] = {}
    for name, rev in [(r.name, r.revision) for r in d.rulebooks] + [(r.name, r.revision) for r in d.resources if r.kind == "rulebook"]:
        rb = await repo.get_active_rulebook(aid, name) if rev == "latest-active" else await repo.get_rulebook_revision(aid, name, rev)
        books[name] = rb["revision"] if rb else None
    res: dict[str, Any] = {}
    for r in d.resources:
        if r.kind == "rulebook":
            continue
        pin = None if r.revision == "latest-active" else r.revision
        found = None
        if r.kind in ("table", "catalog"):
            info = await repo.get_lookup_table(aid, r.name, pin)
            found = info["revision"] if info else None
        if found is None:
            if pin is None:
                x = await repo.get_active_resource(aid, r.name)
            else:
                x = next((y for y in await repo.list_resources(aid, include_superseded=True) if y["name"] == r.name and y["revision"] == pin), None)
            found = x["revision"] if x else None
        res[r.name] = found
    return {"rulebooks": books, "resources": res}


def drift(recorded: dict[str, Any], current: dict[str, Any]) -> list[str]:
    """Human-readable differences between the revisions an evaluation used and what the version resolves to now."""
    out: list[str] = []
    labels = {"rulebooks": "rule book", "resources": "resource"}
    for group in ("rulebooks", "resources"):
        rec, cur = recorded.get(group) or {}, current.get(group) or {}
        for name in sorted(set(rec) | set(cur)):
            a, b = rec.get(name), cur.get(name)
            if a != b:
                was = "missing" if a is None else f"revision {a}"
                now = "missing" if b is None else f"revision {b}"
                out.append(f"{labels[group]} {name!r} was {was} in the evaluation but is {now} now")
    return out
