"""Evaluation API of the Agents module (slice A1a; contract: contracts/agent-builder/evaluation-api.md).

Test-set and case CRUD and import, the estimate before a run, start (background job), progress and results, the plain-language "why" of a case, and
publish readiness. Same trust model as the other internal Agent Builder routers: the .NET API authenticates the person and calls with
``X-Gateway-Key`` and the actor headers; ``get_actor`` enforces the route table.

Who sees what: this service cannot tell a Tenant Admin from an editor (the .NET API sends ``staff`` or ``tenant_user``), so everything technical is
placed in ONE key, ``admin``, which the .NET controller removes unless the caller is a Tenant Admin or EZOFIS staff. Holdout cases are only read
when the request carries ``include_holdout=true``, which the controller sets for those callers only.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import math
import re
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.agent_builder import chat, eval_jobs, readiness, step_sentences
from app.agent_builder.api import _body, _uuid, build_runner, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor
from app.agent_builder.evaluation.scoring import decision_value
from app.agent_builder.run_panel_api import MAX_EXPECTED_BYTES, _clean_inputs, _clean_name, _size
from app.config import get_settings
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-evaluation"], dependencies=[Depends(require_key)])

# Route keys. Reading cases and results needs ``edit`` (they hold the agent's inputs); writing needs ``edit``; the list of evaluations and the
# readiness hold no case text, so ``view`` is enough. A separate write key (not ``draft_write``) so the edit-scope rule for shared agents, which
# is about changing a definition, does not stop a customer from evaluating one.
DEFAULT_ROUTE_ACTIONS.update({"eval_write": ["edit"]})
ENDPOINT_ROUTES.update({
    "evalapi_set_create": "eval_write", "evalapi_set_update": "eval_write", "evalapi_set_delete": "eval_write", "evalapi_cases_list": "draft_read",
    "evalapi_case_add": "eval_write", "evalapi_case_get": "draft_read", "evalapi_case_update": "eval_write", "evalapi_case_delete": "eval_write",
    "evalapi_import": "eval_write", "evalapi_estimate": "draft_read", "evalapi_start": "eval_write", "evalapi_cancel": "eval_write",
    "evalapi_list": "agent_read", "evalapi_get": "draft_read", "evalapi_case_why": "draft_read", "evalapi_readiness": "agent_read",
})

MAX_CASES_PER_SET = 500
MAX_REPEATS = 5
MAX_IMPORT_BYTES = 1_000_000
MAX_IMPORT_PREVIEW = 50
SECONDS_PER_RUN = 30


# ------------------------------------------------------------------ helpers
def store_for(repo: Any) -> Any:
    """The repository plus the queries of ``EvalStore``. A repository that already has them (a test fake) is used as it is."""
    if hasattr(repo, "update_test_case"):
        return repo
    from app.agent_builder.store.eval_store import EvalStore

    return EvalStore(repo)


def _iso(v: Any) -> Optional[str]:
    return v.isoformat() if hasattr(v, "isoformat") else (str(v) if v is not None else None)


def _fail(status: int, error: str, detail: str, **extra: Any) -> HTTPException:
    return HTTPException(status_code=status, detail={"error": error, "detail": detail, **extra})


async def _agent_or_404(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


async def _set_or_404(store: Any, set_id: str) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    try:
        return await store.get_test_set(_uuid(set_id, "test set id"))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Test set not found.") from None


async def _case_or_404(store: Any, case_id: str) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    try:
        return await store.get_test_case(_uuid(case_id, "case id"))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Test case not found.") from None


def _set_view(s: dict[str, Any], case_count: Optional[int] = None) -> dict[str, Any]:
    return {"id": str(s["id"]), "name": s["name"], "description": s.get("description") or "",
            "case_count": case_count if case_count is not None else int(s.get("case_count") or 0), "created_at": _iso(s.get("created_at"))}


def case_view(c: dict[str, Any]) -> dict[str, Any]:
    tags = [str(t) for t in (c.get("tags") or [])]
    return {"id": str(c["id"]), "test_set_id": str(c["test_set_id"]), "name": c["name"], "inputs": c.get("inputs") or {}, "expected": c.get("expected_accepted"),
            "tags": tags, "important": readiness.is_important(tags), "notes": c.get("notes"), "source": c.get("source"),
            "kind": c.get("split") or "dev", "created_at": _iso(c.get("created_at"))}


def _tags(tags: list[str], important: Optional[bool]) -> list[str]:
    out = [t.strip()[:40] for t in tags if isinstance(t, str) and t.strip()]
    out = list(dict.fromkeys(out))
    if important is True and readiness.IMPORTANT_TAG not in [t.lower() for t in out]:
        out.append(readiness.IMPORTANT_TAG)
    if important is False:
        out = [t for t in out if t.lower() != readiness.IMPORTANT_TAG]
    return out[:10]


def _clean_expected(expected: Any) -> Optional[dict[str, Any]]:
    if expected is None:
        return None
    if isinstance(expected, str):
        expected = {"decision": expected}
    if not isinstance(expected, dict):
        raise HTTPException(status_code=422, detail="expected must be an object such as {\"decision\": \"approve\"}")
    if _size(expected) > MAX_EXPECTED_BYTES:
        raise HTTPException(status_code=413, detail="the expected output is too large to store")
    return expected


def _clean_notes(notes: Optional[str]) -> Optional[str]:
    return (notes or "").strip()[:2000] or None


def _log(event: str, tenant_id: str, actor: Actor, **extra: Any) -> None:
    logger.info(event, extra={"tenant_id": tenant_id, "actor": actor.id, "actor_role": actor.role, **extra})


async def _all_sets(store: Any, agent_id: str) -> list[dict[str, Any]]:
    return await store.list_test_sets(agent_id)


async def _select_sets(store: Any, agent_id: str, wanted: Optional[list[str]]) -> list[dict[str, Any]]:
    sets = await _all_sets(store, agent_id)
    if not wanted:
        return sets
    ids = {_uuid(w, "set id") for w in wanted}
    chosen = [s for s in sets if str(s["id"]) in ids]
    if len(chosen) != len(ids):
        raise HTTPException(status_code=404, detail="Test set not found.")
    return chosen


async def _cases_of(store: Any, sets: list[dict[str, Any]]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """The dev cases of the sets (holdout cases are never run in this release)."""
    out = []
    for s in sets:
        for c in await store.list_test_cases(str(s["id"]), split="dev"):
            out.append((s, c))
    return out


# ------------------------------------------------------------------ test sets
class SetBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    description: str = ""


class SetPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    description: Optional[str] = None


class CaseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    expected: Any = None
    tags: list[str] = Field(default_factory=list)
    important: Optional[bool] = None
    notes: Optional[str] = None


class CasePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    inputs: Optional[dict[str, Any]] = None
    expected: Any = None
    tags: Optional[list[str]] = None
    important: Optional[bool] = None
    notes: Optional[str] = None


@router.post("/tenants/{tenant_id}/agents/{slug}/test-sets", status_code=201)
async def evalapi_set_create(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, SetBody)
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    name = _clean_name(body.name, "name")
    if await store.find_test_set(str(agent["id"]), name):
        raise _fail(409, "set_exists", "A test set with this name already exists.")
    s = await store.create_test_set(str(agent["id"]), name=name, description=(body.description or "").strip()[:500], created_by=actor.id)
    _log("agent_eval_set_created", tenant_id, actor, agent=slug, test_set=str(s["id"]))
    return {"test_set": _set_view(s, 0)}


@router.patch("/tenants/{tenant_id}/test-sets/{set_id}")
async def evalapi_set_update(tenant_id: str, set_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, SetPatch)
    store = store_for(repo)
    current = await _set_or_404(store, set_id)
    name = _clean_name(body.name, "name") if body.name is not None else None
    if name and name != current["name"] and await store.find_test_set(str(current["agent_id"]), name):
        raise _fail(409, "set_exists", "A test set with this name already exists.")
    s = await store.update_test_set(str(current["id"]), name=name, description=None if body.description is None else body.description.strip()[:500])
    _log("agent_eval_set_updated", tenant_id, actor, test_set=str(s["id"]))
    return {"test_set": _set_view(s, len(await store.list_test_cases(str(s["id"]))))}


@router.delete("/tenants/{tenant_id}/test-sets/{set_id}")
async def evalapi_set_delete(tenant_id: str, set_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    s = await _set_or_404(store, set_id)
    if await store.test_set_used(str(s["id"])):
        raise _fail(409, "set_in_use", "An evaluation used this test set, so it is kept as evidence of earlier versions. You can rename it or edit its cases.")
    n = await store.delete_test_set(str(s["id"]))
    _log("agent_eval_set_deleted", tenant_id, actor, test_set=str(s["id"]), cases_deleted=n)
    return {"deleted": True, "cases_deleted": n}


@router.get("/tenants/{tenant_id}/test-sets/{set_id}/cases")
async def evalapi_cases_list(tenant_id: str, set_id: str, include_holdout: bool = False, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    s = await _set_or_404(store, set_id)
    cases = await store.list_test_cases(str(s["id"]), split=None if include_holdout else "dev")
    return {"test_set": _set_view(s, len(cases)), "cases": [case_view(c) for c in cases]}


async def _check_new_case(store: Any, set_row: dict[str, Any], name: str) -> None:
    existing = await store.list_test_cases(str(set_row["id"]))
    if len(existing) >= MAX_CASES_PER_SET:
        raise _fail(422, "too_many_cases", f"A test set holds at most {MAX_CASES_PER_SET} cases.")
    if any(c["name"] == name for c in existing):
        raise _fail(409, "case_exists", "A test case with this name is already in the set.")


@router.post("/tenants/{tenant_id}/test-sets/{set_id}/cases", status_code=201)
async def evalapi_case_add(tenant_id: str, set_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, CaseBody)
    store = store_for(repo)
    s = await _set_or_404(store, set_id)
    name = _clean_name(body.name, "name")
    inputs = _clean_inputs(body.inputs)
    if not inputs:
        raise HTTPException(status_code=422, detail="a test case needs an input: a message or fields")
    expected = _clean_expected(body.expected)
    await _check_new_case(store, s, name)
    c = await store.add_test_case(str(s["id"]), name=name, inputs=inputs, expected_accepted=expected, tags=_tags(body.tags, body.important),
                                  source="evaluation_api", notes=_clean_notes(body.notes))
    _log("agent_eval_case_added", tenant_id, actor, test_set=str(s["id"]), case=str(c["id"]))
    return {"case": case_view(c)}


@router.get("/tenants/{tenant_id}/test-cases/{case_id}")
async def evalapi_case_get(tenant_id: str, case_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return {"case": case_view(await _case_or_404(store_for(repo), case_id))}


@router.patch("/tenants/{tenant_id}/test-cases/{case_id}")
async def evalapi_case_update(tenant_id: str, case_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, CasePatch)
    sent = body.model_fields_set
    store = store_for(repo)
    current = await _case_or_404(store, case_id)
    fields: dict[str, Any] = {}
    if body.name is not None:
        name = _clean_name(body.name, "name")
        if name != current["name"] and any(c["name"] == name for c in await store.list_test_cases(str(current["test_set_id"]))):
            raise _fail(409, "case_exists", "A test case with this name is already in the set.")
        fields["name"] = name
    if body.inputs is not None:
        inputs = _clean_inputs(body.inputs)
        if not inputs:
            raise HTTPException(status_code=422, detail="a test case needs an input: a message or fields")
        fields["inputs"] = inputs
    if "expected" in sent:
        fields["expected_accepted"] = _clean_expected(body.expected)
    if body.tags is not None or body.important is not None:
        fields["tags"] = _tags(body.tags if body.tags is not None else list(current.get("tags") or []), body.important)
    if "notes" in sent:
        fields["notes"] = _clean_notes(body.notes)
    c = await store.update_test_case(str(current["id"]), **fields) if fields else current
    _log("agent_eval_case_updated", tenant_id, actor, case=str(current["id"]), changed=sorted(fields))
    return {"case": case_view(c)}


@router.delete("/tenants/{tenant_id}/test-cases/{case_id}")
async def evalapi_case_delete(tenant_id: str, case_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    c = await _case_or_404(store, case_id)
    if await store.used_case(str(c["id"])):
        raise _fail(409, "case_in_use", "An evaluation used this case, so it is kept as evidence of earlier versions. Edit it instead.")
    await store.delete_test_case(str(c["id"]))
    _log("agent_eval_case_deleted", tenant_id, actor, case=str(c["id"]))
    return {"deleted": True}


# ------------------------------------------------------------------ import
class ImportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    format: str
    content: str
    check: bool = False


def _typed(value: str) -> Any:
    text = value.strip()
    try:
        return int(text)
    except ValueError:
        pass
    try:
        number = float(text)
        return number if math.isfinite(number) else text
    except ValueError:
        return text


def _yes(value: Any) -> Optional[bool]:
    if isinstance(value, bool):
        return value
    text = str(value or "").strip().lower()
    return True if text in ("yes", "y", "true", "1") else False if text in ("no", "n", "false", "0") else None


def _rows_from_csv(content: str) -> list[dict[str, Any]]:
    reader = csv.DictReader(io.StringIO(content))
    if not reader.fieldnames or "name" not in [f.strip().lower() for f in reader.fieldnames]:
        raise HTTPException(status_code=422, detail="the first row must name the columns, and one column must be called name")
    rows = []
    for raw in reader:
        row = {(k or "").strip().lower(): (v or "") for k, v in raw.items() if k is not None}
        known = {"name", "message", "expected", "tags", "important", "notes"}
        fields = {k: _typed(v) for k, v in row.items() if k not in known and v.strip()}
        rows.append({"name": row.get("name", ""), "message": row.get("message", ""), "fields": fields, "expected": row.get("expected", "").strip() or None,
                     "tags": [t for t in row.get("tags", "").split(";") if t.strip()], "important": _yes(row.get("important")), "notes": row.get("notes", "")})
    return rows


def _rows_from_json(content: str) -> list[dict[str, Any]]:
    try:
        data = json.loads(content)
    except ValueError:
        raise HTTPException(status_code=422, detail="the text is not valid JSON") from None
    if isinstance(data, dict):
        data = data.get("cases")
    if not isinstance(data, list):
        raise HTTPException(status_code=422, detail="expected a list of cases, or an object with a cases list")
    return [r if isinstance(r, dict) else {} for r in data]


@router.post("/tenants/{tenant_id}/test-sets/{set_id}/import")
async def evalapi_import(tenant_id: str, set_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, ImportBody)
    if body.format not in ("json", "csv"):
        raise HTTPException(status_code=422, detail="format must be json or csv")
    if len(body.content.encode("utf-8")) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="the list is too large to import")
    store = store_for(repo)
    s = await _set_or_404(store, set_id)
    rows = _rows_from_csv(body.content) if body.format == "csv" else _rows_from_json(body.content)
    existing = {c["name"] for c in await store.list_test_cases(str(s["id"]))}
    room = MAX_CASES_PER_SET - len(existing)
    problems: list[dict[str, Any]] = []
    ready: list[dict[str, Any]] = []
    seen: set[str] = set()
    for i, r in enumerate(rows, start=1):
        try:
            name = _clean_name(str(r.get("name") or ""), "name")
            if name in existing or name in seen:
                raise HTTPException(status_code=422, detail="a case with this name already exists")
            inputs: dict[str, Any] = {}
            if str(r.get("message") or "").strip():
                inputs["message"] = str(r["message"])
            if isinstance(r.get("fields"), dict) and r["fields"]:
                inputs["fields"] = r["fields"]
            inputs = _clean_inputs(inputs)
            if not inputs:
                raise HTTPException(status_code=422, detail="the case has no message and no fields")
            if len(ready) >= room:
                raise HTTPException(status_code=422, detail=f"the set is full ({MAX_CASES_PER_SET} cases)")
            ready.append({"row": i, "name": name, "inputs": inputs, "expected": _clean_expected(r.get("expected")),
                          "tags": _tags([str(t).strip() for t in (r.get("tags") or [])], r.get("important") if isinstance(r.get("important"), bool) else _yes(r.get("important"))),
                          "notes": _clean_notes(r.get("notes") if isinstance(r.get("notes"), str) else None)})
            seen.add(name)
        except HTTPException as exc:
            problems.append({"row": i, "message": str(exc.detail)})
    result: dict[str, Any] = {"check": body.check, "created": 0, "skipped": len(problems), "problems": problems[:50]}
    if body.check:
        result["would_create"] = len(ready)
        # what each good row would become, as the server read it (the screen shows this; it never parses the file itself)
        result["preview"] = [{"row": r["row"], "name": r["name"], "inputs": r["inputs"], "expected": r["expected"],
                              "important": readiness.is_important(r["tags"]), "tags": [t for t in r["tags"] if t != "important"]} for r in ready[:MAX_IMPORT_PREVIEW]]
        return result
    created = []
    for r in ready:
        c = await store.add_test_case(str(s["id"]), name=r["name"], inputs=r["inputs"], expected_accepted=r["expected"], tags=r["tags"],
                                      source="import", notes=r["notes"])
        created.append(case_view(c))
    result.update(created=len(created), cases=created)
    _log("agent_eval_cases_imported", tenant_id, actor, test_set=str(s["id"]), cases_created=len(created), skipped=len(problems), format=body.format)
    return result


# ------------------------------------------------------------------ estimate and start
class EstimateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sets: Optional[list[str]] = None
    cases: Optional[list[str]] = None
    repeats: int = 1
    version_id: Optional[str] = None


async def _target_version(store: Any, agent: dict[str, Any], version_id: Optional[str]) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    if version_id:
        try:
            v = await store.get_version(_uuid(version_id, "version_id"))
        except NotFoundError:
            raise HTTPException(status_code=404, detail="Version not found.") from None
        if str(v["agent_id"]) != str(agent["id"]):
            raise HTTPException(status_code=404, detail="Version not found.")
        return v
    versions = await store.list_versions(str(agent["id"]))
    if not versions:
        raise _fail(422, "invalid", "This agent has no version to evaluate.")
    return versions[0]


def _version_view(v: dict[str, Any]) -> dict[str, Any]:
    return {"id": str(v["id"]), "number": v["number"], "state": v["state"]}


def _repeats(n: int) -> int:
    if not 1 <= n <= MAX_REPEATS:
        raise HTTPException(status_code=422, detail=f"repeats must be between 1 and {MAX_REPEATS}")
    return n


def time_text(runs: int, concurrency: int = eval_jobs.DEFAULT_CONCURRENCY) -> str:
    seconds = math.ceil(runs / max(1, concurrency)) * SECONDS_PER_RUN
    if seconds <= 60:
        return "about a minute"
    return f"about {round(seconds / 60)} minutes"


MAX_CASE_FILTER = 500


def _pick_cases(pairs: list[tuple[dict[str, Any], dict[str, Any]]], wanted: Optional[list[str]]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """Only the named cases (``cases`` filter). Every id must be a dev case of the chosen sets: a holdout case or another agent's case is 404."""
    if wanted is None:
        return pairs
    if not wanted:
        raise _fail(422, "invalid", "Name at least one test case, or leave the case list out to run every case.")
    if len(wanted) > MAX_CASE_FILTER:
        raise _fail(422, "invalid", f"At most {MAX_CASE_FILTER} test cases can be named.")
    ids = {_uuid(w, "case id") for w in wanted}
    chosen = [(s, c) for s, c in pairs if str(c["id"]) in ids]
    if len(chosen) != len(ids):
        raise HTTPException(status_code=404, detail="Test case not found.")
    return chosen


