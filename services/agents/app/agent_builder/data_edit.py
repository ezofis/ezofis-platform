"""Pure logic of the knowledge / tables / rules editor (Phase 4, package P4-3): no database, no HTTP.

A TABLE is edited as a typed model (columns with a type, a key, rows of cells); a RULE SET as rows ``{id, category, when, then, severity,
authority}``. This module turns those models into the exact stored shapes the engine already reads (``lookup_row.data`` with
``<column>_cents`` and snake_case aliases, ``rulebook_row``), validates them with readable messages, parses text pasted from a sheet,
compares two revisions, and holds the template of the machine-readable variant-rule table used by the generic ``derive_variant`` tool.
Nothing here names a company or a product.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from decimal import Decimal
from typing import Any, Optional

from app.agent_builder.resources.models import TableData
from app.agent_builder.resources.rulebook import rule_row_text
from app.agent_builder.resources.tables import TableImportConfig, column_alias_map, key_str
from app.agent_builder.resources.textutil import clean_text, norm_header, parse_number

COLUMN_TYPES = ("text", "number", "money", "yes_no")
TYPE_LABELS = {"text": "Text", "number": "Number", "money": "Money (2 decimals)", "yes_no": "Yes / No"}
MAX_COLUMNS = 60
MAX_ROWS = 20_000
MAX_CELL = 2_000
MAX_PASTE = 2_000_000
MAX_ISSUES = 50
NAME_MAX = 64
SEVERITIES = ("info", "review", "block")
SEVERITY_LABELS = {"info": "Information", "review": "Needs review", "block": "Blocks"}
RULE_TEXT_MAX = 5_000
RESOURCE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,62}$")
_ALIAS_SPLIT = re.compile(r"[,;|\n]+")
_YES = {"true", "yes", "y", "1", "x"}
_NO = {"false", "no", "n", "0"}
_PRICE_HINTS = ("price", "cost", "amount", "msrp", "rate", "fee", "list")


class Issues(Exception):
    """Collected, readable problems of one edit (``issues`` is the 422 body list)."""

    def __init__(self, issues: list[dict[str, Any]]):
        super().__init__("; ".join(i["message"] for i in issues[:3]))
        self.issues = issues


def issue(path: str, message: str, **extra: Any) -> dict[str, Any]:
    return {"path": path, "message": message, **extra}


def hash_model(model: Any) -> str:
    return hashlib.sha256(json.dumps(model, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def valid_resource_name(name: Any) -> bool:
    return isinstance(name, str) and bool(RESOURCE_NAME_RE.match(name))


# ------------------------------------------------------------------------------------------------------------------ cells
def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float, Decimal)) and not isinstance(v, bool)


def _num_out(n: Decimal) -> Any:
    return int(n) if n == n.to_integral_value() and abs(n) < 10**15 else float(n)


def _cell(col: dict[str, str], value: Any, row_no: int, issues: list[dict[str, Any]]) -> Any:
    """Normalise one cell to its stored JSON value; problems are appended to ``issues`` (and None is returned)."""
    name, typ = col["name"], col["type"]
    path = f"rows[{row_no - 1}].{name}"
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if typ == "text":
        text = clean_text(value if isinstance(value, str) else (str(value).lower() if isinstance(value, bool) else str(value))).strip()
        if len(text) > MAX_CELL:
            issues.append(issue(path, f"Row {row_no}, {name}: at most {MAX_CELL} characters.", row=row_no, column=name))
            return None
        return text
    if typ in ("number", "money"):
        n = parse_number(value) if not isinstance(value, bool) else None
        if n is None:
            issues.append(issue(path, f"Row {row_no}, {name}: '{str(value)[:40]}' is not a number.", row=row_no, column=name))
            return None
        if typ == "money" and (n * 100) != (n * 100).to_integral_value():
            issues.append(issue(path, f"Row {row_no}, {name}: '{str(value)[:40]}' has fractions of a cent; use at most 2 decimals.", row=row_no, column=name))
            return None
        if abs(n) >= 10**15:
            issues.append(issue(path, f"Row {row_no}, {name}: the number is too large.", row=row_no, column=name))
            return None
        return _num_out(n)
    if typ == "yes_no":
        if isinstance(value, bool):
            return value
        s = str(value).strip().lower()
        if s in _YES:
            return True
        if s in _NO:
            return False
        issues.append(issue(path, f"Row {row_no}, {name}: '{str(value)[:40]}' is not Yes or No.", row=row_no, column=name))
        return None
    return None


# ---------------------------------------------------------------------------------------------------------------- tables
def validate_table(model: Any, *, template: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """Validate and normalise an editor table ``{columns:[{name,type}], key_columns:[name], alias_columns?:[name], rows:[{column: value}]}``.

    Returns the normalised model (cells converted, blank rows dropped). Raises ``Issues`` with every problem found (at most ``MAX_ISSUES``)."""
    issues: list[dict[str, Any]] = []
    if not isinstance(model, dict):
        raise Issues([issue("", "The table must be an object with columns, a key and rows.")])
    cols_in = model.get("columns")
    if not isinstance(cols_in, list) or not cols_in:
        raise Issues([issue("columns", "Add at least one column.")])
    if len(cols_in) > MAX_COLUMNS:
        raise Issues([issue("columns", f"A table has at most {MAX_COLUMNS} columns.")])
    columns: list[dict[str, str]] = []
    seen: dict[str, str] = {}
    for i, c in enumerate(cols_in):
        name = c.get("name") if isinstance(c, dict) else None
        typ = (c.get("type") if isinstance(c, dict) else None) or "text"
        if not isinstance(name, str) or not name.strip():
            issues.append(issue(f"columns[{i}].name", f"Column {i + 1} needs a name."))
            continue
        name = clean_text(name).strip()
        if len(name) > NAME_MAX or "\n" in name:
            issues.append(issue(f"columns[{i}].name", f"Column '{name[:20]}…': a column name is at most {NAME_MAX} characters on one line."))
            continue
        if name.startswith("_"):
            issues.append(issue(f"columns[{i}].name", f"Column '{name}': a name cannot start with an underscore."))
            continue
        if typ not in COLUMN_TYPES:
            issues.append(issue(f"columns[{i}].type", f"Column '{name}': the type must be one of {', '.join(COLUMN_TYPES)}."))
            continue
        n = norm_header(name)
        if not n:
            issues.append(issue(f"columns[{i}].name", f"Column '{name}': use letters or digits in the name."))
            continue
        if n in seen:
            issues.append(issue(f"columns[{i}].name", f"Columns '{seen[n]}' and '{name}' are too alike (they would share the same short name '{n}')."))
            continue
        seen[n] = name
        columns.append({"name": name, "type": typ})
    names = [c["name"] for c in columns]
    for c in columns:  # ``<money>_cents`` is derived: no other column may use it
        if c["type"] == "money" and norm_header(c["name"] + "_cents") in seen:
            issues.append(issue("columns", f"Column '{seen[norm_header(c['name'] + '_cents')]}' clashes with the cents value of '{c['name']}'."))
    keys_in = model.get("key_columns")
    if not isinstance(keys_in, list) or not keys_in:
        issues.append(issue("key_columns", "Choose the key column (the value each row is looked up by)."))
        keys: list[str] = []
    else:
        keys = [k for k in keys_in if isinstance(k, str)]
        for k in keys:
            if k not in names:
                issues.append(issue("key_columns", f"The key column '{k}' is not a column of the table."))
        keys = [k for k in dict.fromkeys(keys) if k in names]
    alias_cols = [a for a in (model.get("alias_columns") or []) if isinstance(a, str) and a in names]
    if template:
        want = [c["name"] for c in template["columns"]]
        if names != want:
            issues.append(issue("columns", "This table follows a template: its columns cannot be changed (" + ", ".join(want) + ")."))
    rows_in = model.get("rows")
    if rows_in is None:
        rows_in = []
    if not isinstance(rows_in, list):
        raise Issues([issue("rows", "rows must be a list.")])
    if len(rows_in) > MAX_ROWS:
        raise Issues([issue("rows", f"A table has at most {MAX_ROWS} rows.")])
    colmap = {c["name"]: c for c in columns}
    rows: list[dict[str, Any]] = []
    seen_keys: dict[str, int] = {}
    for idx, r in enumerate(rows_in):
        row_no = idx + 1
        if not isinstance(r, dict):
            issues.append(issue(f"rows[{idx}]", f"Row {row_no} must be an object."))
            continue
        for k in r:
            if k not in colmap and not str(k).startswith("_"):
                issues.append(issue(f"rows[{idx}].{k}", f"Row {row_no}: there is no column '{k}'.", row=row_no))
        out = {c["name"]: _cell(c, r.get(c["name"]), row_no, issues) for c in columns}
        if all(v is None for v in out.values()):
            continue  # an empty row (typed Enter in the sheet) is dropped
        kvals = [key_str(out.get(k)) for k in keys]
        if keys and not all(kvals):
            issues.append(issue(f"rows[{idx}]", f"Row {row_no}: the key ({', '.join(keys)}) is empty.", row=row_no))
        elif keys:
            kt = "\x1f".join(kvals).upper()
            if kt in seen_keys:
                issues.append(issue(f"rows[{idx}]", f"Row {row_no}: the key '{' / '.join(kvals)}' is already used by row {seen_keys[kt]}. Keys must be unique.", row=row_no, duplicate_of=seen_keys[kt]))
            else:
                seen_keys[kt] = len(rows) + 1
        rows.append(out)
        if len(issues) >= MAX_ISSUES:
            break
    if template:
        issues += template_row_issues(template, rows)
    if issues:
        raise Issues(issues[:MAX_ISSUES])
    if keys:
        _alias_problems(columns)
    return {"columns": columns, "key_columns": keys, "alias_columns": alias_cols, "rows": rows}


def _alias_problems(columns: list[dict[str, str]]) -> None:
    header = [c["name"] for c in columns]
    _, problems = column_alias_map(header, TableImportConfig())
    if problems:
        raise Issues([issue("columns", p) for p in problems[:5]])


def to_lookup(name: str, model: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    """The stored rows of a validated table, in the exact shape the importer writes: ``[{key: [values], data: {...}}]`` canonical rows
    first, then alias rows. Money columns also carry ``<column>_cents`` (integer), every column also its snake_case alias."""
    columns, keys = model["columns"], model["key_columns"]
    header = [c["name"] for c in columns]
    amap, _ = column_alias_map(header, TableImportConfig())
    primary: list[dict[str, Any]] = []
    aliases: list[dict[str, Any]] = []

    def with_aliases(d: dict[str, Any]) -> dict[str, Any]:
        out = dict(d)
        for src, alias in amap:
            if src in d:
                out[alias] = d[src]
        return out

    for i, r in enumerate(model["rows"]):
        data: dict[str, Any] = {}
        for c in columns:
            v = r.get(c["name"])
            data[c["name"]] = v
            if c["type"] == "money" and v is not None:
                data[c["name"] + "_cents"] = int((Decimal(str(v)) * 100).to_integral_value())
        kvals = [key_str(data.get(k)) for k in keys]
        for k, kv in zip(keys, kvals):
            data[k] = kv
        data["_table"] = name
        data["_row"] = i + 1
        primary.append({"key": kvals, "data": with_aliases(data)})
        for ac in model.get("alias_columns") or []:
            for alias in (a.strip() for a in _ALIAS_SPLIT.split(key_str(r.get(ac)))):
                if not alias or alias.upper() == kvals[0].upper():
                    continue
                adata = dict(data)
                adata[keys[0]] = alias
                adata["_alias_of"] = " / ".join(kvals)
                adata["_alias_column"] = ac
                aliases.append({"key": [alias] + kvals[1:], "data": with_aliases(adata)})
    return primary + aliases, keys


def table_chunk_lines(rows: list[dict[str, Any]]) -> list[tuple[str, int]]:
    return [(" | ".join(f"{k}: {v}" for k, v in r["data"].items() if not k.startswith("_") and v not in ("", None)), r["data"].get("_row", i))
            for i, r in enumerate(rows) if "_alias_of" not in r["data"]]


def editor_from_stored(stored_rows: list[dict[str, Any]], key_columns: list[str], meta: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """The editor model of a stored table. A table saved by this editor keeps its columns in ``meta['editor']``; an imported one gets them
    derived (alias and ``_cents`` fields hidden, money = has a ``_cents`` field, number = every value numeric, yes/no = every value boolean)."""
    ed = (meta or {}).get("editor") or {}
    prim = [r for r in stored_rows if "_alias_of" not in r]
    alias_cols = list(ed.get("alias_columns") or [])
    if not ed.get("columns"):
        alias_cols = sorted({r.get("_alias_column") for r in stored_rows if r.get("_alias_column")})
    if ed.get("columns"):
        columns = [dict(c) for c in ed["columns"]]
    else:
        order: list[str] = []
        for r in prim:
            for k in r:
                if not k.startswith("_") and k not in order:
                    order.append(k)
        norm_of = {k: norm_header(k) for k in order}
        derived = set()
        for k in order:
            if k.endswith("_cents") and k[:-6] in order:
                derived.add(k)
            n = norm_of[k]
            # a snake_case alias of another column (``price_cad`` for ``Price CAD``)
            if any(o != k and norm_of[o] == k and norm_of[o] != o for o in order):
                derived.add(k)
        # also hide the aliases of the cents fields (``price_cad_cents``)
        for k in order:
            if k.endswith("_cents") and any(o != k and (norm_of[o] + "_cents") == k for o in order if o + "_cents" in order):
                derived.add(k)
        columns = []
        for k in order:
            if k in derived:
                continue
            vals = [r.get(k) for r in prim if r.get(k) not in (None, "")]
            if any(f"{k}_cents" in r for r in prim):
                typ = "money"
            elif vals and all(isinstance(v, bool) for v in vals):
                typ = "yes_no"
            elif vals and all(_is_num(v) for v in vals):
                typ = "number"
            else:
                typ = "text"
            columns.append({"name": k, "type": typ})
    names = [c["name"] for c in columns]
    rows = [{n: r.get(n) for n in names} for r in prim]
    return {"columns": columns, "key_columns": [k for k in key_columns if k in names] or names[:1], "alias_columns": [a for a in alias_cols if a in names], "rows": rows}


# --------------------------------------------------------------------------------------------------------------------- paste
def _delimiter(sample: str) -> str:
    first = next((ln for ln in sample.splitlines() if ln.strip()), "")
    if "\t" in first:
        return "\t"
    try:
        return csv.Sniffer().sniff(first, delimiters=",;|").delimiter
    except csv.Error:
        return ","


def parse_pasted(text: str) -> list[list[str]]:
    """Cells of text pasted from a sheet (tab separated) or a CSV file; quoted cells may hold line breaks."""
    if len(text) > MAX_PASTE:
        raise Issues([issue("text", f"The pasted text is larger than {MAX_PASTE // 1_000_000} MB.")])
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    if not text.strip():
        raise Issues([issue("text", "Nothing was pasted.")])
    rows = list(csv.reader(io.StringIO(text), delimiter=_delimiter(text), quotechar='"'))
    return [[c.strip() for c in r] for r in rows if any(c.strip() for c in r)]


def _guess_type(header: str, values: list[str]) -> str:
    vals = [v for v in values if v.strip()]
    if vals and all(v.strip().lower() in _YES | _NO and not v.strip().isdigit() for v in vals):
        return "yes_no"
    if vals and all(parse_number(v) is not None for v in vals):
        price = any(p in norm_header(header) for p in _PRICE_HINTS)
        if price and all(((parse_number(v) or Decimal(0)) * 100) == ((parse_number(v) or Decimal(0)) * 100).to_integral_value() for v in vals):
            return "money"
        return "number"
    return "text"


def paste_to_rows(text: str, columns: Optional[list[dict[str, str]]] = None, *, header: Optional[bool] = None) -> dict[str, Any]:
    """Pasted text -> ``{columns, rows, header_used, ignored_columns}``.

    With ``columns`` (an existing table) the pasted header is matched to them by name (case and punctuation ignored); without a header the
    cells are taken in column order. Without ``columns`` (a new table) the first line is the header and the types are guessed."""
    grid = parse_pasted(text)
    if not columns:
        head, body = grid[0], grid[1:]
        if len(set(norm_header(h) for h in head)) != len(head) or not all(norm_header(h) for h in head):
            raise Issues([issue("text", "The first line must hold the column names, each different and not empty.")])
        cols = [{"name": h.strip(), "type": _guess_type(h, [r[i] if i < len(r) else "" for r in body])} for i, h in enumerate(head)]
        return {"columns": cols, "rows": [{c["name"]: (r[i] if i < len(r) else "") for i, c in enumerate(cols)} for r in body], "header_used": True, "ignored_columns": []}
    by_norm = {norm_header(c["name"]): c["name"] for c in columns}
    first = grid[0]
    hits = sum(1 for h in first if norm_header(h) in by_norm)
    use_header = header if header is not None else hits >= max(1, min(len(columns), len(first)) // 2 + (0 if len(first) > 1 else 0)) and hits >= 1
    if use_header:
        mapping: list[Optional[str]] = [by_norm.get(norm_header(h)) for h in first]
        body = grid[1:]
        ignored = [h for h, m in zip(first, mapping) if m is None and h]
    else:
        mapping = [c["name"] for c in columns][: max(len(r) for r in grid)]
        mapping += [None] * (max(len(r) for r in grid) - len(mapping))
        body = grid
        ignored = []
    rows = [{m: (r[i] if i < len(r) else "") for i, m in enumerate(mapping) if m} for r in body]
    return {"columns": columns, "rows": rows, "header_used": bool(use_header), "ignored_columns": ignored}


# --------------------------------------------------------------------------------------------------------------------- rules
def validate_rules(rows_in: Any) -> list[dict[str, Any]]:
    """Validate editor rule rows ``[{id, category, when, then, severity, authority, enabled?, extra?}]``; returns the normalised rows."""
    issues: list[dict[str, Any]] = []
    if not isinstance(rows_in, list):
        raise Issues([issue("rows", "rows must be a list.")])
    if len(rows_in) > MAX_ROWS:
        raise Issues([issue("rows", f"A rule set has at most {MAX_ROWS} rules.")])
    out: list[dict[str, Any]] = []
    seen: dict[str, int] = {}
    for idx, r in enumerate(rows_in):
        n = idx + 1
        if not isinstance(r, dict):
            issues.append(issue(f"rows[{idx}]", f"Rule {n} must be an object."))
            continue
        rid = clean_text(str(r.get("id") or "")).strip()
        when = clean_text(str(r.get("when") or "")).strip()
        then = clean_text(str(r.get("then") or "")).strip()
        if not (rid or when or then or str(r.get("category") or "").strip()):
            continue  # an empty row
        if not rid:
            issues.append(issue(f"rows[{idx}].id", f"Rule {n}: give the rule an id (for example R-001).", row=n, column="id"))
        elif len(rid) > NAME_MAX or re.search(r"\s", rid):
            issues.append(issue(f"rows[{idx}].id", f"Rule {n}: the id '{rid[:20]}' must be at most {NAME_MAX} characters with no spaces.", row=n, column="id"))
        elif rid.upper() in seen:
            issues.append(issue(f"rows[{idx}].id", f"Rule {n}: the id '{rid}' is already used by rule {seen[rid.upper()]}. Rule ids must be unique.", row=n, column="id", duplicate_of=seen[rid.upper()]))
        else:
            seen[rid.upper()] = n
        if not when and not then:
            issues.append(issue(f"rows[{idx}].when", f"Rule {n}: write when it applies or what to do.", row=n, column="when"))
        for label, text in (("when", when), ("then", then)):
            if len(text) > RULE_TEXT_MAX:
                issues.append(issue(f"rows[{idx}].{label}", f"Rule {n}: '{label}' is at most {RULE_TEXT_MAX} characters.", row=n, column=label))
        sev = str(r.get("severity") or "info").strip().lower()
        sev = {"information": "info", "needs review": "review", "blocks": "block", "blocking": "block"}.get(sev, sev)
        if sev not in SEVERITIES:
            issues.append(issue(f"rows[{idx}].severity", f"Rule {n}: severity must be one of {', '.join(SEVERITIES)}.", row=n, column="severity"))
        authority = clean_text(str(r.get("authority") or "")).strip()
        if len(authority) > 200:
            issues.append(issue(f"rows[{idx}].authority", f"Rule {n}: authority is at most 200 characters.", row=n, column="authority"))
        category = clean_text(str(r.get("category") or "")).strip()
        if len(category) > 100:
            issues.append(issue(f"rows[{idx}].category", f"Rule {n}: category is at most 100 characters.", row=n, column="category"))
        extra = r.get("extra") if isinstance(r.get("extra"), dict) else {}
        out.append({"id": rid, "category": category, "when": when, "then": then, "severity": sev, "authority": authority,
                    "enabled": r.get("enabled") is not False, "extra": {k: v for k, v in extra.items() if k != "authority"}})
        if len(issues) >= MAX_ISSUES:
            break
    if issues:
        raise Issues(issues[:MAX_ISSUES])
    return out


def rules_to_stored(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"rule_key": r["id"], "category": r["category"] or None, "when_text": r["when"] or None, "then_text": r["then"] or None,
             "severity": r["severity"], "status": "active" if r.get("enabled", True) else "inactive",
             "extra": {**r.get("extra", {}), **({"authority": r["authority"]} if r["authority"] else {})}} for r in rows]


RULE_COLUMNS = ["id", "category", "when", "then", "severity", "authority"]


def rules_from_stored(stored: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for r in stored:
        extra = dict(r.get("extra") or {})
        authority = extra.pop("authority", "")
        out.append({"id": r["rule_key"], "category": r.get("category") or "", "when": r.get("when_text") or "", "then": r.get("then_text") or "",
                    "severity": r.get("severity") or "info", "authority": authority if isinstance(authority, str) else str(authority),
                    "enabled": (r.get("status") or "active") == "active", "extra": extra})
    return out


def rule_chunk_lines(stored: list[dict[str, Any]]) -> list[tuple[str, int]]:
    return [(rule_row_text(r), i + 1) for i, r in enumerate(stored)]


# ---------------------------------------------------------------------------------------------------------------------- diff
def _cap(items: list[Any], n: int = 200) -> dict[str, Any]:
    return {"items": items[:n], "total": len(items)}


def diff_tables(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    """What changed between two editor tables: columns added / removed / retyped, rows added / removed / changed by key."""
    ac, bc = {c["name"]: c for c in a["columns"]}, {c["name"]: c for c in b["columns"]}
    cols = {"added": [n for n in bc if n not in ac], "removed": [n for n in ac if n not in bc],
            "retyped": [{"column": n, "from": ac[n]["type"], "to": bc[n]["type"]} for n in bc if n in ac and ac[n]["type"] != bc[n]["type"]]}
    return {**_diff_rows(a["rows"], b["rows"], a["key_columns"], b["key_columns"], list(bc)), "columns": cols,
            "key_changed": a["key_columns"] != b["key_columns"]}


def _row_key(r: dict[str, Any], keys: list[str]) -> str:
    return " / ".join(key_str(r.get(k)) for k in keys)


def _diff_rows(ar: list[dict[str, Any]], br: list[dict[str, Any]], akeys: list[str], bkeys: list[str], fields: list[str]) -> dict[str, Any]:
    am = {_row_key(r, akeys).upper(): r for r in ar}
    bm = {_row_key(r, bkeys).upper(): r for r in br}
    added = [{"key": _row_key(r, bkeys), "values": r} for k, r in bm.items() if k not in am]
    removed = [{"key": _row_key(r, akeys), "values": r} for k, r in am.items() if k not in bm]
    changed = []
    for k, r in bm.items():
        if k in am:
            ch = [{"column": f, "before": am[k].get(f), "after": r.get(f)} for f in fields if am[k].get(f) != r.get(f)]
            if ch:
                changed.append({"key": _row_key(r, bkeys), "changes": ch})
    return {"changed": bool(added or removed or changed), "added": _cap(added), "removed": _cap(removed), "changed_rows": _cap(changed),
            "summary": f"{len(added)} added, {len(removed)} removed, {len(changed)} changed"}


def diff_rules(a: list[dict[str, Any]], b: list[dict[str, Any]]) -> dict[str, Any]:
    fields = ["category", "when", "then", "severity", "authority", "enabled"]
    return _diff_rows(a, b, ["id"], ["id"], fields)


# ------------------------------------------------------------------------------------------------- variant rule template
VARIANT_COLUMNS = ["key", "variant", "order", "title", "rule_ids", "action", "requires_categories", "forbids_categories", "requires_facts",
                   "forbids_facts", "source_category", "source_code_regex", "target_codes", "target_category", "remove_category",
                   "skip_target_regex", "skip_reason", "qty_multiplier", "place", "line_note", "no_option_reason"]
VARIANT_LABELS = {
    "key": "Rule id", "variant": "Option number", "order": "Order", "title": "Name", "rule_ids": "Rule book ids", "action": "What to do",
    "requires_categories": "Applies when the quote has lines of", "forbids_categories": "Never applies when the quote has lines of",
    "requires_facts": "Applies when these facts are true", "forbids_facts": "Never applies when these facts are true",
    "source_category": "Lines it is built from", "source_code_regex": "Which of those lines (code pattern)", "target_codes": "Product codes to add",
    "target_category": "Category of the added lines", "remove_category": "Lines to remove", "skip_target_regex": "Never use codes matching",
    "skip_reason": "Why those are never used", "qty_multiplier": "Quantity multiplier", "place": "Where to put the new lines",
    "line_note": "Note on the added lines", "no_option_reason": "Text shown when no option applies"}
VARIANT_TEMPLATE = {
    "id": "variant_rules", "title": "Alternative-option rules",
    "description": "One row per approved rule that builds an alternative option (Quote 2, Quote 3, ...) from the base quote. Used by the 'derive variant' tool.",
    "columns": [{"name": c, "type": "text"} for c in VARIANT_COLUMNS], "key_columns": ["key"],
    "labels": VARIANT_LABELS,
}
TEMPLATES: dict[str, dict[str, Any]] = {"variant_rules": VARIANT_TEMPLATE}


def _words(text: Any) -> list[str]:
    return [w for w in re.split(r"[\s,;]+", str(text or "").strip()) if w]


def _regex_issue(path: str, label: str, pattern: str) -> Optional[dict[str, Any]]:
    try:
        re.compile(pattern)
    except re.error as exc:
        return issue(path, f"{label}: '{pattern}' is not a valid pattern ({exc}).")
    return None


def variant_row_issues(row: dict[str, Any]) -> list[str]:
    """Readable problems of one variant-rule row (also what ``derive_variant`` would raise or silently skip)."""
    out: list[str] = []
    key = str(row.get("key") or "").strip()
    if not key:
        out.append("give the rule an id")
    v = str(row.get("variant") or "").strip()
    if not v.isdigit() or int(v) < 2:
        out.append("the option number is a whole number from 2")
    o = str(row.get("order") or "").strip()
    if o and not re.fullmatch(r"-?\d+", o):
        out.append("the order is a whole number")
    action = str(row.get("action") or "").strip().lower()
    if action not in ("replace", "add", "manual", ""):
        out.append("what to do is replace, add or manual")
    for col in ("source_code_regex", "skip_target_regex"):
        p = str(row.get(col) or "")
        if p:
            try:
                re.compile(p)
            except re.error as exc:
                out.append(f"'{p}' is not a valid pattern ({exc})")
    mult = str(row.get("qty_multiplier") or "").strip()
    if mult:
        n = parse_number(mult)
        if n is None or n <= 0:
            out.append("the quantity multiplier is a number above 0")
    place = str(row.get("place") or "").strip()
    if place and place not in ("append", "after_source"):
        out.append("where to put the new lines is 'end of the quote' or 'below the source line'")
    if action in ("replace", "add"):
        if not str(row.get("target_codes") or "").strip():
            out.append("add at least one product code")
        if not str(row.get("source_category") or "").strip():
            out.append("say which lines it is built from")
        pat = str(row.get("source_code_regex") or "")
        try:
            names = set(re.compile(pat).groupindex) if pat else set()
        except re.error:
            names = set()
        for tpl in [t.strip() for t in str(row.get("target_codes") or "").split("|") if t.strip()]:
            for ph in re.findall(r"\{(\w+)\}", tpl):
                if ph not in names:
                    out.append(f"the code '{tpl}' uses {{{ph}}}, but the code pattern does not capture '{ph}'")
        if action == "replace" and not str(row.get("remove_category") or "").strip():
            out.append("a replace rule needs the category of the lines to remove")
    return out


def variant_row_from_form(form: dict[str, Any]) -> dict[str, Any]:
    """The stored row (all text) of a variant rule filled in by form. Form::

        {key, variant, order, title, rule_ids: [..], action: replace|add|manual,
         applies_when: {has_categories, missing_categories, facts_true, facts_false},
         built_from: {category, code_pattern}, add_codes: [..], add_category, quantity_multiplier, place, note,
         remove_category, never_use: {pattern, reason}, no_option_text}"""
    aw, bf, nu = form.get("applies_when") or {}, form.get("built_from") or {}, form.get("never_use") or {}

    def j(x: Any, sep: str = " ") -> str:
        return sep.join(str(i).strip() for i in (x if isinstance(x, list) else _words(x)) if str(i).strip())

    return {
        "key": str(form.get("key") or "").strip(), "variant": str(form.get("variant") or "").strip(), "order": str(form.get("order") if form.get("order") not in (None, "") else "").strip(),
        "title": str(form.get("title") or "").strip(), "rule_ids": j(form.get("rule_ids")), "action": str(form.get("action") or "").strip().lower(),
        "requires_categories": j(aw.get("has_categories")), "forbids_categories": j(aw.get("missing_categories")),
        "requires_facts": j(aw.get("facts_true")), "forbids_facts": j(aw.get("facts_false")),
        "source_category": str(bf.get("category") or "").strip(), "source_code_regex": str(bf.get("code_pattern") or "").strip(),
        "target_codes": j(form.get("add_codes"), " | "), "target_category": str(form.get("add_category") or "").strip(),
        "remove_category": str(form.get("remove_category") or "").strip(), "skip_target_regex": str(nu.get("pattern") or "").strip(),
        "skip_reason": str(nu.get("reason") or "").strip(), "qty_multiplier": str(form.get("quantity_multiplier") if form.get("quantity_multiplier") not in (None, "") else "").strip(),
        "place": str(form.get("place") or "").strip(), "line_note": str(form.get("note") or "").strip(), "no_option_reason": str(form.get("no_option_text") or "").strip()}


def variant_form_from_row(row: dict[str, Any]) -> dict[str, Any]:
    s = lambda k: str(row.get(k) or "").strip()  # noqa: E731
    return {"key": s("key"), "variant": s("variant"), "order": s("order"), "title": s("title"), "rule_ids": _words(row.get("rule_ids")),
            "action": s("action").lower() or "manual",
            "applies_when": {"has_categories": _words(row.get("requires_categories")), "missing_categories": _words(row.get("forbids_categories")),
                             "facts_true": _words(row.get("requires_facts")), "facts_false": _words(row.get("forbids_facts"))},
            "built_from": {"category": s("source_category"), "code_pattern": s("source_code_regex")},
            "add_codes": [t.strip() for t in s("target_codes").split("|") if t.strip()], "add_category": s("target_category"),
            "quantity_multiplier": s("qty_multiplier"), "place": s("place") or "append", "note": s("line_note"), "remove_category": s("remove_category"),
            "never_use": {"pattern": s("skip_target_regex"), "reason": s("skip_reason")}, "no_option_text": s("no_option_reason")}


def describe_variant_row(row: dict[str, Any]) -> str:
    """One readable sentence for a variant-rule row (shown in the grid)."""
    f = variant_form_from_row(row)
    aw = f["applies_when"]
    head = f"Option {f['variant'] or '?'}" + (f", step {f['order']}" if f["order"] else "") + (f" - {f['title']}" if f["title"] else "") + ": "
    if f["action"] not in ("replace", "add"):
        return head + "built by a person (not derived automatically)."
    conds = []
    if aw["has_categories"]:
        conds.append("the quote has lines of " + ", ".join(aw["has_categories"]))
    if aw["facts_true"]:
        conds.append(", ".join(aw["facts_true"]) + (" is true" if len(aw["facts_true"]) == 1 else " are true"))
    nevers = []
    if aw["missing_categories"]:
        nevers.append("the quote already has lines of " + ", ".join(aw["missing_categories"]))
    if aw["facts_false"]:
        nevers.append(", ".join(aw["facts_false"]) + (" is true" if len(aw["facts_false"]) == 1 else " are true"))
    text = head + "When " + (" and ".join(conds) if conds else "always") + (", but never when " + " or ".join(nevers) if nevers else "") + ", "
    what = ", ".join(f["add_codes"]) or "(no codes yet)"
    src = f["built_from"]["category"] or "?"
    text += ("replace the " + (f["remove_category"] or "?") + " lines with " if f["action"] == "replace" else "add ") + what
    text += f" (one per group of '{src}' lines" + (f" matching {f['built_from']['code_pattern']}" if f["built_from"]["code_pattern"] else "") + ")"
    if f["quantity_multiplier"] and f["quantity_multiplier"] not in ("1", "1.0"):
        text += f", quantity x {f['quantity_multiplier']}"
    if f["never_use"]["pattern"]:
        text += f"; never use codes matching {f['never_use']['pattern']}" + (f" ({f['never_use']['reason']})" if f["never_use"]["reason"] else "")
    if f["rule_ids"]:
        text += "; authorised by " + ", ".join(f["rule_ids"])
    return text + "."


def template_row_issues(template: dict[str, Any], rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if template["id"] != "variant_rules":
        return []
    out: list[dict[str, Any]] = []
    for i, r in enumerate(rows):
        for msg in variant_row_issues(r):
            out.append(issue(f"rows[{i}]", f"Row {i + 1}: {msg}.", row=i + 1))
    return out


def parse_base_lines(text: str) -> list[dict[str, Any]]:
    """Base quote lines pasted by a user: tab / CSV with columns ``code, category, qty, unit_price, description`` (header optional)."""
    grid = parse_pasted(text)
    names = ["code", "category", "qty", "unit_price", "description"]
    if grid and norm_header(grid[0][0]) in ("code", "item", "sku"):
        header = [norm_header(h) for h in grid[0]]
        header = ["qty" if h in ("quantity", "qty") else "unit_price" if h in ("price", "unit_price", "unitprice") else h for h in header]
        grid = grid[1:]
    else:
        header = names
    lines = []
    for n, r in enumerate(grid, 1):
        d = {h: (r[i] if i < len(r) else "") for i, h in enumerate(header)}
        qty = parse_number(d.get("qty") or "1")
        price = parse_number(d.get("unit_price") or "0")
        if not d.get("code") or not d.get("category"):
            raise Issues([issue(f"lines[{n - 1}]", f"Line {n}: it needs a code and a category (columns: code, category, quantity, unit price, description).", row=n)])
        if qty is None:
            raise Issues([issue(f"lines[{n - 1}]", f"Line {n}: '{d.get('qty')}' is not a quantity.", row=n)])
        lines.append({"code": d["code"], "category": d["category"], "qty": _num_out(qty), "unit_price": float(price or 0), "description": d.get("description", "")})
    if not lines:
        raise Issues([issue("lines", "Paste at least one line of the base quote.")])
    return lines
