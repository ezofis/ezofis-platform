"""Agent bundles: an agent definition plus the data it needs (tables, rule books) and the number series it uses, installed for ONE tenant
by the Staff console (``staff_setup``). The registry below is the only place that names a customer's bundle; the installer is generic.

``install_bundle(..., apply=False)`` is a dry run: it reads the tenant's state and says what it WOULD do, per part. ``apply=True`` does it.
Idempotent, and it never overwrites what the tenant changed without saying so:

* an agent whose published version has the shipped content hash is ``up_to_date``; a different published version made by this installer
  (or the import CLI) is ``update_available``; one made by anyone else is ``tenant_edited`` and is kept unless ``overwrite_tenant_edits``;
* a resource whose active revision was imported from the same bundled files is ``up_to_date`` (the revision's ``source_file_ref`` is
  ``bundle:<digest>``); one imported by this installer/CLI from older files is ``update_available``; one somebody else uploaded is
  ``tenant_edited`` and is kept unless ``overwrite_tenant_edits``;
* a draft of the agent that someone else saved is never replaced (the agent part is ``kept_tenant_draft``).

Embeddings are never used. The number series a bundle names are returned for the API to configure (they live in the tenant's workflow
database, not in the agents' database).
"""
from __future__ import annotations

import io
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from app.agent_builder.builtin import builtin_path
from app.agent_builder.builtin import ftl_quote_import as _quote
from app.agent_builder.builtin.ftl_quote_import import ResourceSpec

# who counts as "this installer": their resources and versions may be replaced by a newer bundle
BUNDLE_AUTHORS = frozenset({"staff-console", "ftl_quote_import"})


@dataclass(frozen=True)
class SeriesSpec:
    name: str
    format: str
    reset: str = "none"


@dataclass(frozen=True)
class BundleSpec:
    key: str
    label: str
    agent_slug: str
    resources: Callable[[], list[ResourceSpec]]
    definition_text: Callable[[], str]
    series: tuple[SeriesSpec, ...] = ()
    notes: tuple[str, ...] = field(default=())
    import_notes: tuple[str, ...] = field(default=())  # version notes the bundle's import command writes


BUNDLES: dict[str, BundleSpec] = {
    "ftl-quote": BundleSpec(
        key="ftl-quote", label="FTL Quote agent", agent_slug=_quote.AGENT_SLUG,
        resources=_quote.resource_specs, definition_text=_quote._default_definition_text,
        series=(SeriesSpec(name="EST", format="{name}-{n:000000}"),),
        notes=("Adding the Quote step to a workflow is a separate step.",),
        import_notes=("FTL Quote import recipe",),
    ),
}


def _rows_in_workbook(data: bytes) -> int:
    import openpyxl

    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True)
    try:
        return sum(max(0, (ws.max_row or 0) - 1) for ws in wb.worksheets)
    finally:
        wb.close()


def _marker(spec: ResourceSpec) -> str:
    return f"bundle:{spec.digest[:16]}"


