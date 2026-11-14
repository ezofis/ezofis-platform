"""Price-book / table import: tables -> ``lookup_row`` dicts for exact lookup.

Key column(s) are configurable (header match is case/space/punctuation-insensitive).
Price columns are parsed to numbers (currency symbols, thousand separators,
parentheses negatives); the raw text is kept in ``_raw``, and an exact integer ``<column>_cents`` is added next to each parsed price (the
money convention: cents are integers, never floats). Alias columns (old code ->
current code) add extra lookup rows under the alias value, flagged with
``_alias_of`` / ``_alias_column``; canonical rows always come first so a canonical
key beats an alias with the same value.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from app.agent_builder.resources.models import ParseResult, TableData, Warn
from app.agent_builder.resources.textutil import cell_text, norm_header, parse_number, text_value

DEFAULT_KEY_CANDIDATES = ("code", "sku", "item_code", "product_code", "ftl_product_code", "part_no", "part_number", "item", "item_no", "id")
PRICE_HINTS = ("price", "cost", "amount", "msrp", "rate", "fee", "list")
_ALIAS_SPLIT = re.compile(r"[,;|\n]+")


@dataclass
class TableImportConfig:
    key_columns: list[str] = field(default_factory=list)
    value_columns: Optional[list[str]] = None  # None: every column
    alias_columns: list[str] = field(default_factory=list)
    price_columns: Optional[list[str]] = None  # None: auto-detect by header
    table: Optional[str] = None  # sheet/table name to use; None: all tables that have the key columns
    column_aliases: dict[str, str] = field(default_factory=dict)  # original header -> extra field name (``Price CAD`` -> ``price``)
    snake_aliases: bool = True  # every column also under its snake_case identifier (``Price CAD`` -> ``price_cad``)


@dataclass
class TableImport:
    rows: list[dict[str, Any]] = field(default_factory=list)
    key_columns: list[str] = field(default_factory=list)
    key_source: str = ""
    used_tables: list[int] = field(default_factory=list)
    warnings: list[Warn] = field(default_factory=list)
    rows_read: int = 0
    alias_rows: int = 0
    def report(self) -> dict[str, Any]:
        return {
            "rows_read": self.rows_read,
            "rows_kept": len([r for r in self.rows if "_alias_of" not in r["data"]]),
            "alias_rows": self.alias_rows,
            "key_columns": self.key_columns,
            "key_source": self.key_source,
            "warnings": [w.as_dict() for w in self.warnings],
        }


def key_str(v: Any) -> str:
    """Canonical text of a key cell (``1234.0`` -> ``1234``)."""
    return cell_text(v)


def _is_price_header(h: str) -> bool:
    n = norm_header(h)
    return any(p in n.split("_") or p in n for p in PRICE_HINTS)


_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def column_alias_map(header: list[str], cfg: TableImportConfig) -> tuple[list[tuple[str, str]], list[str]]:
    """``[(field name in the row, alias)]``. Naming rules: the original header is always kept as is; the default alias is the
    snake_case identifier of the header (lower case, every run of non-letters/digits becomes ``_``: ``Price CAD`` ->
    ``price_cad``, ``Width (in)`` -> ``width_in``), skipped when it equals the header; ``column_aliases`` adds more
    (``{"Price CAD": "price"}``). Each alias is also given to the ``<column>_cents`` field (``price_cad_cents``,
    ``price_cents``). An alias that equals another column's header or alias is skipped (returned as a message)."""
    taken = set(header)
    out: list[tuple[str, str]] = []
    problems: list[str] = []

    def add(src: str, alias: str, label: str) -> None:
        if not alias or alias == src:
            return
        if alias in taken:
            problems.append(f"{label} '{alias}' for column '{src}' clashes with another column or alias; skipped.")
            return
        taken.add(alias)
        out.append((src, alias))
        out.append((f"{src}_cents", f"{alias}_cents"))

    extra = {norm_header(k): v for k, v in cfg.column_aliases.items()}
    for h in header:
        if cfg.snake_aliases:
            add(h, norm_header(h), "default alias")
        custom = extra.get(norm_header(h))
        if custom:
            if not _IDENT.match(custom):
                problems.append(f"column alias '{custom}' for '{h}' is not an identifier; skipped.")
            else:
                add(h, custom, "column alias")
    return out, problems


def _detect_key(tables: list[TableData]) -> Optional[str]:
    for t in tables:
        norm = {norm_header(h): h for h in t.header}
        for cand in DEFAULT_KEY_CANDIDATES:
            if cand in norm:
                return norm[cand]
    return tables[0].header[0] if tables else None


