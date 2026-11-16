"""Import recipe for the FTL Qualify agent: definition + rule books + price book into a tenant database.

The definition (``ftl-qualify.yaml``) is data in the repository. FTL's files are customer data and are NOT in the repository:
pass the folder that holds them (``--assets``)::

    ftl-rulebook-v1.1.xlsx        rule book (Decision Rules, Review Triggers, ...)      -> rule book  ``ftl-rulebook``
    ftl-written-overrides.xlsx    written FTL overrides (top of the source hierarchy)   -> rule book  ``ftl-overrides``
    ftl-price-book-2026-09.xlsx   price book (sheet "Price Book", old codes as aliases) -> table      ``ftl-price-book``

Order matters and is the precedence: ``ftl-overrides`` is listed before ``ftl-rulebook`` in the definition, so the written override
of DOOR-005 / DOOR-006 / RT-004 wins. Steps: save the definition as a draft (creates the agent), import the three files (new
revisions; a failed file keeps the previous revision active), then publish with the static publish check (unknown rule ids, tables,
output fields in the validators are refused).

    python -m app.agent_builder.builtin.ftl_import --tenant T --assets DIR --dsn postgresql://... --embedder fake [--no-publish]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any, Optional

from app.agent_builder.builtin import builtin_path
from app.agent_builder.resources import IngestOptions, RuleImportConfig, TableImportConfig, build_embedder, ingest_resource

AGENT_SLUG = "ftl-qualify"

# (resource name, file name, options factory). The recipes are those of the asset hand-over (import-recipes.md).
RESOURCES: list[tuple[str, str, Any]] = [
    ("ftl-rulebook", "ftl-rulebook-v1.1.xlsx",
     lambda: IngestOptions(kind="rulebook", rules=RuleImportConfig(key_columns_by_table={
         "Required Inputs": ["family", "field"], "Technical Limits": ["family", "model_type", "parameter"],
         "Quote Logic": ["quote"], "Pricing Control": ["control"]}))),
    ("ftl-overrides", "ftl-written-overrides.xlsx", lambda: IngestOptions(kind="rulebook")),
    ("ftl-price-book", "ftl-price-book-2026-09.xlsx",
     lambda: IngestOptions(kind="table", table=TableImportConfig(table="Price Book", key_columns=["code"], alias_columns=["aliases"], price_columns=["price_cad"]))),
]


async def import_ftl_qualify(pool: Any, tenant: str, assets: Path, *, embedder_kind: str = "fake", publish: bool = True,
                             created_by: str = "ftl_import", only: Optional[set[str]] = None) -> dict[str, Any]:
    """``only`` limits the import to those resource names (re-importing one file); the agent is then never published here.
    Returns ``{"agent_id", "version_id", "published", "resources": {name: {ok, revision, rows_kept, error}}, "issues"}``."""
    from app.agent_builder.store import AgentBuilderRepository
    from app.agent_builder.store.resources_repo import ResourcesRepository
    from app.agent_builder.validators.adapter import publish_check

    repo = AgentBuilderRepository(pool, tenant)
    draft = await repo.import_definition(builtin_path(AGENT_SLUG).read_text(encoding="utf-8"), fmt="yaml", created_by=created_by, note="FTL import recipe")
    agent_id = draft["agent_id"]
    embedder = build_embedder(embedder_kind)
    rrepo = ResourcesRepository(pool, tenant)
    summary: dict[str, Any] = {"agent_id": agent_id, "version_id": draft["id"], "published": False, "resources": {}, "issues": []}
    if only is not None:
        publish = False
    for name, filename, options in RESOURCES:
        if only is not None and name not in only:
            continue
        path = assets / filename
        if not path.is_file():
            summary["resources"][name] = {"ok": False, "error": f"file not found: {filename}"}
            continue
        opts = options()
        opts.created_by = created_by
        res = await ingest_resource(rrepo, embedder, agent_id=agent_id, name=name, data=path.read_bytes(), filename=filename, options=opts)
        rep = res.report or {}
        kept = (rep.get("rules") or {}).get("rows_kept") if "rules" in rep else (rep.get("table") or {}).get("rows_kept")
        summary["resources"][name] = {"ok": res.ok, "revision": res.revision, "rows_kept": kept, "warnings": len(rep.get("warnings", [])), "error": res.error}
    if publish:
        if not all(r.get("ok") for r in summary["resources"].values()):
            summary["issues"].append("not published: at least one resource failed to import")
        else:
            try:
                v = await repo.publish_version(draft["id"], check=publish_check)
                summary["published"], summary["version_id"] = True, v["id"]
            except ValueError as exc:  # DefinitionError lists every issue with its path
                summary["issues"] += str(exc).splitlines()
    return summary


async def _main(a: argparse.Namespace) -> int:
    import asyncpg

    from app.agent_builder.store import ensure_schema

    dsn = a.dsn or os.environ.get("AGENT_BUILDER_DATABASE_URL")
    if not dsn:
        raise SystemExit("No database: pass --dsn or set AGENT_BUILDER_DATABASE_URL.")
    pool = await asyncpg.create_pool(dsn, min_size=1, max_size=3)
    try:
        await ensure_schema(pool)
        out = await import_ftl_qualify(pool, a.tenant, Path(a.assets), embedder_kind=a.embedder, publish=not a.no_publish)
    finally:
        await pool.close()
    print(json.dumps(out, indent=2, default=str))
    return 0 if all(r.get("ok") for r in out["resources"].values()) and not out["issues"] else 1


def main(argv: Optional[list[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Import the FTL Qualify agent (definition + rule books + price book).")
    p.add_argument("--tenant", required=True)
    p.add_argument("--assets", required=True, help="folder with the three FTL files (customer data, not in the repository)")
    p.add_argument("--dsn")
    p.add_argument("--embedder", default="fake", help="fake (no model), none, or configured (real embeddings)")
    p.add_argument("--no-publish", action="store_true", help="leave the definition as a draft")
    return asyncio.run(_main(p.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
