"""Knowledge, tables and rules editor of the Agent Builder (Phase 4, package P4-3; contract: contracts/agent-builder/data-api.md).

Routes under ``/internal/agent-builder/tenants/{tenant}/agents/{slug}/data`` (same trust model, authorization and tenant-bound repository
as ``api.py`` / ``draft_api.py``; route keys ``data_read`` / ``data_write`` need ``edit``):

    GET  data/overview                         tables, rule sets and uploaded documents of the agent, the save mode
    GET  data/templates                        table templates (today: alternative-option rules)
    GET/POST   data/tables                     list / create a table (columns + key, a template, or text pasted from a sheet)
    GET/PUT/DELETE data/tables/{name}          the editor model (columns, key, rows) / Save = a NEW revision / remove from the agent
    POST data/tables/{name}/rows               add, update, delete, duplicate rows (ops) = a new revision
    POST data/tables/{name}/paste              preview or apply text pasted from a sheet (append, upsert or replace)
    GET  data/tables/{name}/rows               search / page rows (for pickers)
    POST data/tables/{name}/rename             copy under a new name and point the agent at it
    GET/POST/PUT/DELETE data/rules[/{name}]    the same for RULE SETS (id, category, when, then, severity, authority)
    POST data/rules/{name}/rows                ops on rules
    GET  data/{tables|rules}/{name}/history    every revision: who, when, note, state, rows
    GET  data/{tables|rules}/{name}/diff       rows / columns changed between two revisions
    POST data/{tables|rules}/{name}/rollback   a NEW revision copied from an older one
    POST data/{tables|rules}/{name}/publish    make a draft revision (evaluation gate on) the live one
    GET  data/documents[/{name}]               uploaded documents, rule books and price books with revision status
    GET  data/documents/{name}/revisions/{n}/chunks   the extracted text of one revision
    POST data/documents                        read an uploaded file into a document (202; ``knowledge_upload.py``)
    POST data/documents/{name}/publish         make a draft document revision (evaluation gate on) the live one
    DELETE data/documents/{name}               stop the agent using the document (revisions are kept)
    POST data/variant-rules/preview            a variant rule filled in by form -> the stored row + one readable sentence
    POST data/variant-rules/test               run ``derive_variant`` on pasted base lines (and which rule was skipped, and why)

Concurrency: the ETag of a table or rule set is ``r<n>`` (its newest revision number); a write with another ETag answers 409 ``stale_etag``
and writes nothing. Every Save writes one new immutable revision (the agent reads ``latest-active``) and one audit row. With the tenant's
evaluation gate on a Save is stored as a draft revision until it is published (``.../publish``). The tenant is bound by the repository;
another tenant's data is never reachable.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.agent_builder import data_edit as de
from app.agent_builder import knowledge_upload as ku
from app.agent_builder import observability
from app.agent_builder.api import _body, _iso, get_actor, get_repo
from app.agent_builder.api_common import Actor
from app.agent_builder.draft_api import _issue, _refuse, require_expected_mode, save_mode
from app.agent_builder.store.data_repo import DataRepository, KindMismatchError, StaleDataError, etag_of, parse_etag
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-data"], dependencies=[Depends(require_key)])
BASE = "/tenants/{tenant_id}/agents/{slug}/data"
NOTE_MAX = 300
OPS_MAX = 500
PAGE_MAX = 500


# ---------------------------------------------------------------------------------------------------------------- bodies
class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TableBody(_Strict):
    columns: Optional[list[dict[str, Any]]] = None
    key_columns: Optional[list[str]] = None
    alias_columns: Optional[list[str]] = None
    rows: Optional[list[dict[str, Any]]] = None
    note: Optional[str] = None
    etag: Optional[str] = None


class TableCreateBody(TableBody):
    name: str
    template: Optional[str] = None
    text: Optional[str] = None  # pasted from a sheet: the first line is the header


class OpsBody(_Strict):
    ops: list[dict[str, Any]] = Field(min_length=1)
    note: Optional[str] = None
    etag: Optional[str] = None


class PasteBody(_Strict):
    text: str
    apply: StrictBool = False
    mode: str = "append"  # append | upsert | replace
    header: Optional[StrictBool] = None
    note: Optional[str] = None
    etag: Optional[str] = None


class RenameBody(_Strict):
    new_name: str
    note: Optional[str] = None


class RulesBody(_Strict):
    rows: Optional[list[dict[str, Any]]] = None
    note: Optional[str] = None
    etag: Optional[str] = None


class RulesCreateBody(RulesBody):
    name: str


class RollbackBody(_Strict):
    revision: int = Field(ge=1)
    note: Optional[str] = None
    etag: Optional[str] = None


class PublishBody(_Strict):
    revision: int = Field(ge=1)
    note: Optional[str] = None


class DocumentUploadBody(_Strict):
    blob_path: str
    file_name: str = Field(min_length=1, max_length=255)


class VariantPreviewBody(_Strict):
    form: Optional[dict[str, Any]] = None
    row: Optional[dict[str, Any]] = None


class VariantTestBody(_Strict):
    table: Optional[str] = None
    rows: Optional[list[dict[str, Any]]] = None  # unsaved rows (what is on the screen); default: the saved table
    price_table: str
    variant: int = Field(ge=2)
    lines_text: str
    facts: dict[str, StrictBool] = Field(default_factory=dict)
    price_field: Optional[str] = None
    status_field: Optional[str] = None
    category_field: Optional[str] = None


# ------------------------------------------------------------------------------------------------------------------ helpers
def _422(exc: de.Issues) -> HTTPException:
    return _refuse(422, "invalid", issues=exc.issues[:de.MAX_ISSUES])


def _note(value: Optional[str]) -> Optional[str]:
    text = (value or "").strip()
    if len(text) > NOTE_MAX:
        raise _refuse(422, "invalid", issues=[_issue("note", f"at most {NOTE_MAX} characters")])
    return text or None


def _expected(request: Request, body_etag: Optional[str]) -> int:
    raw = request.headers.get("if-match") or body_etag or request.query_params.get("etag")
    if not raw:
        raise _refuse(422, "etag_required", detail="Send the ETag you read (If-Match header or the body field `etag`).")
    n = parse_etag(raw)
    if n is None:
        raise _refuse(422, "etag_required", detail="The ETag is not one this API gave out (it looks like r3).")
    return n


def _stale(current: int) -> HTTPException:
    return _refuse(409, "stale_etag", current_etag=etag_of(current), detail="This was changed by someone else since you opened it. Reload to see their change.")


async def _agent(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


def _check_name(name: str) -> str:
    if not de.valid_resource_name(name):
        raise _refuse(422, "invalid", issues=[_issue("name", "A name is 1 to 63 characters: letters, digits, '_', '.' or '-', starting with a letter or digit (the agent types it into its tools).")])
    return name


def _state(rec: dict[str, Any]) -> str:
    if rec["parsed_state"] == "failed" or ku.stalled(rec):
        return "failed"
    if rec["parsed_state"] == "pending":
        return "processing"
    return {"active": "live", "pending": "draft", "superseded": "older"}.get(rec["status"], rec["status"])


def _revision_view(rec: dict[str, Any]) -> dict[str, Any]:
    meta = rec.get("meta") or {}
    rep = meta.get("import_report") or {}
    editor = rec.get("source_file_ref") == "editor"
    return {"revision": rec["revision"], "state": _state(rec), "kind": rec["kind"], "rows": int(rec.get("table_rows") or 0) or int(rec.get("rule_rows") or 0),
            "chunks": int(rec.get("chunk_count") or 0), "saved_by": rec.get("created_by"), "saved_at": _iso(rec.get("created_at")), "note": meta.get("note"),
            "source": ("rollback" if meta.get("rolled_back_from") else "editor") if editor else "upload", "rolled_back_from": meta.get("rolled_back_from"),
            "file": None if editor else (meta.get("filename") or rec.get("source_file_ref")), "error": ku.STALLED if ku.stalled(rec) else rec.get("parse_error"),
            "warnings": len(rep.get("warnings") or []) if isinstance(rep, dict) else 0, "effective_from": _iso(rec.get("effective_from")),
            "notices": ku.notices(rec)}


def _group(revs: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for r in revs:
        out.setdefault(r["name"], []).append(r)
    return out


async def _declared(repo: Any, agent: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """What the head definition declares: ``{"tables": {name: revision}, "rulebooks": {...}, "documents": {...}}``."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.store.draft_repo import DraftRepository

    head = await DraftRepository(repo).head(str(agent["id"]))
    d = definition_from_dict(head["definition"])
    return {"tables": {r.name: r.revision for r in d.resources if r.kind in ("table", "catalog")},
            "rulebooks": {**{r.name: r.revision for r in d.rulebooks}, **{r.name: r.revision for r in d.resources if r.kind == "rulebook"}},
            "documents": {r.name: r.revision for r in d.resources if r.kind == "document"}}


