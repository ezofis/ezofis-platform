"""Checks tester (Phase 4, package P4-4): run ONE check (saved or still being edited) against a past run's output, a saved test case or a
pasted output, and say in plain words why it passed or failed, with the field values that decided it.

Wraps ``validators/tester.py`` ideas but runs through ``CelValidator`` so ``lookup`` / ``has_row`` read the tenant's real tables (the same
prefetch the runner uses). Never raises for a bad check or a bad output: those come back as ``valid: false`` / ``errored``.
"""
from __future__ import annotations

from typing import Any, Mapping, Optional

from app.agent_builder import observability
from app.agent_builder.checks_model import BuilderError, compile_builder, expression_hash
from app.agent_builder.contracts import ValidationContext
from app.agent_builder.validators.schema_info import OutputSchema
from app.agent_builder.validators.static_checks import check_expression, tokenize

MAX_EVIDENCE_ROWS = 10
VALUE_CLIP = 160


def _clip(v: Any) -> Any:
    if isinstance(v, (dict, list)):
        import json

        v = json.dumps(v, ensure_ascii=False, default=str)
    if isinstance(v, str) and len(v) > VALUE_CLIP:
        return v[:VALUE_CLIP] + "..."
    return v


def _show(v: Any) -> str:
    return "(empty)" if v is None or v == "" else str(_clip(v))


async def load_sample(repo: Any, agent_id: str, source: Mapping[str, Any]) -> tuple[Optional[dict[str, Any]], dict[str, Any], Optional[str]]:
    """-> (output, description of the source, problem). Exactly one of ``run_id`` | ``test_case_id`` | ``output``."""
    from app.agent_builder.store import NotFoundError

    keys = [k for k in ("run_id", "test_case_id", "output") if source.get(k) not in (None, "")]
    if len(keys) != 1:
        return None, {}, "Choose one sample: a past run, a saved test case, or paste an output."
    k = keys[0]
    if k == "output":
        out = source["output"]
        return (out, {"kind": "pasted"}, None) if isinstance(out, dict) else (None, {}, "The pasted output must be a JSON object.")
    try:
        if k == "run_id":
            from app.agent_builder.runner import AgentRunner

            run = await repo.get_run(str(source["run_id"]))
            version = await repo.get_version(str(run["agent_version_id"]))
            if str(version["agent_id"]) != str(agent_id):
                return None, {}, "That run belongs to a different agent."
            env = await AgentRunner(repo, None).build_envelope(str(source["run_id"]))
            out = env.get("output") or ((env.get("review") or {}).get("rejected_output"))
            if not isinstance(out, dict):
                return None, {}, "That run has no output to check (it failed before producing one)."
            rejected = env.get("output") is None
            return out, {"kind": "run", "run_id": str(source["run_id"]), "agent_version": version["number"], "status": run["status"],
                         "outcome": run.get("outcome"), "note": "output was rejected by the agent's own checks" if rejected else None}, None
        import uuid

        case = await _case(repo, agent_id, str(uuid.UUID(str(source["test_case_id"]))))
        if case is None:
            return None, {}, "Test case not found."
        out = case.get("expected_accepted") or case.get("expected_raw")
        if not isinstance(out, dict):
            return None, {}, "That test case has no saved output to check."
        return out, {"kind": "test_case", "test_case_id": str(case["id"]), "name": case.get("name")}, None
    except (NotFoundError, ValueError):
        return None, {}, "Sample not found."


# The repository has no "cases of an agent" query yet; these two reads are tenant- and agent-scoped like every other store read.
async def _case(repo: Any, agent_id: str, case_id: str) -> Optional[dict[str, Any]]:
    rec = await repo._pool.fetchrow(  # noqa: SLF001
        "SELECT c.id, c.name, c.expected_accepted, c.expected_raw FROM agents.test_case c JOIN agents.test_set s ON s.id = c.test_set_id "
        "WHERE c.id = $1::uuid AND s.agent_id = $2::uuid AND s.tenant_id = $3", case_id, agent_id, repo.tenant_id)
    return dict(rec) if rec else None


async def list_cases(repo: Any, agent_id: str, limit: int = 50) -> list[dict[str, Any]]:
    recs = await repo._pool.fetch(  # noqa: SLF001
        "SELECT c.id, c.name, s.name AS test_set, (c.expected_accepted IS NOT NULL OR c.expected_raw IS NOT NULL) AS has_output "
        "FROM agents.test_case c JOIN agents.test_set s ON s.id = c.test_set_id WHERE s.agent_id = $1::uuid AND s.tenant_id = $2 "
        "ORDER BY s.name, c.name LIMIT $3", agent_id, repo.tenant_id, limit)
    return [{"id": str(r["id"]), "name": r["name"], "test_set": r["test_set"], "has_output": bool(r["has_output"])} for r in recs]


