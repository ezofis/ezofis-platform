"""``derive_variant``: derive an alternative quote (Quote 2, Quote 3, ...) from a base quote by applying APPROVED rules kept in a table.

Deterministic and generic: nothing here names a company or a product. The model does not invent the variant; it supplies the base lines and
a few boolean FACTS read from the request, the table decides which rules apply, the price table gives the codes and prices, and the tool
returns the variant lines plus the rule ids and the difference. Same input, same output.

Rules table (one row per approved rule; kind ``table`` resource; columns, all text, unused ones empty)::

    key                  unique id of the rule
    variant              the variant this rule builds (2, 3, ...); rows of other variants are ignored
    order                integer; rules of a variant apply in this order, each on the result of the previous one
    title                short name (shown in ``applied``)
    rule_ids             space separated rule-book ids that authorise the rule (returned as ``rule_ids``)
    action               ``replace`` (add the target lines and remove ``remove_category`` lines) or ``add`` (add the target lines);
                         anything else (empty, ``manual``) = a rule the tool cannot derive: reported in ``skipped``, never applied
    requires_categories  space separated line categories that must be present in the working lines
    forbids_categories   space separated line categories that must be absent
    requires_facts       space separated fact names that must all be true
    forbids_facts        space separated fact names that must all be false or missing
    source_category      lines of this category drive the rule: one group per distinct set of regex groups (below)
    source_code_regex    regular expression applied to the source line code (case-insensitive, ``re.search``); named groups
                         become placeholders. A source line that does not match is ignored. Empty = one group of all source lines.
    target_codes         ``|`` separated code templates, ``{name}`` = a named group; the first that exists in the price table and is
                         allowed wins
    target_category      category of the added lines
    remove_category      ``replace`` only: all lines of this category are removed (only when every group found a target)
    skip_target_regex    a candidate code matching this is never used (a held product); ``skip_reason`` says why (shown in ``skipped``)
    qty_multiplier       target quantity = group quantity x this (default 1)
    qty_multiplier_by    optional ``<group>:<value>=<n> <value>=<n>`` (e.g. ``type:A=1 B=2``): the multiplier of a source group whose regex group
                         ``<group>`` equals ``<value>`` (case-insensitive); other groups use ``qty_multiplier``
    place                ``after_source`` (directly below the first source line of the group) or ``append`` (end), default append
    line_note            note written on the added lines (they are flagged for review)
    no_option_reason     text returned when no rule of the variant applies (the same on every row of the variant)

A rule applies only when ALL its groups find a target (all or nothing); otherwise it is skipped with the reason, so a variant is never
half-built. A candidate price row is allowed when it has ``price_field`` (an approved price) and its ``status_field`` value is not in
``blocked_status``. Facts are free names the table and the instructions agree on; unknown facts that no row mentions are reported.

EVIDENCE: a fact passed as TRUE must come with evidence ``{fact: {"doc_id": ..., "page": ... or null, "quote": "..."}}`` and the quote must appear
in that document (``doc_id`` is a prepared document, ``email`` for the request message, or a dotted input path such as ``steps.qualify``). The tool
refuses a true fact without valid evidence (the message says which); false or absent facts need none. The result echoes the true facts and their
evidence, so the reason a rule was blocked or applied is in the run record. ``require_evidence`` (default true) can be turned off for tables whose
facts are not read from documents.
"""
from __future__ import annotations

import copy
import json
import re
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.tools.base import Tool, ToolContext, ToolError

DEFAULT_BLOCKED = ("HOLD", "DO NOT AUTO-ADD", "REPLACEMENT ONLY")
_PLACEHOLDER = re.compile(r"\{(\w+)\}")

PriceLookup = Callable[[str], Awaitable[Optional[dict[str, Any]]]]


def _words(text: Any) -> list[str]:
    return [w for w in re.split(r"[\s,;]+", str(text or "").strip()) if w]


def _qty(v: Any) -> Decimal:
    try:
        return Decimal(str(v))
    except Exception:  # noqa: BLE001
        return Decimal(0)


def _group_multiplier(row: dict[str, Any], group_vars: dict[str, str]) -> Decimal:
    """``qty_multiplier``, or the per-value multiplier of ``qty_multiplier_by`` (``<group>:<value>=<n> <value>=<n>``) when the group's value is listed."""
    default = _qty(row.get("qty_multiplier") or 1)
    spec = str(row.get("qty_multiplier_by") or "").strip()
    if ":" not in spec:
        return default
    name, _, pairs = spec.partition(":")
    have = str(group_vars.get(name.strip(), "")).strip().lower()
    for pair in _words(pairs):
        value, _, n = pair.partition("=")
        if value.strip().lower() == have and n.strip():
            return _qty(n)
    return default