async def _refuse_taken_name(data: DataRepository, agent_id: str, name: str, declared: dict[str, dict[str, Any]], collection: str) -> None:
    """Create refuses a name that already has data, or that the definition lists as the other kind (a table named like a rule set).
    A name the definition lists as THIS kind but that has no data yet (an imported definition names its tables and rule sets; their
    rows are customer data added afterwards) is not taken: Create fills it, and the reference already there is kept."""
    own, other = ("tables", "rulebooks") if collection == "tables" else ("rulebooks", "tables")
    if name in declared[other] or (name in declared[own] and await data.newest_number(agent_id, name) > 0):
        raise _refuse(409, "name_exists", detail=f"'{name}' is already used by this agent.")


async def _set_declared(repo: Any, agent: dict[str, Any], collection: str, name: str, *, present: bool, new_name: Optional[str], actor: Actor,
                        dry_run: bool = False) -> dict[str, Any]:
    """Add / remove / rename the agent's reference to a table, rule set or uploaded document in the head definition (a Save of the
    definition, same rules as ``draft_api``: validated by the import loader, live at once unless the evaluation gate is on).
    A document also gets the ``search_memory`` tool, which is how the agent reads it. ``dry_run`` only validates."""
    from app.agent_builder.definition import DefinitionError, definition_from_dict
    from app.agent_builder.store.draft_repo import DraftRepository, StaleEtagError, etag_of as head_etag
    from app.agent_builder.validators.adapter import publish_check

    drafts = DraftRepository(repo)
    head = await drafts.head(str(agent["id"]))
    raw = {k: v for k, v in head["definition"].items() if k != "version"}
    key = "rulebooks" if collection == "rules" else "resources"
    cur = [dict(x) for x in (raw.get(key) or [])]
    exists = any(x.get("name") == name for x in cur)
    if collection == "rules" and not present and not new_name:
        # A rule set may also (or only) be listed as a resource of kind rulebook: removing it clears both places.
        resources = list(raw.get("resources") or [])
        left = [x for x in resources if not (x.get("name") == name and x.get("kind") == "rulebook")]
        if len(left) < len(resources):
            raw["resources"], exists = left, True
    tools = list(raw.get("tools") or ["submit_output"])
    if collection == "documents" and present and "search_memory" not in tools:
        raw["tools"] = [*tools, "search_memory"]
        if not exists:
            cur.append({"name": name, "kind": "document", "revision": "latest-active"})
    elif new_name:
        cur = [{**x, "name": new_name} if x.get("name") == name else x for x in cur]
    elif present and not exists:
        kind = {"tables": "table", "documents": "document"}.get(collection)
        cur.append({"name": name, **({"kind": kind} if kind else {}), "revision": "latest-active"})
    elif not present and exists:
        cur = [x for x in cur if x.get("name") != name]
        if collection == "documents" and not cur:
            # search_memory with no declared resource searches EVERY resource of the agent, the removed one included.
            raw["tools"] = [t for t in tools if t != "search_memory"]
            raw["required_tools"] = [t for t in (raw.get("required_tools") or []) if t != "search_memory"]
    else:
        return {"changed": False, "live": True}
    raw[key] = cur
    try:
        candidate = definition_from_dict(raw).to_dict()
    except DefinitionError as exc:
        raise _refuse(422, "invalid", issues=[_issue(i.path, observability.clip(i.message, 300)) for i in exc.issues][:20]) from None
    if dry_run:
        return {"changed": True, "live": None}
    mode = await save_mode(repo, agent)
    require_expected_mode(actor, mode)
    publish = not mode["evaluation_gate"]
    issues = [observability.clip(str(i), 300) for i in await publish_check(repo, {"definition": candidate, "agent_id": agent["id"]})][:20] if publish else []
    verb = "Added" if (present and not new_name) else ("Removed" if not new_name else "Renamed")
    label = {"tables": "table", "rules": "rule set", "documents": "document"}[collection]
    try:
        result = await drafts.save(str(agent["id"]), candidate, expected_etag=head_etag(head), actor=actor.id, actor_role=actor.role,
                                   section="knowledge" if collection == "documents" else collection,
                                   note=f"{verb} {label} {name}" + (f" as {new_name}" if new_name else ""), publish=publish, publish_issues=issues)
    except StaleEtagError:
        raise _refuse(409, "stale_agent", detail="The agent was changed by someone else while this was saved. Try again.") from None
    live = result["outcome"] == "published" or bool(result.get("draft_removed"))  # a removed draft: the agent is what is live again
    return {"changed": True, "live": live, "agent_version": result["version"]["number"], "needs": None if live else "evaluation"}


