"""CLI for resource ingestion.

    python -m app.agent_builder.resources import --tenant T --agent A --name N --kind {document,rulebook,table} FILE [options]
    python -m app.agent_builder.resources report  --tenant T --agent A [--name N]

``--tenant`` is the tenant id used for scoping. The tenant database is given with
``--dsn`` or the ``AGENT_BUILDER_DATABASE_URL`` environment variable (never printed).
``--agent`` is an agent id (uuid) or slug; ``--create-agent`` creates it when missing.
Embeddings: ``--embedder fake`` (deterministic, offline), ``configured`` (platform
embedding settings, default) or ``none`` (text search only).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import uuid
from pathlib import Path
from typing import Any, Optional

from app.agent_builder.resources.embedder import build_embedder
from app.agent_builder.resources.ingest import IngestOptions, ingest_resource
from app.agent_builder.resources.rulebook import RuleImportConfig
from app.agent_builder.resources.tables import TableImportConfig

_SECRET = re.compile(r"postgres(?:ql)?://\S+")


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m app.agent_builder.resources", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def common(sp: argparse.ArgumentParser) -> None:
        sp.add_argument("--tenant", required=True)
        sp.add_argument("--agent", required=True, help="agent id or slug")
        sp.add_argument("--dsn", default=None, help="tenant database URL (default: $AGENT_BUILDER_DATABASE_URL)")

    i = sub.add_parser("import", help="ingest a file as a new resource revision")
    common(i)
    i.add_argument("--name", required=True)
    i.add_argument("--kind", required=True, choices=["document", "rulebook", "table"])
    i.add_argument("file", type=Path)
    i.add_argument("--embedder", choices=["fake", "configured", "none"], default="configured")
    i.add_argument("--create-agent", action="store_true")
    i.add_argument("--key-col", action="append", default=[], help="table: key column (repeat for composite keys)")
    i.add_argument("--value-col", action="append", default=None, help="table: only keep these columns (plus the key)")
    i.add_argument("--alias-col", action="append", default=[], help="table: column of old codes; each becomes an extra key")
    i.add_argument("--price-col", action="append", default=None, help="table: columns to parse as numbers (default: auto by header)")
    i.add_argument("--column-alias", action="append", default=[], metavar="HEADER=name",
                   help="table: extra field name for a column (repeatable), e.g. \"Price CAD=price\"; every column also gets its snake_case alias")
    i.add_argument("--sheet", default=None, help="table: only this sheet/table")
    i.add_argument("--rule-id-col", action="append", default=None, help="rulebook: column name(s) that hold the rule id")
    i.add_argument("--rule-key", action="append", default=[], metavar="TABLE=COL1,COL2",
                   help="rulebook: key column(s) for a sheet/table that has no id column")
    i.add_argument("--chunk-words", type=int, default=280)
    i.add_argument("--overlap-words", type=int, default=40)
    i.add_argument("--json", action="store_true", help="print the full report as JSON")

    r = sub.add_parser("report", help="print revisions, counts and warnings")
    common(r)
    r.add_argument("--name", default=None)
    r.add_argument("--json", action="store_true")
    return p


def _options(a: argparse.Namespace) -> IngestOptions:
    rules = RuleImportConfig()
    if a.rule_id_col:
        rules.id_columns = tuple(a.rule_id_col)
    for spec in a.rule_key:
        table, _, cols = spec.partition("=")
        if not cols:
            raise SystemExit(f"--rule-key must look like 'Sheet=Col1,Col2', got '{spec}'")
        rules.key_columns_by_table[table.strip()] = [c.strip() for c in cols.split(",") if c.strip()]
    aliases: dict[str, str] = {}
    for spec in a.column_alias:
        head, _, name = spec.partition("=")
        if not head.strip() or not name.strip():
            raise SystemExit(f"--column-alias must look like 'Header=name', got '{spec}'")
        aliases[head.strip()] = name.strip()
    tbl = TableImportConfig(column_aliases=aliases, key_columns=a.key_col, value_columns=a.value_col, alias_columns=a.alias_col, price_columns=a.price_col, table=a.sheet)
    return IngestOptions(kind=a.kind, chunk_words=a.chunk_words, overlap_words=a.overlap_words, rules=rules, table=tbl, created_by="cli")


async def _connect(dsn: Optional[str]) -> Any:
    import asyncpg

    from app.agent_builder.store import ensure_schema

    dsn = dsn or os.environ.get("AGENT_BUILDER_DATABASE_URL")
    if not dsn:
        raise SystemExit("No database: pass --dsn or set AGENT_BUILDER_DATABASE_URL.")
    try:
        pool = await asyncpg.create_pool(dsn, min_size=1, max_size=2)
        await ensure_schema(pool)
    except Exception as exc:  # noqa: BLE001
        raise SystemExit(f"Could not open the tenant database: {type(exc).__name__}: {_SECRET.sub('<redacted>', str(exc))[:200]}")
    return pool


async def _resolve_agent(repo: Any, ref: str, create: bool) -> str:
    base = repo.base
    try:
        uuid.UUID(ref)
        return (await base.get_agent(ref))["id"]
    except ValueError:
        pass
    found = await base.find_agent_by_slug(ref)
    if found:
        return found["id"]
    if create:
        return (await base.create_agent(name=ref, created_by="cli"))["id"]
    raise SystemExit(f"Agent '{ref}' not found (use --create-agent to create it).")


def _print_import(res: Any, as_json: bool) -> None:
    rep = res.report
    if as_json:
        print(json.dumps({"ok": res.ok, "revision": res.revision, "error": res.error, "report": rep}, indent=2, default=str))
        return
    r = res.resource
    print(f"{'OK' if res.ok else 'FAILED'}: {r['name']} revision {r['revision']} ({r['kind']}), status {r['status']}, parsed {r['parsed_state']}")
    if res.error:
        print(f"  reason: {res.error}")
    for k in ("pages", "chunks"):
        if k in rep:
            print(f"  {k}: {rep[k]}")
    if rep.get("pages_needing_ocr"):
        print(f"  pages needing OCR: {rep['pages_needing_ocr']}")
    if "rules" in rep:
        x = rep["rules"]
        print(f"  rules: read {x['rows_read']}, kept {x['rows_kept']}")
        for t, n in x["rule_tables"].items():
            print(f"    {t}: {n}")
    if "table" in rep:
        x = rep["table"]
        print(f"  rows: read {x['rows_read']}, kept {x['rows_kept']}, alias keys {x['alias_rows']}; key {x['key_columns']} ({x['key_source']})")
    warns = rep.get("warnings", [])
    print(f"  warnings: {len(warns)}")
    for w in warns[:25]:
        print(f"    [{w['code']}] {w['message']}")
    if len(warns) > 25:
        print(f"    ... {len(warns) - 25} more (use --json)")


async def _run(a: argparse.Namespace) -> int:
    from app.agent_builder.store.resources_repo import ResourcesRepository

    pool = await _connect(a.dsn)
    try:
        repo = ResourcesRepository(pool, a.tenant)
        agent_id = await _resolve_agent(repo, a.agent, getattr(a, "create_agent", False))
        if a.cmd == "import":
            if not a.file.is_file():
                raise SystemExit(f"File not found: {a.file}")
            try:
                embedder = build_embedder(a.embedder)
            except Exception as exc:  # noqa: BLE001
                raise SystemExit(f"Embedder '{a.embedder}' is not available: {type(exc).__name__}")
            res = await ingest_resource(repo, embedder, agent_id=agent_id, name=a.name, data=a.file.read_bytes(), filename=a.file.name, options=_options(a))
            _print_import(res, a.json)
            return 0 if res.ok else 1
        revs = await repo.list_revisions(agent_id, a.name)
        out = []
        for r in revs:
            c = await repo.counts(r["id"])
            out.append({"name": r["name"], "revision": r["revision"], "kind": r["kind"], "status": r["status"], "parsed_state": r["parsed_state"],
                        "parse_error": r["parse_error"], "embedding_model": r["embedding_model"], "embedding_dim": r["embedding_dim"], **c,
                        "warnings": (r["meta"].get("import_report") or {}).get("warnings", [])})
        if a.json:
            print(json.dumps(out, indent=2, default=str))
        else:
            for o in out:
                print(f"{o['name']} r{o['revision']} {o['kind']} {o['status']}/{o['parsed_state']}: chunks {o['chunks']} (embedded {o['chunks_embedded']}), "
                      f"rules {o['rulebook_rows']}, lookup rows {o['lookup_rows']}, warnings {len(o['warnings'])}" + (f", error: {o['parse_error']}" if o["parse_error"] else ""))
            if not out:
                print("no resources")
        return 0
    finally:
        await pool.close()


def main(argv: Optional[list[str]] = None) -> int:
    args = _parser().parse_args(argv)
    return asyncio.run(_run(args))


if __name__ == "__main__":
    sys.exit(main())