def _cents(price_dollars: Any) -> int:
    return int((Decimal(str(price_dollars or 0)) * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _line_view(line: dict[str, Any]) -> dict[str, Any]:
    return {"code": line.get("code"), "description": line.get("description", ""), "qty": line.get("qty"), "unit_price": line.get("unit_price")}


async def derive(rows: list[dict[str, Any]], variant: int, lines: list[dict[str, Any]], facts: dict[str, Any], price_lookup: PriceLookup, *,
                 price_field: str = "price_cad_cents", status_field: str = "automation_status", category_field: str = "category",
                 blocked_status: tuple[str, ...] = DEFAULT_BLOCKED, compare_with_lines: Optional[list[dict[str, Any]]] = None) -> dict[str, Any]:
    """Pure core (the tool wraps it). ``lines``: base lines ``{code, category, qty, unit_price, ...}``; returns the variant."""
    mine = [r for r in rows if str(r.get("variant", "")).strip() == str(variant)]
    mine.sort(key=lambda r: (int(str(r.get("order") or 0) or 0), 0))
    working = [copy.deepcopy(l) for l in lines]
    applied: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    rule_ids: list[str] = []
    mentioned = {f for r in rows for f in _words(r.get("requires_facts")) + _words(r.get("forbids_facts"))}
    truthy = {k for k, v in (facts or {}).items() if v is True}

    for row in mine:
        key = row.get("key")
        action = str(row.get("action") or "").strip().lower()
        if action not in ("replace", "add"):
            skipped.append({"key": key, "why": "not derivable by rule: an estimator must build it"})
            continue
        cats = {l.get("category") for l in working}
        why_not = None
        if any(c not in cats for c in _words(row.get("requires_categories"))):
            why_not = "required line category is missing: " + ", ".join(c for c in _words(row.get("requires_categories")) if c not in cats)
        elif any(c in cats for c in _words(row.get("forbids_categories"))):
            why_not = "a forbidden line category is already present: " + ", ".join(c for c in _words(row.get("forbids_categories")) if c in cats)
        elif any(f not in truthy for f in _words(row.get("requires_facts"))):
            why_not = "required fact is not true: " + ", ".join(f for f in _words(row.get("requires_facts")) if f not in truthy)
        elif any(f in truthy for f in _words(row.get("forbids_facts"))):
            why_not = "a forbidding fact is true: " + ", ".join(f for f in _words(row.get("forbids_facts")) if f in truthy)
        if why_not:
            skipped.append({"key": key, "why": why_not})
            continue

        regex = re.compile(row["source_code_regex"], re.IGNORECASE) if row.get("source_code_regex") else None
        groups: dict[tuple, dict[str, Any]] = {}
        for idx, l in enumerate(working):
            if l.get("category") != row.get("source_category"):
                continue
            m = regex.search(str(l.get("code") or "")) if regex else None
            if regex and not m:
                continue
            gd = {k: (v or "") for k, v in (m.groupdict() if m else {}).items()}
            g = groups.setdefault(tuple(sorted(gd.items())), {"vars": gd, "qty": Decimal(0), "first": idx})
            g["qty"] += _qty(l.get("qty"))
        if not groups:
            skipped.append({"key": key, "why": "no source line of category %r matches" % row.get("source_category")})
            continue

        targets: list[tuple[dict[str, Any], dict[str, Any], dict[str, Any]]] = []
        unresolved: list[str] = []
        skip_re = re.compile(row["skip_target_regex"], re.IGNORECASE) if row.get("skip_target_regex") else None
        for g in groups.values():
            found = None
            reason = None
            for tpl in [t.strip() for t in str(row.get("target_codes") or "").split("|") if t.strip()]:
                try:
                    code = _PLACEHOLDER.sub(lambda mm: g["vars"][mm.group(1)], tpl)
                except KeyError as exc:
                    raise ToolError(f"rule {key!r}: template {tpl!r} uses {exc} which source_code_regex does not define") from None
                if skip_re and skip_re.search(code):
                    reason = row.get("skip_reason") or f"{code} is not used"
                    continue
                got = await price_lookup(code)
                if not got:
                    continue
                r = got["row"]
                if r.get(price_field) is None:
                    reason = f"{code} has no approved price"
                    continue
                if str(r.get(status_field) or "").strip().upper() in {s.upper() for s in blocked_status}:
                    reason = f"{code} has status {r.get(status_field)}"
                    continue
                if row.get("target_category") and r.get(category_field) and str(r.get(category_field)) != row["target_category"]:
                    reason = f"{code} is not of category {row['target_category']}"
                    continue
                found = (code, r)
                break
            if not found:
                unresolved.append(reason or "no price-book row for " + (str(row.get("target_codes")) or "?") + f" ({dict(g['vars'])})")
            else:
                targets.append((g, {"code": found[0]}, found[1]))
        if unresolved:
            skipped.append({"key": key, "why": "; ".join(dict.fromkeys(unresolved))})
            continue

        note = row.get("line_note") or ""
        new_lines = []
        for g, tgt, r in targets:
            mult = _group_multiplier(row, g["vars"])
            qty = g["qty"] * mult
            new_lines.append((g, {"code": tgt["code"], "description": r.get("description") or tgt["code"], "category": row.get("target_category") or r.get(category_field) or "other",
                                  "qty": int(qty) if qty == qty.to_integral_value() else float(qty),
                                  "unit_price": float(Decimal(int(r[price_field])) / 100), "needs_engineering_review": True, "note": note,
                                  "rule_ids": _words(row.get("rule_ids")), "source": "rule:" + str(key)}))
        removed = [l for l in working if action == "replace" and row.get("remove_category") and l.get("category") == row["remove_category"]]
        out = [l for l in working if l not in removed]
        # placement: after the first source line of the group when asked, else at the end
        for g, nl in new_lines:
            if str(row.get("place") or "append").strip() == "after_source":
                anchor = working[g["first"]]
                pos = next((i for i, l in enumerate(out) if l is anchor), len(out) - 1)
                out.insert(pos + 1, nl)
            else:
                out.append(nl)
        working = out
        applied.append({"key": key, "title": row.get("title"), "rule_ids": _words(row.get("rule_ids")),
                        "added": [_line_view(nl) for _, nl in new_lines], "removed": [_line_view(l) for l in removed]})
        for rid in _words(row.get("rule_ids")):
            if rid not in rule_ids:
                rule_ids.append(rid)

    unknown = sorted(f for f in (facts or {}) if f not in mentioned)
    base = {(l.get("code"), str(l.get("qty"))) for l in lines}
    final = {(l.get("code"), str(l.get("qty"))) for l in working}
    added = [l for l in working if (l.get("code"), str(l.get("qty"))) not in base]
    removed_all = [l for l in lines if (l.get("code"), str(l.get("qty"))) not in final]
    if compare_with_lines is not None and applied and final == {(l.get("code"), str(l.get("qty"))) for l in compare_with_lines}:
        applied, skipped = [], skipped + [{"key": "*", "why": "the result equals the variant it is compared with: no extra option"}]
    status = "generated" if applied else "no_valid_option"
    delta = sum(_cents(l.get("unit_price")) * int(_qty(l.get("qty"))) for l in added) - sum(_cents(l.get("unit_price")) * int(_qty(l.get("qty"))) for l in removed_all)
    reason_row = next((r for r in mine if r.get("no_option_reason")), None)
    return {
        "variant": variant, "status": status,
        "reason": ("Base quote plus: " + "; ".join(f"{a['title']}" for a in applied) + ".") if applied else (reason_row or {}).get("no_option_reason", "No approved rule applies."),
        "rule_ids": rule_ids if applied else [],
        "lines": working if applied else [], "added": [_line_view(l) for l in added] if applied else [], "removed": [_line_view(l) for l in removed_all] if applied else [],
        "subtotal_delta": delta / 100 if applied else 0.0, "applied": applied, "skipped": skipped, "unused_facts": unknown,
    }


def _norm_words(text: Any) -> str:
    return " ".join(re.findall(r"\w+", str(text or "").lower()))


def _source_text(ctx: ToolContext, doc_id: str) -> Optional[str]:
    """Text a quote may be cited from: a prepared document, the request message, or a dotted input path (``steps.qualify``)."""
    from app.agent_builder.runner.prompt import document_text

    if doc_id in ctx.documents:
        return document_text(ctx.documents[doc_id])
    node: Any = ctx.inputs
    for part in doc_id.split("."):
        if isinstance(node, dict) and part in node:
            node = node[part]
        else:
            return None
    return node if isinstance(node, str) else json.dumps(node, ensure_ascii=False, default=str)


def check_evidence(facts: dict[str, Any], evidence: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    """Every TRUE fact needs ``{doc_id, quote}`` (page optional) whose quote appears in that source; returns the cleaned evidence of the true facts."""
    problems: list[str] = []
    cleaned: dict[str, Any] = {}
    for fact, value in (facts or {}).items():
        if value is not True:
            continue
        ev = (evidence or {}).get(fact)
        if not isinstance(ev, dict) or not str(ev.get("doc_id") or "").strip() or len(_norm_words(ev.get("quote"))) < 2:
            problems.append(f"{fact}: no evidence (needs doc_id and a quote of at least two words that states it)")
            continue
        text = _source_text(ctx, str(ev["doc_id"]).strip())
        if text is None:
            problems.append(f"{fact}: unknown source {ev['doc_id']!r} (documents: {sorted(ctx.documents)}; or 'email', or an input path)")
        elif _norm_words(ev["quote"]) not in _norm_words(text):
            problems.append(f"{fact}: the quote does not appear in {ev['doc_id']!r}")
        else:
            cleaned[fact] = {"doc_id": str(ev["doc_id"]).strip(), "page": ev.get("page"), "quote": str(ev["quote"]).strip()[:300]}
    if problems:
        raise ToolError("Facts passed as true need evidence from the documents: " + "; ".join(problems) +
                        ". Quote the words that state the fact, or set the fact to false (and add a hold item when you are unsure). Never guess a fact to obtain or to avoid a variant.")
    return cleaned


async def derive_variant(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    table, price_table = args["table"], args["price_table"]
    for t in (table, price_table):
        if t not in ctx.tables:
            raise ToolError(f"unknown table {t!r}; available: {sorted(ctx.tables)}")
    data = await ctx.repo.list_lookup_rows(ctx.agent_id, table, revision=ctx.tables[table])
    if data is None:
        raise ToolError(f"unknown table {table!r}")
    rows = [r for r in data["rows"] if "_alias_of" not in r]

    async def price_lookup(code: str) -> Optional[dict[str, Any]]:
        return await ctx.repo.lookup(ctx.agent_id, price_table, code, revision=ctx.tables[price_table])

    lines = args["lines"]
    for l in lines:
        if not l.get("code") or not l.get("category"):
            raise ToolError("every line needs a code and a category")
    facts = args.get("facts") or {}
    evidence = check_evidence(facts, args.get("evidence") or {}, ctx) if args.get("require_evidence", True) else dict(args.get("evidence") or {})
    out = await derive(rows, int(args["variant"]), lines, facts, price_lookup, compare_with_lines=args.get("compare_with_lines"),
                       price_field=args.get("price_field") or "price_cad_cents", status_field=args.get("status_field") or "automation_status",
                       category_field=args.get("category_field") or "category",
                       blocked_status=tuple(args["blocked_status"]) if args.get("blocked_status") is not None else DEFAULT_BLOCKED)
    out["facts"] = {k: v for k, v in facts.items() if v is True}
    out["evidence"] = evidence
    return out


def _obj(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


VARIANT_TOOLS: list[Tool] = [
    Tool("derive_variant",
         "Derive an alternative quote (variant 2, 3, ...) from the BASE quote lines by applying the approved rules of a rules table, with codes and prices from a price "
         "table. Deterministic: call it after the base quote is final, and copy its lines, rule_ids, added/removed into the variant. Pass `facts` (booleans, false unless the documents state them) and, for every true fact, `evidence` (document id, page, quote). "
         " Returns status generated | no_valid_option, the variant lines, rule_ids, what was added and removed, "
         "subtotal_delta (before tax), and `skipped` (rules that did not apply and why).",
         _obj({"table": {"type": "string", "description": "rules table"}, "price_table": {"type": "string"}, "variant": {"type": "integer", "minimum": 2},
               "lines": {"type": "array", "minItems": 1, "items": {"type": "object", "properties": {"code": {"type": "string"}, "category": {"type": "string"},
                        "qty": {"type": "number"}, "unit_price": {"type": "number"}, "description": {"type": "string"}}, "required": ["code", "category", "qty"]}},
               "facts": {"type": "object", "description": "fact name -> true/false; default false"},
               "evidence": {"type": "object", "description": "REQUIRED for every fact that is true: {fact: {doc_id, page, quote}} with the words of the document that state it"},
               "require_evidence": {"type": "boolean"},
               "compare_with_lines": {"type": "array", "items": {"type": "object"}, "description": "lines of another variant; a result equal to it is no extra option"},
               "price_field": {"type": "string", "description": "price column of the price table, integer cents (default price_cad_cents)"},
               "status_field": {"type": "string", "description": "status column of the price table (default automation_status)"},
               "category_field": {"type": "string", "description": "category column of the price table (default category)"},
               "blocked_status": {"type": "array", "items": {"type": "string"}, "description": "status values that must never be added (default HOLD, DO NOT AUTO-ADD, REPLACEMENT ONLY)"}}, ["table", "price_table", "variant", "lines"]),
         derive_variant),
]
