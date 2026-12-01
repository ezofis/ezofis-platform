"""Publish readiness in plain language (Agents module, slice A1a; contract: contracts/agent-builder/evaluation-api.md).

One question, answered by the server so no screen has to decide it: "can this agent be published, and if not, why?". It reads the same stored
evaluation the publish route reads and judges it with the same ``publish.judge``; the technical reasons that function returns are rewritten into
short sentences with a stable ``code``, and two rules the publish gate does not know yet are added here (the share of correct decisions as the
person sees it, the important cases, and the minimum number of cases for a first version).

The pass rules come through ONE small interface (:func:`load_rules`). It returns the account's stored values (Settings slice, A1b) or the defaults below; tests may replace the
provider (:func:`set_rules_provider`; the default reads ``settings_api.load_rules``). An agent's own publish policy can only make the rules stricter.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

DEFAULT_CORRECT_DECISIONS = 0.90
DEFAULT_IMPORTANT_CASES = 1.00
DEFAULT_MINIMUM_CASES = 5
IMPORTANT_TAG = "important"


@dataclass(frozen=True)
class GateRules:
    correct_decisions: float = DEFAULT_CORRECT_DECISIONS  # share of all runs that must decide as expected
    important_cases: float = DEFAULT_IMPORTANT_CASES      # share of the runs of important cases that must decide as expected
    minimum_cases: int = DEFAULT_MINIMUM_CASES            # cases an agent that was never published needs
    max_evaluation_tokens: Optional[int] = None           # cost limit of one evaluation; None = the runner's default


RulesProvider = Callable[[Any, str], Awaitable[GateRules]]


async def _default_rules(repo: Any, tenant_id: str) -> GateRules:
    """The account's rules from the Settings slice (``settings_api.load_rules``); the plain defaults for a repository without a database."""
    from app.agent_builder import settings_api
    from app.agent_builder.api import server_thresholds

    tenant = await settings_api.load_rules(repo, server_thresholds())
    if tenant is None:
        return GateRules()
    return GateRules(correct_decisions=float(tenant["min_overall_match"]["value"]), important_cases=float(tenant["min_critical_pass_rate"]["value"]),
                     minimum_cases=int(tenant["min_cases"]["value"]))


_provider: RulesProvider = _default_rules


def set_rules_provider(provider: Optional[RulesProvider]) -> None:
    """Replace where the rules come from (the Settings slice). ``None`` restores the defaults."""
    global _provider
    _provider = provider or _default_rules


async def load_rules(repo: Any, tenant_id: str) -> GateRules:
    return await _provider(repo, tenant_id)


# ------------------------------------------------------------------ plain reasons
def pct(x: Optional[float]) -> str:
    return "none" if x is None else f"{round(x * 100)}%"


_JUDGE_PATTERNS: list[tuple[re.Pattern[str], str, Optional[str]]] = [
    (re.compile(r"different version"), "cannot_verify", "The last evaluation was for a different version. Run the evaluation again."),
    (re.compile(r"no recorded definition hash|cannot be verified|could not be determined"), "cannot_verify",
     "The last evaluation cannot be checked against this version. Run the evaluation again."),
    (re.compile(r"version changed after"), "evaluation_out_of_date", "The agent changed after the last evaluation. Run the evaluation again."),
    (re.compile(r"resource|rule book|price book|document"), "data_changed",
     "A table, rule book or document changed since the last evaluation. Run the evaluation again."),
    (re.compile(r"skipped|could not be stored|token cap|runner failure"), "evaluation_incomplete",
     "The last evaluation did not finish every test. Run it again."),
    (re.compile(r"not completed"), "evaluation_failed", "The last evaluation did not finish. Run it again."),
    (re.compile(r"first version needs at least"), "too_few_cases", "The last evaluation used too few test cases for a first version. Add test cases and run the evaluation again."),
    (re.compile(r"did not record how many"), "cannot_verify", "The last evaluation cannot be checked against the minimum number of cases. Run the evaluation again."),
    (re.compile(r"did not run cleanly"), "evaluation_incomplete", "Some test cases did not run cleanly. Fix or remove them, then run the evaluation again."),
    # The publish gate also holds each kind of case to its own pass rate; the meters below only know the share of all runs and the important cases.
    (re.compile(r"critical pass rate|overall match"), "pass_rate_low", None),  # the text is built from the numbers in the reason
    (re.compile(r"no critical cases"), "no_cases", "None of the cases says what the right decision is. Give each case an expected decision."),
]


