"""Benchmark / evaluation runner for generic agents (Phase 1, WP9).

scoring     pure scorers (qualifier, quote per variant), aggregates, per-tag breakdowns, run-to-run variation
cases       loader for harvested case directories (kept outside the repository)
harvest     builds case directories from a folder of real enquiries and issued estimates (local tool)
dev_inputs  DEV-ONLY stand-in for the Document Preparation agent (text layers only, no OCR)
rows        one scored run and the function that scores an agent outcome against a case
runner      EvalRunner: R repeats, bounded concurrency, token caps, failure isolation, holdout protection, token estimate
baseline    score recorded raw outputs of today's agent against the accepted labels (no model call)
report      report.json / report.md and candidate-vs-baseline comparison
cli         ``python -m app.agent_builder.evaluation estimate|run|baseline|compare|report``
"""
