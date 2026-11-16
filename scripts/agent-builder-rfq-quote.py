#!/usr/bin/env python3
"""Phase 3 (P3-MAP): add the FTL Quote Agent node to the cloned workflow "RFQ Process (generic)" and map its output onto the RFQ form 787372d8.

READ-ONLY. This script has NO write command: `plan` signs in and only GETs. Writing the new definition to nonprod (PUT /Workflows/{id}, Admin) is a
later, separate step done with Seth present after the engine and the agent definition are merged. Standard library only.
Sign-in is typed at a prompt (same Session as the other Agent Builder scripts; the password is never an argument, env var, file or output).

  python3 scripts/agent-builder-rfq-quote.py selftest [--emit FILE]  # offline: builds the result from a synthetic copy of the clone, checks node, mapping, form ids
  python3 scripts/agent-builder-rfq-quote.py plan [--emit FILE]      # signs in, GETs the clone, the legacy workflow and the form; prints the new route,
                                                                     # the node settings, the mapping check and the Product / Invoice Type options (writes nothing,
                                                                     # --emit saves the would-be designer JSON to a LOCAL file)

What the change is (all derived from the clone's current designer JSON; nothing is guessed):
  * (v2, output schema of main 2026-11-16: freight, subtotal, hst, total are computed by the platform and written as plain numbers; ship_to_place is not mapped)
  * a new AGENT block "FTL Quote" (agent ftl-quote, latest, timeoutSec 900, inputs.steps.qualify = the Qualify node, form mapping from
    contracts/agent-builder/quote/mapping.rfq-787372d8.json, numberSeries EST on Order Number, scoring.reviewBelow 0.6, display block);
  * the three human steps that today end the ticket with "(quote later)" (Qualify, DisQualify, Needs Review) go to FTL Quote again, with their
    original labels;
  * FTL Quote --QUOTED / NEEDS_REVIEW--> Quote Verifier (the human step, copied from the legacy "RFQ Process"), --NO_QUOTE and any failure-->
    the human Needs Review step. Quote Verifier then ends the ticket (Document Generate and the Approver come back in wave 3).

Settings: API_BASE (nonprod only), TENANT_ID, LOGIN_EMAIL, SOURCE_WORKFLOW (default "RFQ Process"), HIGHEST_EST (the highest EST number already issued,
digits only; `plan` prints the series start to configure = that + 1; the node setting itself cannot carry the start).
"""
from __future__ import annotations

import copy
import importlib.util
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
MAPPING_FILE = ROOT / "contracts" / "agent-builder" / "quote" / "mapping.rfq-787372d8.json"
SCHEMA_FILE = ROOT / "contracts" / "agent-builder" / "quote" / "output.schema.json"
PRICE_BOOK = ROOT / "services" / "agents" / "app" / "agent_builder" / "builtin" / "ftl_quote_assets" / "ftl-quote-price-book.csv"
SNAPSHOT = ROOT / "contracts" / "agent-builder" / "quote" / "fixtures" / "rfq-form-787372d8.controls.json"  # (jsonId, name, type, parent) rows, 2026-11

GENERIC_NAME = "RFQ Process (generic)"
LEGACY_NAME = os.environ.get("SOURCE_WORKFLOW", "RFQ Process")
FORM_ID = "787372d8-d66a-47f6-ba3f-36cb6dffb360"
QUOTE_ID = "agb-ftl-quote"
QUALIFY_ID = "agb-ftl-qualify"
R = {"quoted": "agb-quote-quoted", "review": "agb-quote-needs-review", "noquote": "agb-quote-no-quote", "verifier_end": "agb-verifier-end"}
LATER = " (quote later)"   # suffix the clone script put on the human steps' rules that used to go to Quote


