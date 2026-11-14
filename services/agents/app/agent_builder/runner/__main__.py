"""Run an agent definition once from the command line.

    python -m app.agent_builder.runner DEFINITION.yaml INPUT.json \\
        --database-url postgresql://... --tenant my-tenant \\
        (--fake-script SCRIPT.json | --preset gpt-5.4-nano) [--attempt 1 --instance I --activity A]

The definition is imported as the agent's draft (agent created when new) and that
version is run; nothing is published. ``--fake-script`` plays a JSON list of
assistant turns (no model call at all): ``[{"tool_calls":[{"name":"submit_output",
"arguments":{"output":{...}}}]}]``. ``--preset`` uses a catalog model preset id
through the existing preset mechanism (needs its API key in the environment).

The result envelope is printed as JSON; the trace summary goes to stderr.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from typing import Any


async def _amain(args: argparse.Namespace) -> int:
    import asyncpg

    from app.agent_builder.definition import load_definition_file
    from app.agent_builder.runner import AgentRunner, FakeModelClient, StaticModelResolver, TenantDefaultResolver
    from app.agent_builder.runner.model import ModelConfig, ResolvedModel
    from app.agent_builder.store import AgentBuilderRepository, ensure_schema
    from app.agent_builder.validators.adapter import cel_validator_factory

    url = args.database_url or os.environ.get("AGENT_BUILDER_DATABASE_URL", "")
    if not url:
        print("error: give --database-url or set AGENT_BUILDER_DATABASE_URL", file=sys.stderr)
        return 2
    with open(args.input, encoding="utf-8") as fh:
        inputs: dict[str, Any] = json.load(fh)
    definition = load_definition_file(args.definition)

    pool = await asyncpg.create_pool(url, min_size=1, max_size=3)
    try:
        await ensure_schema(pool)
        repo = AgentBuilderRepository(pool, args.tenant)
        version = await repo.import_definition(definition.to_dict(), note="runner CLI")
        if args.fake_script:
            with open(args.fake_script, encoding="utf-8") as fh:
                script = json.load(fh)
            fake = FakeModelClient(script)
            resolved = ResolvedModel(label="fake-script", primary=ModelConfig(model="fake-model"))
            runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: fake, validator_factory=cel_validator_factory())
        else:
            runner = AgentRunner(repo, TenantDefaultResolver(preset_id=args.preset), validator_factory=cel_validator_factory())
        env = await runner.run_version(
            version["id"], inputs, instance_id=args.instance, activity_id=args.activity, attempt=args.attempt,
        )
        steps = await repo.list_run_steps(env["run_id"])
    finally:
        await pool.close()

    print(json.dumps(env, indent=2, ensure_ascii=False, default=str))
    print(f"\n--- trace: {env['status']} ({env['outcome']}), {len(steps)} steps, "
          f"{env['usage']['tokens_in']}+{env['usage']['tokens_out']} tokens, {env['usage']['latency_ms']} ms", file=sys.stderr)
    for s in steps:
        r, q = s["response"] or {}, s["request"] or {}
        detail = q.get("name") or (", ".join(c["name"] for c in r.get("tool_calls", [])) if s["kind"] == "model_call" else "")
        if s["kind"] == "repair":
            detail = f"round {q.get('round')}: {len(r.get('errors', []))} error(s)"
        print(f"  {s['seq']:>3} {s['kind']:<10} {detail}  {s['ms'] if s['ms'] is not None else ''}ms", file=sys.stderr)
    return 0 if env["status"] == "succeeded" else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.agent_builder.runner", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("definition")
    ap.add_argument("input")
    ap.add_argument("--database-url")
    ap.add_argument("--tenant", required=True)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--fake-script")
    g.add_argument("--preset")
    ap.add_argument("--instance")
    ap.add_argument("--activity")
    ap.add_argument("--attempt", type=int, default=1)
    return asyncio.run(_amain(ap.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
