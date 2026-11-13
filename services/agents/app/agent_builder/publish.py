"""Publish gate: a version may be published only when a stored evaluation of exactly that version passed.

Nothing here trusts a caller-supplied flag. The gate reads the stored ``agents.eval_run`` (written by the evaluation runner) and
checks, against the database:

* the evaluation belongs to this tenant and this version, and was run on the same definition (``summary.version_content_hash``
  equals the version's ``content_hash``; an evaluation recorded before that field existed cannot be verified and is refused);
* it completed, skipped nothing, lost no result, did not stop at the token cap;
* every case kind that has critical cases reaches ``critical_pass_rate >= min_critical_pass_rate`` and runner failures stay
  within ``max_failed_rate``.

Thresholds are server settings for now (``AGENT_BUILDER_PUBLISH_MIN_CRITICAL_PASS_RATE``, ``..._MAX_FAILED_RATE``); per-agent
thresholds managed by tenant admins come with the evaluation UI (design section 11a).
"""
from __future__ import annotations

from typing import Any, Optional


class PublishGateError(Exception):
    def __init__(self, reasons: list[str]):
        super().__init__("; ".join(reasons))
        self.reasons = reasons


def judge(eval_run: dict[str, Any], version: dict[str, Any], *, min_critical_pass_rate: float, max_failed_rate: float) -> tuple[list[str], dict[str, Any]]:
    """Returns ``(reasons it fails, evidence)``. No reasons = the gate passes."""
    s = eval_run.get("summary") or {}
    reasons: list[str] = []
    if str(eval_run.get("agent_version_id")) != str(version["id"]):
        reasons.append("the evaluation was run on a different version")
    if not s.get("version_content_hash"):
        reasons.append("the evaluation has no recorded definition hash, so it cannot be verified; run it again")
    elif s["version_content_hash"] != version.get("content_hash"):
        reasons.append("the version changed after the evaluation ran; run the evaluation again")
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
    for kind, b in sorted(blocks.items()):
        if (b.get("failed_rate") or 0) > max_failed_rate:
            reasons.append(f"case kind {kind!r}: runner failure rate {b.get('failed_rate'):.0%} is above {max_failed_rate:.0%}")
        if (b.get("critical_n") or 0) > 0:
            judged += 1
            rate = b.get("critical_pass_rate")
            worst = rate if worst is None or (rate is not None and rate < worst) else worst
            if rate is None or rate < min_critical_pass_rate:
                shown = "n/a" if rate is None else f"{rate:.0%}"
                reasons.append(f"case kind {kind!r}: critical pass rate {shown} is below the required {min_critical_pass_rate:.0%}")
    if not judged:
        reasons.append("the evaluation has no critical cases to judge")
    evidence = {"eval_run_id": str(eval_run.get("id")), "worst_critical_pass_rate": worst, "required_critical_pass_rate": min_critical_pass_rate,
                "cases": s.get("cases"), "repeats": eval_run.get("repeat_n")}
    return reasons, evidence


async def check_gate(repo: Any, version: dict[str, Any], *, evaluation_id: Optional[str], min_critical_pass_rate: float, max_failed_rate: float) -> dict[str, Any]:
    """Raises ``PublishGateError``; returns the evidence recorded in the version's audit meta when it passes."""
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
    reasons, evidence = judge(er, version, min_critical_pass_rate=min_critical_pass_rate, max_failed_rate=max_failed_rate)
    if reasons:
        raise PublishGateError(reasons)
    return evidence
