"""Built-in tools (design section 6). Each returns a JSON-able dict; failures raise
``ToolError`` (reported to the model). Tenant data is read only via ``ctx.repo``."""
from __future__ import annotations

import inspect
import re
from typing import Any, Optional

from jsonschema import Draft202012Validator

from app.agent_builder import run_facts
from app.agent_builder.contracts import ValidationIssue, rule_is_active
from app.agent_builder.paging import fit_pages, page_ranges
from app.agent_builder.tools import calculate as calc
from app.agent_builder.tools.base import Tool, ToolContext, ToolError, ToolRegistry
from app.agent_builder.same_values import drop_same
from app.agent_builder.validators.schema_info import drop_computed_values, from_tool_fields, from_tool_source, strip_computed_schema

MAX_DOC_CHARS = 20000
MAX_NAMED_RANGES = 4  # a very long document is not offered whole in one go
MAX_FIND_HITS = 60  # extracts returned by a search; every matching page number is listed
_WORD = re.compile(r"[a-z0-9]+")


# ------------------------------------------------------------ submit_output
def schema_issues(schema: dict[str, Any], output: Any) -> list[ValidationIssue]:
    out = []
    for e in sorted(Draft202012Validator(schema).iter_errors(output), key=lambda e: [str(p) for p in e.absolute_path]):
        path = "".join(f"[{p}]" if isinstance(p, int) else f".{p}" for p in e.absolute_path).lstrip(".")
        out.append(ValidationIssue("schema", e.message[:300], "error", path))
    return out


async def run_validator(ctx: ToolContext, output: dict[str, Any]) -> list[ValidationIssue]:
    if ctx.validator is None:
        return []
    res = ctx.validator.validate(output, ctx.validation_context())
    if inspect.isawaitable(res):
        res = await res
    return list(res)