def _pass_rate_text(reason: str) -> str:
    """One plain sentence for a pass-rate reason of ``publish.judge`` (the numbers are kept, the technical words are not)."""
    kind = re.search(r"case kind '([^']*)': critical pass rate (\S+) is below the required (\S+)", reason)
    if kind:
        return f"Test cases of the kind '{kind.group(1)}' were right on {kind.group(2)} of the runs; {kind.group(3)} is needed to publish."
    overall = re.search(r"overall match (\S+) is below the required (\S+)", reason)
    if overall:
        return f"The agent was right on {overall.group(1)} of the runs that say what the right decision is; {overall.group(2)} is needed to publish."
    return "The agent is not right often enough to publish."


def plain_judge_reasons(technical: list[str]) -> list[dict[str, Any]]:
    """The reasons ``publish.judge`` returned, as ``[{code, text, action}]`` (no duplicates; the rate reasons are left to the meters)."""
    out: list[dict[str, Any]] = []
    for r in technical:
        for pattern, code, text in _JUDGE_PATTERNS:
            if pattern.search(r):
                if code == "pass_rate_low":
                    text = _pass_rate_text(r)
                    if not any(x["text"] == text for x in out):
                        out.append({"code": code, "text": text, "action": "fix_cases"})
                elif code and not any(x["code"] == code for x in out):
                    out.append({"code": code, "text": text, "action": "run_evaluation" if code != "no_cases" else "fix_cases"})
                break
        else:
            if not any(x["code"] == "cannot_verify" for x in out):
                out.append({"code": "cannot_verify", "text": "The last evaluation cannot be checked. Run the evaluation again.", "action": "run_evaluation"})
    return out


# ------------------------------------------------------------------ meters
def stricter(*values: Optional[float]) -> Optional[float]:
    present = [v for v in values if v is not None]
    return max(present) if present else None


def effective_rules(rules: GateRules, policy: Optional[dict[str, Any]]) -> GateRules:
    """The tenant's rules, tightened (never loosened) by the agent's own publish policy."""
    policy = policy or {}
    return GateRules(
        correct_decisions=stricter(rules.correct_decisions, policy.get("min_overall_match")) or rules.correct_decisions,
        important_cases=stricter(rules.important_cases, policy.get("min_critical_pass_rate")) or rules.important_cases,
        minimum_cases=rules.minimum_cases, max_evaluation_tokens=rules.max_evaluation_tokens)


def is_important(tags: Any) -> bool:
    return IMPORTANT_TAG in [str(t).lower() for t in (tags or [])]


def meters_from_results(results: list[dict[str, Any]], case_tags: dict[str, Any], rules: GateRules, *, case_count: int) -> dict[str, Any]:
    """``results``: stored ``eval_result`` rows; ``case_tags``: ``{case id: tags}``. A run counts when it carries a verdict (``passed`` is not None)."""
    judged = [r for r in results if r.get("passed") is not None]
    right = sum(1 for r in judged if r["passed"])
    imp = [r for r in judged if is_important(case_tags.get(str(r.get("case_id"))))]
    imp_right = sum(1 for r in imp if r["passed"])
    cd = right / len(judged) if judged else None
    ic = imp_right / len(imp) if imp else None
    return {
        "correct_decisions": {"value": None if cd is None else round(cd, 4), "threshold": rules.correct_decisions, "ok": cd is not None and cd >= rules.correct_decisions},
        "important_cases": {"value": None if ic is None else round(ic, 4), "threshold": rules.important_cases,
                            "ok": ic is None or ic >= rules.important_cases,  # no important case: nothing to hold to the rule
                            "count": len({str(r.get("case_id")) for r in imp})},
        "cases": {"count": case_count, "minimum": rules.minimum_cases, "ok": case_count >= rules.minimum_cases},
    }


