"""Publish gate: a version may be published only when a stored evaluation of exactly that version passed.

Nothing here trusts a caller-supplied flag. The gate reads the stored ``agents.eval_run`` (written by the evaluation runner) and
checks, against the database:

* the evaluation belongs to this tenant and this version, and was run on the same definition (``summary.version_content_hash``
  equals the version's ``content_hash``; an evaluation recorded before that field existed cannot be verified and is refused);
* it completed, skipped nothing, lost no result, did not stop at the token cap;
* every case kind that has critical cases reaches ``critical_pass_rate >= min_critical_pass_rate``, the pooled rate over all kinds
  reaches ``min_overall_match`` (when set), and runner failures stay within ``max_failed_rate``;
* the resource revisions (rule books, price books, documents) the evaluation used are the ones the version resolves to now.

Thresholds: the account's defaults (Settings > Agent Builder, ``settings_api``; else the server defaults
``AGENT_BUILDER_PUBLISH_MIN_CRITICAL_PASS_RATE``, ``..._MIN_OVERALL_MATCH``, ``..._MAX_FAILED_RATE``) apply to every agent. The agent's own
``publish_policy`` can only TIGHTEN them: the larger of the two counts (decision 4). Called without the account defaults
(``tenant=None``) the agent's value wins, as before. The first version of an agent also needs the minimum number of test cases
(``rules``). The evidence returned (and stored in the version's audit meta) names the threshold that applied and where it came from.
"""
from __future__ import annotations

from typing import Any, Optional


class PublishGateError(Exception):
    def __init__(self, reasons: list[str]):
        super().__init__("; ".join(reasons))
        self.reasons = reasons