def _context(repo: Any, agent_id: str, definition: Any, rule_ids: Optional[set[str]]) -> ValidationContext:
    tables: dict[str, Optional[int]] = {}
    for r in definition.resources:
        if r.kind in ("table", "catalog"):
            rev = getattr(r, "revision", "latest-active")
            tables[r.name] = rev if isinstance(rev, int) else None

    async def _lookup(table: str, key: Any) -> Optional[dict[str, Any]]:
        if table not in tables:
            return None
        return await repo.lookup(agent_id, table, key, revision=tables[table])

    return ValidationContext(agent=definition.agent, lookup=_lookup, tenant_id=getattr(repo, "tenant_id", None),
                             rule_ids=frozenset(rule_ids) if rule_ids is not None else None, tables=frozenset(tables))


def _walk_rows(out: Any, arrays: list[str]) -> list[tuple[str, Any]]:
    """(label, row) pairs of the scope, outermost first; labels like ``quotes #2 > lines #1``."""
    rows: list[tuple[str, Any]] = [("", out)]
    for name in arrays:
        nxt: list[tuple[str, Any]] = []
        for label, parent in rows:
            items = parent.get(name) if isinstance(parent, Mapping) else None
            for i, item in enumerate(items if isinstance(items, list) else []):
                nxt.append(((label + " > " if label else "") + f"{name} #{i + 1}", item))
        rows = nxt
    return rows


