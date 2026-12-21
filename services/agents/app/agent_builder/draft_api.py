"""Draft / save control plane of the Agent Builder (Phase 4, package P4-0; contract: contracts/agent-builder/draft-api.md).

The node panel edits an agent's instructions, skills and rules, and shows the rest of its definition read-only. All routes are under
``/internal/agent-builder/tenants/{tenant}/agents/{slug}/draft`` (same trust model, authorization and tenant-bound repository as
``api.py``; actions in ``api_common.DEFAULT_ROUTE_ACTIONS``: ``draft_read`` / ``draft_write`` need ``edit``, ``draft_settings_write`` ``manage``):

    GET  .../draft                         the editor view: etag, head version, live version, save mode, every section
    GET  .../draft/sections/{section}      one section (instructions | skills | rules | knowledge | tables | checks | tools | output | records)
    PUT  .../draft/sections/{section}      Save one section (instructions | skills | rules), needs the head's ETag (If-Match or body ``etag``)
    GET  .../draft/history                 every version: who, when, note, state
    GET  .../draft/diff?from=&to=          what changed between two versions (default: the head against the one before it)
    POST .../draft/rollback                re-publish an earlier version as a new one (ETag required)
    GET/PUT .../draft/settings             the tenant's evaluation gate for Save
    GET  .../draft/audit                   the audit rows (saves, rollbacks, settings)

A Save validates with the loader every import uses (422 with readable, path-qualified issues, nothing stored), then stores a NEW version
(or updates the single open draft) and, unless the tenant's evaluation gate is on, publishes it at once. It never edits a published
version. The "head" is the agent's newest version; its ETag changes with every save, rollback and import, so two editors cannot
silently overwrite each other (409 ``stale_etag``). A section that is not writable in this slice answers 422 ``section_read_only``.
"""
from __future__ import annotations

import difflib
import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.agent_builder import observability
from app.agent_builder.api import _body, _iso, get_actor, get_repo
from app.agent_builder.api_common import Actor
from app.config import get_settings
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-drafts"], dependencies=[Depends(require_key)])

READ_SECTIONS = ("instructions", "skills", "rules", "knowledge", "tables", "checks", "tools", "formula_tools", "output", "records", "data_tables", "limits", "starter_update", "chat", "kind")
WRITE_SECTIONS = ("instructions", "skills", "rules", "checks", "formula_tools", "output", "data_tables", "limits", "starter_update", "chat", "kind")
# "Reading limit": the token budget of one run, offered as named levels (smallest first). The highest a save may pick is the server's
# ``agent_builder_max_reading_level``.
READING_LEVELS = {"standard": 120_000, "large": 300_000, "very_large": 600_000}
# Sections written only by the per-tool routes of ``connector_tools_api.py`` (not in the draft view's section list): section -> definition key.
CONNECTOR_SECTIONS = {"http_tools": "http_tools", "agent_tools": "agent_tools", "connector_tools": "connector_tools"}
INSTRUCTIONS_MAX = 100_000        # characters
ITEM_BODY_MAX = 100_000           # characters per skill / rule
ITEM_DESCRIPTION_MAX = 500
ITEMS_MAX = 100
NOTE_MAX = 300
DIFF_CLIP = 20_000
# A skill or rule name is what the agent types into load_skill / load_rule and what the prompt catalogue prints: no line breaks, backticks or
# surrounding blanks; letters, digits, space, underscore, dot and hyphen; 1 to 64 characters.
NAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9 _.\-]{0,62}[A-Za-z0-9_])?$")


# ---------------------------------------------------------------------------------------------------------------- bodies
class SectionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: Any
    note: Optional[str] = None
    etag: Optional[str] = None


class RollbackBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)
    note: Optional[str] = None
    etag: Optional[str] = None
    discard_pending_draft: StrictBool = False


class SettingsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evaluation_gate: Optional[StrictBool] = None  # true: Save keeps a draft until the evaluation passes; false: Save is live; null: server default


# ------------------------------------------------------------------------------------------------------------------ helpers
def _issue(path: str, message: str) -> dict[str, str]:
    return {"path": path, "message": message}


def _refuse(status: int, error: str, **extra: Any) -> HTTPException:
    return HTTPException(status_code=status, detail={"error": error, **extra})