async def _plan(store: Any, agent: dict[str, Any], body_sets: Optional[list[str]], version_id: Optional[str], repeats: int,
                body_cases: Optional[list[str]] = None) -> dict[str, Any]:
    version = await _target_version(store, agent, version_id)
    sets = await _select_sets(store, str(agent["id"]), body_sets)
    pairs = _pick_cases(await _cases_of(store, sets), body_cases)  # holdout cases are never run in this release
    rows = [c for _s, c in pairs]
    need_files = [c["name"] for c in rows if eval_jobs.needs_files(c)]
    runnable = [(s, c) for s, c in pairs if not eval_jobs.needs_files(c)]
    problems: list[str] = []
    if not rows:
        problems.append("There are no test cases to run. Add test cases first.")
    elif not any(eval_jobs.can_be_judged(c) for _s, c in runnable):
        problems.append("None of the cases says which form fields the agent should fill. Save a case from Try it."
                        if agent.get("kind") == "chat" else
                        "None of the cases says what the right decision is. Give each case an expected decision.")
    if need_files:
        problems.append("These cases cannot be evaluated: they use a ticket, or a file that was not saved with the case: " + ", ".join(need_files[:10]) + ".")
    return {"version": version, "sets": sets, "runnable": runnable, "need_files": need_files, "problems": problems, "repeats": repeats,
            "partial": body_cases is not None}