def _template_of(rec: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    tid = ((rec or {}).get("meta") or {}).get("editor", {}).get("template")
    return de.TEMPLATES.get(tid) if tid else None


async def _load_table(data: DataRepository, agent_id: str, name: str) -> tuple[dict[str, Any], dict[str, Any]]:
    rec = await data.newest_parsed(agent_id, name)
    if rec is None or rec["kind"] not in ("table", "catalog"):
        raise HTTPException(status_code=404, detail="Table not found.")
    rows, keys = await data.table_rows_all(str(rec["id"]))
    return rec, de.editor_from_stored(rows, keys, rec.get("meta"))


async def _load_rules(data: DataRepository, agent_id: str, name: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    rec = await data.newest_parsed(agent_id, name)
    if rec is None or rec["kind"] != "rulebook":
        raise HTTPException(status_code=404, detail="Rule set not found.")
    return rec, de.rules_from_stored(await data.rules_all(str(rec["id"])))


def _table_view(name: str, rec: dict[str, Any], model: dict[str, Any], newest: int, active: Optional[int], declared: dict[str, Any]) -> dict[str, Any]:
    tpl = _template_of(rec)
    out: dict[str, Any] = {
        "name": name, "kind": "table", "etag": etag_of(newest), "revision": rec["revision"], "active_revision": active, "has_draft": rec["status"] == "pending",
        "template": tpl["id"] if tpl else None, "labels": tpl["labels"] if tpl else None, "type_labels": de.TYPE_LABELS, **model, "row_count": len(model["rows"]),
        "uses": {"declared": name in declared["tables"], "pinned_revision": declared["tables"].get(name) if isinstance(declared["tables"].get(name), int) else None},
        "saved_by": rec.get("created_by"), "saved_at": _iso(rec.get("created_at"))}
    if tpl and tpl["id"] == "variant_rules":
        out["summaries"] = [de.describe_variant_row(r) for r in model["rows"]]
    return out


def _rules_view(name: str, rec: dict[str, Any], rows: list[dict[str, Any]], newest: int, active: Optional[int], declared: dict[str, Any]) -> dict[str, Any]:
    return {"name": name, "kind": "rules", "etag": etag_of(newest), "revision": rec["revision"], "active_revision": active, "has_draft": rec["status"] == "pending",
            "columns": de.RULE_COLUMNS, "severities": [{"value": s, "label": de.SEVERITY_LABELS[s]} for s in de.SEVERITIES], "rows": rows, "row_count": len(rows),
            "uses": {"declared": name in declared["rulebooks"], "pinned_revision": declared["rulebooks"].get(name) if isinstance(declared["rulebooks"].get(name), int) else None},
            "uploaded": rec.get("source_file_ref") != "editor", "saved_by": rec.get("created_by"), "saved_at": _iso(rec.get("created_at"))}


async def _view_table(repo: Any, agent: dict[str, Any], name: str) -> dict[str, Any]:
    data = DataRepository(repo)
    aid = str(agent["id"])
    rec, model = await _load_table(data, aid, name)
    active = await repo.get_active_resource(aid, name)
    return _table_view(name, rec, model, await data.newest_number(aid, name), active["revision"] if active else None, await _declared(repo, agent))


async def _view_rules(repo: Any, agent: dict[str, Any], name: str) -> dict[str, Any]:
    data = DataRepository(repo)
    aid = str(agent["id"])
    rec, rows = await _load_rules(data, aid, name)
    active = await repo.get_active_resource(aid, name)
    return _rules_view(name, rec, rows, await data.newest_number(aid, name), active["revision"] if active else None, await _declared(repo, agent))


def _write_result(res: dict[str, Any], view: dict[str, Any], declared: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    out = {"outcome": res["outcome"], "live": res["outcome"] == "published", "etag": view["etag"], "revision": res["resource"]["revision"], "table" if view["kind"] == "table" else "rules": view}
    if res["outcome"] == "draft":
        out["needs"] = "evaluation"
    if declared:
        out["agent"] = declared
    return out


async def _store_table(repo: Any, agent: dict[str, Any], actor: Actor, name: str, model: dict[str, Any], *, expected: int, note: Optional[str],
                       template: Optional[dict[str, Any]], operation: str, extra_meta: Optional[dict[str, Any]] = None, detail: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    data = DataRepository(repo)
    lookup, keys = de.to_lookup(name, model)
    mode = await save_mode(repo, agent)
    require_expected_mode(actor, mode)
    editor_meta = {"columns": model["columns"], "key_columns": model["key_columns"], "alias_columns": model["alias_columns"], **({"template": template["id"]} if template else {})}
    try:
        return await data.save_revision(
            str(agent["id"]), name, "table", expected=expected, activate=not mode["evaluation_gate"], content_hash=de.hash_model({"t": model}),
            meta={"editor": editor_meta, **(extra_meta or {})}, actor=actor.id, actor_role=actor.role, note=note, lookup_rows=lookup, key_columns=keys,
            chunk_source=de.table_chunk_lines(lookup), chunk_origin="rows", audit_action=operation, audit_detail={"rows": len(model["rows"]), **(detail or {})})
    except StaleDataError as exc:
        raise _stale(exc.current) from None
    except KindMismatchError as exc:
        raise _refuse(409, "name_exists", detail=f"'{name}' already exists as a {exc.existing}. Choose another name.") from None


async def _store_rules(repo: Any, agent: dict[str, Any], actor: Actor, name: str, rows: list[dict[str, Any]], *, expected: int, note: Optional[str],
                       operation: str, prose_of: Optional[str], extra_meta: Optional[dict[str, Any]] = None, detail: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    data = DataRepository(repo)
    stored = de.rules_to_stored(rows)
    mode = await save_mode(repo, agent)
    require_expected_mode(actor, mode)
    try:
        return await data.save_revision(
            str(agent["id"]), name, "rulebook", expected=expected, activate=not mode["evaluation_gate"], content_hash=de.hash_model({"r": rows, "p": prose_of and "keep"}),
            meta={"editor": {"columns": de.RULE_COLUMNS, "kind": "rules"}, **(extra_meta or {})}, actor=actor.id, actor_role=actor.role, note=note,
            rulebook_rows=stored, rulebook_columns=de.RULE_COLUMNS, chunk_source=de.rule_chunk_lines(stored), chunk_origin="rules", keep_prose_of=prose_of,
            audit_action=operation, audit_detail={"rows": len(rows), **(detail or {})})
    except StaleDataError as exc:
        raise _stale(exc.current) from None
    except KindMismatchError as exc:
        raise _refuse(409, "name_exists", detail=f"'{name}' already exists as a {exc.existing}. Choose another name.") from None


# ------------------------------------------------------------------------------------------------------------------- ops
def _key_of(row: dict[str, Any], keys: list[str]) -> str:
    return "\x1f".join(de.key_str(row.get(k)) for k in keys).upper()


def _locate(rows: list[dict[str, Any]], keys: list[str], key: Any) -> Optional[int]:
    want = "\x1f".join(de.key_str(k) for k in (key if isinstance(key, list) else [key])).upper()
    return next((i for i, r in enumerate(rows) if _key_of(r, keys) == want), None)


def apply_ops(rows: list[dict[str, Any]], keys: list[str], ops: list[dict[str, Any]], fields: list[str]) -> list[dict[str, Any]]:
    """add / update / delete / duplicate on a list of editor rows, by key. Raises ``Issues`` naming the op that cannot be applied."""
    if len(ops) > OPS_MAX:
        raise de.Issues([de.issue("ops", f"At most {OPS_MAX} changes at once.")])
    out = [dict(r) for r in rows]
    issues: list[dict[str, Any]] = []
    for n, op in enumerate(ops):
        path = f"ops[{n}]"
        kind = op.get("op")
        values = op.get("values") if isinstance(op.get("values"), dict) else {}
        bad = [k for k in values if k not in fields]
        if bad:
            issues.append(de.issue(f"{path}.values", f"There is no column '{bad[0]}'."))
            continue
        if kind == "add":
            row = {f: values.get(f) for f in fields}
            pos = op.get("position")
            if isinstance(pos, int) and 0 <= pos <= len(out):
                out.insert(pos, row)
            else:
                out.append(row)
            continue
        i = _locate(out, keys, op.get("key"))
        if kind in ("update", "delete", "duplicate") and i is None:
            issues.append(de.issue(f"{path}.key", f"No row has the key '{op.get('key')}'."))
            continue
        if kind == "update":
            out[i].update(values)  # type: ignore[index]
        elif kind == "delete":
            del out[i]  # type: ignore[arg-type]
        elif kind == "duplicate":
            row = {**out[i], **values}  # type: ignore[index]
            if _key_of(row, keys) == _key_of(out[i], keys):  # type: ignore[index]
                k0 = keys[0]
                base, n2 = str(out[i].get(k0)), 2  # type: ignore[index]
                cand = f"{base} copy"
                while any(_key_of({**row, k0: cand}, keys) == _key_of(r, keys) for r in out):
                    cand, n2 = f"{base} copy {n2}", n2 + 1
                row[k0] = cand
            out.insert(i + 1, row)  # type: ignore[operator]
        else:
            issues.append(de.issue(f"{path}.op", "op must be add, update, delete or duplicate."))
    if issues:
        raise de.Issues(issues)
    return out


# --------------------------------------------------------------------------------------------------------------- overview
@router.get(BASE + "/overview")
async def data_overview(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    groups = _group(await data.revisions(str(agent["id"])))
    declared = await _declared(repo, agent)
    tables, rules, docs = [], [], []
    for name, revs in groups.items():
        kind = revs[0]["kind"]
        live = next((r for r in revs if r["status"] == "active"), None)
        newest = revs[0]
        entry = {"name": name, "revisions": len(revs), "live_revision": live["revision"] if live else None, "has_draft": any(r["status"] == "pending" and r["parsed_state"] == "parsed" for r in revs),
                 "rows": int((live or newest).get("table_rows") or 0) or int((live or newest).get("rule_rows") or 0), "updated_at": _iso(newest.get("created_at")), "updated_by": newest.get("created_by")}
        if kind in ("table", "catalog") and (name in declared["tables"] or not (newest.get("meta") or {}).get("removed")):
            tpl = _template_of(live or newest)
            tables.append({**entry, "declared": name in declared["tables"], "template": tpl["id"] if tpl else None})
        elif kind == "rulebook" and (name in declared["rulebooks"] or name in declared["tables"] or not (newest.get("meta") or {}).get("removed")):
            rules.append({**entry, "declared": name in declared["rulebooks"] or name in declared["tables"]})
        if any(r.get("source_file_ref") != "editor" for r in revs) or kind == "document":
            docs.append({"name": name, "kind": kind, "live_revision": entry["live_revision"], "revisions": len(revs), "newest": _revision_view(newest),
                         "declared": any(name in declared[k] for k in ("documents", "rulebooks", "tables"))})
    # Named by the definition but without any data yet (an imported agent): listed so a person sees what is still to add, and Create fills it.
    empty = {"revisions": 0, "live_revision": None, "has_draft": False, "rows": 0, "updated_at": None, "updated_by": None, "declared": True, "missing": True}
    tables += [{"name": n, **empty, "template": None} for n in declared["tables"] if n not in groups]
    rules += [{"name": n, **empty} for n in declared["rulebooks"] if n not in groups]
    return {"tables": sorted(tables, key=lambda x: x["name"]), "rule_sets": sorted(rules, key=lambda x: x["name"]), "documents": sorted(docs, key=lambda x: x["name"]),
            "templates": [{"id": t["id"], "title": t["title"], "description": t["description"]} for t in de.TEMPLATES.values()], "save": await save_mode(repo, agent)}


@router.get(BASE + "/templates")
async def data_templates(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    await _agent(repo, slug)
    return {"templates": list(de.TEMPLATES.values()), "column_types": [{"value": t, "label": de.TYPE_LABELS[t]} for t in de.COLUMN_TYPES]}


# ---------------------------------------------------------------------------------------------------------------- tables
@router.get(BASE + "/tables")
async def tables_list(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return {"tables": (await data_overview(tenant_id, slug, actor, repo))["tables"]}


@router.post(BASE + "/tables")
async def tables_create(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, TableCreateBody)
    name = _check_name(body.name)
    note = _note(body.note)
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    aid = str(agent["id"])
    await _refuse_taken_name(data, aid, name, await _declared(repo, agent), "tables")
    template = de.TEMPLATES.get(body.template) if body.template else None
    if body.template and template is None:
        raise _refuse(422, "invalid", issues=[_issue("template", "Unknown template.")])
    try:
        if body.text:
            parsed = de.paste_to_rows(body.text, None if not template else template["columns"])
            columns = parsed["columns"]
            keys = body.key_columns or [columns[0]["name"]]
            model_in = {"columns": columns, "key_columns": keys, "alias_columns": body.alias_columns or [], "rows": parsed["rows"]}
        elif template:
            model_in = {"columns": template["columns"], "key_columns": template["key_columns"], "alias_columns": [], "rows": body.rows or []}
        else:
            model_in = {"columns": body.columns, "key_columns": body.key_columns, "alias_columns": body.alias_columns or [], "rows": body.rows or []}
        model = de.validate_table(model_in, template=template)
    except de.Issues as exc:
        raise _422(exc) from None
    await _set_declared(repo, agent, "tables", name, present=True, new_name=None, actor=actor, dry_run=True)
    res = await _store_table(repo, agent, actor, name, model, expected=await data.newest_number(aid, name), note=note or "Created", template=template, operation="create")
    attach = await _set_declared(repo, agent, "tables", name, present=True, new_name=None, actor=actor)
    logger.info("agent_table_created", extra={"tenant_id": tenant_id, "agent": slug, "table": name, "rows": len(model["rows"]), "actor": actor.id})
    return _write_result(res, await _view_table(repo, agent, name), attach)


@router.get(BASE + "/tables/{name}")
async def tables_get(tenant_id: str, slug: str, name: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _view_table(repo, await _agent(repo, slug), name)


@router.put(BASE + "/tables/{name}")
async def tables_put(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Save: the whole table (columns, key, rows) becomes a NEW revision. ``columns`` / ``key_columns`` omitted = keep the current ones."""
    body = await _body(request, TableBody)
    expected = _expected(request, body.etag)
    note = _note(body.note)
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    rec, cur = await _load_table(data, str(agent["id"]), name)
    tpl = _template_of(rec)
    try:
        model = de.validate_table({"columns": body.columns if body.columns is not None else cur["columns"],
                                   "key_columns": body.key_columns if body.key_columns is not None else cur["key_columns"],
                                   "alias_columns": body.alias_columns if body.alias_columns is not None else cur["alias_columns"],
                                   "rows": body.rows if body.rows is not None else cur["rows"]}, template=tpl)
    except de.Issues as exc:
        raise _422(exc) from None
    res = await _store_table(repo, agent, actor, name, model, expected=expected, note=note, template=tpl, operation="replace")
    return _write_result(res, await _view_table(repo, agent, name))


@router.post(BASE + "/tables/{name}/rows")
async def tables_ops(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, OpsBody)
    expected = _expected(request, body.etag)
    note = _note(body.note)
    agent = await _agent(repo, slug)
    rec, cur = await _load_table(DataRepository(repo), str(agent["id"]), name)
    tpl = _template_of(rec)
    try:
        rows = apply_ops(cur["rows"], cur["key_columns"], body.ops, [c["name"] for c in cur["columns"]])
        model = de.validate_table({**cur, "rows": rows}, template=tpl)
    except de.Issues as exc:
        raise _422(exc) from None
    res = await _store_table(repo, agent, actor, name, model, expected=expected, note=note, template=tpl, operation="rows", detail={"ops": len(body.ops)})
    return _write_result(res, await _view_table(repo, agent, name))


@router.post(BASE + "/tables/{name}/paste")
async def tables_paste(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Text pasted from a sheet. ``apply: false`` (default) only checks it and shows what would change; ``apply: true`` saves a new revision
    (``mode``: append adds rows and refuses a key that exists, upsert updates rows with the same key, replace swaps all rows)."""
    body = await _body(request, PasteBody)
    if body.mode not in ("append", "upsert", "replace"):
        raise _refuse(422, "invalid", issues=[_issue("mode", "mode is append, upsert or replace")])
    note = _note(body.note)
    agent = await _agent(repo, slug)
    rec, cur = await _load_table(DataRepository(repo), str(agent["id"]), name)
    tpl = _template_of(rec)
    try:
        parsed = de.paste_to_rows(body.text, cur["columns"], header=body.header)
        keys = cur["key_columns"]
        if body.mode == "replace":
            rows = parsed["rows"]
        else:
            rows = [dict(r) for r in cur["rows"]]
            for pr in parsed["rows"]:
                i = _locate(rows, keys, [pr.get(k) for k in keys])
                if i is not None and body.mode == "upsert":
                    rows[i].update({k: v for k, v in pr.items() if v not in (None, "")})
                else:
                    rows.append(pr)
        model = de.validate_table({**cur, "rows": rows}, template=tpl)
    except de.Issues as exc:
        if body.apply:
            raise _422(exc) from None
        return {"applied": False, "ok": False, "issues": exc.issues, "pasted_rows": 0}
    before = {_key_of(r, keys): r for r in cur["rows"]}
    after = {_key_of(r, keys): r for r in model["rows"]}
    summary = {"pasted_rows": len(parsed["rows"]), "header_used": parsed["header_used"], "ignored_columns": parsed["ignored_columns"],
               "added": sum(1 for k in after if k not in before), "updated": sum(1 for k in after if k in before and after[k] != before[k]),
               "removed": sum(1 for k in before if k not in after)}
    if not body.apply:
        return {"applied": False, "ok": True, "issues": [], **summary, "preview": model["rows"][:50]}
    expected = _expected(request, body.etag)
    res = await _store_table(repo, agent, actor, name, model, expected=expected, note=note or "Pasted from a sheet", template=tpl, operation="paste", detail={"mode": body.mode, **summary})
    return {"applied": True, **summary, **_write_result(res, await _view_table(repo, agent, name))}


@router.get(BASE + "/tables/{name}/rows")
async def tables_rows(tenant_id: str, slug: str, name: str, q: Optional[str] = Query(None, max_length=100), offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=PAGE_MAX),
                      actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    rec = await data.newest_parsed(str(agent["id"]), name)
    if rec is None or rec["kind"] not in ("table", "catalog"):
        raise HTTPException(status_code=404, detail="Table not found.")
    page = await data.table_rows_page(str(rec["id"]), q=q, offset=offset, limit=limit)
    return {"revision": rec["revision"], "total": page["total"], "offset": offset, "rows": [{k: v for k, v in r.items() if not k.startswith("_")} for r in page["rows"]]}


@router.delete(BASE + "/tables/{name}")
async def tables_delete(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Remove the table from the agent (a Save of the agent definition). Its revisions are kept, so rolling the agent back restores it."""
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    newest = await data.newest_number(str(agent["id"]), name)
    if newest == 0:
        raise HTTPException(status_code=404, detail="Table not found.")
    expected = _expected(request, None)
    if expected != newest:
        raise _stale(newest)
    out = await _set_declared(repo, agent, "tables", name, present=False, new_name=None, actor=actor)
    await data.mark_removed(str(agent["id"]), name)
    return {"removed": True, "agent": out, "kept_revisions": newest}


@router.post(BASE + "/tables/{name}/rename")
async def tables_rename(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Copy the table under a new name and point the agent at the copy. The instructions, skills and rules that still mention the old name are listed."""
    body = await _body(request, RenameBody)
    new = _check_name(body.new_name)
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    aid = str(agent["id"])
    if new == name:
        raise _refuse(422, "invalid", issues=[_issue("new_name", "Choose a different name.")])
    declared = await _declared(repo, agent)
    if new in declared["tables"] or new in declared["rulebooks"]:
        raise _refuse(409, "name_exists", detail=f"'{new}' is already used by this agent.")
    rec, cur = await _load_table(data, aid, name)
    tpl = _template_of(rec)
    model = cur
    await _set_declared(repo, agent, "tables", name, present=True, new_name=new, actor=actor, dry_run=True)
    res = await _store_table(repo, agent, actor, new, model, expected=await data.newest_number(aid, new), note=_note(body.note) or f"Renamed from {name}", template=tpl,
                             operation="rename", extra_meta={"renamed_from": name})
    attach = await _set_declared(repo, agent, "tables", name, present=True, new_name=new, actor=actor)
    from app.agent_builder.draft_api import section_value
    from app.agent_builder.store.draft_repo import DraftRepository

    head = await DraftRepository(repo).head(aid)
    mentions = []
    for section in ("instructions", "skills", "rules"):
        text = str(await section_value(repo, head, section))
        if re.search(r"(?<![A-Za-z0-9_.\-])" + re.escape(name) + r"(?![A-Za-z0-9_.\-])", text):
            mentions.append(section)
    return {**_write_result(res, await _view_table(repo, agent, new), attach), "old_name": name, "still_mentioned_in": mentions}


# ------------------------------------------------------------------------------------------------------------------ rules
@router.get(BASE + "/rules")
async def rules_list(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return {"rule_sets": (await data_overview(tenant_id, slug, actor, repo))["rule_sets"]}


@router.post(BASE + "/rules")
async def rules_create(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, RulesCreateBody)
    name = _check_name(body.name)
    note = _note(body.note)
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    aid = str(agent["id"])
    await _refuse_taken_name(data, aid, name, await _declared(repo, agent), "rules")
    try:
        rows = de.validate_rules(body.rows or [])
    except de.Issues as exc:
        raise _422(exc) from None
    await _set_declared(repo, agent, "rules", name, present=True, new_name=None, actor=actor, dry_run=True)
    res = await _store_rules(repo, agent, actor, name, rows, expected=await data.newest_number(aid, name), note=note or "Created", operation="create", prose_of=None)
    attach = await _set_declared(repo, agent, "rules", name, present=True, new_name=None, actor=actor)
    return _write_result(res, await _view_rules(repo, agent, name), attach)


@router.get(BASE + "/rules/{name}")
async def rules_get(tenant_id: str, slug: str, name: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _view_rules(repo, await _agent(repo, slug), name)


@router.put(BASE + "/rules/{name}")
async def rules_put(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, RulesBody)
    expected = _expected(request, body.etag)
    note = _note(body.note)
    if body.rows is None:
        raise _refuse(422, "invalid", issues=[_issue("rows", "Send the rules.")])
    agent = await _agent(repo, slug)
    rec, _ = await _load_rules(DataRepository(repo), str(agent["id"]), name)
    try:
        rows = de.validate_rules(body.rows)
    except de.Issues as exc:
        raise _422(exc) from None
    res = await _store_rules(repo, agent, actor, name, rows, expected=expected, note=note, operation="replace", prose_of=str(rec["id"]))
    return _write_result(res, await _view_rules(repo, agent, name))


@router.post(BASE + "/rules/{name}/rows")
async def rules_ops(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, OpsBody)
    expected = _expected(request, body.etag)
    note = _note(body.note)
    agent = await _agent(repo, slug)
    rec, cur = await _load_rules(DataRepository(repo), str(agent["id"]), name)
    try:
        rows = de.validate_rules(apply_ops(cur, ["id"], body.ops, de.RULE_COLUMNS + ["enabled"]))
    except de.Issues as exc:
        raise _422(exc) from None
    res = await _store_rules(repo, agent, actor, name, rows, expected=expected, note=note, operation="rows", prose_of=str(rec["id"]), detail={"ops": len(body.ops)})
    return _write_result(res, await _view_rules(repo, agent, name))


@router.delete(BASE + "/rules/{name}")
async def rules_delete(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Remove the rule set from the agent (a Save of the agent definition). Its revisions are kept, so rolling the agent back restores it."""
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    await _load_rules(data, str(agent["id"]), name)  # 404 when it is not a rule set
    newest = await data.newest_number(str(agent["id"]), name)
    if _expected(request, None) != newest:
        raise _stale(newest)
    out = await _set_declared(repo, agent, "rules", name, present=False, new_name=None, actor=actor)
    await data.mark_removed(str(agent["id"]), name)
    return {"removed": True, "agent": out, "kept_revisions": newest}


# -------------------------------------------------------------------------------------------- history, diff, rollback
@router.post(BASE + "/documents", status_code=202)
async def documents_upload(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Read a file the API stored in the tenant container into a document revision. Answers at once with ``processing``; the
    document is added to the agent (with ``search_memory``) when it was read successfully."""
    body = await _body(request, DocumentUploadBody)
    try:
        blob_path = ku.check_blob_path(body.blob_path)
        ku.check_file_name(body.file_name)
    except ValueError as exc:
        raise _refuse(422, "invalid", issues=[_issue("file", str(exc))]) from None
    agent = await _agent(repo, slug)
    aid = str(agent["id"])
    name = ku.resource_name(body.file_name)
    revs = await DataRepository(repo).revisions(aid, name)
    declared = await _declared(repo, agent)
    taken = revs[0]["kind"] if revs and revs[0]["kind"] != "document" else next((k for k, v in (("table", declared["tables"]), ("rule set", declared["rulebooks"])) if name in v), None)
    if taken:
        raise _refuse(409, "name_exists", detail=f"'{name}' already exists as a {taken}. Rename the file and upload it again.")
    if revs and revs[0]["parsed_state"] == "pending" and not ku.stalled(revs[0]):
        raise _refuse(409, "busy", detail=f"'{name}' is still being read. Wait until it is done, then upload again.")
    await _set_declared(repo, agent, "documents", name, present=True, new_name=None, actor=actor, dry_run=True)
    mode = await save_mode(repo, agent)
    require_expected_mode(actor, mode)
    publish = not mode["evaluation_gate"]

    async def attach() -> None:
        await _set_declared(repo, agent, "documents", name, present=True, new_name=None, actor=actor)

    rec = await ku.start(request.app.state, repo, agent_id=aid, name=name, file_name=body.file_name, blob_path=blob_path,
                         actor=actor, activate=publish, attach=attach if publish else None)
    return {"name": name, "revision": rec["revision"], "state": "processing"}


@router.post(BASE + "/documents/{name}/publish")
async def documents_publish(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    body = await _body(request, PublishBody)
    agent = await _agent(repo, slug)
    aid = str(agent["id"])
    data = DataRepository(repo)
    rec = await data.revision(aid, name, body.revision)
    if rec is None or rec["kind"] != "document":
        raise HTTPException(status_code=404, detail="Revision not found.")
    await _set_declared(repo, agent, "documents", name, present=True, new_name=None, actor=actor, dry_run=True)
    require_expected_mode(actor, await save_mode(repo, agent))
    try:
        await data.publish(aid, name, body.revision, actor=actor.id, actor_role=actor.role, note=_note(body.note))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Revision not found.") from None
    except ValueError as exc:
        raise _refuse(409, "cannot_publish", detail=str(exc)) from None
    attached = await _set_declared(repo, agent, "documents", name, present=True, new_name=None, actor=actor)
    return {"outcome": "published", "live": True, "revision": body.revision, "agent": attached}


@router.delete(BASE + "/documents/{name}")
async def documents_delete(tenant_id: str, slug: str, name: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Take a document off the agent. Revisions that were read are kept; uploads that never could be read are deleted."""
    agent = await _agent(repo, slug)
    aid = str(agent["id"])
    revs = await DataRepository(repo).revisions(aid, name)
    if not revs or revs[0]["kind"] != "document":
        raise HTTPException(status_code=404, detail="Document not found.")
    if revs[0]["parsed_state"] == "pending" and not ku.stalled(revs[0]):
        raise _refuse(409, "busy", detail=f"'{name}' is still being read. Wait until it is done.")
    attached = await _set_declared(repo, agent, "documents", name, present=False, new_name=None, actor=actor)
    kept = [r for r in revs if r["parsed_state"] == "parsed"]
    if not kept:
        from app.agent_builder.store.resources_repo import ResourcesRepository

        store = ResourcesRepository(repo._pool, repo.tenant_id)  # noqa: SLF001
        for r in revs:
            await store.delete_resource(str(r["id"]))
    await DataRepository(repo).audit_upload(aid, name, revs[0]["revision"], actor=actor.id, actor_role=actor.role, outcome="removed", detail={})
    return {"removed": True, "agent": attached, "kept_revisions": len(kept)}


def _collection(collection: str) -> str:
    if collection not in ("tables", "rules"):
        raise HTTPException(status_code=404, detail="Not found.")
    return collection


@router.get(BASE + "/{collection}/{name}/history")
async def data_history(tenant_id: str, slug: str, collection: str, name: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    _collection(collection)
    agent = await _agent(repo, slug)
    revs = await DataRepository(repo).revisions(str(agent["id"]), name)
    if not revs:
        raise HTTPException(status_code=404, detail="Not found.")
    return {"name": name, "etag": etag_of(revs[0]["revision"]), "revisions": [_revision_view(r) for r in revs]}


async def _model_of(data: DataRepository, rec: dict[str, Any], collection: str) -> Any:
    if collection == "tables":
        rows, keys = await data.table_rows_all(str(rec["id"]))
        return de.editor_from_stored(rows, keys, rec.get("meta"))
    return de.rules_from_stored(await data.rules_all(str(rec["id"])))


@router.get(BASE + "/{collection}/{name}/diff")
async def data_diff(tenant_id: str, slug: str, collection: str, name: str, from_: Optional[int] = Query(None, alias="from", ge=1), to: Optional[int] = Query(None, ge=1),
                    actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Compare two revisions (default: the newest against the one before it)."""
    _collection(collection)
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    revs = {r["revision"]: r for r in await data.revisions(str(agent["id"]), name) if r["parsed_state"] == "parsed"}
    if not revs:
        raise HTTPException(status_code=404, detail="Not found.")
    to_n = to if to is not None else max(revs)
    if from_ is None:
        earlier = [n for n in revs if n < to_n]
        if not earlier:
            raise _refuse(404, "no_previous_version", detail="There is no earlier revision to compare with.")
        from_ = max(earlier)
    if from_ not in revs or to_n not in revs:
        raise HTTPException(status_code=404, detail="Revision not found.")
    a, b = await _model_of(data, revs[from_], collection), await _model_of(data, revs[to_n], collection)
    return {"from": _revision_view(revs[from_]), "to": _revision_view(revs[to_n]), **(de.diff_tables(a, b) if collection == "tables" else de.diff_rules(a, b))}


@router.post(BASE + "/{collection}/{name}/rollback")
async def data_rollback(tenant_id: str, slug: str, collection: str, name: str, request: Request, actor: Actor = Depends(get_actor),
                        repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """A NEW revision that is an exact copy of an older one (history stays linear; nothing is deleted)."""
    _collection(collection)
    body = await _body(request, RollbackBody)
    expected = _expected(request, body.etag)
    note = _note(body.note)
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    aid = str(agent["id"])
    src = await data.revision(aid, name, body.revision)
    if src is None or src["parsed_state"] != "parsed":
        raise HTTPException(status_code=404, detail="Revision not found.")
    mode = await save_mode(repo, agent)
    require_expected_mode(actor, mode)
    meta = {"rolled_back_from": body.revision}
    if (src.get("meta") or {}).get("editor"):
        meta["editor"] = src["meta"]["editor"]
    try:
        if collection == "tables":
            if src["kind"] not in ("table", "catalog"):
                raise HTTPException(status_code=404, detail="Table not found.")
            stored, keys = await data.table_rows_all(str(src["id"]))
            lookup = [{"key": [r.get(k) for k in keys], "data": r} for r in stored]
            res = await data.save_revision(aid, name, "table", expected=expected, activate=not mode["evaluation_gate"], content_hash=src.get("content_hash") or de.hash_model(stored),
                                           meta=meta, actor=actor.id, actor_role=actor.role, note=note or f"Rolled back to revision {body.revision}", lookup_rows=lookup,
                                           key_columns=keys, chunk_source=de.table_chunk_lines(lookup), chunk_origin="rows", audit_action="rollback",
                                           audit_detail={"rolled_back_from": body.revision})
            view = await _view_table(repo, agent, name)
        else:
            if src["kind"] != "rulebook":
                raise HTTPException(status_code=404, detail="Rule set not found.")
            stored_rules = [{"rule_key": r["rule_key"], "category": r.get("category"), "when_text": r.get("when_text"), "then_text": r.get("then_text"),
                             "severity": r.get("severity"), "status": r.get("status"), "extra": r.get("extra")} for r in await data.rules_all(str(src["id"]))]
            res = await data.save_revision(aid, name, "rulebook", expected=expected, activate=not mode["evaluation_gate"], content_hash=src.get("content_hash") or de.hash_model(stored_rules),
                                           meta=meta, actor=actor.id, actor_role=actor.role, note=note or f"Rolled back to revision {body.revision}", rulebook_rows=stored_rules,
                                           rulebook_columns=de.RULE_COLUMNS, chunk_source=de.rule_chunk_lines(stored_rules), chunk_origin="rules", keep_prose_of=str(src["id"]),
                                           audit_action="rollback", audit_detail={"rolled_back_from": body.revision})
            view = await _view_rules(repo, agent, name)
    except StaleDataError as exc:
        raise _stale(exc.current) from None
    except KindMismatchError as exc:
        raise _refuse(409, "name_exists", detail=f"'{name}' is a {exc.existing}.") from None
    logger.info("agent_data_rolled_back", extra={"tenant_id": tenant_id, "agent": slug, "resource": name, "from_revision": body.revision, "actor": actor.id})
    return {**_write_result(res, view), "rolled_back_from": body.revision}


@router.post(BASE + "/{collection}/{name}/publish")
async def data_publish(tenant_id: str, slug: str, collection: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Make a draft revision (stored while the tenant's evaluation gate is on) the live one. Older revisions stay in the history."""
    from app.agent_builder.store import NotFoundError

    _collection(collection)
    body = await _body(request, PublishBody)
    agent = await _agent(repo, slug)
    try:
        await DataRepository(repo).publish(str(agent["id"]), name, body.revision, actor=actor.id, actor_role=actor.role, note=_note(body.note))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Revision not found.") from None
    except ValueError as exc:
        raise _refuse(409, "cannot_publish", detail=str(exc)) from None
    view = await (_view_table if collection == "tables" else _view_rules)(repo, agent, name)
    return {"outcome": "published", "live": True, "etag": view["etag"], "revision": body.revision, "table" if collection == "tables" else "rules": view}


# -------------------------------------------------------------------------------------------------------------- documents
@router.get(BASE + "/documents")
async def documents_list(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent(repo, slug)
    groups = _group(await DataRepository(repo).revisions(str(agent["id"])))
    out = []
    for name, revs in groups.items():
        uploads = [r for r in revs if r.get("source_file_ref") != "editor"]
        if not uploads:
            continue
        live = next((r for r in revs if r["status"] == "active"), None)
        out.append({"name": name, "kind": revs[0]["kind"], "live_revision": live["revision"] if live else None, "revisions": len(revs), "newest": _revision_view(revs[0]),
                    "live": _revision_view(live) if live else None, "editable": revs[0]["kind"] in ("table", "catalog", "rulebook")})
    return {"documents": sorted(out, key=lambda x: x["name"])}


@router.get(BASE + "/documents/{name}")
async def documents_get(tenant_id: str, slug: str, name: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent(repo, slug)
    revs = await DataRepository(repo).revisions(str(agent["id"]), name)
    if not revs:
        raise HTTPException(status_code=404, detail="Document not found.")
    return {"name": name, "kind": revs[0]["kind"], "revisions": [_revision_view(r) for r in revs]}


@router.get(BASE + "/documents/{name}/revisions/{revision}/chunks")
async def documents_chunks(tenant_id: str, slug: str, name: str, revision: int, offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                           actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent(repo, slug)
    data = DataRepository(repo)
    rec = await data.revision(str(agent["id"]), name, revision)
    if rec is None:
        raise HTTPException(status_code=404, detail="Revision not found.")
    page = await data.chunks_page(str(rec["id"]), offset=offset, limit=limit)
    return {"name": name, "revision": revision, "total": page["total"], "offset": offset,
            "chunks": [{"seq": c["seq"], "page": c.get("page"), "section": c.get("section"), "text": c["text"][:4000]} for c in page["chunks"]]}


# ------------------------------------------------------------------------------------------------------- variant rules
@router.post(BASE + "/variant-rules/preview")
async def variant_preview(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """A variant rule filled in by form (or a stored row) -> the stored row, its form, one readable sentence and the problems found."""
    body = await _body(request, VariantPreviewBody)
    if (body.form is None) == (body.row is None):
        raise _refuse(422, "invalid", issues=[_issue("", "Send either the form or the row.")])
    row = de.variant_row_from_form(body.form) if body.form is not None else {k: str(v if v is not None else "") for k, v in body.row.items()}  # type: ignore[union-attr]
    problems = de.variant_row_issues(row)
    return {"row": row, "form": de.variant_form_from_row(row), "summary": de.describe_variant_row(row), "problems": problems, "ok": not problems}


@router.post(BASE + "/variant-rules/test")
async def variant_test(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Run ``derive_variant`` on pasted base-quote lines with the rules on screen (``rows``) or the saved table, and the price table the agent uses.
    Nothing is saved or stored. Facts are given as true / false; evidence is not needed here (this is a test of the rules, not of a document)."""
    from app.agent_builder.store.repo import _key_text
    from app.agent_builder.tools.base import ToolError
    from app.agent_builder.tools.variants import DEFAULT_BLOCKED, derive

    body = await _body(request, VariantTestBody)
    agent = await _agent(repo, slug)
    aid = str(agent["id"])
    try:
        lines = de.parse_base_lines(body.lines_text)
    except de.Issues as exc:
        raise _422(exc) from None
    if body.rows is not None:
        rows = [{k: str(v if v is not None else "") for k, v in r.items()} for r in body.rows]
    elif body.table:
        got = await repo.list_lookup_rows(aid, body.table)
        if got is None:
            raise HTTPException(status_code=404, detail="Rules table not found.")
        rows = [r for r in got["rows"] if "_alias_of" not in r]
    else:
        raise _refuse(422, "invalid", issues=[_issue("table", "Name the rules table or send its rows.")])
    mine = [r for r in rows if str(r.get("variant", "")).strip() == str(body.variant)]
    problems = [{"key": r.get("key"), "problems": p} for r in mine if (p := de.variant_row_issues(r))]
    if problems:
        raise _refuse(422, "invalid", issues=[_issue(f"rules.{x['key'] or '?'}", f"Rule {x['key'] or '?'}: " + "; ".join(x["problems"]) + ".") for x in problems][:20])
    price = await repo.list_lookup_rows(aid, body.price_table)
    if price is None:
        raise HTTPException(status_code=404, detail="Price table not found.")
    key0 = (price["key_columns"] or [""])[0]
    by_key = {_key_text([r.get(key0)]): r for r in price["rows"] if r.get(key0) not in (None, "")}

    async def lookup(code: str) -> Optional[dict[str, Any]]:
        r = by_key.get(_key_text([code]))
        return {"revision": price["revision"], "row": r} if r is not None else None

    sample = next(iter(by_key.values()), {})
    price_field = body.price_field or next((k for k in sample if k.endswith("_cents")), "price_cad_cents")
    try:
        out = await derive(rows, body.variant, lines, dict(body.facts), lookup, price_field=price_field, status_field=body.status_field or "automation_status",
                           category_field=body.category_field or "category", blocked_status=DEFAULT_BLOCKED)
    except ToolError as exc:
        raise _refuse(422, "invalid", issues=[_issue("rules", str(exc))]) from None
    titles = {str(r.get("key")): r.get("title") for r in mine}
    out["skipped_readable"] = [{"key": s["key"], "title": titles.get(str(s["key"])) or None, "why": s["why"]} for s in out["skipped"]]
    out["base_lines"] = lines
    out["price_field"] = price_field
    return out
