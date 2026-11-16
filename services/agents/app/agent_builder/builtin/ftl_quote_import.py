"""Import recipe for the FTL Quote agent (``ftl-quote``): rule books and tables from the bundled assets, no embeddings.

The data is generated from the legacy JSON in the repository (``ftl_quote_assets_build.py``) and committed in ``ftl_quote_assets/``,
so nothing is needed from FTL to run it. ``--assets DIR`` points at another folder with the same layout (for example a regenerated
one after FTL sends a newer inFlow export). Resources of the agent, in this order (the order is the precedence of the rule books):

    ftl-overrides        rule book   written FTL overrides (top of the source hierarchy: DOOR-005, DOOR-006, RT-004, S-FTL-2026-10-21)
    ftl-rulebook         rule book   rule book v1.1 (238 rules: decision rules, review triggers, conflicts, ..., training examples T-001..T-016)
    ftl-price-book       table       quote price book: key ``code``; old codes / price rewrites are alias keys; ``price_cad`` + ``price_cad_cents``
    ftl-freight          table       controlled freight: key ``place`` (cities, the Toronto postal prefix, the two zones); ``rate_cad_cents``
    ftl-recommendations  table       approved recommendation rules of Quote 2 / Quote 3: key ``key``
    ftl-inflow           table       every inFlow item (reference, not quotable): key ``product_name``, alias ``sku``

Open conflicts stay open (status ``open``; ``status_raw`` keeps the original spelling). Embeddings are never used: the resources are
imported with ``embedder=None`` and searched by text.

    python -m app.agent_builder.builtin.ftl_quote_import --tenant T --dsn postgresql://... [--agent AGENT_ID] [--assets DIR] [--no-publish]

The agent's definition comes from the directory ``builtin/ftl-quote/`` (P3-DEF); pass ``--agent`` to attach the resources to an existing agent
instead, or call ``import_ftl_quote(..., definition_text=...)``.
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import io
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional

from app.agent_builder.builtin import BUILTIN_DIR, builtin_path
from app.agent_builder.resources import IngestOptions, RuleImportConfig, TableImportConfig, build_embedder, ingest_resource

AGENT_SLUG = "ftl-quote"
ASSETS_DIR = BUILTIN_DIR / "ftl_quote_assets"

# sheet order of the rule books (precedence when an id repeats: the first sheet wins); extra sheets in a folder follow, sorted
RULEBOOK_SHEETS = ["Decision Rules", "Review Triggers", "Conflicts", "Source Register", "Training Examples", "Required Inputs",
                   "Technical Limits", "Quote Logic", "Pricing Control"]
OVERRIDE_SHEETS = ["Overrides", "Decision Rules", "Review Triggers", "Source Register"]
RULEBOOK_KEYS = {"Required Inputs": ["family", "field"], "Technical Limits": ["family", "model_type", "parameter"],
                 "Quote Logic": ["quote"], "Pricing Control": ["control"]}

# table names are the names the definition (lookup, has_row, sum_by, ...) uses
PRICE_BOOK_TABLE = "ftl-price-book"
FREIGHT_TABLE = "ftl-freight"
RECOMMENDATIONS_TABLE = "ftl-recommendations"
INFLOW_TABLE = "ftl-inflow"


@dataclass
class ResourceSpec:
    name: str
    filename: str
    data: bytes
    options: Callable[[], IngestOptions]
    digest: str = ""  # sha256 of the bundled source files (the generated workbook bytes are not stable): what "up to date" is compared with


def _read_csv(path: Path) -> list[list[str]]:
    with path.open(newline="", encoding="utf-8") as fh:
        return [row for row in csv.reader(fh)]


def sheets_to_xlsx(sheets: dict[str, list[list[str]]]) -> bytes:
    """A workbook of text cells (no type guessing: the importer parses prices from the text itself)."""
    import openpyxl

    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for title, grid in sheets.items():
        ws = wb.create_sheet(title[:31])
        for row in grid:
            ws.append(list(row))
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _folder_sheets(folder: Path, order: list[str]) -> dict[str, list[list[str]]]:
    found = {p.stem: p for p in folder.glob("*.csv")}
    names = [n for n in order if n in found] + sorted(n for n in found if n not in order)
    if not names:
        raise FileNotFoundError(f"no sheets (*.csv) in {folder}")
    return {n: _read_csv(found[n]) for n in names}


def _table(path: Path, title: str) -> bytes:
    return sheets_to_xlsx({title: _read_csv(path)})


def _digest(*paths: Path) -> str:
    """Digest of source files and folders (a folder: every *.csv in name order, with the file names)."""
    import hashlib

    h = hashlib.sha256()
    for path in paths:
        files = sorted(path.glob("*.csv")) if path.is_dir() else [path]
        for f in files:
            h.update(f.name.encode("utf-8"))
            h.update(f.read_bytes())
    return h.hexdigest()


def resource_specs(assets: Optional[Path] = None) -> list[ResourceSpec]:
    """Everything to import, in precedence order. Pure: reads files, touches no database."""
    root = Path(assets) if assets else ASSETS_DIR
    specs = _resource_specs(root)
    sources = {"ftl-overrides": root / "ftl-overrides", "ftl-rulebook": root / "ftl-rulebook", PRICE_BOOK_TABLE: root / "ftl-quote-price-book.csv",
               FREIGHT_TABLE: root / "ftl-freight.csv", RECOMMENDATIONS_TABLE: root / "ftl-recommendations.csv", INFLOW_TABLE: root / "ftl-inflow.csv"}
    for spec in specs:
        spec.digest = _digest(sources[spec.name])
    return specs


def _resource_specs(root: Path) -> list[ResourceSpec]:
    return [
        ResourceSpec("ftl-overrides", "ftl-written-overrides.xlsx", sheets_to_xlsx(_folder_sheets(root / "ftl-overrides", OVERRIDE_SHEETS)),
                     lambda: IngestOptions(kind="rulebook")),
        ResourceSpec("ftl-rulebook", "ftl-rulebook-v1.1.xlsx", sheets_to_xlsx(_folder_sheets(root / "ftl-rulebook", RULEBOOK_SHEETS)),
                     lambda: IngestOptions(kind="rulebook", rules=RuleImportConfig(key_columns_by_table=dict(RULEBOOK_KEYS)))),
        ResourceSpec(PRICE_BOOK_TABLE, "ftl-quote-price-book.xlsx", _table(root / "ftl-quote-price-book.csv", "Price Book"),
                     lambda: IngestOptions(kind="table", table=TableImportConfig(table="Price Book", key_columns=["code"], alias_columns=["aliases"], price_columns=["price_cad"]))),
        ResourceSpec(FREIGHT_TABLE, "ftl-freight.xlsx", _table(root / "ftl-freight.csv", "Freight"),
                     lambda: IngestOptions(kind="table", table=TableImportConfig(table="Freight", key_columns=["place"], price_columns=["rate_cad"]))),
        ResourceSpec(RECOMMENDATIONS_TABLE, "ftl-recommendations.xlsx", _table(root / "ftl-recommendations.csv", "Recommendations"),
                     lambda: IngestOptions(kind="table", table=TableImportConfig(table="Recommendations", key_columns=["key"], price_columns=[]))),
        ResourceSpec(INFLOW_TABLE, "ftl-inflow.xlsx", _table(root / "ftl-inflow.csv", "Items"),
                     lambda: IngestOptions(kind="table", table=TableImportConfig(table="Items", key_columns=["product_name"], alias_columns=["sku"], price_columns=["price_cad"]))),
    ]


def _default_definition_text() -> str:
    """The shipped directory-form definition (builtin/ftl-quote/), assembled and dumped as YAML."""
    from app.agent_builder.builtin import builtin_definition_text

    return builtin_definition_text(AGENT_SLUG)


async def import_ftl_quote(pool: Any, tenant: str, *, assets: Optional[Path] = None, agent_id: Optional[str] = None,
                           definition_text: Optional[str] = None, publish: bool = True, created_by: str = "ftl_quote_import",
                           only: Optional[set[str]] = None) -> dict[str, Any]:
    """Imports the resources (new revisions; a failed one keeps the previous revision active) and publishes the definition through the
    static publish check. ``agent_id`` attaches to an existing agent (nothing is published then). ``only`` re-imports some resources.
    Returns ``{"agent_id", "version_id", "published", "resources": {name: {ok, revision, rows_kept, alias_rows, error}}, "issues"}``."""
    from app.agent_builder.store import AgentBuilderRepository
    from app.agent_builder.validators.adapter import publish_check
    from app.agent_builder.store.resources_repo import ResourcesRepository

    repo = AgentBuilderRepository(pool, tenant)
    summary: dict[str, Any] = {"agent_id": agent_id, "version_id": None, "published": False, "resources": {}, "issues": []}
    draft = None
    if agent_id is None:
        draft = await repo.import_definition(definition_text or _default_definition_text(), fmt="yaml", created_by=created_by, note="FTL Quote import recipe")
        summary["agent_id"], summary["version_id"] = draft["agent_id"], draft["id"]
    if only is not None or agent_id is not None:
        publish = False
    rrepo = ResourcesRepository(pool, tenant)
    embedder = build_embedder("none")  # never embeddings: broken on nonprod, and the agent does not need them
    for spec in resource_specs(assets):
        if only is not None and spec.name not in only:
            continue
        opts = spec.options()
        opts.created_by = created_by
        res = await ingest_resource(rrepo, embedder, agent_id=summary["agent_id"], name=spec.name, data=spec.data, filename=spec.filename, options=opts)
        rep = res.report or {}
        kept = (rep.get("rules") or {}).get("rows_kept") if "rules" in rep else (rep.get("table") or {}).get("rows_kept")
        summary["resources"][spec.name] = {"ok": res.ok, "revision": res.revision, "rows_kept": kept,
                                           "alias_rows": (rep.get("table") or {}).get("alias_rows"), "warnings": len(rep.get("warnings", [])), "error": res.error}
    if publish and draft is not None:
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
        out = await import_ftl_quote(pool, a.tenant, assets=Path(a.assets) if a.assets else None, agent_id=a.agent, publish=not a.no_publish)
    finally:
        await pool.close()
    print(json.dumps(out, indent=2, default=str))
    return 0 if all(r.get("ok") for r in out["resources"].values()) and not out["issues"] else 1


def main(argv: Optional[list[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Import the FTL Quote agent's rule books and tables (no embeddings).")
    p.add_argument("--tenant", required=True)
    p.add_argument("--dsn")
    p.add_argument("--agent", help="attach the resources to this existing agent id instead of importing the definition")
    p.add_argument("--assets", help="folder with the same layout as ftl_quote_assets/ (default: the bundled assets)")
    p.add_argument("--no-publish", action="store_true", help="leave the definition as a draft")
    return asyncio.run(_main(p.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