async def _evidence(cv: Any, ctx: ValidationContext, output: dict[str, Any], builder_comp: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Which rows decided the result, with the values of each part of the check (builder checks)."""
    eng, schema = cv.engine, cv.vset.schema
    es = schema.expression_schema()
    arrays, vs, parts = builder_comp["arrays"], builder_comp["vars"], builder_comp["parts"]
    depth = len(arrays)

    def nest(inner: str, per_row_open: bool = True) -> str:
        """A list (nested per level) holding ``inner`` evaluated for every row of the scope."""
        expr = inner
        for d in range(depth, 0, -1):
            arr = f"output.{arrays[0]}" if d == 1 else f"{vs[d - 2]}.{arrays[d - 1]}"
            expr = f"{arr}.map({vs[d - 1]}, {expr})"
        return expr

    def flat(v: Any, d: int) -> list[Any]:
        if d <= 1:
            return list(v) if isinstance(v, list) else []
        return [x for sub in (v if isinstance(v, list) else []) for x in flat(sub, d - 1)]

    def run(expr: str) -> Any:
        def ev(ec: Any) -> Any:
            c = eng.compile(expr, es)
            return eng.evaluate(c, eng.activation(schema.bind(output), ec), ec)

        return ev

    async def evaluate(expr: str) -> Any:
        res = await cv._prefetching(ctx, run(expr))  # noqa: SLF001 - same lookup prefetch as the runner
        return res

    rows_out: list[dict[str, Any]] = []
    try:
        if depth == 0:
            vals = []
            for label, cel in parts:
                r = await evaluate(cel)
                vals.append({"label": label, "value": _clip(r.value), "error": r.error.message if r.is_error else None})
            return [{"where": "output", "failing": True, "values": vals}]
        ok = await evaluate(nest(builder_comp["inner"]))
        flags = flat(ok.value, depth) if not ok.is_error else []
        labels = [lab for lab, _ in _walk_rows(output, arrays)]
        per_part = []
        for label, cel in parts:
            r = await evaluate(nest(cel))
            per_part.append((label, flat(r.value, depth) if not r.is_error else None, r.error.message if r.is_error else None))
        quant_any = builder_comp["quantifier"] == "any"
        wanted = [i for i, f in enumerate(flags) if (f is True if quant_any else f is False)] if flags else []
        shown = list(range(min(len(labels), MAX_EVIDENCE_ROWS))) if quant_any else wanted[:MAX_EVIDENCE_ROWS]
        for i in shown:
            vals = [{"label": lab, "value": _clip(v[i]) if v is not None and i < len(v) else None, "error": err} for lab, v, err in per_part]
            rows_out.append({"where": labels[i] if i < len(labels) else f"row {i + 1}", "failing": i in wanted if not quant_any else False, "values": vals})
        if not quant_any and len(wanted) > MAX_EVIDENCE_ROWS:
            rows_out.append({"where": f"... and {len(wanted) - MAX_EVIDENCE_ROWS} more rows", "failing": True, "values": []})
    except Exception:  # noqa: BLE001 - evidence is a convenience; the pass/fail answer stands without it
        return []
    return rows_out


def _referenced_values(check: Mapping[str, Any], schema: OutputSchema, output: Mapping[str, Any]) -> list[dict[str, Any]]:
    names = set(schema.top_level_names())
    seen: list[str] = []
    for src in (check.get("when") or "", check.get("expect") or ""):
        toks = tokenize(src)
        for i, t in enumerate(toks):
            if t.kind == "ident" and t.text in names and t.text not in seen and not (i > 0 and toks[i - 1].text == "."):
                seen.append(t.text)
    return [{"label": n, "value": _clip(output.get(n))} for n in seen[:12]]


def _sentence(outcome: str, check: Mapping[str, Any], plain: Optional[str], ev: list[dict[str, Any]], message: str) -> str:
    if outcome == "passed":
        return "Passed: the check holds for this output." + (f" ({plain})" if plain else "")
    if outcome == "skipped":
        return "Skipped: the 'when' condition is not true for this output, so the check does not apply."
    head = "Failed" if outcome == "failed" else "Could not be checked"
    lines = [f"{head}: {plain or message}"]
    for row in ev[:MAX_EVIDENCE_ROWS]:
        vals = "; ".join(f"{v['label']} = {_show(v['value'])}" if not v.get("error") else f"{v['label']}: {v['error']}" for v in row["values"])
        if vals:
            lines.append(f"  {row['where']}: {vals}")
        elif row["where"].startswith("..."):
            lines.append(f"  {row['where']}")
    if outcome == "errored" and message:
        lines.append(f"  Reason: {message}")
    return "\n".join(lines)


async def test_check(repo: Any, agent: Mapping[str, Any], head_definition: dict[str, Any], check: dict[str, Any], output: dict[str, Any],
                     *, shipped: Optional[Mapping[str, Any]] = None) -> dict[str, Any]:
    """``check`` is already normalized (``checks_model.normalize_checks``). -> the tester answer (see the contract)."""
    from app.agent_builder.definition import DefinitionError, definition_from_dict
    from app.agent_builder.validators.adapter import CelValidator, known_rule_ids_and_tables
    from app.agent_builder.validators.runner import ValidatorCompileError

    raw = {k: v for k, v in head_definition.items() if k != "version"}
    raw["validators"] = [check]
    try:
        definition = definition_from_dict(raw)
        rule_ids, _tables, _issues = await known_rule_ids_and_tables(repo, str(agent["id"]), definition)
        cv = CelValidator(definition)
    except (DefinitionError, ValidatorCompileError) as exc:
        issues = [{"path": getattr(i, "path", ""), "message": observability.clip(str(getattr(i, "message", i)), 300)} for i in getattr(exc, "issues", [])]
        return {"valid": False, "outcome": "errored", "passed": False, "explanation": "The check is not valid yet: " + "; ".join(i["message"] for i in issues[:5]),
                "issues": issues, "evidence": []}
    ctx = _context(repo, str(agent["id"]), definition, rule_ids or None)
    report = await cv.run_report(output, ctx)
    res = report.results[0]
    comp: Optional[dict[str, Any]] = None
    plain: Optional[str] = None
    if isinstance(check.get("builder"), Mapping):
        try:
            comp = compile_builder(check["builder"], OutputSchema(definition.output.json_schema))
            plain = comp["summary"]
        except BuilderError:
            comp = None
    else:
        hit = (shipped or {}).get(check["id"])
        plain = check.get("explanation") or (hit["text"] if isinstance(hit, Mapping) and hit.get("hash") == expression_hash(check) else None)
    evidence: list[dict[str, Any]] = []
    if res.outcome in ("failed", "errored"):
        if comp is not None:
            evidence = await _evidence(cv, ctx, output, comp)
        else:
            evidence = [{"where": "output", "failing": True, "values": _referenced_values(check, cv.vset.schema, output)}]
    return {"valid": True, "outcome": res.outcome, "passed": res.outcome in ("passed", "skipped"), "severity": res.severity,
            "message": res.message if res.outcome in ("failed", "errored") else "", "rule_id": res.rule_id,
            "explanation": _sentence(res.outcome, check, plain, evidence, res.message), "plain": plain, "evidence": evidence}