def load_part2():
    spec = importlib.util.spec_from_file_location("part2", HERE / "agent-builder-nonprod-part2.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)   # Session (typed login) and the nonprod host guard live here
    return mod


# ------------------------------------------------------------------ small helpers (designer JSON may be camelCase or PascalCase)
def pick(d, name: str, default=None):
    if not isinstance(d, dict):
        return default
    for k in d:
        if k.lower() == name.lower():
            return d[k]
    return default


def put(d: dict, name: str, value) -> None:
    d[next((k for k in d if k.lower() == name.lower()), name)] = value


def blocks_of(j: dict) -> list:
    return pick(j, "blocks", [])


def rules_of(j: dict) -> list:
    return pick(j, "rules", [])


def btype(b: dict) -> str:
    return str(pick(b, "type", "")).upper()


def bname(b: dict) -> str:
    return str(pick(pick(b, "settings", {}), "label", "") or pick(b, "name", "") or "").strip()


class QuoteError(Exception):
    pass


def find_block(blocks: list, *, typ: str | None = None, name: str | None = None, bid: str | None = None) -> dict:
    hits = [b for b in blocks if (typ is None or btype(b) == typ) and (name is None or bname(b).lower() == name.lower()) and (bid is None or pick(b, "id") == bid)]
    if len(hits) != 1:
        raise QuoteError(f"expected exactly one block (type={typ}, name={name}, id={bid}), found {len(hits)}")
    return hits[0]


# ------------------------------------------------------------------ the node
def load_mapping() -> dict:
    return json.loads(MAPPING_FILE.read_text())


def quote_node() -> dict:
    m = load_mapping()
    return {
        "agentSlug": "ftl-quote",
        "versionPolicy": "latest",
        "timeoutSec": 900,   # a quote run takes 60 to 150 s; the default 300 s is too short (plan section 5)
        "runMode": "auto",
        # Quote reads the same files and the Qualify result (customer hint, matched items for estimator_alignment).
        "inputs": {"attachments": "all", "fields": {}, "steps": {"qualify": QUALIFY_ID}, "nodeNote": ""},
        "form": {
            "formId": m["formId"],
            "mapping": copy.deepcopy(m["mapping"]),
            "protectedFields": list(m["protectedFields"]),
            "skipCalculated": m["skipCalculated"],
            "numberSeries": copy.deepcopy(m["numberSeries"]),
        },
        "outcomes": {"QUOTED": R["quoted"], "NEEDS_REVIEW": R["review"], "NO_QUOTE": R["noquote"]},
        "onFailed": {"policy": "route_to_review", "ruleId": R["noquote"], "maxAttempts": 2},
        "scoring": {"confidencePath": "confidence", "reviewBelow": 0.6},
        "validatorOverrides": {},
        "display": {
            "tabTitle": "Quote Estimator",
            "commentTemplate": "AI Agent: {{outcome}} ({{confidence}}). {{summary}}",
            "insightPath": "ai_insight",
            "summaryPath": "internal_notes",
            "headlineAmountPath": "quote_1_total",
            "scorePath": "confidence",
            "referencePath": "estimate_number",
            "partyPath": "header.company_name",
            "projectPath": "project_name",
        },
    }


# ------------------------------------------------------------------ the transform
def agent_block(template: dict, bid: str, label: str, node: dict, left: float | None, top: float | None) -> dict:
    b = copy.deepcopy(template)
    put(b, "id", bid)
    put(b, "type", "AGENT")
    put(b, "settings", {"label": label, "toolType": "agent", "agentNode": node, "users": [], "groups": []})
    put(b, "icon", "lucide:bot")
    put(b, "color", "#7c3aed")
    if left is not None:
        put(b, "left", left)
    if top is not None:
        put(b, "top", top)
    return b


def new_rule(template: dict, rid: str, src: str, dst: str, label: str) -> dict:
    r = copy.deepcopy(template)
    put(r, "id", rid)
    put(r, "fromBlockId", src)
    put(r, "toBlockId", dst)
    put(r, "proceedAction", label)
    if pick(r, "action") is not None:
        put(r, "action", label)
    return r


def build_quote(generic: dict, legacy: dict) -> tuple[dict, list[str]]:
    """The designer JSON of the clone with the Quote node added. Inputs are never modified. Raises QuoteError when they are not what we expect."""
    j = copy.deepcopy(generic)
    blocks, rules = blocks_of(j), rules_of(j)
    notes: list[str] = []
    if any(btype(b) == "AGENT" and (pick(pick(pick(b, "settings", {}), "agentNode", {}), "agentSlug") == "ftl-quote") for b in blocks):
        raise QuoteError("the clone already has an ftl-quote node: nothing to add")
    qual = find_block(blocks, typ="AGENT", bid=QUALIFY_ID)
    human = {n: find_block(blocks, name=n) for n in ("Qualify", "DisQualify", "Needs Review")}
    for n, b in human.items():
        if btype(b) != "INTERNAL_ACTOR":
            raise QuoteError(f"human step {n!r} is not an INTERNAL_ACTOR block")
    ends = [b for b in blocks if btype(b) == "END"]
    if len(ends) != 1:
        raise QuoteError(f"expected one END block in the clone, found {len(ends)}")
    end_id = pick(ends[0], "id")
    hids = {pick(b, "id") for b in human.values()}

    # Quote Verifier: the human step of the legacy workflow (name, assignees, settings kept); it already carries the legacy block id.
    qv_src = find_block(blocks_of(legacy), name="Quote Verifier")
    if btype(qv_src) != "INTERNAL_ACTOR":
        raise QuoteError("the legacy 'Quote Verifier' is not an INTERNAL_ACTOR block")
    qv = copy.deepcopy(qv_src)
    if pick(qv, "id") in {pick(b, "id") for b in blocks}:
        raise QuoteError("the clone already has a block with the Quote Verifier's id")
    qv_id = pick(qv, "id")
    needs_review_id = pick(human["Needs Review"], "id")

    # Human steps that sent the ticket to Quote used to end it with "<label> (quote later)": point them back at the Quote node, label restored.
    template_rule = next((r for r in rules if pick(r, "fromBlockId") == QUALIFY_ID), rules[0])
    retargeted = 0
    for r in rules:
        label = str(pick(r, "proceedAction", "") or "")
        if pick(r, "fromBlockId") in hids and pick(r, "toBlockId") == end_id and label.endswith(LATER):
            put(r, "toBlockId", QUOTE_ID)
            put(r, "proceedAction", label[: -len(LATER)])
            if pick(r, "action") is not None:
                put(r, "action", label[: -len(LATER)])
            retargeted += 1
    if retargeted != 3:
        raise QuoteError(f"expected 3 '(quote later)' rules from the human steps, found {retargeted}")
    notes.append(f"{retargeted} human-step rules that ended the ticket with '(quote later)' now go to FTL Quote with their original labels")

    q_left = pick(human["Qualify"], "left")
    q_left = (q_left + 300.0) if isinstance(q_left, (int, float)) else None
    qb = agent_block(qual, QUOTE_ID, "FTL Quote", quote_node(), q_left, pick(qual, "top"))
    if q_left is not None:
        put(qv, "left", q_left + 300.0)
        if isinstance(pick(qual, "top"), (int, float)):
            put(qv, "top", pick(qual, "top"))
    new_blocks = list(blocks)
    # place the new blocks just before END so the list order reads left to right
    idx = next(i for i, b in enumerate(new_blocks) if pick(b, "id") == end_id)
    new_blocks[idx:idx] = [qb, qv]
    put(j, "blocks", new_blocks)
    rules += [
        new_rule(template_rule, R["quoted"], QUOTE_ID, qv_id, "Quoted"),
        new_rule(template_rule, R["review"], QUOTE_ID, qv_id, "Quote needs review"),
        new_rule(template_rule, R["noquote"], QUOTE_ID, needs_review_id, "No quote"),
        new_rule(template_rule, R["verifier_end"], qv_id, end_id, "Approve (generate PDF later)"),
    ]
    put(j, "rules", rules)
    notes.append("Quote Verifier copied from the legacy workflow (assignees and settings kept); it ends the ticket until Document Generate is re-attached")
    st = pick(j, "settings", {}) or {}
    gen = pick(st, "general")
    if isinstance(gen, dict):
        put(gen, "description", "Generic Agent Builder version of RFQ Process: Document Preparation, FTL Qualify and FTL Quote as Agent nodes. Document Generate is not included yet.")
    problems = validate(j)
    if problems:
        raise QuoteError("the result failed its own checks:\n  - " + "\n  - ".join(problems))
    return j, notes


def validate(j: dict) -> list[str]:
    """Rules join existing blocks, every AGENT outcome and onFailed names a rule that leaves the block, labels are unique per block, all reachable, an END reachable."""
    out: list[str] = []
    blocks, rules = blocks_of(j), rules_of(j)
    ids = [pick(b, "id") for b in blocks]
    if len(ids) != len(set(ids)):
        out.append("duplicate block ids")
    rid = [pick(r, "id") for r in rules]
    if len(rid) != len(set(rid)):
        out.append("duplicate rule ids")
    for r in rules:
        for k in ("fromBlockId", "toBlockId"):
            if pick(r, k) not in ids:
                out.append(f"rule {pick(r, 'id')} {k} points at a missing block {pick(r, k)}")
    by_id = {pick(b, "id"): b for b in blocks}
    for b in blocks:
        if btype(b) != "AGENT":
            continue
        node = pick(pick(b, "settings", {}), "agentNode", {})
        mine = {pick(r, "id"): r for r in rules if pick(r, "fromBlockId") == pick(b, "id")}
        for outcome, rule in (node.get("outcomes") or {}).items():
            if rule not in mine:
                out.append(f"{pick(b, 'id')}: outcome {outcome} names rule {rule}, which does not leave this block")
        fr = (node.get("onFailed") or {}).get("ruleId")
        if fr and fr not in mine:
            out.append(f"{pick(b, 'id')}: onFailed rule {fr} does not leave this block")
        labels = [str(pick(r, "proceedAction")) for r in mine.values()]
        if len(labels) != len(set(labels)):
            out.append(f"{pick(b, 'id')}: two outgoing rules share a label {labels}")
        for step, act in ((node.get("inputs") or {}).get("steps") or {}).items():
            if act not in by_id:
                out.append(f"{pick(b, 'id')}: inputs.steps.{step} names a missing block {act}")
    seen, todo = set(), [pick(b, "id") for b in blocks if btype(b) == "START"]
    seen.update(todo)
    while todo:
        cur = todo.pop()
        for r in rules:
            if pick(r, "fromBlockId") == cur and pick(r, "toBlockId") not in seen:
                seen.add(pick(r, "toBlockId"))
                todo.append(pick(r, "toBlockId"))
    for i in ids:
        if i not in seen:
            out.append(f"block {i} ({bname(by_id[i])}) is not reachable from Start")
    if not any(btype(by_id[i]) == "END" for i in seen):
        out.append("no END block is reachable")
    return out


def summary(j: dict) -> list[str]:
    names = {pick(b, "id"): f"{bname(b) or pick(b, 'id')} [{btype(b)}]" for b in blocks_of(j)}
    return [f"  {names.get(pick(r, 'fromBlockId'))}  --{pick(r, 'proceedAction')}-->  {names.get(pick(r, 'toBlockId'))}   (rule {pick(r, 'id')})" for r in rules_of(j)]


# ------------------------------------------------------------------ the form: ids, types, options
def controls_from_snapshot() -> dict[str, dict]:
    return {jid: {"label": name, "type": typ, "parent": parent, "options": None} for jid, name, typ, parent in json.loads(SNAPSHOT.read_text())}


def _options(spec) -> list[str] | None:
    """Best effort: select options may sit in settings.specific.options as strings or {label,value} objects. None = not found (shape unknown)."""
    if not isinstance(spec, dict):
        return None
    for holder in (spec, spec.get("settings") or {}, (spec.get("settings") or {}).get("specific") or {}):
        for key in ("options", "choices", "items"):
            v = holder.get(key) if isinstance(holder, dict) else None
            if isinstance(v, list) and v:
                return [str((o.get("label") or o.get("value") or o.get("name")) if isinstance(o, dict) else o) for o in v]
    return None


def controls_from_form_json(form_json) -> dict[str, dict]:
    """Same reading as the clone script and the editor: panels[].fields[], table columns in settings.specific.tableColumns."""
    fj = json.loads(form_json) if isinstance(form_json, str) else form_json
    if isinstance(fj, dict) and "formJson" in fj:
        return controls_from_form_json(fj["formJson"])
    found: dict[str, dict] = {}
    for panel in (pick(fj, "panels", []) or []) + (pick(fj, "secondaryPanels", []) or []):
        for f in (panel or {}).get("fields", []) or []:
            fid = str(f.get("id") or "")
            if not fid:
                continue
            typ = str(f.get("type") or "SHORT_TEXT").upper()
            found[fid] = {"label": str(f.get("label") or f.get("name") or fid), "type": typ, "parent": None, "options": _options(f)}
            if typ == "TABLE":
                for c in ((f.get("settings") or {}).get("specific") or {}).get("tableColumns") or []:
                    cid = str(c.get("id") or c.get("name") or "")
                    if cid:
                        found[cid] = {"label": str(c.get("label") or c.get("name") or cid), "type": str(c.get("type") or "SHORT_TEXT").upper(), "parent": fid,
                                      "options": _options(c)}
    return found


def check_mapping(controls: dict[str, dict], node: dict | None = None) -> tuple[list[str], list[str]]:
    """(problems, info). Every mapped / protected / series control exists with the right kind, none is CALCULATED, none is mapped twice, columns belong to their table."""
    form = (node or quote_node())["form"]
    problems: list[str] = []
    seen: dict[str, str] = {}

    def want(cid: str, where: str, *, table: bool | None = None) -> dict | None:
        c = controls.get(cid)
        if c is None:
            problems.append(f"{where}: control {cid} is not on the form")
            return None
        if c["type"] == "CALCULATED":
            problems.append(f"{where}: {c['label']} ({cid}) is CALCULATED and must not be mapped")
        is_table = c["type"] in ("TABLE", "DYNAMIC_TABLE")
        if table is True and not is_table:
            problems.append(f"{where}: {c['label']} is not a table")
        if table is False and is_table:
            problems.append(f"{where}: {c['label']} is a table, mapped as a field")
        return c

    for m in form["mapping"]:
        c = want(m["controlJsonId"], m["path"], table=m["kind"] == "table")
        if m["controlJsonId"] in seen:
            problems.append(f"{m['path']}: control {m['controlJsonId']} is already mapped by {seen[m['controlJsonId']]}")
        seen[m["controlJsonId"]] = m["path"]
        if m["kind"] == "table" and c is not None:
            if c["type"] != "TABLE":
                problems.append(f"{m['path']}: {c['label']} is a {c['type']}, not an agent-owned TABLE")
            cols = set()
            for col in m["columns"]:
                cc = want(col["columnJsonId"], f"{m['path']}.{col['path']}", table=False)
                if cc is not None and cc["parent"] != m["controlJsonId"]:
                    problems.append(f"{m['path']}.{col['path']}: column {col['columnJsonId']} belongs to {cc['parent']}, not to {m['controlJsonId']}")
                if col["columnJsonId"] in cols:
                    problems.append(f"{m['path']}: column {col['columnJsonId']} mapped twice")
                cols.add(col["columnJsonId"])
    for pid in form["protectedFields"]:
        want(pid, "protected", table=False)
    ns = form["numberSeries"]
    if ns:
        want(ns["controlJsonId"], "numberSeries", table=False)
        if ns["controlJsonId"] in seen:
            problems.append(f"numberSeries control {ns['controlJsonId']} is also mapped by {seen[ns['controlJsonId']]} (a rerun would overwrite the issued number)")
    for dv in (ns or {}).get("derived", []):
        want(dv["controlJsonId"], f"numberSeries.derived {dv['suffix']}", table=False)
        if dv["controlJsonId"] in seen:
            problems.append(f"derived control {dv['controlJsonId']} is also mapped by {seen[dv['controlJsonId']]} (the direct value would fight the derived number)")
        if dv["controlJsonId"] == ns["controlJsonId"]:
            problems.append("a derived control is the series control itself")
    # Names are kept: every non-calculated control of the quote sections should be mapped or listed as not mapped on purpose.
    mapped_tops = set(seen) | ({ns["controlJsonId"]} | {x["controlJsonId"] for x in ns.get("derived", [])} if ns else set())
    info = []
    for cid, c in controls.items():
        if c["parent"] is None and c["type"] not in ("CALCULATED", "TABLE", "DYNAMIC_TABLE") and cid not in mapped_tops:
            info.append(f"not mapped by the Quote node: {c['label']} ({c['type']}) {cid}")
    return problems, info


def options_report(controls: dict[str, dict], node: dict | None = None) -> list[str]:
    """Options of every mapped single-select (top-level or table column): the mapper refuses a value not on the list and warns."""
    out = []
    form = (node or quote_node())["form"]
    ids = [(m["path"], m["controlJsonId"]) for m in form["mapping"] if m["kind"] == "field"]
    ids += [(f"{m['path']}.{c['path']}", c["columnJsonId"]) for m in form["mapping"] if m["kind"] == "table" for c in m["columns"]]
    for where, cid in ids:
        c = controls.get(cid)
        if c and c["type"] in ("SINGLE_SELECT", "DROPDOWN", "SELECT"):
            o = c.get("options")
            out.append(f"{where} -> {c['label']} ({cid[:8]}): " + ("options not readable from the form JSON (shape unknown)" if o is None else f"{len(o)} option(s): {o[:12]}{' ...' if len(o) > 12 else ''}"))
    return out


def schema_path_problems(paths: list[str], schema: dict | None = None) -> list[str]:
    """Every output path (dotted, with [n] indexes) must exist in the Quote output schema (properties / array items)."""
    import re
    schema = schema or json.loads(SCHEMA_FILE.read_text())
    bad = []
    for path in paths:
        node, ok = schema, True
        for part in re.findall(r"[^.\[\]]+|\[\d+\]", path):
            if part.startswith("["):
                node = node.get("items") if node.get("type") == "array" else None
            else:
                node = (node.get("properties") or {}).get(part) if isinstance(node, dict) and node.get("type") == "object" else None
            if node is None:
                ok = False
                break
        if not ok:
            bad.append(path)
    return bad


def node_paths(node: dict) -> list[str]:
    """Output paths the node reads: mapping paths (and table column paths below the table path) and the display paths."""
    out = []
    for m in node["form"]["mapping"]:
        out.append(m["path"])
        out += [f"{m['path']}[0].{c['path']}" for c in m.get("columns", [])]
    d = node["display"]
    out += [d[k] for k in ("insightPath", "summaryPath", "headlineAmountPath", "scorePath", "referencePath", "partyPath", "projectPath") if d.get(k)]
    out += [x["whenPath"] for x in ((node["form"].get("numberSeries") or {}).get("derived") or [])]
    out.append(node["scoring"]["confidencePath"])
    return out


def price_book_rows() -> list[dict]:
    import csv
    with PRICE_BOOK.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _norm(x: str) -> str:
    return " ".join(str(x).lower().split())


def product_option_report(options: list[str], rows: list[dict]) -> dict:
    """Which price-book key the Product options use. Mapped value is the line `code`; the single-select guard refuses a value that is not an option
    (case-insensitive, trimmed). Returns, per candidate key (code, description, sku, alias), how many quotable price-book rows have a matching option,
    and the codes with no matching option when keyed by code."""
    opts = {_norm(o) for o in options}
    quotable = [r for r in rows if r.get("price_cad")]
    out = {"options": len(options), "quotable_rows": len(quotable), "by_key": {}, "missing_codes": []}
    for key in ("code", "description", "sku", "aliases"):
        out["by_key"][key] = sum(1 for r in quotable if r.get(key) and _norm(r[key]) in opts)
    out["missing_codes"] = sorted(r["code"] for r in quotable if _norm(r["code"]) not in opts)
    return out


def single_select_guard(options: list[str], value: str) -> str | None:
    """Port of AgentMapperCore's top-level guard: the option as spelled on the form, or None (refused with an invalid_option warning)."""
    for o in options:
        if o.strip().lower() == value.strip().lower():
            return o.strip()
    return None


RUNBOOK = """\
Runbook for Seth (nonprod; nothing below was run by this script; passwords are typed by you at each prompt). Checked against the code of main 2026-11-16:
  1. Starter agents: Staff console > Tenants and models > card "Agent Builder setup" > "Install starter agents" (Document Preparation + FTL Qualify, safe to repeat).
     The card's "Import FTL rule books and price book" is for FTL QUALIFY only (3 xlsx files). It does NOT import ftl-quote: there is no Staff route for it.
  2. Import ftl-quote (definition + rule books ftl-overrides / ftl-rulebook + tables ftl-price-book, ftl-freight, ftl-recommendations, ftl-inflow) with the
     bundled assets, from services/agents with the orchestrator DB reachable (`--no-publish` first if you want to inspect the issues):
         AGENT_BUILDER_DATABASE_URL=<orchestrator DSN> python -m app.agent_builder.builtin.ftl_quote_import --tenant <FTL tenant id>
     It prints per-resource ok flags and the publish issues, and exits 1 if any failed. (Needs whoever holds the DSN; not a button.)
  3. python3 scripts/agent-builder-nonprod-part2.py preflight        # read-only: agent-builder status, ftl-quote listed as published
  4. API_BASE=<nonprod api> HIGHEST_EST=<highest EST number already issued> python3 scripts/agent-builder-rfq-quote.py plan
       check: "mapping check" has no PROBLEMS (incl. the derived Q2/Q3 numbers); the Product options report names the key the options use and lists price-book
       codes with no option. Since #317 an unknown code in a Product cell is refused with a warning, so fix options / price book before the first ticket.
  5. EST series start: there is NO endpoint or UI for it (nothing calls AgentNumberSeries.ConfigureAsync). It is the row of the tenant database table
     workflow.agent_number_series (series_name 'EST', format, start_at, reset, last_number): start_at = highest used + 1 applies while last_number is empty.
     The default format is '{name}-{n:0000}'; the decided 'EST-nnnnnn' needs '{name}-{n:000000}'. Done by whoever can write to the tenant DB (not by this script).
  6. Writing the new definition to "RFQ Process (generic)": PUT /Workflows/{id} exists (Admin policy, body {"workflowJson": ...}, same effects as create) but this
     script does not call it yet: run `plan --emit FILE`, review the JSON, then the apply step is a later, separate change.
  7. Then start ONE ticket with scripts/agent-builder-rfq-generic.py start FILE.eml (REAL MODEL CALLS) and read the Quote Estimator tab.
Still unverified (needs nonprod): the live clone's block shapes, the live Product options, that the Staff card's install leaves ftl-quote untouched.
"""


# ------------------------------------------------------------------ synthetic clone (shape of the output of the clone script) for the offline checks
def synthetic_clone() -> dict:
    def blk(i, typ, label, left, top, **extra):
        return {"id": i, "type": typ, "settings": {"label": label, "users": [], "groups": [], **extra}, "left": left, "top": top, "width": 220, "height": 80, "color": "#0284c7", "icon": "lucide:user-check"}

    def rule(i, f, t, label):
        return {"id": i, "fromBlockId": f, "toBlockId": t, "proceedAction": label, "action": label, "left": 0, "top": 0, "confirm": False, "remarks": False, "signature": False, "passwordAccess": False}
    prep_ids = {"prep": "agb-document-preparation"}
    b = [blk("start1", "START", "Enquiry", 0, 0), blk(prep_ids["prep"], "AGENT", "Document Preparation", 150, -170),
         blk(QUALIFY_ID, "AGENT", "FTL Qualify", 300, 0), blk("hq", "INTERNAL_ACTOR", "Qualify", 600, -120),
         blk("hd", "INTERNAL_ACTOR", "DisQualify", 600, 0), blk("hr", "INTERNAL_ACTOR", "Needs Review", 600, 120), blk("end1", "END", "Quotation Ready", 1500, 0)]
    b[2]["settings"]["agentNode"] = {"agentSlug": "ftl-qualify", "outcomes": {"QUALIFY": "agb-q-qualify", "NEEDS_REVIEW": "agb-q-needs-review", "DISQUALIFY": "agb-q-disqualify"},
                                     "onFailed": {"policy": "route_to_review", "ruleId": "agb-q-needs-review"}, "inputs": {"steps": {}}}
    b[1]["settings"]["agentNode"] = {"agentSlug": "document-preparation", "outcomes": {"READY": "agb-prep-ready", "NEEDS_OCR": "agb-prep-review"},
                                     "onFailed": {"policy": "route_to_review", "ruleId": "agb-prep-review"}, "inputs": {"steps": {}}}
    r = [rule("sub", "start1", prep_ids["prep"], "Submit"), rule("agb-prep-ready", prep_ids["prep"], QUALIFY_ID, "Ready"), rule("agb-prep-review", prep_ids["prep"], "hr", "Needs review"),
         rule("agb-q-qualify", QUALIFY_ID, "hq", "Qualify"), rule("agb-q-needs-review", QUALIFY_ID, "hr", "Needs review"), rule("agb-q-disqualify", QUALIFY_ID, "hd", "DisQualify"),
         rule("h1", "hq", "end1", "Send to Quote" + LATER), rule("h2", "hq", "end1", "DISQUALIFY"), rule("h3", "hd", "end1", "QUALIFY" + LATER),
         rule("h4", "hd", "end1", "Close to End"), rule("h5", "hr", "end1", "Send to Quote" + LATER), rule("h6", "hr", "end1", "DISQUALIFY")]
    return {"settings": {"general": {"name": GENERIC_NAME, "description": "x"}, "publish": {"publishOption": "DRAFT"}}, "blocks": b, "rules": r}


def synthetic_legacy() -> dict:
    qv = {"id": "voa4kidmS8LwxCuyNr3Q4", "type": "INTERNAL_ACTOR", "settings": {"label": "Quote Verifier", "users": ["u1"], "groups": []}, "left": 1200, "top": 0}
    return {"blocks": [qv], "rules": []}


# ------------------------------------------------------------------ commands
def selftest(emit: str | None) -> int:
    clone, legacy = synthetic_clone(), synthetic_legacy()
    assert validate(clone) == [], validate(clone)
    out, notes = build_quote(clone, legacy)
    assert clone == synthetic_clone() and legacy == synthetic_legacy(), "the transform changed its input"
    print("notes:", *notes, sep="\n  ")
    print("routes:", *summary(out), sep="\n")
    node = pick(pick(find_block(blocks_of(out), bid=QUOTE_ID), "settings"), "agentNode")
    assert node["agentSlug"] == "ftl-quote" and node["versionPolicy"] == "latest" and node["timeoutSec"] == 900
    assert node["inputs"]["steps"] == {"qualify": QUALIFY_ID} and node["scoring"]["reviewBelow"] == 0.6
    ns = node["form"]["numberSeries"]
    assert ns["name"] == "EST" and ns["controlJsonId"] == "f92907e6-bc36-4036-841e-eb380b09b647" and [d["suffix"] for d in ns["derived"]] == ["Q2", "Q3"]
    assert node["display"]["headlineAmountPath"] == "quote_1_total" and node["display"]["referencePath"] == "estimate_number" and node["display"]["tabTitle"] == "Quote Estimator"
    assert set(node["outcomes"]) == {"QUOTED", "NEEDS_REVIEW", "NO_QUOTE"}
    try:
        build_quote(out, legacy)
        raise AssertionError("a second run must be refused")
    except QuoteError:
        pass
    bad = synthetic_clone()
    bad["rules"] = [x for x in bad["rules"] if pick(x, "id") != "h5"]
    try:
        build_quote(bad, legacy)
        raise AssertionError("a clone missing a '(quote later)' rule must be refused")
    except QuoteError:
        pass
    controls = controls_from_snapshot()
    problems, info = check_mapping(controls)
    assert not problems, problems
    print(f"form snapshot check: {len(controls)} controls, mapping OK; {len(info)} top-level control(s) not mapped by this node (Qualify's and Prep's own):")
    print(*[f"  {i}" for i in info], sep="\n")
    for line in options_report(controls):
        print("  ", line)
    if emit:
        Path(emit).write_text(json.dumps({"note": "Built from a synthetic copy of the clone; `plan` builds the real one from the live clone.", "agentNode": node, "routes": summary(out), "designerJson": out}, indent=2))
        print("wrote", emit)
    assert not schema_path_problems(node_paths(quote_node())), schema_path_problems(node_paths(quote_node()))
    print("selftest OK")
    return 0


def plan(emit: str | None) -> int:
    part2 = load_part2()
    s = part2.Session()

    def get_wf(name: str) -> tuple[dict, dict]:
        found = part2.find_workflow(s, name)
        if len(found) != 1:
            sys.exit(f"expected one workflow named {name!r}, found {len(found)}")
        wid = str(found[0].get("id") or found[0].get("Id"))
        code, wf = s.call("GET", f"/Workflows/{wid}")
        if code != 200 or not isinstance(wf, dict):
            sys.exit(f"cannot read {name!r} ({code})")
        d, _ = part2.designer_json(wf)
        return wf, d
    wf_g, generic = get_wf(GENERIC_NAME)
    _, legacy = get_wf(LEGACY_NAME)
    print(f"clone {GENERIC_NAME!r} {pick(wf_g, 'id')} status {pick(wf_g, 'status')} (0 = draft), form {pick(wf_g, 'formId')} (expected {FORM_ID})")
    if str(pick(wf_g, "formId")).lower() != FORM_ID:
        print("WARNING: the clone's form is not the RFQ form this mapping was written for: do not apply.")
    try:
        out, notes = build_quote(generic, legacy)
    except QuoteError as e:
        sys.exit(f"cannot build the change: {e}")
    print("notes:", *notes, sep="\n  ")
    print("routes after the change:", *summary(out), sep="\n")
    node = pick(pick(find_block(blocks_of(out), bid=QUOTE_ID), "settings"), "agentNode")
    print("FTL Quote node settings (without the mapping list):")
    print(json.dumps({k: v for k, v in node.items() if k != "form"} | {"form": {k: v for k, v in node["form"].items() if k != "mapping"} | {"mappingEntries": len(node["form"]["mapping"])}}, indent=2))
    code, form = s.call("GET", f"/form/{FORM_ID}")
    if code != 200 or form is None:
        print(f"WARNING: cannot read the live form ({code}); ids are checked against the 2026-11 snapshot only")
        controls = controls_from_snapshot()
    else:
        controls = controls_from_form_json(pick(form, "formJson", form) if isinstance(form, dict) else form)
        print(f"live form: {len(controls)} controls/columns read")
    problems, _ = check_mapping(controls)
    print("mapping check:", "every id exists, no calculated control mapped" if not problems else "PROBLEMS:", *[f"  - {p}" for p in problems], sep="\n" if problems else " ")
    print("single-select options the mapper will enforce:", *[f"  {x}" for x in options_report(controls)], sep="\n")
    bad_paths = schema_path_problems(node_paths(node))
    print("output paths vs output.schema.json:", "all exist" if not bad_paths else f"MISSING {bad_paths}")
    problems += [f"path not in the output schema: {x}" for x in bad_paths]
    prod = controls.get(next(c["columnJsonId"] for m in node["form"]["mapping"] if m["path"] == "quotes[0].lines" for c in m["columns"] if c["path"] == "code"), {})
    if prod.get("options"):
        rep = product_option_report(prod["options"], price_book_rows())
        print(f"Product options vs price book: {rep['options']} option(s), {rep['quotable_rows']} priced price-book rows; rows matched by key {rep['by_key']}")
        print(f"  price-book codes with NO matching Product option ({len(rep['missing_codes'])}): {rep['missing_codes']}")
    else:
        print("Product options vs price book: options not readable from the live form JSON; read them on the form designer and compare by hand")
    hi = os.environ.get("HIGHEST_EST", "").strip()
    if hi.isdigit():
        print(f"EST series: highest used {hi} -> configure the series start at {int(hi) + 1} (separate step; the node setting cannot carry it)")
    else:
        print("EST series start: set HIGHEST_EST=<highest estimate number issued> to print the start (= that + 1); not guessed here")
    if emit:
        Path(emit).write_text(json.dumps(out, indent=2))
        print("wrote the would-be designer JSON to the LOCAL file", emit, "(nothing was sent anywhere)")
    print(RUNBOOK)
    print("plan done: nothing was written to nonprod")
    return 1 if problems else 0


def main() -> int:
    argv = sys.argv[1:]
    emit = argv[argv.index("--emit") + 1] if "--emit" in argv and argv.index("--emit") + 1 < len(argv) else None
    if argv[:1] == ["selftest"]:
        return selftest(emit)
    if argv[:1] == ["plan"]:
        return plan(emit)
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main())