async def _observed_tokens_per_run(store: Any, agent_id: str) -> Optional[float]:
    """Mean tokens per run of this agent's latest finished evaluation that recorded its token use, or None."""
    try:
        runs = await store.list_eval_runs_for_agent(agent_id, limit=5)
    except Exception:  # noqa: BLE001 - the estimate falls back to the planning model
        return None
    for er in runs:
        s = er.get("summary") or {}
        used = s.get("tokens_used")
        if eval_state(er) != "completed" or not isinstance(used, (int, float)) or used <= 0:
            continue
        done = len(await store.list_eval_results(str(er["id"])))
        if done:
            return float(used) / done
    return None


@router.post("/tenants/{tenant_id}/agents/{slug}/evaluations/estimate")
async def evalapi_estimate(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor),
                           repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.evaluation.runner import EvalSettings, estimate_eval

    body = await _body(request, EstimateBody)
    repeats = _repeats(body.repeats)
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    plan = await _plan(store, agent, body.sets, body.version_id, repeats, body.cases)
    runs = len(plan["runnable"]) * repeats
    rules = await readiness.load_rules(store, tenant_id)
    out: dict[str, Any] = {"cases": len(plan["runnable"]), "runs": runs, "version": _version_view(plan["version"]), "time_text": time_text(runs) if runs else "no time",
                           "cases_need_files": plan["need_files"], "ready": not plan["problems"] and runs > 0, "problems": plan["problems"],
                           "partial": plan["partial"]}
    if plan["runnable"]:
        cases = [eval_jobs.case_to_eval_case(c, s["name"]) for s, c in plan["runnable"]]
        settings = EvalSettings(repeats=repeats)
        if rules.max_evaluation_tokens:
            settings.max_tokens_total = rules.max_evaluation_tokens
        # Size each case by its own input (the model's default assumes a long document) and, once this agent has a finished
        # evaluation, use what its runs really cost instead of the planning model.
        input_chars = {c.case_id: len(json.dumps(c.inputs, default=str)) for c in cases}
        observed = await _observed_tokens_per_run(store, str(agent["id"]))
        est = estimate_eval(definition_from_dict(plan["version"]["definition"]), cases, settings, input_chars=input_chars,
                            observed_per_run=observed)
        out["admin"] = {"basis": est["basis"], "tokens_total": est["tokens_total"], "tokens_per_run": est["tokens_per_run"], "cap_total": est["cap_total"],
                        "within_cap": est["within_cap"], "warnings": est["warnings"]}
    return out


class StartBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version_id: Optional[str] = None
    sets: Optional[list[str]] = None
    cases: Optional[list[str]] = None
    repeats: int = 1


def _stale(er: dict[str, Any]) -> bool:
    started = er.get("started_at")
    if not isinstance(started, datetime):
        return False
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - started).total_seconds() > eval_jobs.STALE_AFTER_S


def eval_state(er: dict[str, Any]) -> str:
    status = er.get("status")
    if status == "running":
        return "stopped" if _stale(er) else "running"
    return status if status in ("completed", "failed", "cancelled") else "failed"


IDEMPOTENCY_WINDOW_S = 600
_IDEMPOTENCY_KEY_RE = re.compile(r"^[A-Za-z0-9._:-]{8,200}$")


def _idempotency_hash(request: Request, actor: Actor) -> Optional[str]:
    """``Idempotency-Key`` (gap G-04), bound to the person: only a hash is stored. A key of the wrong shape is ignored."""
    raw = (request.headers.get("idempotency-key") or "").strip()
    if not _IDEMPOTENCY_KEY_RE.match(raw):
        return None
    return hashlib.sha256(f"{actor.id}|{raw}".encode("utf-8")).hexdigest()


def _age_s(er: dict[str, Any]) -> float:
    started = er.get("started_at")
    if not isinstance(started, datetime):
        return float("inf")
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - started).total_seconds()