def _clean_etag(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    v = value.strip()
    if v.startswith("W/"):
        v = v[2:]
    return v.strip('"') or None


def _etag_from(request: Request, body_etag: Optional[str]) -> str:
    etag = _clean_etag(request.headers.get("if-match")) or _clean_etag(body_etag)
    if etag is None:
        raise _refuse(422, "etag_required", detail="Send the ETag you read (If-Match header or the body field `etag`).")
    return etag


def _note(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    text = value.strip()
    if len(text) > NOTE_MAX:
        raise _refuse(422, "invalid", issues=[_issue("note", f"at most {NOTE_MAX} characters")])
    return text or None


async def _agent_or_404(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


async def save_mode(repo: Any, agent: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """Whether Save publishes at once: the tenant setting ``evaluation_gate`` when set; else, for an agent that started gated (created or imported
    through the Agents module, ``settings_api.stamp_new_agent``), on; else the server default (``AGENT_BUILDER_SAVE_REQUIRES_EVALUATION``, off).
    With ``agent`` the answer also says ``gate_off_for_agent`` and ``gate_scope`` (``tenant``, ``agent`` or ``default``) so the UI can suggest
    turning the gate on."""
    from app.agent_builder.store.draft_repo import SETTING_AGENT_GATE_PREFIX, SETTING_EVALUATION_GATE, DraftRepository

    drafts = DraftRepository(repo)
    server = bool(getattr(get_settings(), "agent_builder_save_requires_evaluation", False))
    tenant = await drafts.get_setting(SETTING_EVALUATION_GATE)
    gate = server if tenant is None else bool(tenant)
    scope = "default" if tenant is None else "tenant"
    if tenant is None and agent is not None and await drafts.get_setting(SETTING_AGENT_GATE_PREFIX + str(agent["id"])) is not None:
        gate, scope = True, "agent"
    out = {"evaluation_gate": gate, "source": "server" if tenant is None else "tenant", "mode": "draft" if gate else "live",
           "tenant_value": None if tenant is None else bool(tenant), "server_default": server}
    if agent is not None:
        out.update({"gate_off_for_agent": not gate, "gate_scope": scope})
    return out


def require_expected_mode(actor: Actor, mode: dict[str, Any]) -> None:
    """Gap G-14: a caller that sent ``X-Expect-Save-Mode: draft`` (the MCP server, after checking the gate without asking the person) never
    saves straight to live. When the gate is off the write is refused with 409 ``save_would_be_live`` and nothing is stored; ``live`` and no
    header change nothing."""
    if actor.expect_save_mode == "draft" and not mode.get("evaluation_gate"):
        raise _refuse(409, "save_would_be_live", save=mode,
                      detail="The evaluation gate is off for this agent, so this save would go live at once. Nothing was saved; ask the person first.")


def _version_view(v: dict[str, Any], live_id: Optional[str] = None) -> dict[str, Any]:
    meta = v.get("meta") or {}
    return {"id": str(v["id"]), "number": v["number"], "state": v["state"], "content_hash": v.get("content_hash"), "note": v.get("note"),
            "saved_by": meta.get("saved_by") or v.get("created_by"), "saved_at": meta.get("saved_at") or _iso(v.get("created_at")),
            "published_at": _iso(v.get("published_at")), "live": bool(live_id and str(v["id"]) == str(live_id)),
            "rolled_back_from": meta.get("rolled_back_from"), "section": meta.get("saved_section") if meta.get("saved_section") != "rollback" else None,
            "source": "rollback" if meta.get("saved_section") == "rollback" else ("save" if meta.get("saved_by") else "import")}


def _skill_view(s: dict[str, Any]) -> dict[str, Any]:
    return {"name": s["name"], "mode": s.get("mode", "always"), "enabled": s.get("enabled", True), "description": s.get("description", ""),
            "body": s["body"], "chars": len(s["body"]), "tokens_estimate": _tokens(s["body"])}


def _rule_view(r: dict[str, Any]) -> dict[str, Any]:
    return {"name": r["name"], "mode": r.get("mode", "always"), "description": r.get("description", ""), "body": r["body"],
            "chars": len(r["body"]), "tokens_estimate": _tokens(r["body"])}


def _tokens(text: str) -> int:
    return (len(text) + 3) // 4  # a planning figure, not the model's tokenizer


async def _resolved(repo: Any, version: dict[str, Any]) -> dict[str, Any]:
    from app.agent_builder.revisions import resolve_resource_revisions

    try:
        return await resolve_resource_revisions(repo, version)
    except Exception:  # noqa: BLE001 - a read-only hint; never fail the editor view for it
        return {"rulebooks": {}, "resources": {}}


def _max_level() -> str:
    from app.config import get_settings

    level = str(getattr(get_settings(), "agent_builder_max_reading_level", "large") or "large")
    return level if level in READING_LEVELS else "large"


def limits_view(budget: Optional[int]) -> dict[str, Any]:
    """The agent's reading limit: the level it matches, ``custom`` for another number, ``none`` when it has no budget."""
    level = "none" if budget is None else next((n for n, t in READING_LEVELS.items() if t == budget), "custom")
    names = list(READING_LEVELS)
    allowed = names[: names.index(_max_level()) + 1]
    return {"level": level, "token_budget": budget, "levels": [{"level": n, "token_budget": READING_LEVELS[n], "allowed": n in allowed} for n in names]}


async def section_value(repo: Any, version: dict[str, Any], section: str) -> Any:
    """The value of one section of the version's definition, in the shape the editor reads and (for the writable ones) writes."""
    from app.agent_builder.definition import definition_from_dict

    d = definition_from_dict(version["definition"])
    raw = d.to_dict()
    if section == "starter_update":
        from app.agent_builder import starter_updates

        agent = await repo.get_agent(str(version["agent_id"]))
        return (await starter_updates.compare(repo, agent, version["definition"]))[1]
    if section == "limits":
        return limits_view(d.model.params.token_budget)
    if section == "chat":
        return d.chat.model_dump() if d.chat else {"max_follow_ups": 3} if d.kind == "chat" else None
    if section == "kind":  # chat: fills a form with a person; workflow: runs as a workflow step
        return "chat" if d.kind == "chat" else "workflow"
    if section == "instructions":
        return {"text": d.instructions, "chars": len(d.instructions), "tokens_estimate": _tokens(d.instructions)}
    if section == "skills":
        return [_skill_view(s) for s in raw.get("skills", [])]
    if section == "rules":
        return [_rule_view(r) for r in raw.get("rules", [])]
    if section == "checks":
        return [{k: v for k, v in c.items()} for c in raw.get("validators", [])]
    if section == "records":  # the master forms the agent reads (find_record); a workflow step may point each at its own form
        return [{"name": r["name"], "description": r.get("description") or "", "form": r.get("form"), "form_id": r.get("form_id"),
                 "optional": bool(r.get("optional"))} for r in (raw.get("records") or [])]
    if section == "data_tables":  # shared tables of Settings > Tables the agent reads (find_rows)
        from app.agent_builder.store.data_tables_repo import DataTablesRepository

        shared = DataTablesRepository(repo)
        out = []
        for link in raw.get("data_tables") or []:
            table = await shared.table(link["table_id"])
            out.append({"name": link["name"], "table_id": link["table_id"], "description": link.get("description") or "",
                        "title": table["name"] if table else None, "missing": table is None,
                        "columns": [c["label"] for c in table["columns"]] if table else [],
                        "column_keys": [{"key": c["key"], "label": c["label"]} for c in table["columns"]] if table else [],
                        "write": link.get("write")})
        return out
    if section == "tools":
        return {"enabled": list(d.tools), "required": list(d.required_tools)}
    if section == "formula_tools":  # user-defined formula tools (P4-6a), saved as a whole list; per-tool routes live in formula_api.py
        return list(raw.get("custom_tools") or [])
    if section == "output":
        from app.agent_builder.output_fields import fields_view

        return {"json_schema": raw.get("output", {}).get("json_schema"), "routing": raw.get("output", {}).get("routing"),
                "display": raw.get("display"), "inputs": raw.get("inputs"), "fields": fields_view(raw)}
    res = await _resolved(repo, version)
    if section == "knowledge":
        return {"rulebooks": [{"name": r.name, "revision": r.revision, "active_revision": res["rulebooks"].get(r.name)} for r in d.rulebooks],
                "documents": [{"name": r.name, "kind": r.kind, "revision": r.revision, "active_revision": res["resources"].get(r.name, res["rulebooks"].get(r.name))}
                              for r in d.resources if r.kind in ("document", "rulebook")]}
    if section == "tables":
        return [{"name": r.name, "kind": r.kind, "revision": r.revision, "active_revision": res["resources"].get(r.name)}
                for r in d.resources if r.kind in ("table", "catalog")]
    raise KeyError(section)


def _section_or_404(section: str) -> str:
    if section not in READ_SECTIONS:
        raise HTTPException(status_code=404, detail="Section not found.")
    return section


# --------------------------------------------------------------------------------------------------------- validation of a save
def _validate_item_list(kind: str, value: Any) -> list[dict[str, str]]:
    issues: list[dict[str, str]] = []
    if not isinstance(value, list):
        return [_issue(kind, f"{kind} must be a list")]
    if len(value) > ITEMS_MAX:
        issues.append(_issue(kind, f"at most {ITEMS_MAX} {kind}"))
    seen: set[str] = set()
    singular = "skill" if kind == "skills" else "rule"
    for i, item in enumerate(value[: ITEMS_MAX + 1]):
        p = f"{kind}[{i}]"
        if not isinstance(item, dict):
            issues.append(_issue(p, f"each {singular} must be an object"))
            continue
        name = item.get("name")
        if not isinstance(name, str) or not NAME_RE.match(name):
            issues.append(_issue(f"{p}.name", f"a {singular} name is 1 to 64 letters, digits, spaces, '_', '.' or '-' (no line breaks or backticks, no space at the start or end)"))
        elif name.lower() in seen:
            issues.append(_issue(f"{p}.name", f"duplicate {singular} name {name!r}"))
        else:
            seen.add(name.lower())
        body = item.get("body")
        if isinstance(body, str) and len(body) > ITEM_BODY_MAX:
            issues.append(_issue(f"{p}.body", f"at most {ITEM_BODY_MAX} characters"))
        if isinstance(body, str) and not body.strip():
            issues.append(_issue(f"{p}.body", f"the text of a {singular} cannot be empty"))
        desc = item.get("description")
        if isinstance(desc, str) and len(desc) > ITEM_DESCRIPTION_MAX:
            issues.append(_issue(f"{p}.description", f"at most {ITEM_DESCRIPTION_MAX} characters"))
    return issues


def _with_kind(raw: dict[str, Any], kind: str) -> dict[str, Any]:
    """The definition as the other type of agent. Instructions, skills, rules and tables stay. A chat agent takes its output and inputs from the
    form; a workflow agent starts with the same ones a new agent gets."""
    from app.agent_builder.lifecycle_api import blank_definition

    out = {k: v for k, v in raw.items() if k not in ("output", "inputs", "chat", "display")}
    if kind == "chat":
        return {**out, "kind": "chat", "chat": {"max_follow_ups": 3}}
    blank = blank_definition(raw["agent"], raw.get("name") or raw["agent"], raw.get("description") or "", ["text"])
    return {**out, "kind": blank["kind"], "inputs": blank["inputs"], "output": blank["output"]}


def build_candidate(head_definition: dict[str, Any], section: str, value: Any) -> dict[str, Any]:
    """The head's definition with ``section`` replaced by ``value``, loaded through the import loader and returned canonical
    (``version`` left out). Raises ``HTTPException`` 422 with the issues; nothing here touches the database."""
    from app.agent_builder.definition import DefinitionError, definition_from_dict

    raw = {k: v for k, v in head_definition.items() if k != "version"}
    issues: list[dict[str, str]] = []
    if section == "instructions":
        if not isinstance(value, str) or not value.strip():
            raise _refuse(422, "invalid", issues=[_issue("instructions", "the instructions cannot be empty")])
        if len(value) > INSTRUCTIONS_MAX:
            raise _refuse(422, "invalid", issues=[_issue("instructions", f"at most {INSTRUCTIONS_MAX} characters")])
        raw["instructions"] = value
    elif section in ("skills", "rules"):
        issues = _validate_item_list(section, value)
        raw[section] = value
    elif section == "limits":
        level = value.get("level") if isinstance(value, dict) and set(value) == {"level"} else None
        allowed = [x["level"] for x in limits_view(None)["levels"] if x["allowed"]]
        if level not in allowed:
            raise _refuse(422, "invalid", issues=[_issue("limits.level", f"the reading limit must be one of: {', '.join(allowed)}")])
        model = dict(raw.get("model") or {})
        params = {k: v for k, v in (model.get("params") or {}).items() if k != "token_ceiling"}  # the ceiling follows the budget
        params["token_budget"] = READING_LEVELS[level]
        model["params"] = params
        raw["model"] = model
    elif section == "chat":
        n = value.get("max_follow_ups") if isinstance(value, dict) and set(value) == {"max_follow_ups"} else None
        if raw.get("kind") != "chat" or not isinstance(n, int) or isinstance(n, bool) or not 0 <= n <= 10:
            raise _refuse(422, "invalid", issues=[_issue("chat.max_follow_ups", "a chat agent takes 0 to 10 follow-up questions")])
        raw["chat"] = {"max_follow_ups": n}
    elif section == "kind":
        if value not in ("chat", "workflow"):
            raise _refuse(422, "invalid", issues=[_issue("kind", "choose chat or workflow")])
        if (raw.get("kind") == "chat") != (value == "chat"):
            raw = _with_kind(raw, value)
    elif section == "data_tables":
        items = value if isinstance(value, list) and all(isinstance(x, dict) and set(x) <= {"name", "table_id", "description", "write"} for x in value) else None
        if items is None:
            raise _refuse(422, "invalid", issues=[_issue("data_tables", "give a list of {name, table_id, description, write}")])
        items = [{k: v for k, v in x.items() if not (k == "write" and not v)} for x in items]
        raw["data_tables"] = items or None
        writable = any(x.get("write") for x in items)
        tools = [t for t in (raw.get("tools") or ["submit_output"]) if t not in ("find_rows", "change_rows")]
        raw["tools"] = tools + (["find_rows"] if items else []) + (["change_rows"] if writable else [])
        raw["required_tools"] = [t for t in (raw.get("required_tools") or [])
                                 if not (t == "find_rows" and not items) and not (t == "change_rows" and not writable)]
    elif section == "checks":  # the Checks editor (P4-4): checks_model.prepare_save recompiles builder checks and runs the import's static checks
        from app.agent_builder.checks_model import prepare_save

        checks, issues = prepare_save(head_definition, value)
        raw["validators"] = checks
    elif section == "output":  # the Output fields editor: only plain fields change, see output_fields.py
        from app.agent_builder.output_fields import apply_fields, apply_renames

        renamed, value, found = apply_renames(raw, value)
        schema = None
        if not found:
            schema, found = apply_fields(renamed, value)
        if found:
            raise _refuse(422, "invalid", issues=[_issue(p, m) for p, m in found][:30])
        raw = {**renamed, "output": {**(renamed.get("output") or {}), "json_schema": schema}}
    elif section == "formula_tools":  # P4-6a: shape by the loader, expressions by the CEL engine below
        if not isinstance(value, list):
            raise _refuse(422, "invalid", issues=[_issue("formula_tools", "formula_tools must be a list")])
        before = {t.get("name") for t in raw.get("custom_tools") or [] if isinstance(t, dict)}
        names = {t.get("name") for t in value if isinstance(t, dict)}
        raw["custom_tools"] = value or None
        raw["required_tools"] = [r for r in raw.get("required_tools", []) if r in names or r not in before]  # a deleted tool is no longer required
    elif section in CONNECTOR_SECTIONS:  # P4-6 b, c: web-service and agent tools; saved through the per-tool routes of connector_tools_api.py
        key = CONNECTOR_SECTIONS[section]
        if not isinstance(value, list):
            raise _refuse(422, "invalid", issues=[_issue(section, f"{section} must be a list")])
        before = {t.get("name") for t in raw.get(key) or [] if isinstance(t, dict)}
        names = {t.get("name") for t in value if isinstance(t, dict)}
        raw[key] = value or None
        raw["required_tools"] = [r for r in raw.get("required_tools", []) if r in names or r not in before]
    else:  # callers check WRITE_SECTIONS first
        raise _refuse(422, "section_read_only", section=section, detail="Only instructions, skills and rules can be saved here.")
    try:
        parsed = definition_from_dict(raw)
        loaded = parsed.to_dict()
        if section == "formula_tools":
            from app.agent_builder.tools.custom import check_formula_tools

            issues += [_issue(i.path, observability.clip(i.message, 300)) for i in check_formula_tools(parsed)]
    except DefinitionError as exc:
        seen = {(i["path"], i["message"]) for i in issues}
        issues += [_issue(i.path, observability.clip(i.message, 300)) for i in exc.issues if (i.path, i.message) not in seen]
    if issues:
        raise _refuse(422, "invalid", issues=issues[:30])
    return loaded


# ----------------------------------------------------------------------------------------------------------------- diff
def _udiff(a: str, b: str, label: str) -> str:
    lines = list(difflib.unified_diff(a.splitlines(), b.splitlines(), fromfile=f"{label} (before)", tofile=f"{label} (after)", n=2, lineterm=""))
    text = "\n".join(lines) + "\n" if lines else ""
    return text if len(text) <= DIFF_CLIP else text[:DIFF_CLIP] + "\n... (diff clipped)\n"


def _diff_items(a: list[dict[str, Any]], b: list[dict[str, Any]], kind: str) -> dict[str, Any]:
    am, bm = {x["name"]: x for x in a}, {x["name"]: x for x in b}
    added = [n for n in bm if n not in am]
    removed = [n for n in am if n not in bm]
    changed = []
    for name in bm:
        if name in am and am[name] != bm[name]:
            fields = [k for k in sorted(set(am[name]) | set(bm[name])) if am[name].get(k) != bm[name].get(k)]
            entry: dict[str, Any] = {"name": name, "fields": fields}
            if "body" in fields:
                entry["body_diff"] = _udiff(am[name].get("body", ""), bm[name].get("body", ""), f"{kind}/{name}")
            changed.append(entry)
    common_a = [n for n in am if n in bm]
    common_b = [n for n in bm if n in am]
    return {"changed": bool(added or removed or changed or common_a != common_b), "added": added, "removed": removed, "changed_items": changed,
            "reordered": common_a != common_b}


def diff_definitions(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    ia, ib = a.get("instructions", ""), b.get("instructions", "")
    out: dict[str, Any] = {"instructions": {"changed": ia != ib, "diff": _udiff(ia, ib, "instructions") if ia != ib else ""},
                           "skills": _diff_items(a.get("skills", []), b.get("skills", []), "skills"),
                           "rules": _diff_items(a.get("rules", []), b.get("rules", []), "rules")}
    handled = {"instructions", "skills", "rules", "validators", "version", "custom_tools"}
    others = sorted(k for k in set(a) | set(b) if k not in handled and a.get(k) != b.get(k))
    from app.agent_builder.checks_model import diff_checks

    out["checks"] = diff_checks(a.get("validators", []), b.get("validators", []))
    ft = _diff_items(a.get("custom_tools") or [], b.get("custom_tools") or [], "formula_tools")
    out["formula_tools"] = ft
    out["other_sections_changed"] = others
    out["changed"] = bool(out["instructions"]["changed"] or out["skills"]["changed"] or out["rules"]["changed"] or out["checks"]["changed"] or ft["changed"] or others)
    return out


# ------------------------------------------------------------------------------------------------------------------- reads
async def _editor_view(repo: Any, agent: dict[str, Any]) -> dict[str, Any]:
    from app.agent_builder.store.draft_repo import DraftRepository, etag_of

    drafts = DraftRepository(repo)
    head = await drafts.head(str(agent["id"]))
    live = await repo.get_version(str(agent["current_version_id"])) if agent.get("current_version_id") else None
    sections = {s: await section_value(repo, head, s) for s in READ_SECTIONS}
    writable = list(WRITE_SECTIONS)
    if sections["chat"] is None:  # only a chat agent has chat settings
        del sections["chat"]
        writable.remove("chat")
    return {"agent": {"slug": agent["slug"], "name": agent["name"], "kind": agent["kind"]}, "etag": etag_of(head),
            "head": _version_view(head, agent.get("current_version_id")), "live": _version_view(live, agent.get("current_version_id")) if live else None,
            "pending_draft": head["state"] == "draft", "save": await save_mode(repo, agent), "writable_sections": writable, "sections": sections}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft")
async def draft_get(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    agent = await _agent_or_404(repo, slug)
    try:
        return await _editor_view(repo, agent)
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Agent has no version.") from None


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/sections/{section}")
async def draft_get_section(tenant_id: str, slug: str, section: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError
    from app.agent_builder.store.draft_repo import DraftRepository, etag_of

    _section_or_404(section)
    agent = await _agent_or_404(repo, slug)
    try:
        head = await DraftRepository(repo).head(str(agent["id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Agent has no version.") from None
    return {"section": section, "writable": section in WRITE_SECTIONS, "etag": etag_of(head), "head": _version_view(head, agent.get("current_version_id")),
            "value": await section_value(repo, head, section)}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/history")
async def draft_history(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store.draft_repo import DraftRepository

    agent = await _agent_or_404(repo, slug)
    from app.agent_builder.overview import owner_label

    rows = await DraftRepository(repo).history(str(agent["id"]))
    out = [_version_view(v, agent.get("current_version_id")) for v in rows]
    for view in out:  # who saved it, as a person reads it: "You" / "EZOFIS", never a raw user id
        view["saved_by"] = owner_label({"owner": view.get("saved_by")}, actor.id)
    return {"versions": out}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/diff")
async def draft_diff(tenant_id: str, slug: str, from_: Optional[int] = Query(None, alias="from", ge=1), to: Optional[int] = Query(None, ge=1),
                     actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Compare two versions by number. Default: the head (``to``) against the version before it (``from``)."""
    agent = await _agent_or_404(repo, slug)
    return await _diff(repo, agent, from_, to)


async def _diff(repo: Any, agent: dict[str, Any], from_: Optional[int], to: Optional[int]) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError
    from app.agent_builder.store.draft_repo import DraftRepository

    drafts = DraftRepository(repo)
    rows = await drafts.history(str(agent["id"]), limit=500)
    by_number = {r["number"]: r for r in rows}
    if not by_number:
        raise HTTPException(status_code=404, detail="Agent has no version.")
    to_n = to if to is not None else max(by_number)
    if from_ is None:
        earlier = [n for n in by_number if n < to_n]
        if not earlier:
            raise _refuse(404, "no_previous_version", detail="There is no earlier version to compare with.")
        from_ = max(earlier)
    if to_n not in by_number or from_ not in by_number:
        raise HTTPException(status_code=404, detail="Version not found.")
    try:
        a = await repo.get_version(str(by_number[from_]["id"]))
        b = await repo.get_version(str(by_number[to_n]["id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Version not found.") from None
    live = agent.get("current_version_id")
    return {"from": _version_view(a, live), "to": _version_view(b, live), **diff_definitions(a["definition"], b["definition"])}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/audit")
async def draft_audit(tenant_id: str, slug: str, limit: int = 50, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store.draft_repo import DraftRepository

    agent = await _agent_or_404(repo, slug)
    rows = await DraftRepository(repo).audit(str(agent["id"]), limit=limit)
    return {"entries": [{"id": str(r["id"]), "at": _iso(r["at"]), "action": r["action"], "section": r.get("section"), "version_number": r.get("version_number"),
                         "actor": r["actor"], "actor_role": r.get("actor_role"), "note": r.get("note"), "outcome": r["outcome"],
                         "detail": r.get("detail") or {}} for r in rows]}


# ------------------------------------------------------------------------------------------------------------------ writes
@router.put("/tenants/{tenant_id}/agents/{slug}/draft/sections/{section}")
async def draft_put_section(tenant_id: str, slug: str, section: str, request: Request, actor: Actor = Depends(get_actor),
                            repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Save one section. Order of refusals: unknown section 404, read-only section 422, missing ETag 422, stale ETag 409, invalid content 422."""
    from app.agent_builder.store import NotFoundError
    from app.agent_builder.store.draft_repo import DraftRepository, etag_of

    _section_or_404(section)
    if section not in WRITE_SECTIONS:
        raise _refuse(422, "section_read_only", section=section, detail="Only instructions, skills, rules, checks, formula tools, output fields, limits and starter updates can be saved here.")
    body = await _body(request, SectionBody)
    expected = _etag_from(request, body.etag)
    note = _note(body.note)
    agent = await _agent_or_404(repo, slug)
    drafts = DraftRepository(repo)
    try:
        head = await drafts.head(str(agent["id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Agent has no version.") from None
    if etag_of(head) != expected:
        raise _refuse(409, "stale_etag", current_etag=etag_of(head), detail="The agent was changed by someone else since you opened it. Reload to see their change.")
    if section == "starter_update":
        return await apply_starter_update(repo, agent, head, body.value, expected=expected, actor=actor, tenant_id=tenant_id, slug=slug)
    candidate = build_candidate(head["definition"], section, body.value)
    return await commit_candidate(repo, agent, candidate, section=section, expected=expected, note=note, actor=actor, tenant_id=tenant_id, slug=slug)


def _checks_that_do_not_compile(definition: dict[str, Any]) -> list[str]:
    """One line per check that cannot run against the definition's own output, such as one naming a field the output does not have."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.validators.adapter import CelValidator
    from app.agent_builder.validators.runner import ValidatorCompileError

    try:
        CelValidator(definition_from_dict(definition))
    except ValidatorCompileError as exc:
        return [f"{i.validator_id}: {i.issue.message}" for i in exc.issues]
    return []


async def apply_starter_update(repo: Any, agent: dict[str, Any], head: dict[str, Any], value: Any, *, expected: str, actor: Actor,
                               tenant_id: str, slug: str) -> dict[str, Any]:
    """Take EZOFIS's newer starter agent into a DRAFT (never published here). ``value.take`` names the conflicts where EZOFIS's value wins."""
    from app.agent_builder import starter_updates
    from app.agent_builder.definition import DefinitionError, definition_from_dict
    from app.agent_builder.store.draft_repo import DraftRepository, StaleEtagError, etag_of

    take = value.get("take", []) if isinstance(value, dict) and set(value) <= {"take"} else None
    if not isinstance(take, list) or not all(isinstance(t, str) for t in take):
        raise _refuse(422, "invalid", issues=[_issue("starter_update", "the value must be {take: [conflict paths]}")])
    merged, view = await starter_updates.compare(repo, agent, head["definition"], frozenset(take))
    if not view["available"]:
        raise _refuse(422, "invalid", issues=[_issue("starter_update", "there is no update for this agent")])
    try:
        candidate = definition_from_dict(merged).to_dict()
    except DefinitionError as exc:
        raise _refuse(422, "invalid", issues=[_issue(i.path, observability.clip(i.message, 300)) for i in exc.issues][:30]) from None
    candidate.pop("version", None)
    broken = _checks_that_do_not_compile(candidate)
    if broken and not _checks_that_do_not_compile(head["definition"]):
        raise _refuse(422, "invalid", issues=[_issue("starter_update", observability.clip(f"The update would leave a check that cannot run: {m}", 300))
                                              for m in broken][:30])
    try:
        result = await DraftRepository(repo).save(str(agent["id"]), candidate, expected_etag=expected, actor=actor.id, actor_role=actor.role,
                                                  section="starter_update", note="Starter update", publish=False)
    except StaleEtagError as exc:
        raise _refuse(409, "stale_etag", current_etag=exc.current, detail="The agent was changed by someone else since you opened it. Reload to see their change.") from None
    version = result["version"]
    if result["outcome"] != "unchanged":
        await starter_updates.record_taken(repo, str(agent["id"]), version, actor=actor.id, actor_role=actor.role,
                                           shipped=await starter_updates.shipped_for(repo, agent))
    logger.info("agent_starter_update_taken", extra={"tenant_id": tenant_id, "agent": slug, "agent_version": version["number"], "actor": actor.id})
    agent = await repo.get_agent(str(agent["id"]))
    return {"etag": etag_of(version), "outcome": result["outcome"], "version": _version_view(version, agent.get("current_version_id")),
            "live": False, "save": await save_mode(repo, agent), "needs": "evaluation"}


async def commit_candidate(repo: Any, agent: dict[str, Any], candidate: dict[str, Any], *, section: str, expected: str, note: Optional[str], actor: Actor,
                           tenant_id: str, slug: str, default_note: Optional[str] = None, secrets: Any = None) -> dict[str, Any]:
    """Store a validated candidate as the new head (live at once unless the tenant's evaluation gate is on). Shared by the section PUT and the
    per-tool routes of ``formula_api.py``."""
    from app.agent_builder.definition import definition_warnings, load_definition
    from app.agent_builder.store.draft_repo import DraftRepository, StaleEtagError, etag_of
    from app.agent_builder.validators.adapter import publish_check

    if section in CONNECTOR_SECTIONS:  # checks that need the tenant's data: the saved secret exists, the other agent is published, no cycle
        from app.agent_builder.tools.connector_checks import check_connector_tools

        found = await check_connector_tools(repo, load_definition(candidate), secrets)
        if section == "connector_tools":  # the connection is the tenant's and of the tool's system (at save only: a release picks its own)
            from app.agent_builder.tools.connector_checks import check_connected_tools

            found += await check_connected_tools(load_definition(candidate), secrets)
        if found:
            raise _refuse(422, "invalid", issues=[_issue(i.path, observability.clip(i.message, 300)) for i in found][:30])
    if section == "data_tables":
        from app.agent_builder.store.data_tables_repo import DataTablesRepository

        shared = DataTablesRepository(repo)
        missing = [t["name"] for t in (candidate.get("data_tables") or []) if await shared.table(t["table_id"]) is None]
        if missing:
            raise _refuse(422, "invalid", issues=[_issue("data_tables", f"there is no table in Settings > Tables for: {', '.join(missing)}")])
    drafts = DraftRepository(repo)
    mode = await save_mode(repo, agent)
    require_expected_mode(actor, mode)
    publish = not mode["evaluation_gate"] and section != "kind"  # a change of type waits for Publish
    publish_issues: list[str] = []
    if publish:
        issues = await publish_check(repo, {"definition": candidate, "agent_id": agent["id"]})
        publish_issues = [observability.clip(str(i), 300) for i in issues][:20]
    try:
        result = await drafts.save(str(agent["id"]), candidate, expected_etag=expected, actor=actor.id, actor_role=actor.role, section=section,
                                   note=note or default_note or f"Edited {section}", publish=publish, publish_issues=publish_issues,
                                   may_link=actor.tenant_admin)
    except StaleEtagError as exc:
        raise _refuse(409, "stale_etag", current_etag=exc.current, detail="The agent was changed by someone else since you opened it. Reload to see their change.") from None
    version = result["version"]
    if section == "kind" and not agent.get("current_version_id"):  # never published: the list and the pickers can follow at once
        await repo.update_agent(str(agent["id"]), updated_by=actor.id, kind=version["definition"]["kind"])
    agent = await repo.get_agent(str(agent["id"]))
    out: dict[str, Any] = {"etag": etag_of(version), "outcome": result["outcome"], "version": _version_view(version, agent.get("current_version_id")),
                           "live": result["outcome"] == "published" or bool(result.get("draft_removed")), "save": mode}
    if result["outcome"] == "draft":
        out["needs"] = "evaluation" if mode["evaluation_gate"] else "fixes"
        if publish_issues:
            out["publish_blocked"] = {"error": "definition_check_failed", "issues": publish_issues}
    warnings = definition_warnings(load_definition(candidate))
    if warnings:
        out["warnings"] = warnings[:30]
    logger.info("agent_draft_saved", extra={"tenant_id": tenant_id, "agent": slug, "section": section, "agent_version": version["number"],
                                            "outcome": result["outcome"], "actor": actor.id, "actor_role": actor.role})
    return out


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/rollback")
async def draft_rollback(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError
    from app.agent_builder.store.draft_repo import DraftRepository, PendingDraftError, StaleEtagError, etag_of

    body = await _body(request, RollbackBody)
    expected = _etag_from(request, body.etag)
    note = _note(body.note)
    agent = await _agent_or_404(repo, slug)
    try:
        result = await DraftRepository(repo).rollback(str(agent["id"]), body.version, expected_etag=expected, actor=actor.id, actor_role=actor.role,
                                                       note=note, discard_pending_draft=body.discard_pending_draft)
    except StaleEtagError as exc:
        raise _refuse(409, "stale_etag", current_etag=exc.current, detail="The agent was changed by someone else since you opened it. Reload to see their change.") from None
    except PendingDraftError:
        raise _refuse(409, "pending_draft_exists", detail="A draft is waiting for its evaluation. Send discard_pending_draft: true to drop it and roll back.") from None
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Version not found.") from None
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    version = result["version"]
    logger.info("agent_draft_rolled_back", extra={"tenant_id": tenant_id, "agent": slug, "from_version": body.version, "agent_version": version["number"], "actor": actor.id})
    return {"etag": etag_of(version), "outcome": "rolled_back", "live": True, "version": _version_view(version, str(version["id"]))}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/settings")
async def draft_settings_get(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await save_mode(repo, await _agent_or_404(repo, slug))


@router.put("/tenants/{tenant_id}/agents/{slug}/draft/settings")
async def draft_settings_put(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Switch the tenant's evaluation gate for Save on or off (``null`` = back to the server default). Needs ``manage``."""
    from app.agent_builder.store.draft_repo import SETTING_EVALUATION_GATE, DraftRepository

    body = await _body(request, SettingsBody)
    agent = await _agent_or_404(repo, slug)
    await DraftRepository(repo).set_setting(str(agent["id"]), SETTING_EVALUATION_GATE, body.evaluation_gate, actor=actor.id, actor_role=actor.role)
    logger.info("agent_draft_settings_set", extra={"tenant_id": tenant_id, "agent": slug, "evaluation_gate": body.evaluation_gate, "actor": actor.id, "actor_role": actor.role})
    return await save_mode(repo, agent)