def effective_thresholds(policy: Optional[dict[str, Any]], server: dict[str, Any], tenant: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """``tenant`` (optional) is ``{"min_critical_pass_rate": {"value", "source"}, "min_overall_match": {...}}`` from ``settings_api``: the account
    defaults. With it the agent's value counts only when it is larger (tighten only); without it the agent's value wins."""
    policy = policy or {}

    def pick(key: str) -> dict[str, Any]:
        if tenant is not None and key in tenant:
            base = dict(tenant[key])
            mine = policy.get(key)
            if mine is not None and (base.get("value") is None or float(mine) > float(base["value"])):
                return {"value": float(mine), "source": "agent"}
            return base
        if policy.get(key) is not None:
            return {"value": float(policy[key]), "source": "agent"}
        v = server.get(key)
        return {"value": None if v is None else float(v), "source": "server default"}

    return {"min_critical_pass_rate": pick("min_critical_pass_rate"), "min_overall_match": pick("min_overall_match"),
            "max_failed_rate": {"value": float(server.get("max_failed_rate") or 0.0), "source": "server default"}}


def is_partial(eval_run: dict[str, Any]) -> bool:
    """A run of a few named cases (``cases`` filter): shown on the Evaluation tab, never the evaluation that decides publishing."""
    return bool((eval_run.get("summary") or {}).get("partial"))


def judge(eval_run: dict[str, Any], version: dict[str, Any], *, thresholds: dict[str, Any], current_resources: Optional[dict[str, Any]],
          rules: Optional[dict[str, Any]] = None) -> tuple[list[str], dict[str, Any]]:
    """Returns ``(reasons it fails, evidence)``. No reasons = the gate passes.

    ``rules`` (optional, ``{"min_cases": int, "first_version": bool}``): for the FIRST version of an agent the evaluation must have run at
    least ``min_cases`` cases and every case must have run without runner or validator failures. Without ``rules`` nothing changes."""
    from app.agent_builder.revisions import drift

    min_rate = thresholds["min_critical_pass_rate"]["value"]
    min_overall = thresholds["min_overall_match"]["value"]
    max_failed = thresholds["max_failed_rate"]["value"]
    s = eval_run.get("summary") or {}
    reasons: list[str] = []
    if str(eval_run.get("agent_version_id")) != str(version["id"]):
        reasons.append("the evaluation was run on a different version")
    if not s.get("version_content_hash"):
        reasons.append("the evaluation has no recorded definition hash, so it cannot be verified; run it again")
    elif s["version_content_hash"] != version.get("content_hash"):
        reasons.append("the version changed after the evaluation ran; run the evaluation again")
    recorded = s.get("resource_revisions")
    if recorded is None:
        reasons.append("the evaluation did not record the resource revisions it used, so it cannot be verified; run it again")
    elif current_resources is None:
        reasons.append("the current resource revisions of the version could not be determined")
    else:
        reasons += [f"{d}; run the evaluation again" for d in drift(recorded, current_resources)]
        if s.get("resource_revisions_end") is not None and s["resource_revisions_end"] != recorded:
            reasons.append("a resource changed while the evaluation was running; run it again")
    if eval_run.get("status") != "completed":
        reasons.append(f"the evaluation is {eval_run.get('status')}, not completed")
    if s.get("partial"):
        reasons.append("the evaluation ran only some named test cases; run the whole evaluation")
    if s.get("skipped"):
        reasons.append(f"{s['skipped']} evaluation run(s) were skipped")
    if s.get("store_errors"):
        reasons.append(f"{s['store_errors']} evaluation result(s) could not be stored")
    if s.get("cap_reached"):
        reasons.append("the evaluation stopped at its token cap")
    blocks = {k: v for k, v in (s.get("summary") or {}).items() if isinstance(v, dict)}
    judged = 0
    worst: Optional[float] = None
    passes = total = 0.0
    for kind, b in sorted(blocks.items()):
        if (b.get("failed_rate") or 0) > max_failed:
            reasons.append(f"case kind {kind!r}: runner failure rate {b.get('failed_rate'):.0%} is above {max_failed:.0%}")
        if (b.get("critical_n") or 0) > 0:
            judged += 1
            rate = b.get("critical_pass_rate")
            worst = rate if worst is None or (rate is not None and rate < worst) else worst
            if rate is not None:
                passes += rate * b["critical_n"]
            total += b["critical_n"]
            if rate is None or rate < min_rate:
                shown = "n/a" if rate is None else f"{rate:.0%}"
                reasons.append(f"case kind {kind!r}: critical pass rate {shown} is below the required {min_rate:.0%} ({thresholds['min_critical_pass_rate']['source']})")
    overall = (passes / total) if total else None
    if min_overall is not None and (overall is None or overall < min_overall):
        shown = "n/a" if overall is None else f"{overall:.0%}"
        reasons.append(f"overall match {shown} is below the required {min_overall:.0%} ({thresholds['min_overall_match']['source']})")
    if not judged:
        reasons.append("the evaluation has no critical cases to judge")
    if rules and rules.get("first_version") and rules.get("min_cases"):
        reasons += first_version_reasons(s, int(rules["min_cases"]))
    evidence = {"eval_run_id": str(eval_run.get("id")), "worst_critical_pass_rate": worst, "overall_match": overall, "thresholds": thresholds,
                "cases": s.get("cases"), "repeats": eval_run.get("repeat_n"), "resource_revisions": recorded}
    return reasons, evidence


def first_version_reasons(summary: dict[str, Any], min_cases: int) -> list[str]:
    """Plain reasons why an evaluation is too thin for the first version of an agent (empty = fine)."""
    out: list[str] = []
    n = summary.get("cases")
    if not isinstance(n, int) or isinstance(n, bool):  # the finished summary keeps the per-kind blocks; the kinds partition the cases
        blocks = [b for b in (summary.get("summary") or {}).values() if isinstance(b, dict) and isinstance(b.get("cases"), int)]
        n = sum(b["cases"] for b in blocks) if blocks else None
    if n is None:
        out.append("the evaluation did not record how many test cases it used, so the minimum cannot be checked; run it again")
    elif n < min_cases:
        missing = min_cases - n
        out.append(f"the first version needs at least {min_cases} test cases and this evaluation used {n}; add {missing} more test case{'s' if missing != 1 else ''} and run it again")
    bad = summary.get("validator_failures") or 0
    if bad:
        out.append(f"{bad} test case{'s' if bad != 1 else ''} did not run cleanly (a check failed while running it); fix or remove {'them' if bad != 1 else 'it'} and run the evaluation again")
    return out


async def check_gate(repo: Any, version: dict[str, Any], *, evaluation_id: Optional[str], server: dict[str, Any]) -> dict[str, Any]:
    """Raises ``PublishGateError``; returns the evidence recorded in the version's audit meta when it passes."""
    from app.agent_builder.revisions import resolve_resource_revisions
    from app.agent_builder.store import NotFoundError

    if evaluation_id:
        try:
            er = await repo.get_eval_run(evaluation_id)
        except NotFoundError:
            raise PublishGateError(["the evaluation does not exist for this tenant"]) from None
    else:
        runs = [r for r in await repo.list_eval_runs_for_version(version["id"]) if r.get("status") == "completed" and not is_partial(r)]
        if not runs:
            raise PublishGateError(["no completed evaluation exists for this version; run the evaluation first"])
        er = runs[0]  # the latest one decides, as the design says (not the best one)
    agent = await repo.get_agent(str(version["agent_id"]))
    thresholds, rules = await account_rules(repo, agent, server)
    try:
        current = await resolve_resource_revisions(repo, version)
    except Exception:  # noqa: BLE001
        current = None
    reasons, evidence = judge(er, version, thresholds=thresholds, current_resources=current, rules=rules)
    if reasons:
        raise PublishGateError(reasons)
    return evidence


async def account_rules(repo: Any, agent: dict[str, Any], server: dict[str, Any]) -> tuple[dict[str, Any], Optional[dict[str, Any]]]:
    """The thresholds the gate uses for this agent (account defaults tightened by the agent's own policy) and the first-version rule.
    A repository without a database pool (a unit-test fake) gets the plain server thresholds and no first-version rule."""
    from app.agent_builder import settings_api

    if getattr(repo, "_pool", None) is None:
        return effective_thresholds(agent.get("publish_policy"), server), None
    tenant = await settings_api.load_rules(repo, server)
    thresholds = effective_thresholds(agent.get("publish_policy"), server, tenant)
    first = not any(v.get("published_at") or v.get("state") in ("published", "retired") for v in await repo.list_versions(str(agent["id"])))
    return thresholds, {"min_cases": tenant["min_cases"]["value"], "first_version": first}
