"""Command line: ``python -m app.agent_builder.evaluation <command>``.

  estimate  token ESTIMATE for an evaluation (no database, no model call)
  run       run an agent definition over a case set R times, score, store eval rows, write report.json / report.md
  baseline  score the recorded raw runs of today's agent against the accepted labels (no model call, no database)
  compare   candidate report vs baseline report, side by side with deltas
  report    re-render a report from a report.json, or rebuild it from a stored eval run

Case data lives OUTSIDE the repository: ``--cases DIR`` is a directory made by ``evaluation.harvest``.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from typing import Any, Optional

from app.agent_builder.evaluation.baseline import run_baseline
from app.agent_builder.evaluation.cases import CaseError, EvalCase, load_cases
from app.agent_builder.evaluation.report import (
    compare_reports, fmt_metric, pct, render_compare_markdown, render_markdown, write_report,
)


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _add_case_args(p: argparse.ArgumentParser, *, split_default: Optional[str]) -> None:
    p.add_argument("--cases", required=True, metavar="DIR", help="cases directory (qualifier/*.json, quote/*.json), kept outside the repo")
    p.add_argument("--kind", action="append", choices=["qualifier", "quote"], help="only this kind (repeatable)")
    p.add_argument("--split", choices=["dev", "holdout", "all"], default=split_default or "dev", help="case split (default dev; holdout needs --allow-holdout)")
    p.add_argument("--tag", action="append", help="only cases with this tag (repeatable)")
    p.add_argument("--case", action="append", dest="case_ids", help="only this case id (repeatable)")
    p.add_argument("--limit", type=int, help="first N cases after filtering")


def _load(args: argparse.Namespace, *, split: Optional[str] = None) -> list[EvalCase]:
    sp = split if split is not None else (None if args.split == "all" else args.split)
    return load_cases(args.cases, kinds=args.kind, split=sp, tags=args.tag, case_ids=args.case_ids, limit=args.limit)


def _settings(args: argparse.Namespace):
    from app.agent_builder.evaluation.runner import EvalSettings

    return EvalSettings(
        repeats=args.repeats, concurrency=getattr(args, "concurrency", 2), max_tokens_total=args.max_tokens or None,
        max_tokens_per_run=args.max_tokens_per_run, temperature=getattr(args, "temperature", None), seed=getattr(args, "seed", None), reasoning_effort=getattr(args, "reasoning_effort", None),
        vary_seed=getattr(args, "vary_seed", False), split=None if args.split == "all" else args.split,
        allow_holdout=getattr(args, "allow_holdout", False), reopen_holdout=getattr(args, "reopen_holdout", False),
        price_agnostic=getattr(args, "price_agnostic", False), require_totals=getattr(args, "require_totals", False), mode=getattr(args, "mode", "node"))


def _add_run_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--definition", metavar="FILE", help="agent definition (YAML/JSON)")
    p.add_argument("--repeats", type=int, default=1, help="runs per case (R); 3 for dev, 5 for gates (design 17.5)")
    p.add_argument("--max-tokens", type=int, default=30_000_000, help="evaluation token cap (default 30M, 0 = none)")
    p.add_argument("--max-tokens-per-run", type=int, help="per-run token cap (applied as the run's token_budget)")
    p.add_argument("--price-agnostic", action="store_true", help="score line items and quantities, not prices/totals (older estimates include discounts)")
    p.add_argument("--require-totals", action="store_true", help="a quote without a stated total fails arithmetic consistency")


# --------------------------------------------------------------------- commands
def cmd_estimate(args: argparse.Namespace) -> int:
    from app.agent_builder.definition import load_definition_file
    from app.agent_builder.evaluation.dev_inputs import prepare_inputs
    from app.agent_builder.evaluation.runner import estimate_eval, render_estimate
    from app.agent_builder.runner.prompt import document_text

    cases = _load(args)
    definition = load_definition_file(args.definition)
    chars: Optional[dict[str, int]] = None
    if not args.skip_input_scan:
        chars = {c.case_id: sum(len(document_text(d)) for d in prepare_inputs(c.inputs)["documents"].values() if not d.get("unreadable")) for c in cases}
    est = estimate_eval(definition, cases, _settings(args), input_chars=chars, tokens_per_run=args.tokens_per_run)
    print(render_estimate(est))
    if args.json:
        print(json.dumps(est, indent=1))
    return 0


async def _run(args: argparse.Namespace) -> int:
    import asyncpg

    from app.agent_builder.definition import load_definition_file
    from app.agent_builder.evaluation.dev_inputs import prepare_inputs
    from app.agent_builder.evaluation.runner import (
        EvalRunner, EvalSetupError, HoldoutProtectionError, estimate_eval, render_estimate,
    )
    from app.agent_builder.runner import AgentRunner, TenantDefaultResolver
    from app.agent_builder.runner.prompt import document_text
    from app.agent_builder.store import AgentBuilderRepository, ensure_schema
    from app.agent_builder.validators.adapter import cel_validator_factory

    url = args.database_url or os.environ.get("AGENT_BUILDER_DATABASE_URL", "")
    if not args.definition and not args.agent_version:
        print("error: give --definition FILE or --agent-version ID", file=sys.stderr)
        return 2
    cases = _load(args)
    settings = _settings(args)
    try:
        settings.validate()
    except EvalSetupError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    if any(c.split == "holdout" for c in cases) and not settings.allow_holdout:
        print("error: the sealed holdout is opened on purpose only: pass --allow-holdout (recorded as a holdout open; opened once per case set)", file=sys.stderr)
        return 3

    # the estimate comes first and needs no database
    definition = load_definition_file(args.definition) if args.definition else None
    if definition is not None:
        chars = None if args.skip_input_scan else {c.case_id: sum(len(document_text(d)) for d in prepare_inputs(c.inputs)["documents"].values() if not d.get("unreadable")) for c in cases}
        print(render_estimate(estimate_eval(definition, [c for c in cases if c.split == (settings.split or c.split)], settings, input_chars=chars, tokens_per_run=args.tokens_per_run)))
    else:
        print("(no estimate: --agent-version given without --definition; use the estimate command with the definition file)")
    if args.dry_run:
        return 0
    if not args.yes:
        if sys.stdin.isatty():
            if input("Start the evaluation? [y/N] ").strip().lower() != "y":
                print("cancelled")
                return 1
        else:
            print("not started: re-run with --yes to spend the tokens estimated above", file=sys.stderr)
            return 2
    if not url:
        print("error: give --database-url or set AGENT_BUILDER_DATABASE_URL", file=sys.stderr)
        return 2

    pool = await asyncpg.create_pool(url, min_size=1, max_size=max(3, args.concurrency + 1))
    try:
        await ensure_schema(pool)
        repo = AgentBuilderRepository(pool, args.tenant)
        version_id = args.agent_version or (await repo.import_definition(definition.to_dict(), note="evaluation CLI"))["id"]  # type: ignore[union-attr]

        if args.fake_script:
            from app.agent_builder.evaluation.fakes import ScriptByCaseClient
            from app.agent_builder.runner import ModelConfig, ResolvedModel, StaticModelResolver

            with open(args.fake_script, encoding="utf-8") as fh:
                fake = ScriptByCaseClient(json.load(fh))
            resolved = ResolvedModel(label="fake-script", primary=ModelConfig(model="fake-model"))
            runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: fake, validator_factory=cel_validator_factory())
        else:
            runner = AgentRunner(repo, TenantDefaultResolver(preset_id=args.preset), validator_factory=cel_validator_factory())

        def progress(done: int, total: int, row) -> None:
            print(f"  [{done}/{total}] {row.case_id} #{row.repeat}: {row.status}" + (f" critical={'pass' if row.critical else 'FAIL'}" if row.critical is not None else ""), file=sys.stderr)

        try:
            outcome = await EvalRunner(repo, runner, progress=progress, now=_now).run(version_id, cases, settings, case_set_name=args.case_set or "")
        except HoldoutProtectionError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 3
        except EvalSetupError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
    finally:
        await pool.close()
    out_dir = args.out or os.path.join("eval-out", outcome.eval_run_id or "run")
    jp, mp = write_report(outcome.report, out_dir)
    _print_headline(outcome.report)
    print(f"eval run {outcome.eval_run_id} ({outcome.status}), tokens used {outcome.tokens_used:,}" + (" (CAP REACHED)" if outcome.cap_reached else ""))
    print(f"report: {mp}\n        {jp}")
    return 0 if outcome.status == "completed" else 1


def _print_headline(report: dict[str, Any]) -> None:
    for kind, b in report.get("summary", {}).items():
        m = b.get("metrics", {})
        extra = ""
        if kind == "qualifier" and "decision_match" in m:
            extra = f", decision match {pct(m['decision_match']['mean'])} ({m['decision_match']['n']} runs), hard reversals {pct((m.get('hard_reversal') or {}).get('mean'))}, needs review {pct((m.get('review_outcome') or {}).get('mean'))}"
        if kind == "quote" and "exact_line_set" in m:
            extra = f", exact line set {pct(m['exact_line_set']['mean'])}, arithmetic {fmt_metric('arith_consistent', (m.get('arith_consistent') or {}).get('mean'))}"
        print(f"{kind}: {b['runs']} runs over {b['cases']} cases, critical pass rate {pct(b.get('critical_pass_rate'))}{extra}")


def cmd_baseline(args: argparse.Namespace) -> int:
    cases = _load(args)
    report = run_baseline(cases, price_agnostic=args.price_agnostic, require_totals=args.require_totals, case_set=os.path.basename(os.path.normpath(args.cases)), generated_at=_now())
    _print_headline(report)
    ex = report.get("extra", {})
    if "qualifier_exact_runs" in ex:
        e = ex["qualifier_exact_runs"]
        print(f"qualifier exact match with the label: {e['matched']} of {e['of']} recorded runs ({e['matched'] / e['of'] * 100:.0f}%)")
    if "qualifier_latest_run_per_case" in ex:
        e = ex["qualifier_latest_run_per_case"]
        print(f"latest run per case: {e['decision_match']} of {e['cases']}")
    for kind, v in report.get("stability", {}).items():
        print(f"{kind} run-to-run: {v['cases_with_repeats']} cases with repeats, " + ", ".join(f"{k}={v[k]}" for k in ("decision_unstable_case_rate", "decision_pairwise_agreement", "decision_modal_share", "items_pairwise_f1") if k in v))
    if args.out:
        jp, mp = write_report(report, args.out)
        print(f"report: {mp}\n        {jp}")
    return 0


def cmd_compare(args: argparse.Namespace) -> int:
    with open(args.baseline, encoding="utf-8") as fh:
        base = json.load(fh)
    with open(args.candidate, encoding="utf-8") as fh:
        cand = json.load(fh)
    cmp = compare_reports(base, cand, base_label=args.baseline_label, cand_label=args.candidate_label)
    md = render_compare_markdown(cmp)
    print(md)
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        with open(os.path.join(args.out, "compare.json"), "w", encoding="utf-8") as fh:
            json.dump(cmp, fh, indent=1, ensure_ascii=False, sort_keys=True)
        with open(os.path.join(args.out, "compare.md"), "w", encoding="utf-8") as fh:
            fh.write(md)
    return 0


async def _report_from_db(args: argparse.Namespace) -> dict[str, Any]:
    import asyncpg

    from app.agent_builder.evaluation.runner import report_from_store
    from app.agent_builder.store import AgentBuilderRepository

    url = args.database_url or os.environ.get("AGENT_BUILDER_DATABASE_URL", "")
    pool = await asyncpg.create_pool(url, min_size=1, max_size=2)
    try:
        return await report_from_store(AgentBuilderRepository(pool, args.tenant), args.eval_run, generated_at=_now())
    finally:
        await pool.close()


def cmd_report(args: argparse.Namespace) -> int:
    if args.from_json:
        with open(args.from_json, encoding="utf-8") as fh:
            report = json.load(fh)
    elif args.eval_run and args.tenant:
        report = asyncio.run(_report_from_db(args))
    else:
        print("error: give --from report.json, or --eval-run ID with --tenant (and --database-url)", file=sys.stderr)
        return 2
    if args.out:
        jp, mp = write_report(report, args.out)
        print(f"report: {mp}\n        {jp}")
    else:
        print(render_markdown(report))
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.agent_builder.evaluation", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)

    p = sub.add_parser("estimate", help="token estimate before an evaluation")
    _add_case_args(p, split_default="dev")
    _add_run_args(p)
    p.add_argument("--tokens-per-run", type=int, help="use a flat per-run figure instead of the model")
    p.add_argument("--skip-input-scan", action="store_true", help="do not read the input files (assume 20k characters each)")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_estimate)

    p = sub.add_parser("run", help="run a definition over the cases and write the report")
    _add_case_args(p, split_default="dev")
    _add_run_args(p)
    p.add_argument("--agent-version", metavar="ID", help="run this stored version instead of importing --definition")
    p.add_argument("--database-url")
    p.add_argument("--tenant", required=True)
    p.add_argument("--preset", help="model preset id, e.g. the GPT-5.4 nano preset (API key from the environment); recorded in every run as model_ref; default: the tenant default")
    p.add_argument("--fake-script", metavar="FILE", help="offline run: JSON {case_id: [scripted turns]} instead of a model")
    p.add_argument("--concurrency", type=int, default=2)
    p.add_argument("--temperature", type=float, help="override the definition's temperature for this evaluation")
    p.add_argument("--seed", type=int, help="fixed seed (where the model supports it)")
    p.add_argument("--reasoning-effort", choices=["none", "low", "medium", "high"], help="reasoning effort for this evaluation (reasoning models; default: the preset's)")
    p.add_argument("--vary-seed", action="store_true", help="seed + repeat index per repeat")
    p.add_argument("--allow-holdout", action="store_true", help="open the sealed holdout (recorded as a holdout open)")
    p.add_argument("--reopen-holdout", action="store_true", help="open a holdout that was already opened (recorded)")
    p.add_argument("--mode", choices=["node", "chain"], default="node", help="node = the agent alone on prepared inputs (chain is not built yet)")
    p.add_argument("--case-set", help="name of the stored case set (default from the cases)")
    p.add_argument("--tokens-per-run", type=int, help="flat per-run figure for the estimate")
    p.add_argument("--skip-input-scan", action="store_true")
    p.add_argument("--dry-run", action="store_true", help="print the estimate and stop")
    p.add_argument("--yes", action="store_true", help="start without the confirmation question (required when not on a terminal)")
    p.add_argument("--out", help="output directory for report.json / report.md (default eval-out/<eval run id>)")
    p.set_defaults(fn=lambda a: asyncio.run(_run(a)))

    p = sub.add_parser("baseline", help="score recorded raw runs against the accepted labels (no model call)")
    _add_case_args(p, split_default="all")
    p.add_argument("--price-agnostic", action="store_true")
    p.add_argument("--require-totals", action="store_true")
    p.add_argument("--out", help="write report.json / report.md here")
    p.set_defaults(fn=cmd_baseline)

    p = sub.add_parser("compare", help="candidate report vs baseline report")
    p.add_argument("baseline", help="baseline report.json")
    p.add_argument("candidate", help="candidate report.json")
    p.add_argument("--baseline-label", default="baseline")
    p.add_argument("--candidate-label", default="candidate")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_compare)

    p = sub.add_parser("report", help="render a report.json, or rebuild the report of a stored eval run")
    p.add_argument("--from", dest="from_json", metavar="REPORT.json")
    p.add_argument("--eval-run", metavar="ID")
    p.add_argument("--database-url")
    p.add_argument("--tenant")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_report)

    args = ap.parse_args(argv)
    try:
        return args.fn(args)
    except CaseError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