def build_lookup(parsed: ParseResult, config: Optional[TableImportConfig] = None) -> TableImport:
    cfg = config or TableImportConfig()
    out = TableImport()
    tables = list(enumerate(parsed.tables))
    if cfg.table:
        want = norm_header(cfg.table)
        tables = [(i, t) for i, t in tables if norm_header(t.name) == want or norm_header(t.section or "") == want]
        if not tables:
            out.warnings.append(Warn("table_not_found", f"No sheet/table named '{cfg.table}'."))
            return out
    if not tables:
        out.warnings.append(Warn("no_tables", "The file contains no tables."))
        return out
    keys = list(cfg.key_columns)
    if keys:
        out.key_source = "configured"
    else:
        auto = _detect_key([t for _, t in tables])
        keys = [auto] if auto else []
        out.key_source = "auto-detected (first of: " + ", ".join(DEFAULT_KEY_CANDIDATES[:5]) + ", ... else first column)"
    out.key_columns = keys
    primary: list[dict[str, Any]] = []
    aliases: list[dict[str, Any]] = []
    seen_keys: dict[str, tuple[str, int]] = {}
    for ti, t in tables:
        kidx = [t.column_index(k) for k in keys]
        if any(i is None for i in kidx):
            out.warnings.append(Warn("key_column_missing", f"Table '{t.name}' lacks key column(s) {keys}; skipped.", sheet=t.name, page=t.page))
            continue
        kidx = [i for i in kidx if i is not None]
        aidx = [i for i in (t.column_index(a) for a in cfg.alias_columns) if i is not None]
        missing_alias = [a for a in cfg.alias_columns if t.column_index(a) is None]
        if missing_alias:
            out.warnings.append(Warn("alias_column_missing", f"Table '{t.name}' lacks alias column(s) {missing_alias}.", sheet=t.name))
        if cfg.value_columns is not None:
            vidx = [i for i in (t.column_index(c) for c in cfg.value_columns) if i is not None]
            vidx = list(dict.fromkeys(kidx + vidx))
        else:
            vidx = list(range(len(t.header)))
        if cfg.price_columns is not None:
            pset = {i for i in (t.column_index(c) for c in cfg.price_columns) if i is not None}
        else:
            pset = {i for i in vidx if i not in kidx and _is_price_header(t.header[i])}
        amap, alias_problems = column_alias_map(t.header, cfg)
        for msg in alias_problems:
            out.warnings.append(Warn("column_alias_skipped", f"Table '{t.name}': {msg}", sheet=t.name))
        def with_aliases(d: dict[str, Any], amap: list[tuple[str, str]] = amap) -> dict[str, Any]:
            out_d = dict(d)
            for src, alias in amap:
                if src in d:
                    out_d[alias] = d[src]
            return out_d

        out.used_tables.append(ti)
        for r, num in zip(t.rows, t.row_numbers):
            out.rows_read += 1
            kvals = [key_str(r[i]) for i in kidx]
            if not all(kvals):
                out.warnings.append(Warn("missing_key", f"Row {num} of '{t.name}' has an empty key ({keys}); skipped.", sheet=t.name, row=num, page=t.page))
                continue
            data: dict[str, Any] = {}
            raw: dict[str, str] = {}
            for i in vidx:
                v = r[i]
                if i in pset and cell_text(v) != "":
                    n = parse_number(v)
                    if n is None:
                        out.warnings.append(Warn("unparsed_number", f"Row {num} of '{t.name}': '{cell_text(v)}' in column '{t.header[i]}' is not a number; kept as text.", sheet=t.name, row=num, page=t.page))
                        data[t.header[i]] = cell_text(v)
                    else:
                        data[t.header[i]] = int(n) if n == n.to_integral_value() and abs(n) < 10**15 else float(n)
                        if cell_text(v) != str(data[t.header[i]]):
                            raw[t.header[i]] = cell_text(v)
                        cents = n * 100
                        if cents == cents.to_integral_value():
                            # money convention: every parsed price column also has exact integer cents
                            data[f"{t.header[i]}_cents"] = int(cents)
                        else:
                            out.warnings.append(Warn("sub_cent_price", f"Row {num} of '{t.name}': '{cell_text(v)}' in column '{t.header[i]}' has fractions of a cent; no _cents value written.", sheet=t.name, row=num, page=t.page))
                elif v is None or isinstance(v, bool) or (isinstance(v, (int, float))):
                    data[t.header[i]] = v  # keep null / true / false / numbers as JSON types
                else:
                    data[t.header[i]] = text_value(v)
            for k, kv in zip(keys, kvals):
                data[k] = kv  # canonical text form of the key
            data["_table"] = t.name
            data["_row"] = num
            if raw:
                data["_raw"] = raw
            kt = "\x1f".join(kvals).upper()
            if kt in seen_keys:
                first = seen_keys[kt]
                out.warnings.append(Warn("duplicate_key", f"Key '{' / '.join(kvals)}' at row {num} of '{t.name}' repeats row {first[1]} of '{first[0]}'; both kept, the first wins on lookup.", sheet=t.name, row=num, page=t.page))
            else:
                seen_keys[kt] = (t.name, num)
            primary.append({"key": kvals, "data": with_aliases(data)})
            for ai in aidx:
                for alias in (a.strip() for a in _ALIAS_SPLIT.split(cell_text(r[ai]))):
                    if not alias or alias.upper() == kvals[0].upper():
                        continue
                    akey = [alias] + kvals[1:]
                    adata = dict(data)
                    adata[keys[0]] = alias
                    adata["_alias_of"] = " / ".join(kvals)
                    adata["_alias_column"] = t.header[ai]
                    aliases.append({"key": akey, "data": with_aliases(adata)})
    canonical = {"\x1f".join(p["key"]).upper() for p in primary}
    for a in aliases:
        kt = "\x1f".join(a["key"]).upper()
        if kt in canonical:
            out.warnings.append(Warn("alias_shadowed", f"Alias '{a['key'][0]}' (of {a['data']['_alias_of']}) equals another canonical key; the canonical row wins.", row=a["data"].get("_row"), sheet=a["data"].get("_table")))
    out.alias_rows = len(aliases)
    out.rows = primary + aliases  # [{"key": [values], "data": {...}}], canonical rows first
    return out