def _reject(ctx: ToolContext, issues: list[ValidationIssue], warns: list[ValidationIssue], extra: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    return {"accepted": False, "errors": [i.to_dict() for i in issues], "warnings": [i.to_dict() for i in warns],
            "instruction": "Fix every error and call submit_output again with the corrected full output.", **(extra or {})}


def missing_required_tools(ctx: ToolContext) -> list[str]:
    return [t for t in ctx.definition.required_tools if t not in ctx.called_tools]


def po_lookup_missing(output: dict[str, Any], ctx: ToolContext) -> bool:
    """An invoice with a PO number is answered without a PO, and the PO master was never searched. The model can say "PO not
    found" without looking, so this is checked from the run's own calls; it also covers saved copies of the AP agent."""
    invoice, po = output.get("invoice"), output.get("po")
    if output.get("doc_type") != "invoice" or not isinstance(invoice, dict) or not isinstance(po, dict) or po.get("found") is not False:
        return False
    if not str(invoice.get("po_number") or "").strip() or "find_record" not in ctx.definition.tools:
        return False
    readable = any(r.name == "po_master" for r in (ctx.definition.records or []))
    return readable and "po_master" not in ctx.searched_sources


async def submit_output(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    """The only way to finish. First the ``required_tools`` gate, then the platform-computed fields are dropped from the
    submission, the rest is checked against the schema (without the computed fields), the platform fills the computed fields,
    and the validators run on the completed output. Errors come back structured so the model can repair; warnings are recorded."""
    missing = missing_required_tools(ctx)
    if missing:
        msg = (f"Not accepted yet: call {', '.join(missing)} first (each at least once, successfully), use its result, "
               "then call submit_output again with the complete output. This is not a repair of your output.")
        ctx.events.append({"kind": "tool_call", "request": {"event": "required_tools"},
                           "response": {"gate": "required_tools", "missing": missing, "called": sorted(ctx.called_tools)}})
        return {"accepted": False, "gate": "required_tools", "missing_tools": missing,
                "errors": [{"id": "required_tools", "message": msg, "severity": "error", "path": ""}], "instruction": msg}
    output = args.get("output")
    if not isinstance(output, dict):
        raise ToolError("call submit_output with {\"output\": {...}} where output is a JSON object")
    output, dropped = drop_computed_values(ctx.output_schema, output)
    if dropped:  # the platform computes these; sending them is harmless and not an error
        ctx.events.append({"kind": "tool_call", "request": {"event": "computed_fields_ignored"},
                           "response": {"ignored": dropped[:50], "count": len(dropped), "note": "platform-computed fields are recomputed; ignored: " + ", ".join(dropped[:10])}})
    issues = schema_issues(strip_computed_schema(ctx.output_schema), output)
    if not issues and po_lookup_missing(output, ctx):
        ctx.po_lookup_owed = True
        msg = ("Not accepted yet: the invoice has a PO number and the PO master was never searched. Call find_record with source "
               "`po_master` for that number, use its result, then call submit_output again with the complete output. "
               "This is not a repair of your output.")
        ctx.events.append({"kind": "tool_call", "request": {"event": "po_lookup"},
                           "response": {"gate": "required_tools", "missing": ["find_record"], "called": sorted(ctx.called_tools)}})
        return {"accepted": False, "gate": "required_tools", "missing_tools": ["find_record"],
                "errors": [{"id": "po_lookup", "message": msg, "severity": "error", "path": "po"}], "instruction": msg}
    if not issues:  # differences that are not differences (line breaks, punctuation, St/Street) are dropped before the checks read them
        output, same = await drop_same(ctx.output_schema, output, ctx.same_judge)
        if same:
            ctx.events.append({"kind": "tool_call", "request": {"event": "same_values_dropped"}, "response": {"dropped": same[:20]}})
    tool_fields = from_tool_fields(ctx.output_schema)
    if tool_fields:  # what the run's tools returned, for the computed fields and validators (never the model's to send)
        output = {**output, **{name: _tool_calls(ctx, name, tool) for name, tool in tool_fields.items()}}
    warns: list[ValidationIssue] = []
    final = output
    fin = getattr(ctx.validator, "finalize", None)
    fin_errors: list[ValidationIssue] = []
    if not issues and fin is not None:  # the platform fills the computed fields BEFORE the validators, so they can read them
        res = fin(output, ctx.validation_context())
        if inspect.isawaitable(res):
            res = await res
        fin_errors = [i for i in res.issues if i.severity == "error"]
        if not fin_errors:
            final = res.output
    if not issues:  # semantic validators only make sense on a well-formed output
        issues = await run_validator(ctx, final)
        if not any(i.severity == "error" for i in issues):
            issues = [*issues, *fin_errors]  # a field that cannot be computed is reported once the validators pass (as before)
    errors = [i for i in issues if i.severity == "error"]
    warns = [i for i in issues if i.severity == "warn"]
    ctx.events.append({"kind": "validator", "response": {"accepted": not errors, "issues": [i.to_dict() for i in issues]}})
    report = getattr(ctx.validator, "run_report", None)
    if ctx.definition.kind == "chat" and not errors and report is not None:  # the screen needs passed apart from skipped
        ctx.events[-1]["response"]["results"] = [r.to_dict() for r in (await report(final, ctx.validation_context())).results]
    if errors:
        return _reject(ctx, errors, warns)
    if final is not output:
        ctx.events[-1]["response"]["computed"] = [k for k in final if final.get(k) != output.get(k)]
    final = name_po_system(final, ctx)
    final = drop_false_receipt_claims(final)
    ctx.accepted_output = final
    ctx.warnings = [{"rule": i.id, "level": "warn", "msg": i.message, "path": i.path} for i in warns]
    return {"accepted": True, "warnings": [i.to_dict() for i in warns]}


_RECEIPTS_OK = re.compile(
    r"[^.;]*(?:\b(?:3-?way|3 way|three-?way|three way)(?: match| matching)? *[:=-]? *(?:is )?(?:ok|okay|passed|fine|clean|good|matched)\b"
    r"|\ball (?:the )?(?:goods|items|lines) (?:were |was )?received\b)[^.;]*[.;]?",
    re.IGNORECASE,
)


def drop_false_receipt_claims(output: dict[str, Any]) -> dict[str, Any]:
    """When the goods receipts show the invoice bills more than was received (``ap_receipt_lowers``), take out a sentence of the model's
    that says the 3-way match is fine ("3-way: OK"), so the comment never contradicts the cards. Current definitions also reject it with
    A6-COMMENT-AGREES-WITH-RECEIPTS; this covers agent copies made before that check. Changes nothing otherwise."""
    if output.get("ap_receipt_lowers") is not True:
        return output

    def clean(text: Any) -> Any:
        return _RECEIPTS_OK.sub("", text).strip() if isinstance(text, str) else text

    out = {**output, "reason": clean(output.get("reason")), "ai_insight": clean(output.get("ai_insight"))}
    ap = output.get("ap_result")
    if isinstance(ap, dict):
        out["ap_result"] = {**ap, "reason": clean(ap.get("reason")), "ai_insight": clean(ap.get("ai_insight"))}
    return {k: v for k, v in out.items() if k in output}


def name_po_system(output: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    """Saved copies of the AP agent made before ``ap_po_system`` existed (for example a release copy, which gets no
    "Update available" card) still compute ``ap_result.source_type`` as "EZOFIS DB" even when the PO came from a connected
    system. When this run found the PO through one (``find_record`` on ``po_master`` answering ``system``), name that
    system instead. Current definitions already compute it, so for them this changes nothing."""
    ap = output.get("ap_result")
    if not isinstance(ap, dict) or ap.get("source_type") != "EZOFIS DB":
        return output
    for call in ctx.tool_results.get("find_record", []):
        res = call.get("result") or {}
        if call.get("arguments", {}).get("source") == "po_master" and res.get("found") is True and str(res.get("system") or "").strip():
            return {**output, "ap_result": {**ap, "source_type": str(res["system"]).strip()}}
    return output


def _tool_calls(ctx: ToolContext, field_name: str, tool: str) -> list[dict[str, Any]]:
    """The calls of ``tool`` in this run for an output field; with ``from_source`` only those on that source."""
    calls = ctx.tool_results.get(tool, [])
    source = from_tool_source(ctx.output_schema, field_name)
    return [c for c in calls if source is None or c["arguments"].get("source") == source]


# ------------------------------------------------------------------- skills
async def load_skill(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    name = args["name"]
    for s in ctx.definition.skills:
        if s.name == name and s.enabled:
            return {"name": s.name, "body": s.body}
    raise ToolError(f"no skill named {name!r}; available: {[s.name for s in ctx.definition.skills if s.enabled]}")


async def load_rule(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    name = args["name"]
    for r in ctx.definition.rules:
        if r.name == name:
            return {"name": r.name, "mode": r.mode, "body": r.body}
    raise ToolError(f"no rule named {name!r}; available: {[r.name for r in ctx.definition.rules]}")


# ---------------------------------------------------------------- rule books
def _tokens(text: str) -> set[str]:
    return set(_WORD.findall((text or "").lower()))


def _rulebook(ctx: ToolContext, name: Any) -> list[dict[str, Any]]:
    if name:
        if name not in ctx.rulebooks:
            raise ToolError(f"unknown rulebook {name!r}; available: {sorted(ctx.rulebooks)}")
        return [ctx.rulebooks[name]]
    if not ctx.rulebooks:
        raise ToolError("this agent has no rulebooks")
    return list(ctx.rulebooks.values())


def source_label(rb: dict[str, Any]) -> str:
    return f"{rb['name']} r{rb['revision']}"


def _rule_view(row: dict[str, Any], rb: dict[str, Any]) -> dict[str, Any]:
    return {
        "rulebook": rb["name"], "revision": rb["revision"], "source": source_label(rb), "rule_key": row["rule_key"],
        "category": row.get("category"), "when": row.get("when_text"), "then": row.get("then_text"), "severity": row.get("severity"),
    }


def _norm_key(key: str) -> str:
    return str(key).strip().upper()


async def _rows_by_book(ctx: ToolContext) -> list[tuple[dict[str, Any], dict[str, dict[str, Any]]]]:
    """All rule books in the DEFINITION'S ORDER (= precedence: the first book that has a rule id wins), each with its
    rows keyed by normalised rule key."""
    if not ctx.rulebooks:
        raise ToolError("this agent has no rulebooks")
    out = []
    for rb in ctx.rulebooks.values():
        out.append((rb, {_norm_key(r["rule_key"]): r for r in await ctx.repo.list_rulebook_rows(rb["id"])}))
    return out


def _precedence_notes(view: dict[str, Any], key: str, books: list[tuple[dict[str, Any], dict[str, dict[str, Any]]]], index: int) -> dict[str, Any]:
    """``overrides``: later books that also define this id (this one wins). ``overridden_by``: earlier books that define
    it (this one, picked explicitly, loses)."""
    later = [source_label(rb) for rb, rows in books[index + 1:] if key in rows]
    earlier = [source_label(rb) for rb, rows in books[:index] if key in rows]
    if later:
        view["overrides"] = later
    if earlier:
        view["overridden_by"] = earlier
    return view


async def search_rules(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    q = _tokens(args["query"])
    top_k = int(args.get("top_k", 5))
    books = await _rows_by_book(ctx)
    if args.get("rulebook"):
        _rulebook(ctx, args["rulebook"])  # validates the name
    scored = []
    seen: set[str] = set()
    for idx, (rb, rows) in enumerate(books):
        explicit = bool(args.get("rulebook"))
        if explicit and rb["name"] != args["rulebook"]:
            continue
        for k, row in sorted(rows.items(), key=lambda kv: kv[1]["seq"]):
            if not rule_is_active(row):
                continue
            if not explicit:
                if k in seen:  # shadowed by an earlier book: reported on the winner's `overrides`
                    continue
                seen.add(k)
            if args.get("severity") and row.get("severity") != args["severity"]:
                continue
            hay = " ".join(str(row.get(c) or "") for c in ("rule_key", "category", "when_text", "then_text"))
            score = len(q & _tokens(hay))
            if row["rule_key"].lower() in args["query"].lower():
                score += 10  # an exact rule id in the query wins
            if score:
                scored.append((-score, idx, row["seq"], _precedence_notes(_rule_view(row, rb), k, books, idx)))
    scored.sort(key=lambda t: t[:3])
    return {"rules": [t[3] for t in scored[:top_k]], "total_matches": len(scored)}


async def get_rule(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    """Exact rule by id. Without ``rulebook`` the books are tried in the definition's order and the first that has the id
    wins; the result says which source it came from and which later books it overrides."""
    key = args["rule_key"]
    _rulebook(ctx, args.get("rulebook"))  # validates the name / that rule books exist
    names = list(ctx.rulebooks)
    books = [(rb, None) for rb in ctx.rulebooks.values()]
    for idx, (rb, _) in enumerate(books):
        if args.get("rulebook") and rb["name"] != args["rulebook"]:
            continue
        row = await ctx.repo.get_rule(rb["id"], key)
        if row:
            view = _rule_view(row, rb) | {"extra": row.get("extra") or {}}
            later = [source_label(o) for o, _ in books[idx + 1:] if await ctx.repo.get_rule(o["id"], key)]
            earlier = [source_label(o) for o, _ in books[:idx] if await ctx.repo.get_rule(o["id"], key)]
            if later:
                view["overrides"] = later
            if earlier:
                view["overridden_by"] = earlier
            return view
    raise ToolError(f"no rule {key!r} in rule books {names}")


# ------------------------------------------------------------------- lookup
async def lookup(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    table = args["table"]
    if table not in ctx.tables:
        raise ToolError(f"unknown table {table!r}; available: {sorted(ctx.tables)}")
    if "key" not in args:
        raise ToolError("provide 'key' (a value, or a list of values for a multi-column key)")
    pin = ctx.tables[table]
    info = await ctx.repo.get_lookup_table(ctx.agent_id, table, pin)
    found = await ctx.repo.lookup(ctx.agent_id, table, args["key"], revision=pin)
    return {"found": found is not None, "table": table, "revision": info["revision"] if info else None,
            "key_columns": info["key_columns"] if info else None, "row": found["row"] if found else None}


# ------------------------------------------------------------ read_document
def _listed_pages(spec: str, pages: dict[int, str]) -> list[int]:
    """The document's pages named by ``"3, 7-9"``, in order."""
    wanted: set[int] = set()
    for part in str(spec).split(","):
        m = re.fullmatch(r"\s*(\d+)\s*(?:-\s*(\d+)\s*)?", part)
        if not m:
            raise ToolError(f"pages must look like \"3, 7-9\", not {spec!r}")
        lo, hi = int(m.group(1)), int(m.group(2) or m.group(1))
        if lo > hi:
            raise ToolError(f"pages: {part.strip()} runs backwards")
        wanted.update(p for p in pages if lo <= p <= hi)
    if not wanted:
        raise ToolError(f"no pages in {spec!r}; the document has pages {min(pages)}-{max(pages)}")
    return sorted(wanted)


def _ranges_text(numbers: list[int]) -> str:
    out: list[list[int]] = []
    for n in numbers:
        if out and n == out[-1][1] + 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


async def read_document(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    doc_id = args["doc_id"]
    doc = ctx.documents.get(doc_id)
    if doc is None:
        raise ToolError(f"unknown document {doc_id!r}; available: {sorted(ctx.documents)}")
    pages = {int(p["page"]): str(p.get("text", "")) for p in doc.get("pages", [])}
    sections = doc.get("sections", [])
    if args.get("find"):
        hits = run_facts.find_pages(doc, run_facts.parse_terms([str(args["find"])])[0][1]) if run_facts.parse_terms([str(args["find"])]) else []
        shown = [{"page": page, "snippet": snippet} for page, snippet in hits[:MAX_FIND_HITS]]
        out = {"doc_id": doc_id, "find": args["find"], "matches": shown, "pages_with_match": [page for page, _ in hits if page is not None],
               "page_count": len(pages) or None}
        out["note"] = ("These are short extracts, not a reading of the pages: read the pages you need with page_start and page_end." if hits
                       else "No page names these words. Try other words the document may use.")
        return out
    if args.get("section"):
        want = args["section"].lower()
        hit = [s for s in sections if want in str(s.get("title", "")).lower()]
        if not hit:
            raise ToolError(f"no section matching {args['section']!r}; sections: {[s.get('title') for s in sections]}")
        text, label = "\n\n".join(f"## {s.get('title')}\n{s.get('text', '')}" for s in hit), {"section": args["section"]}
    elif args.get("pages") and pages:
        chosen = _listed_pages(args["pages"], pages)
        got = fit_pages([(p, pages[p]) for p in chosen], MAX_DOC_CHARS)
        first, last = got["pages"]
        here = [p for p in chosen if first <= p <= last]
        ctx.pages_read.setdefault(doc_id, set()).update(here)
        got["pages"] = _ranges_text(here)  # pages from here and there: named, not given as a first and last
        got["page_numbers"] = here
        left = [p for p in chosen if p > last]
        got.pop("next_page", None)
        if left:
            got["remaining_pages"] = _ranges_text(left)
            got["note"] = (f"Only pages {got['pages']} are here. The rest has NOT been read: call again with "
                           f"pages=\"{got['remaining_pages']}\".")
        return {"doc_id": doc_id, **got, "page_count": len(pages)}
    else:
        if not pages:
            text, label = str(doc.get("text", "")), {"pages": None}
        else:
            lo = int(args.get("page_start", args.get("page", min(pages))))
            hi = int(args.get("page_end", lo))
            if lo > hi:
                raise ToolError("page_start must be <= page_end")
            chosen = [p for p in sorted(pages) if lo <= p <= hi]
            if not chosen:
                raise ToolError(f"no pages in range {lo}-{hi}; the document has pages {min(pages)}-{max(pages)}")
            got = fit_pages([(p, pages[p]) for p in chosen], MAX_DOC_CHARS)
            first, last = got["pages"]
            ctx.pages_read.setdefault(doc_id, set()).update(p for p in chosen if first <= p <= last)
            if "next_page" in got:  # name the ranges that are left, so they can be asked for in one turn instead of one turn each
                left = page_ranges([(p, pages[p]) for p in chosen if p > last], MAX_DOC_CHARS)
                got["remaining_ranges"] = [{"page_start": a, "page_end": b} for a, b in left[:MAX_NAMED_RANGES]]
                got["note"] += " Ask for the ranges in remaining_ranges that you need together in one turn, as separate calls."
            return {"doc_id": doc_id, **got, "page_count": len(pages)}
    if not pages:
        ctx.pages_read.setdefault(doc_id, set())
    truncated = len(text) > MAX_DOC_CHARS
    return {"doc_id": doc_id, **label, "text": text[:MAX_DOC_CHARS], "truncated": truncated,
            "page_count": len(pages) or None}


# ------------------------------------------------------------ search_memory
# ts_rank normalised to 0..1 is small in absolute terms (a good 3-of-4-words match is about 0.04-0.06); heuristic, to be
# recalibrated on real data when hybrid (vector + keyword) search arrives.
LOW_CONFIDENCE_SCORE = 0.03


async def search_memory(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    names = [args["collection"]] if args.get("collection") else None
    declared = {r.name for r in ctx.definition.resources}
    if names and names[0] not in declared:
        raise ToolError(f"unknown collection {names[0]!r}; available: {sorted(declared)}")
    names = names or (sorted(declared) or None)
    rows = await ctx.repo.search_chunks(ctx.agent_id, args["query"], resource_names=names, top_k=int(args.get("top_k", 5)))
    return {
        "results": [{"text": r["text"], "source": r["resource"], "revision": r["revision"], "page": r["page"],
                     "section": r["section"], "score": round(r["score"], 4)} for r in rows],
        "low_confidence": (not rows) or rows[0]["score"] < LOW_CONFIDENCE_SCORE,
        "search": "keyword",
    }


def _obj(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


ALL_TOOLS: list[Tool] = [
    Tool("submit_output", "Finish the task: submit the final structured output. The only way to complete. If it is rejected, fix the listed errors and submit again.",
         _obj({"output": {"type": "object", "description": "The complete output object, matching the output contract."}}, ["output"]), submit_output),
    Tool("calculate", "Exact decimal arithmetic. Use for every sum, product, tax, total or conversion instead of computing in your head.",
         calc.PARAMETERS, calc.calculate, 10),
    Tool("lookup", "Exact row lookup by key in a reference table (e.g. a price book). Returns the row and the table revision, or found=false.",
         _obj({"table": {"type": "string"}, "key": {"description": "Key value, or a list of values for multi-column keys.", "anyOf": [{"type": "string"}, {"type": "number"}, {"type": "array"}]}}, ["table", "key"]), lookup),
    Tool("search_rules", "Search the rule book for rules relevant to a situation. Cite the rule_key in your output.",
         _obj({"query": {"type": "string"}, "rulebook": {"type": "string"}, "severity": {"type": "string", "enum": ["block", "review", "info"]}, "top_k": {"type": "integer", "minimum": 1, "maximum": 20}}, ["query"]), search_rules),
    Tool("get_rule", "Fetch one rule by its exact rule_key.",
         _obj({"rule_key": {"type": "string"}, "rulebook": {"type": "string"}}, ["rule_key"]), get_rule),
    Tool("load_skill", "Load the full text of an on-demand skill listed in the catalogue.", _obj({"name": {"type": "string"}}, ["name"]), load_skill),
    Tool("load_rule", "Load the full text of an on-demand rule or example listed in the catalogue.", _obj({"name": {"type": "string"}}, ["name"]), load_rule),
    Tool("read_document", "Read pages or a named section of a prepared input document. With `find`, list the pages that name some words "
         "(a few extracts, to decide what to read in a long document); separate alternatives with |.",
         _obj({"doc_id": {"type": "string"}, "find": {"type": "string", "description": "words to look for, e.g. brake | braking"}, "page": {"type": "integer", "minimum": 1}, "page_start": {"type": "integer", "minimum": 1}, "page_end": {"type": "integer", "minimum": 1}, "pages": {"type": "string", "description": "several pages or ranges in one call, e.g. 61-62, 71, 80-83"}, "section": {"type": "string"}}, ["doc_id"]), read_document),
    Tool("search_memory", "Keyword search over the agent's uploaded resources (manuals, catalogues, policies). Check low_confidence before relying on the result.",
         _obj({"query": {"type": "string"}, "collection": {"type": "string"}, "top_k": {"type": "integer", "minimum": 1, "maximum": 20}}, ["query"]), search_memory),
]
from app.agent_builder.docprep.tools import DOCPREP_TOOLS  # noqa: E402  (text-layer tools of Document Preparation)

ALL_TOOLS.extend(DOCPREP_TOOLS)
from app.agent_builder.tools.tables import TABLE_TOOLS  # noqa: E402  (lookup_many, search_table)

ALL_TOOLS.extend(TABLE_TOOLS)
from app.agent_builder.tools.variants import VARIANT_TOOLS  # noqa: E402  (derive_variant)

ALL_TOOLS.extend(VARIANT_TOOLS)
from app.agent_builder.tools.records import RECORD_TOOLS  # noqa: E402  (find_record: the tenant's own master forms, read only)

ALL_TOOLS.extend(RECORD_TOOLS)
from app.agent_builder.tools.add_record import ADD_RECORD_TOOLS  # noqa: E402  (add_record: a missing master entry, sandbox only)

ALL_TOOLS.extend(ADD_RECORD_TOOLS)
from app.agent_builder.tools.search_records import SEARCH_RECORD_TOOLS  # noqa: E402  (search_records: a master in a table, by words)

ALL_TOOLS.extend(SEARCH_RECORD_TOOLS)
from app.agent_builder.tools.data_tables import DATA_TABLE_TOOLS  # noqa: E402  (find_rows and change_rows: shared tables of Settings > Tables)

ALL_TOOLS.extend(DATA_TABLE_TOOLS)
from app.agent_builder.tools.tickets import TICKET_TOOLS  # noqa: E402  (search_tickets: earlier tickets of a workflow, read only)

ALL_TOOLS.extend(TICKET_TOOLS)
from app.agent_builder.tools.decide import DECIDE_TOOLS  # noqa: E402  (ez_decide: EZOFIS Decide on our GPU box)

ALL_TOOLS.extend(DECIDE_TOOLS)
IMPLEMENTED = {t.name for t in ALL_TOOLS}


def registry_for(tool_names: list[str], custom_tools: Optional[list[Any]] = None, http_tools: Optional[list[Any]] = None,
                 agent_tools: Optional[list[Any]] = None) -> ToolRegistry:
    """Registry with exactly the tools a definition enables, plus its enabled formula tools (``custom_tools``, P4-6a), web-service tools
    (``http_tools``) and agent tools (``agent_tools``, P4-6 b, c). Unsupported names (``call_agent``, ``http_connector``, prefixed tools) are
    reported by the caller."""
    from app.agent_builder.tools.agent import build_agent_tool
    from app.agent_builder.tools.custom import build_tool
    from app.agent_builder.tools.http import build_http_tool

    return ToolRegistry([*(t for t in ALL_TOOLS if t.name in tool_names), *(build_tool(c) for c in (custom_tools or []) if c.enabled),
                         *(build_http_tool(h) for h in (http_tools or []) if h.enabled), *(build_agent_tool(a) for a in (agent_tools or []) if a.enabled)])