async def _start_view(store: Any, er: dict[str, Any]) -> dict[str, Any]:
    """The start answer's ``evaluation`` for an evaluation that already exists: id, state, progress."""
    s = er.get("summary") or {}
    done = len(await store.list_eval_results(str(er["id"])))
    return {"id": str(er["id"]), "state": eval_state(er), "progress": {"done": done, "total": max(int(s.get("total") or 0), done)}, "partial": bool(s.get("partial"))}


@router.post("/tenants/{tenant_id}/agents/{slug}/evaluations", status_code=202)
async def evalapi_start(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.evaluation.runner import EvalSetupError

    body = await _body(request, StartBody)
    repeats = _repeats(body.repeats)
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    if agent.get("status") == "archived":
        raise _fail(409, "archived", "This agent is archived.")
    plan = await _plan(store, agent, body.sets, body.version_id, repeats, body.cases)
    if plan["need_files"]:
        raise _fail(422, "cases_need_files", plan["problems"][-1], cases=plan["need_files"][:50])
    if not plan["runnable"] or plan["problems"]:
        raise _fail(422, "no_cases", plan["problems"][0] if plan["problems"] else "There are no test cases to run. Add test cases first.")
    idem = _idempotency_hash(request, actor)
    recent = await store.list_eval_runs_for_agent(str(agent["id"]), limit=10)
    if idem:  # gap G-04: the same key within 10 minutes answers the evaluation it started, instead of a second one or a 409
        same = next((er for er in recent if (er.get("summary") or {}).get("idempotency_key") == idem and _age_s(er) <= IDEMPOTENCY_WINDOW_S), None)
        if same is not None:
            return {"evaluation": await _start_view(store, same), "replayed": True}
    for er in recent:
        if eval_state(er) == "running":
            raise _fail(409, "evaluation_running", "An evaluation of this agent is already running.", evaluation=await _start_view(store, er))
    rules = await readiness.load_rules(store, tenant_id)
    jobs = eval_jobs.jobs_for(request.app.state, int(getattr(get_settings(), "agent_builder_max_concurrent_evaluations", 2)))
    cases = [eval_jobs.case_to_eval_case(c, s["name"]) for s, c in plan["runnable"]]
    used_sets = [s for s in plan["sets"] if any(str(c["test_set_id"]) == str(s["id"]) for _s, c in plan["runnable"])] or plan["sets"][:1]
    try:
        rec = await eval_jobs.start_evaluation(repo=repo, runner=eval_jobs.FileCaseRunner(build_runner(request, repo), tenant_id, request.app.state), jobs=jobs, version=plan["version"], sets=used_sets, cases=cases,
                                               repeats=repeats, max_tokens_total=rules.max_evaluation_tokens, actor=actor.id, tenant_id=tenant_id, slug=slug,
                                               partial=plan["partial"], idempotency_key=idem)
    except RuntimeError as exc:
        if str(exc) == "full":
            raise HTTPException(status_code=429, detail={"error": "too_many_evaluations", "detail": "Too many evaluations are running. Try again in a minute."},
                                headers={"Retry-After": "30"}) from None
        raise HTTPException(status_code=503, detail={"error": "evaluation_not_started", "detail": "The evaluation could not be started. Nothing was changed."}) from None
    except EvalSetupError as exc:
        raise _fail(422, "invalid", str(exc)) from None
    _log("agent_eval_started", tenant_id, actor, agent=slug, evaluation=str(rec["id"]), agent_version=plan["version"]["number"], cases=len(cases), repeats=repeats,
         partial=plan["partial"])
    return {"evaluation": {"id": str(rec["id"]), "state": "running", "progress": {"done": 0, "total": len(cases) * repeats}, "partial": plan["partial"]}}


# ------------------------------------------------------------------ results
def plain_case_line(result: str, scores: dict[str, Any], diff: Optional[dict[str, Any]], expected: Optional[dict[str, Any]]) -> str:
    want = decision_value(expected)
    got = (scores.get("signature") or {}).get("decision")
    d = (diff or {}).get("decision") or {}
    if isinstance((expected or {}).get("values"), dict):  # a chat case
        wrong = [str(f.get("field")) for f in (diff or {}).get("fields") or []]
        if result == "right":
            return "Filled the form as expected."
        if result == "different":
            return f"Filled differently: {', '.join(wrong[:5])}." if wrong else "The form was not filled as expected."
    if result == "right":
        return f"Decided {got}, as expected." if got else "Decided as expected."
    if result == "error":
        return "The agent could not finish this case."
    if result == "not_run":
        return "Not run yet."
    if d.get("expected") and d.get("actual"):
        return f"Decided {d['actual']}; expected {d['expected']}."
    return f"Decided {got}; expected {want}." if got and want else "The decision was different from the one expected."


def _result_of(rows: list[dict[str, Any]]) -> str:
    if not rows:
        return "not_run"
    if any((r.get("scores") or {}).get("status") == "failed" for r in rows):
        return "error"
    judged = [r for r in rows if r.get("passed") is not None]
    if not judged:
        return "error"
    return "right" if all(r["passed"] for r in judged) else "different"


async def _case_rows(store: Any, er: dict[str, Any], results: list[dict[str, Any]], cases: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    by_case: dict[str, list[dict[str, Any]]] = {}
    for r in results:
        by_case.setdefault(str(r["case_id"]), []).append(r)
    ids = list((er.get("summary") or {}).get("case_ids") or []) or list(by_case)
    rows = []
    for cid in ids:
        c = cases.get(str(cid))
        if c is None:
            continue
        rs = sorted(by_case.get(str(cid), []), key=lambda r: r.get("repeat_index") or 0)
        result = _result_of(rs)
        worst = next((r for r in rs if r.get("passed") is False), rs[0] if rs else None)
        rows.append({"case_id": str(cid), "name": c["name"], "important": readiness.is_important(c.get("tags")), "result": result, "runs": len(rs),
                     "runs_right": sum(1 for r in rs if r.get("passed")),
                     "why_short": plain_case_line(result, (worst or {}).get("scores") or {}, (worst or {}).get("diff"), c.get("expected_accepted"))})
    rows.sort(key=lambda r: ({"error": 0, "different": 1, "not_run": 2, "right": 3}.get(r["result"], 4), r["name"]))
    return rows


async def _all_cases(store: Any, agent_id: str) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for s in await store.list_test_sets(agent_id):
        for c in await store.list_test_cases(str(s["id"])):
            out[str(c["id"])] = c
    return out


async def _eval_or_404(store: Any, agent: dict[str, Any], eval_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    from app.agent_builder.store import NotFoundError

    try:
        er = await store.get_eval_run(_uuid(eval_id, "evaluation id"))
        version = await store.get_version(str(er["agent_version_id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Evaluation not found.") from None
    if str(version["agent_id"]) != str(agent["id"]):
        raise HTTPException(status_code=404, detail="Evaluation not found.")
    return er, version


async def _evaluation_view(store: Any, tenant_id: str, agent: dict[str, Any], er: dict[str, Any], version: dict[str, Any]) -> dict[str, Any]:
    s = er.get("summary") or {}
    state = eval_state(er)
    results = await store.list_eval_results(str(er["id"]))
    cases = await _all_cases(store, str(agent["id"]))
    total = int(s.get("total") or (int(s.get("cases") or 0) * int(er.get("repeat_n") or 1)))
    done = len(results)
    out_of_date = bool(s.get("version_content_hash") and s["version_content_hash"] != version.get("content_hash"))
    meters = None
    if state == "completed":
        rules = readiness.effective_rules(await readiness.load_rules(store, tenant_id), agent.get("publish_policy"))
        meters = readiness.meters_from_results(results, {k: v.get("tags") for k, v in cases.items()}, rules, case_count=len(cases))
    cost = s.get("cost") or {}
    return {"id": str(er["id"]), "state": state, "progress": {"done": done, "total": max(total, done)}, "version": _version_view(version),
            "started_at": _iso(er.get("started_at")), "finished_at": _iso(er.get("finished_at")), "out_of_date": out_of_date, "meters": meters, "partial": bool(s.get("partial")),
            "cases": await _case_rows(store, er, results, cases),
            "admin": {"tokens_used": s.get("tokens_used"), "latency": cost.get("latency_ms"), "cap_reached": bool(s.get("cap_reached")),
                      "holdout_cases": 0, "repeats": er.get("repeat_n")}}


@router.get("/tenants/{tenant_id}/agents/{slug}/evaluations")
async def evalapi_list(tenant_id: str, slug: str, limit: int = 10, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    runs = await store.list_eval_runs_for_agent(str(agent["id"]), limit=max(1, min(limit, 50)))
    out = []
    for er in runs:
        s = er.get("summary") or {}
        version = await store.get_version(str(er["agent_version_id"]))
        done = len(await store.list_eval_results(str(er["id"])))
        out.append({"id": str(er["id"]), "state": eval_state(er), "version": _version_view(version), "started_at": _iso(er.get("started_at")),
                    "finished_at": _iso(er.get("finished_at")), "progress": {"done": done, "total": int(s.get("total") or done)},
                    "out_of_date": bool(s.get("version_content_hash") and s["version_content_hash"] != version.get("content_hash")),
                    "partial": bool(s.get("partial"))})
    return {"evaluations": out}


@router.get("/tenants/{tenant_id}/agents/{slug}/evaluations/{eval_id}")
async def evalapi_get(tenant_id: str, slug: str, eval_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    er, version = await _eval_or_404(store, agent, eval_id)
    return {"evaluation": await _evaluation_view(store, tenant_id, agent, er, version)}


@router.post("/tenants/{tenant_id}/agents/{slug}/evaluations/{eval_id}/cancel")
async def evalapi_cancel(tenant_id: str, slug: str, eval_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    er, version = await _eval_or_404(store, agent, eval_id)
    if er.get("status") == "running":
        jobs = eval_jobs.jobs_for(request.app.state)
        if jobs.cancel(str(er["id"])):
            task = jobs.tasks.get(str(er["id"]))
            if task is not None:
                import asyncio

                await asyncio.wait({task}, timeout=5)
        er = await store.get_eval_run(str(er["id"]))
        if er.get("status") == "running":  # not running in this process: record it, so it can never count for publishing
            er = await store.finish_eval_run(str(er["id"]), status="cancelled", summary={**(er.get("summary") or {}), "cancelled_by": actor.id})
        _log("agent_eval_cancelled", tenant_id, actor, agent=slug, evaluation=str(er["id"]))
    return {"evaluation": await _evaluation_view(store, tenant_id, agent, er, version)}


def _suggestion(steps: list[dict[str, Any]], result: str) -> Optional[dict[str, str]]:
    if result in ("right", "not_run"):
        return None
    for s in steps:
        if s.get("kind") == "validator" and (s.get("response") or {}).get("accepted") is False:
            return {"text": "A check on the answer failed. Look at the checks and the instructions.", "tab": "checks"}
    names = [str((s.get("request") or {}).get("name") or "") for s in steps if s.get("kind") == "tool_call"]
    if any("lookup" in n or "table" in n for n in names):
        return {"text": "It looked something up in a table. Check the table rows and the instructions for this case.", "tab": "tables"}
    if any("rule" in n for n in names):
        return {"text": "It used the rules. Check the rule text and the skills for this case.", "tab": "skills"}
    return {"text": "Check the instructions: tell the agent what to do in a case like this one.", "tab": "instructions"}


@router.get("/tenants/{tenant_id}/agents/{slug}/evaluations/{eval_id}/cases/{case_id}")
async def evalapi_case_why(tenant_id: str, slug: str, eval_id: str, case_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    er, _version = await _eval_or_404(store, agent, eval_id)
    cid = _uuid(case_id, "case id")
    case = (await _all_cases(store, str(agent["id"]))).get(cid)
    if case is None:
        raise HTTPException(status_code=404, detail="Test case not found.")
    rows = sorted([r for r in await store.list_eval_results(str(er["id"])) if str(r["case_id"]) == cid], key=lambda r: r.get("repeat_index") or 0)
    result = _result_of(rows)
    shown = next((r for r in rows if r.get("passed") is False), rows[0] if rows else None)
    scores = (shown or {}).get("scores") or {}
    summary = plain_case_line(result, scores, (shown or {}).get("diff"), case.get("expected_accepted"))
    got: Any = None
    steps: list[dict[str, Any]] = []
    run: dict[str, Any] = {}
    if shown and shown.get("run_id"):
        try:
            run = await store.get_run(str(shown["run_id"]))
            steps = await store.list_run_steps(str(shown["run_id"]))
            got = run.get("output")
        except NotFoundError:
            pass
    reasons = [summary] if result in ("different", "error") else []
    if result == "different" and len(rows) > 1:
        reasons.append(f"It was right on {sum(1 for r in rows if r.get('passed'))} of {len(rows)} runs.")
    if result == "error":
        reasons.append("Nothing was wrong with the case itself; the run did not finish. Run the evaluation again.")
    expected: Any = case.get("expected_accepted")
    form = (case.get("inputs") or {}).get("form")
    if form:  # a chat case: show the filled fields by their labels
        names = chat.display_names(chat.parse_form(form))
        expected, got = ({"values": names.values(x["values"])} if isinstance(x, dict) and isinstance(x.get("values"), dict) else x for x in (expected, got))
    body = {"case": {"id": cid, "name": case["name"], "important": readiness.is_important(case.get("tags"))}, "result": result,
            "expected": expected, "got": got, "summary": summary, "reasons": reasons,
            "steps": [step_sentences.sentence_for_step(s) for s in steps if step_sentences.sentence_for_step(s)][:40], "suggestion": _suggestion(steps, result),
            "admin": {"run_id": str((shown or {}).get("run_id") or "") or None, "failures": scores.get("failures"), "usage": scores.get("usage"), "error": scores.get("error"),
                      "model": (run.get("model") if isinstance(run, dict) else None)}}
    return body


# ------------------------------------------------------------------ readiness
@router.get("/tenants/{tenant_id}/agents/{slug}/publish-readiness")
async def evalapi_readiness(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    st = get_settings()
    rules = await readiness.load_rules(store, tenant_id)
    return await readiness.build_readiness(store, agent, gate_enabled=bool(getattr(st, "agent_builder_publish_gate", True)), rules=rules)