def empty_meters(rules: GateRules, case_count: int, important_count: int = 0) -> dict[str, Any]:
    return {"correct_decisions": {"value": None, "threshold": rules.correct_decisions, "ok": False},
            "important_cases": {"value": None, "threshold": rules.important_cases, "ok": True, "count": important_count},
            "cases": {"count": case_count, "minimum": rules.minimum_cases, "ok": case_count >= rules.minimum_cases}}


# ------------------------------------------------------------------ the answer
async def dev_cases(repo: Any, agent_id: str) -> dict[str, dict[str, Any]]:
    """Every dev case of the agent, by id: ``{id: case row}``."""
    out: dict[str, dict[str, Any]] = {}
    for s in await repo.list_test_sets(agent_id):
        for c in await repo.list_test_cases(str(s["id"]), split="dev"):
            out[str(c["id"])] = c
    return out


def _version_view(v: dict[str, Any]) -> dict[str, Any]:
    return {"id": str(v["id"]), "number": v["number"], "state": v["state"]}


def _eval_view(er: dict[str, Any], out_of_date: bool) -> dict[str, Any]:
    fin = er.get("finished_at")
    return {"id": str(er["id"]), "state": er.get("status"), "finished_at": fin.isoformat() if hasattr(fin, "isoformat") else fin, "out_of_date": out_of_date}