def _active(revisions: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    return next((r for r in revisions if r.get("status") == "active"), None)


async def _row_count(rrepo: Any, revision: dict[str, Any]) -> int:
    """Rows the import kept (the import report stored with the revision; alias rows of a table are not counted twice). Falls back to the
    stored rows for a revision without a report."""
    report = ((revision.get("meta") or {}).get("import_report") or {})
    kept = (report.get("rules") or {}).get("rows_kept") if "rules" in report else (report.get("table") or {}).get("rows_kept")
    if isinstance(kept, int):
        return kept
    counts = await rrepo.counts(revision["id"])
    return int(counts.get("rulebook_rows") or 0) + int(counts.get("lookup_rows") or 0)


async def install_bundle(pool: Any, tenant: str, bundle: BundleSpec, *, apply: bool, overwrite_tenant_edits: bool = False,
                         created_by: str = "staff-console") -> dict[str, Any]:
    from app.agent_builder.definition import load_definition
    from app.agent_builder.resources import build_embedder, ingest_resource
    from app.agent_builder.store import AgentBuilderRepository
    from app.agent_builder.store.resources_repo import ResourcesRepository
    from app.agent_builder.validators.adapter import publish_check

    repo = AgentBuilderRepository(pool, tenant)
    rrepo = ResourcesRepository(pool, tenant)
    text = bundle.definition_text()
    shipped_hash = load_definition(text, "yaml").content_hash()
    out: dict[str, Any] = {"bundle": bundle.key, "label": bundle.label, "apply": apply, "agent": {"slug": bundle.agent_slug}, "resources": [],
                           "number_series": [{"name": s.name, "format": s.format, "reset": s.reset} for s in bundle.series],
                           "warnings": list(bundle.notes), "issues": []}

    # ---------------------------------------------------------------- the agent
    agent = await repo.find_agent_by_slug(bundle.agent_slug)
    current = published = draft = None
    if agent is not None:
        versions = await repo.list_versions(str(agent["id"]))
        current = next((v for v in versions if v["id"] == agent.get("current_version_id")), None)
        draft = next((v for v in versions if v["state"] == "draft"), None)
    if current is None:
        a_state = "missing" if agent is None else "unpublished"
    elif current["content_hash"] == shipped_hash:
        a_state = "up_to_date"
    elif current.get("created_by") in BUNDLE_AUTHORS or overwrite_tenant_edits:
        a_state = "update_available"
    else:
        a_state = "tenant_edited"
    # somebody else's saved draft is never replaced (one draft per agent)
    foreign_draft = draft is not None and draft["content_hash"] != shipped_hash and draft.get("created_by") not in BUNDLE_AUTHORS and not overwrite_tenant_edits
    if foreign_draft and a_state in ("missing", "unpublished", "update_available"):
        a_state = "kept_tenant_draft"
    out["agent"].update({"state": a_state, "published_version": current["number"] if current else None})
    needs_definition = a_state in ("missing", "unpublished", "update_available")

    agent_id: Optional[str] = str(agent["id"]) if agent is not None else None
    new_draft: Optional[dict[str, Any]] = None
    if apply and needs_definition:
        new_draft = await repo.import_definition(text, fmt="yaml", created_by=created_by, note=f"{bundle.label} install")
        agent_id = str(new_draft["agent_id"])
        out["agent"]["draft_version"] = new_draft["number"]

    # ---------------------------------------------------------------- the data
    embedder = build_embedder("none")  # never embeddings
    all_ok = True
    for spec in bundle.resources():
        item: dict[str, Any] = {"name": spec.name, "kind": spec.options().kind, "rows_in_bundle": _rows_in_workbook(spec.data)}
        active = _active(await rrepo.list_revisions(agent_id, spec.name)) if agent_id else None
        if active is None:
            r_state = "missing"
        elif active.get("source_file_ref") == _marker(spec):
            r_state = "up_to_date"
        elif active.get("created_by") in BUNDLE_AUTHORS or overwrite_tenant_edits:
            r_state = "update_available"
        else:
            r_state = "tenant_edited"
        item["state"] = r_state
        if active is not None:
            item["revision"] = active["revision"]
            item["rows_active"] = await _row_count(rrepo, active)
        if apply and r_state in ("missing", "update_available"):
            opts = spec.options()
            opts.created_by = created_by
            opts.source_file_ref = _marker(spec)
            res = await ingest_resource(rrepo, embedder, agent_id=agent_id, name=spec.name, data=spec.data, filename=spec.filename, options=opts)
            item["action"] = "created" if r_state == "missing" else "updated"
            item["ok"] = res.ok
            if res.ok:
                item["revision"] = res.revision
                item["rows_active"] = await _row_count(rrepo, res.resource)
            else:
                item["error"] = (res.error or "")[:300]
                all_ok = False
        else:
            item["action"] = {"missing": "would_create", "update_available": "would_update", "up_to_date": "none", "tenant_edited": "kept"}[r_state]
        out["resources"].append(item)

    # ---------------------------------------------------------------- publish
    if apply and new_draft is not None:
        if not all_ok:
            out["issues"].append("not published: at least one resource failed to import")
            out["agent"]["action"] = "draft_saved"
        else:
            try:
                v = await repo.publish_version(new_draft["id"], check=publish_check, expected_hash=new_draft.get("content_hash"),
                                               meta={"published_by": created_by, "published_by_role": "staff", "starter": True, "publish_evidence": {"gate": "bundle_install"}})
                out["agent"].update({"action": "published", "published_version": v["number"], "state": "up_to_date"})
            except ValueError as exc:  # DefinitionError: every issue with its path
                out["issues"] += [line.strip(" -")[:300] for line in str(exc).splitlines() if line.strip()][:20]
                out["agent"]["action"] = "draft_saved"
    elif apply:
        out["agent"]["action"] = "none" if a_state == "up_to_date" else "kept"
    else:
        out["agent"]["action"] = {"missing": "would_create", "unpublished": "would_create", "update_available": "would_update", "up_to_date": "none",
                                  "tenant_edited": "kept", "kept_tenant_draft": "kept"}[a_state]

    if a_state == "tenant_edited":
        out["warnings"].append("The published agent was changed by the customer: kept. Use 'replace customer changes' to install the shipped version.")
    if a_state == "kept_tenant_draft":
        out["warnings"].append("The agent has a draft saved by the customer: kept, nothing published.")
    if any(r["state"] == "tenant_edited" for r in out["resources"]):
        out["warnings"].append("Some data was uploaded by the customer: kept. Use 'replace customer changes' to install the shipped data.")

    # ---------------------------------------------------------------- summary and checklist
    actions = [out["agent"]["action"]] + [r["action"] for r in out["resources"]]
    out["summary"] = {k: sum(1 for a in actions if a == k) for k in ("would_create", "would_update", "created", "updated", "published", "kept", "none", "draft_saved")}
    out["checklist"] = {
        "published_version": out["agent"].get("published_version"),
        "tables": {r["name"]: r.get("rows_active") for r in out["resources"] if r["kind"] == "table"},
        "rule_books": {r["name"]: r.get("rows_active") for r in out["resources"] if r["kind"] == "rulebook"},
    }
    return out
