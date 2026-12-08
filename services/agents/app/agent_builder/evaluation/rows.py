"""One scored run (:class:`ResultRow`) and the function that scores an agent outcome against a case."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Optional

from app.agent_builder.evaluation import scoring
from app.agent_builder.evaluation.cases import EvalCase

REVIEW_STATUS = "review"
RAW_KEEP = ("decision_match", "project_type_match", "matched_items_precision", "matched_items_recall", "matched_items_f1", "excluded_recall")


@dataclass
class ResultRow:
    case_id: str
    kind: str
    repeat: int = 0
    tags: list[str] = field(default_factory=list)
    status: str = "succeeded"  # succeeded | review | failed (runner status) ; baseline rows are 'succeeded'
    outcome: Optional[str] = None
    run_id: Optional[str] = None
    metrics: dict[str, Any] = field(default_factory=dict)  # scored against the accepted label
    raw_metrics: dict[str, Any] = field(default_factory=dict)  # scored against the recorded raw output of the old agent (informational)
    critical: Optional[bool] = None
    failures: list[str] = field(default_factory=list)
    details: dict[str, Any] = field(default_factory=dict)
    signature: dict[str, Any] = field(default_factory=dict)
    tokens_in: Optional[int] = None
    tokens_out: Optional[int] = None
    latency_ms: Optional[int] = None
    tool_calls: Optional[int] = None
    error: Optional[str] = None
    unreadable_inputs: list[dict[str, str]] = field(default_factory=list)
    eval_result_id: Optional[str] = None

    @property
    def tokens(self) -> Optional[int]:
        return None if self.tokens_in is None and self.tokens_out is None else (self.tokens_in or 0) + (self.tokens_out or 0)

    def to_scores(self) -> dict[str, Any]:
        """The JSON stored in ``eval_result.scores``."""
        return {"kind": self.kind, "status": self.status, "outcome": self.outcome, "metrics": self.metrics, "raw_metrics": self.raw_metrics,
                "critical": self.critical, "failures": self.failures, "signature": self.signature,
                "usage": {"tokens_in": self.tokens_in, "tokens_out": self.tokens_out, "latency_ms": self.latency_ms, "tool_calls": self.tool_calls},
                "error": self.error, "unreadable_inputs": self.unreadable_inputs}

    @classmethod
    def from_result(cls, rec: dict[str, Any], case: Optional[EvalCase], case_name: str) -> "ResultRow":
        """Rebuild from an ``eval_result`` row (as returned by the repository)."""
        s = rec.get("scores") or {}
        u = s.get("usage") or {}
        return cls(case_id=case_name, kind=s.get("kind") or (case.kind if case else "qualifier"), repeat=rec.get("repeat_index") or 0,
                   tags=list(case.tags) if case else [], status=s.get("status") or "succeeded", outcome=s.get("outcome"),
                   run_id=str(rec["run_id"]) if rec.get("run_id") else None, metrics=s.get("metrics") or {}, raw_metrics=s.get("raw_metrics") or {},
                   critical=rec.get("passed") if rec.get("passed") is not None else s.get("critical"), failures=s.get("failures") or [],
                   details=rec.get("diff") or {}, signature=s.get("signature") or {}, tokens_in=u.get("tokens_in"), tokens_out=u.get("tokens_out"),
                   latency_ms=u.get("latency_ms"), tool_calls=u.get("tool_calls"), error=s.get("error"),
                   unreadable_inputs=s.get("unreadable_inputs") or [], eval_result_id=str(rec["id"]) if rec.get("id") else None)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _latest_raw_result(case: EvalCase) -> Optional[dict[str, Any]]:
    runs = case.raw_runs
    for r in reversed(runs):
        res = r.get("result")
        if isinstance(res, dict) and res:
            return res
    return None


def score_outcome(case: EvalCase, *, status: str, output: Optional[dict[str, Any]], outcome: Optional[str] = None, price_agnostic: bool = False,
                  require_totals: bool = False, raw_reference: bool = True) -> ResultRow:
    """Score one outcome (a runner envelope's status/output, or a recorded raw output) against ``case``.

    * ``failed``: no output exists; every accepted metric counts as missed and the only failure class is ``runner_failure``.
    * ``review``: the agent routed the case to a human; a qualifier counts as decision ``needs_review`` (what the old agent
      also called it), a quote has no lines. Failure class ``review_outcome`` is added.
    """
    row = ResultRow(case_id=case.case_id, kind=case.kind, tags=list(case.tags), status=status, outcome=outcome)
    if case.kind == "qualifier":
        actual: Any = output if status == "succeeded" and output else ({"qualify": "needs_review"} if status == REVIEW_STATUS else {})
        row.signature = scoring.qualifier_signature(actual)
        if case.expected_accepted:
            ev = scoring.evaluate_qualifier(case.expected_accepted, actual)
            row.metrics, row.details, row.failures = ev.metrics, ev.details, ev.failures
        if raw_reference:
            ref = _latest_raw_result(case)
            if ref:
                rev = scoring.evaluate_qualifier(ref, actual)
                row.raw_metrics = {k: v for k, v in rev.metrics.items() if k in RAW_KEEP}
                if "decision" not in row.details and rev.details.get("missing_items"):
                    row.details["missing_items_vs_raw"] = rev.details["missing_items"]
                if rev.details.get("extra_items"):
                    row.details["extra_items_vs_raw"] = rev.details["extra_items"]
    elif case.kind == "chat":
        actual = output if status in ("succeeded", REVIEW_STATUS) and output else {}
        if case.expected_accepted:
            ev = scoring.evaluate_chat(case.expected_accepted, actual, case.inputs.get("form"))
            row.metrics, row.details, row.failures = ev.metrics, ev.details, ev.failures
    else:
        actual = output if status == "succeeded" and output else {}
        row.signature = scoring.quote_signature(actual)
        if case.expected_accepted:
            ev = scoring.evaluate_quote_case(case.expected_accepted, actual, price_agnostic=price_agnostic, require_totals=require_totals)
            row.metrics, row.details, row.failures = ev.metrics, ev.details, ev.failures
        if status == REVIEW_STATUS:
            row.failures = ["review_outcome"] + [f for f in row.failures if f != "review_outcome"]
    if status == "failed":
        row.failures = ["runner_failure"]
    row.failures = list(dict.fromkeys(row.failures))
    row.critical = scoring.critical_pass(case.kind, row.metrics)
    if status == "failed" and row.critical is None and case.expected_accepted:
        row.critical = False
    return row