async def build_readiness(repo: Any, agent: dict[str, Any], *, gate_enabled: bool, rules: GateRules) -> dict[str, Any]:
    from app.agent_builder.publish import is_partial, judge
    from app.agent_builder.revisions import resolve_resource_revisions

    agent_id = str(agent["id"])
    rules = effective_rules(rules, agent.get("publish_policy"))
    versions = await repo.list_versions(agent_id)
    head = versions[0] if versions else None
    base: dict[str, Any] = {"state": "blocked", "can_publish": False, "headline": "", "version": None, "reasons": [], "meters": None, "evaluation": None,
                            "gate_enabled": gate_enabled}
    if head is None:
        base.update(headline="This agent has no version yet.", reasons=[{"code": "cannot_verify", "text": "This agent has no version to publish.", "action": None}])
        return base
    base["version"] = _version_view(head)
    from app.agent_builder.store.draft_repo import etag_of

    base["etag"] = etag_of(head)  # gap G-13: send it as If-Match on publish to publish exactly this content
    if head["state"] == "published" or str(head["id"]) == str(agent.get("current_version_id")):
        base.update(state="published", headline=f"Published as version {head['number']}.")
        # Still show the meters of the evaluation that let this version go live, so the Evaluation tab does not look empty.
        cases = await dev_cases(repo, agent_id)
        meters = empty_meters(rules, len(cases), sum(1 for c in cases.values() if is_important(c.get("tags"))))
        full = [r for r in await repo.list_eval_runs_for_version(str(head["id"])) if not is_partial(r) and r.get("status") == "completed"]
        if full:
            results = await repo.list_eval_results(str(full[0]["id"]))
            meters = meters_from_results(results, {cid: c.get("tags") for cid, c in cases.items()}, rules, case_count=len(cases))
            base["evaluation"] = _eval_view(full[0], False)
        base["meters"] = meters if cases else None
        return base

    cases = await dev_cases(repo, agent_id)
    tags = {cid: c.get("tags") for cid, c in cases.items()}
    first_version = not agent.get("current_version_id")
    reasons: list[dict[str, Any]] = []

    all_runs = await repo.list_eval_runs_for_version(str(head["id"]))
    runs = [r for r in all_runs if not is_partial(r)]  # a run of a few named cases never decides (publish.check_gate skips it too)
    running = next((r for r in all_runs if r.get("status") == "running"), None)
    completed = next((r for r in runs if r.get("status") == "completed"), None)
    latest = runs[0] if runs else None

    if not cases:
        reasons.append({"code": "no_cases", "text": "There are no test cases yet. Add test cases, then run the evaluation.", "action": "add_cases"})
    elif first_version and len(cases) < rules.minimum_cases:
        missing = rules.minimum_cases - len(cases)
        reasons.append({"code": "too_few_cases", "action": "add_cases",
                        "text": f"A first version needs at least {rules.minimum_cases} test cases. Add {missing} more."})

    meters = empty_meters(rules, len(cases), sum(1 for c in cases.values() if is_important(c.get("tags"))))
    evaluation = None
    if running is not None:
        evaluation = _eval_view(running, False)
        reasons.append({"code": "evaluation_running", "text": "An evaluation is running. Wait for it to finish.", "action": None})
    elif completed is None:
        if latest is not None and latest.get("status") in ("failed", "cancelled"):
            evaluation = _eval_view(latest, False)
            reasons.append({"code": "evaluation_failed", "text": "The last evaluation did not finish. Run it again.", "action": "run_evaluation"})
        elif cases:
            reasons.append({"code": "no_evaluation", "text": "The agent has not been evaluated since it last changed. Run the evaluation.", "action": "run_evaluation"})
    else:
        from app.agent_builder.api import server_thresholds
        from app.agent_builder.publish import account_rules

        thresholds, publish_rules = await account_rules(repo, agent, server_thresholds())  # exactly what the publish route uses
        try:
            current = await resolve_resource_revisions(repo, head)
        except Exception:  # noqa: BLE001
            current = None
        technical, evidence = judge(completed, head, thresholds=thresholds, current_resources=current, rules=publish_rules)
        judged = plain_judge_reasons(technical)
        stale = any(r["code"] in ("evaluation_out_of_date", "data_changed", "cannot_verify") for r in judged)
        evaluation = _eval_view(completed, stale)
        results = await repo.list_eval_results(str(completed["id"]))
        meters = meters_from_results(results, tags, rules, case_count=len(cases))
        reasons += [j for j in judged if j["code"] != "pass_rate_low" and j["code"] not in {r["code"] for r in reasons}]
        if not stale and not any(r["code"] in ("no_cases",) for r in judged):
            cd, ic = meters["correct_decisions"], meters["important_cases"]
            if not cd["ok"]:
                reasons.append({"code": "correct_decisions_low", "action": "fix_cases",
                                "text": f"It was right on {pct(cd['value'])} of the test runs; at least {pct(cd['threshold'])} is needed."})
            if not ic["ok"]:
                reasons.append({"code": "important_cases_wrong", "action": "fix_cases",
                                "text": f"It was right on {pct(ic['value'])} of the important cases; all of them must be right."
                                if ic["threshold"] >= 1 else f"It was right on {pct(ic['value'])} of the important cases; at least {pct(ic['threshold'])} is needed."})
            # The publish gate's own pass-rate checks (per kind of case) say the rest, unless the meters above already explain why.
            if not any(r["code"] in ("correct_decisions_low", "important_cases_wrong") for r in reasons):
                reasons += [j for j in judged if j["code"] == "pass_rate_low"]
        if technical and not reasons:  # whatever the gate refuses, readiness must never say "ready"
            reasons.append({"code": "cannot_verify", "text": "The publish check does not accept the last evaluation. Run the evaluation again.", "action": "run_evaluation"})
    base.update(meters=meters, evaluation=evaluation)
    if not gate_enabled:
        base.update(state="passing", can_publish=True, headline="Ready to publish. The evaluation check is switched off on this server.", reasons=[])
        return base
    if reasons:
        base.update(reasons=reasons, headline="Not ready to publish: " + (f"{len(reasons)} thing to fix." if len(reasons) == 1 else f"{len(reasons)} things to fix."))
        return base
    base.update(state="passing", can_publish=True, headline="Ready to publish.")
    return base
