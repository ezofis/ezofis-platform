"""Rule-book import: find the tables that have a rule-id column and turn their rows
into ``rulebook_row`` dicts (the rule book is an uploaded document, not a separately
authored structure).

A sheet/table is a rule table when one of its columns matches ``id_columns``
(case/space/punctuation-insensitive: ``Rule ID`` = ``rule_id``). A table without an id
column can still be imported by naming its key columns in ``key_columns_by_table``
(for example ``{"Required Inputs": ["Family", "Field"]}``); otherwise it is treated as
prose and chunked for search, with a warning.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

from app.agent_builder.resources.models import ParseResult, TableData, Warn
from app.agent_builder.resources.textutil import cell_text, norm_header, text_value

DEFAULT_ID_COLUMNS = ("rule_id", "trigger_id", "issue_id", "source_id", "test_id", "id", "rule_no", "rule_number", "rule_key", "ref", "reference")
WHEN_COLUMNS = ("when", "condition", "trigger", "trigger_spec_says", "if", "spec_says", "description", "rule", "rule_text", "text", "issue", "scenario")
THEN_COLUMNS = ("then", "action", "agent_action", "agent_response", "response", "outcome", "result", "decision", "safe_interim_rule", "required_resolution")
CATEGORY_COLUMNS = ("category", "type", "group", "area", "topic", "family")
SEVERITY_COLUMNS = ("severity", "priority", "level")
STATUS_COLUMNS = ("status", "rule_status", "state")

_BLOCK = {"block", "blocker", "blocking", "critical", "stop", "hard", "reject", "disqualify"}
_REVIEW = {"review", "high", "medium", "warn", "warning", "manual", "escalate", "p1", "p2"}


@dataclass
class RuleImportConfig:
    id_columns: tuple[str, ...] = DEFAULT_ID_COLUMNS
    key_columns_by_table: dict[str, list[str]] = field(default_factory=dict)
    when_columns: tuple[str, ...] = WHEN_COLUMNS
    then_columns: tuple[str, ...] = THEN_COLUMNS
    category_columns: tuple[str, ...] = CATEGORY_COLUMNS
    severity_columns: tuple[str, ...] = SEVERITY_COLUMNS
    status_columns: tuple[str, ...] = STATUS_COLUMNS


@dataclass
class RuleImport:
    rows: list[dict[str, Any]] = field(default_factory=list)
    columns: list[str] = field(default_factory=list)
    rule_table_indexes: set[int] = field(default_factory=set)
    warnings: list[Warn] = field(default_factory=list)
    rows_read: int = 0
    per_table: dict[str, int] = field(default_factory=dict)

    def report(self) -> dict[str, Any]:
        return {
            "rows_read": self.rows_read,
            "rows_kept": len(self.rows),
            "rule_tables": self.per_table,
            "warnings": [w.as_dict() for w in self.warnings],
        }


def map_severity(raw: str) -> str:
    v = norm_header(raw)
    if v in _BLOCK:
        return "block"
    if v in _REVIEW:
        return "review"
    return "info"


def _find(table: TableData, names: tuple[str, ...], exclude: set[int]) -> Optional[int]:
    norm = [norm_header(h) for h in table.header]
    for want in names:
        for i, h in enumerate(norm):
            if h == want and i not in exclude:
                return i
    return None


def extract_rules(parsed: ParseResult, config: Optional[RuleImportConfig] = None) -> RuleImport:
    cfg = config or RuleImportConfig()
    out = RuleImport()
    seen: dict[str, tuple[str, int]] = {}
    by_table_norm = {norm_header(k): v for k, v in cfg.key_columns_by_table.items()}
    no_id: list[str] = []
    for ti, t in enumerate(parsed.tables):
        norm_hdr = [norm_header(h) for h in t.header]
        key_idx: list[int] = []
        configured = by_table_norm.get(norm_header(t.name)) or by_table_norm.get(norm_header(t.section or ""))
        if configured:
            idx = [t.column_index(c) for c in configured]
            if any(i is None for i in idx):
                out.warnings.append(Warn("key_column_missing", f"Table '{t.name}': configured key column(s) {configured} not found in {t.header}.", sheet=t.name))
                continue
            key_idx = [i for i in idx if i is not None]
        else:
            i = _find(t, tuple(norm_header(c) for c in cfg.id_columns), set())
            if i is not None:
                key_idx = [i]
        if not key_idx:
            if t.rows:
                no_id.append(t.name)
            continue
        used = set(key_idx)
        when_i = _find(t, tuple(norm_header(c) for c in cfg.when_columns), used)
        if when_i is not None:
            used.add(when_i)
        then_i = _find(t, tuple(norm_header(c) for c in cfg.then_columns), used)
        if then_i is not None:
            used.add(then_i)
        cat_i = _find(t, tuple(norm_header(c) for c in cfg.category_columns), used | set(key_idx))
        if cat_i is not None:
            used.add(cat_i)
        sev_i = _find(t, tuple(norm_header(c) for c in cfg.severity_columns), used)
        if sev_i is not None:
            used.add(sev_i)
        stat_i = _find(t, tuple(norm_header(c) for c in cfg.status_columns), used)
        if stat_i is not None:
            used.add(stat_i)
        for c in t.header:
            if c not in out.columns:
                out.columns.append(c)
        kept_here = 0
        for r, num in zip(t.rows, t.row_numbers):
            out.rows_read += 1
            key_vals = [cell_text(r[i]) for i in key_idx]
            if not any(key_vals):
                out.warnings.append(Warn("missing_rule_id", f"Row {num} of '{t.name}' has content but no rule id; skipped.", sheet=t.name, row=num, page=t.page))
                continue
            if not all(key_vals):
                out.warnings.append(Warn("incomplete_rule_key", f"Row {num} of '{t.name}': part of the key is empty ({key_vals}); skipped.", sheet=t.name, row=num, page=t.page))
                continue
            key = " / ".join(key_vals) if len(key_vals) > 1 else key_vals[0]
            norm_key = key.strip().upper()
            if norm_key in seen:
                first_sheet, first_row = seen[norm_key]
                out.warnings.append(Warn(
                    "duplicate_rule_id",
                    f"Rule id '{key}' at row {num} of '{t.name}' repeats row {first_row} of '{first_sheet}'; the first one is kept.",
                    sheet=t.name, row=num, page=t.page,
                ))
                continue
            seen[norm_key] = (t.name, num)
            extra: dict[str, Any] = {"_table": t.name, "_row": num}
            if t.page is not None:
                extra["_page"] = t.page
            for ci, (h, v) in enumerate(zip(t.header, r)):
                if ci in used:
                    continue
                txt = text_value(v)
                if txt != "":
                    extra[h] = v if isinstance(v, (int, float, bool)) else txt
            raw_sev = cell_text(r[sev_i]) if sev_i is not None else ""
            if raw_sev:
                extra["severity_raw"] = raw_sev
            raw_status = cell_text(r[stat_i]) if stat_i is not None else ""
            if raw_status and raw_status != raw_status.lower():
                extra["status_raw"] = raw_status  # `status` is stored lower-case; keep the original spelling
            row = {
                "rule_key": key,
                "category": (text_value(r[cat_i]) if cat_i is not None else "") or t.name,
                "when_text": (text_value(r[when_i]) if when_i is not None else "") or None,
                "then_text": (text_value(r[then_i]) if then_i is not None else "") or None,
                "severity": map_severity(raw_sev) if raw_sev else "info",
                "status": (cell_text(r[stat_i]).lower() if stat_i is not None else "") or "active",
                "extra": extra,
            }
            out.rows.append(row)
            kept_here += 1
        out.rule_table_indexes.add(ti)
        out.per_table[t.name] = kept_here
    if no_id:
        shown = ", ".join(f"'{n}'" for n in no_id[:8]) + (f" and {len(no_id) - 8} more" if len(no_id) > 8 else "")
        out.warnings.append(Warn(
            "no_rule_id_column",
            f"{len(no_id)} table(s) have no rule id column ({', '.join(cfg.id_columns[:4])}, ...) and are searchable text only: {shown}. "
            "Name key columns with key_columns_by_table / --rule-key to import them as rules.",
        ))
    return out


def rule_row_text(row: dict[str, Any]) -> str:
    parts = [f"Rule {row['rule_key']}"]
    if row.get("category"):
        parts.append(f"[{row['category']}]")
    text = " ".join(parts)
    if row.get("when_text"):
        text += f"\nWhen: {row['when_text']}"
    if row.get("then_text"):
        text += f"\nThen: {row['then_text']}"
    for k, v in (row.get("extra") or {}).items():
        if not k.startswith("_") and k != "severity_raw":
            text += f"\n{k}: {v}"
    return text
