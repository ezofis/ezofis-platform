"""Publish gate: a version may be published only when a stored evaluation of exactly that version passed.

Nothing here trusts a caller-supplied flag. The gate reads the stored ``agents.eval_run`` (written by the evaluation runner) and
checks, against the database:

* the evaluation belongs to this tenant and this version, and was run on the same definition (``summary.version_content_hash``
  equals the version's ``content_hash``; an evaluation recorded before that field existed cannot be verified and is refused);
* it completed, skipped nothing, lost no result, did not stop at the token cap;
* every case kind that has critical cases reaches ``critical_pass_rate >= min_critical_pass_rate``, the pooled rate over all kinds
  reaches ``min_overall_match`` (when set), and runner failures stay within ``max_failed_rate``;
* the resource revisions (rule books, price books, documents) the evaluation used are the ones the version resolves to now.

Thresholds: the agent's own ``publish_policy`` (set by the tenant admin through the publish-policy endpoint) wins; a null field
falls back to the server default (``AGENT_BUILDER_PUBLISH_MIN_CRITICAL_PASS_RATE``, ``..._MIN_OVERALL_MATCH``, ``..._MAX_FAILED_RATE``).
The evidence returned (and stored in the version's audit meta) names the threshold that applied and where it came from.
"""
from __future__ import annotations

from typing import Any, Optional


class PublishGateError(Exception):
    def __init__(self, reasons: list[str]):
        super().__init__("; ".join(reasons))
        self.reasons = reasons


def effective_thresholds(policy: Optional[dict[str, Any]], server: dict[str, Any]) -> dict[str, Any]:
    policy = policy or {}

    def pick(key: str) -> dict[str, Any]:
        if policy.get(key) is not None:
            return {"value": float(policy[key]), "source": "agent"}
        v = server.get(key)
        return {"value": None if v is None else float(v), "source": "server default"}

    return {"min_critical_pass_rate": pick("min_critical_pass_rate"), "min_overall_match": pick("min_overall_match"),
            "max_failed_rate": {"value": float(server.get("max_failed_rate") or 0.0), "source": "server default"}}


def judge(eval_run: dict[str, Any], version: dict[str, Any], *, thresholds: dict[str, Any], current_resources: Optional[dict[str, Any]]) -> tuple[list[str], dict[str, Any]]:
    """Returns ``(reasons it fails, evidence)``. No reasons = the gate passes."""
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
    evidence = {"eval_run_id": str(eval_run.get("id")), "worst_critical_pass_rate": worst, "overall_match": overall, "thresholds": thresholds,
                "cases": s.get("cases"), "repeats": eval_run.get("repeat_n"), "resource_revisions": recorded}
    return reasons, evidence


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
        runs = [r for r in await repo.list_eval_runs_for_version(version["id"]) if r.get("status") == "completed"]
        if not runs:
            raise PublishGateError(["no completed evaluation exists for this version; run the evaluation first"])
        er = runs[0]  # the latest one decides, as the design says (not the best one)
    agent = await repo.get_agent(str(version["agent_id"]))
    thresholds = effective_thresholds(agent.get("publish_policy"), server)
    try:
        current = await resolve_resource_revisions(repo, version)
    except Exception:  # noqa: BLE001
        current = None
    reasons, evidence = judge(er, version, thresholds=thresholds, current_resources=current)
    if reasons:
        raise PublishGateError(reasons)
    return evidence
