#!/usr/bin/env python3
"""Phase 3 (P3-MAP): add the FTL Quote Agent node to the cloned workflow "RFQ Process (generic)" and map its output onto the RFQ form 787372d8.

DRY RUN BY DEFAULT. `selftest` is offline. `plan` signs in and only GETs. `apply` and `rollback` write ONE thing (PUT /Workflows/{id}, Admin) and only when
APPLY=1. Standard library only. Sign-in is typed at a prompt by the person running it (getpass: never an argument, env var, file or output; held in memory only).
Only dev.ezofis.com / nonprod hosts are accepted (the host guard of agent-builder-nonprod-part2.py). Nothing here touches the legacy "RFQ Process".

  python3 scripts/agent-builder-rfq-quote.py selftest [--emit FILE]   # offline: synthetic clone -> result, checks node, mapping, form ids, verification logic
  python3 scripts/agent-builder-rfq-quote.py plan [--emit FILE]       # READ-ONLY: GETs the clone, the legacy workflow, the form, the agents list; prints the new route,
                                                                      # node settings, mapping check, Product-options-vs-price-book check, agent preflight, runbook
  python3 scripts/agent-builder-rfq-quote.py apply                    # dry run: everything `plan` does, plus what it would write and where the backup goes
  APPLY=1 python3 scripts/agent-builder-rfq-quote.py apply            # saves a local BACKUP of the clone's current designer JSON, PUTs the new one, re-reads it and verifies
  python3 scripts/agent-builder-rfq-quote.py rollback                 # dry run: shows which backup would be restored
  APPLY=1 python3 scripts/agent-builder-rfq-quote.py rollback         # PUTs the backup JSON back and verifies it

What the change is (all derived from the clone's current designer JSON; nothing is guessed):
  * a new AGENT block "FTL Quote" (agent ftl-quote, latest, timeoutSec 900, inputs.steps.qualify = the Qualify node, form mapping from
    contracts/agent-builder/quote/mapping.rfq-787372d8.json, numberSeries EST (+ derived Q2/Q3), scoring.reviewBelow 0.6, display block);
  * the three human steps that today end the ticket with "(quote later)" (Qualify, DisQualify, Needs Review) go to FTL Quote again, with their original labels;
  * FTL Quote --QUOTED / NEEDS_REVIEW--> Quote Verifier (the human step, copied from the legacy "RFQ Process"), --NO_QUOTE and any failure--> the human
    Needs Review step. Quote Verifier then ends the ticket (the temporary state of the first apply);
  * the Document Generate step is re-attached as in the hard-coded workflow, copied from the legacy workflow (settings, assignees, labels kept):
    Quote Verifier --"Generate PDF"--> Document Generate Agent --"Generated"--> Quotation Approver --"Approve"--> Quotation Ready. The Document Generate stage is
    detected by its type (FtlAgentStepDetector) and renders from the ticket's form data (control names kept), which the Quote node's mapping fills.
  `apply` adds whatever is missing and is idempotent: on a clone that already has both, it reports that and does nothing (no backup, no write).

Safety rules of `apply` (each refuses with a message, nothing is written):
  the workflow found by name must have id WORKFLOW_ID; it must be a draft (status 0) on form 787372d8; it must not already have an ftl-quote node; the agent ftl-quote
  must be published (GET /agent-builder/agents); the mapping check must be clean; no ticket may be Pending/Running on it (FORCE=1 overrides that one);
  the backup file must be written and non-empty before the PUT. After the PUT the saved JSON is read back and checked (Quote node present and equal; every other block
  and agent node unchanged; the rules equal to the plan).

Settings: API_BASE (e.g. https://dev.ezofis.com/api; nonprod only), TENANT_ID (default the FTL tenant), LOGIN_EMAIL, WORKFLOW_ID (default the clone's id),
SOURCE_WORKFLOW (default "RFQ Process"), LEGACY_WORKFLOW_ID (the legacy workflow by id, if the list cannot show it), BACKUP_DIR (default ~/agent-builder-backups, keep it OUTSIDE the repo), BACKUP_FILE (rollback: default the newest backup), FORCE.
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
DEFAULT_WORKFLOW_ID = "82b0b561-dd4f-41d0-ad36-6db93bc3bf31"   # "RFQ Process (generic)" on the FTL nonprod tenant
QUOTE_ID = "agb-ftl-quote"
QUALIFY_ID = "agb-ftl-qualify"
R = {"quoted": "agb-quote-quoted", "review": "agb-quote-needs-review", "noquote": "agb-quote-no-quote", "verifier_end": "agb-verifier-end"}
DOCGEN_TYPE = "DOCUMENT_GENERATE_AGENT"
APPROVER_NAME = "Quotation Approver"
VERIFIER_END_LABEL = "Approve (generate PDF later)"   # the label build_quote gives the Quote Verifier's rule to END until Document Generate is attached
LATER = " (quote later)"   # suffix the clone script put on the human steps' rules that used to go to Quote


_PART2 = None


def load_part2():
    global _PART2
    if _PART2 is not None:
        return _PART2
    spec = importlib.util.spec_from_file_location("part2", HERE / "agent-builder-nonprod-part2.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)   # Session (typed login), write_gate (APPLY=1) and the nonprod host guard live here
    _PART2 = mod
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


def has_quote_node(j: dict) -> bool:
    return any(btype(b) == "AGENT" and pick(pick(pick(b, "settings", {}), "agentNode", {}), "agentSlug") == "ftl-quote" for b in blocks_of(j))


def has_docgen(j: dict) -> bool:
    return any(btype(b) == DOCGEN_TYPE for b in blocks_of(j))


def build_docgen(generic: dict, legacy: dict) -> tuple[dict, list[str]]:
    """Re-attach the legacy Document Generate step after Quote Verifier, as the hard-coded workflow has it:
         Quote Verifier --<legacy label, "Generate PDF">--> Document Generate Agent --<"Generated">--> Quotation Approver --<"Approve">--> END
    Blocks (DOCUMENT_GENERATE_AGENT and the Quotation Approver human step) and their rules are COPIED from the legacy workflow (settings, assignees, labels and rule
    options kept, legacy ids kept); only the rule ends are re-pointed at the clone's Quote Verifier and END. The clone's temporary Quote Verifier -> END rule
    is removed. Nothing else changes. The Document Generate stage is detected by its type (FtlAgentStepDetector), so the block copy is all it needs."""
    j = copy.deepcopy(generic)
    blocks, rules = blocks_of(j), rules_of(j)
    if has_docgen(j):
        raise QuoteError("the clone already has a Document Generate step: nothing to add")
    qv = find_block(blocks, name="Quote Verifier")
    ends = [b for b in blocks if btype(b) == "END"]
    if len(ends) != 1:
        raise QuoteError(f"expected one END block in the clone, found {len(ends)}")
    end_id, qv_id = pick(ends[0], "id"), pick(qv, "id")
    temp = [r for r in rules if pick(r, "fromBlockId") == qv_id]
    if len(temp) != 1 or pick(temp[0], "toBlockId") != end_id or str(pick(temp[0], "proceedAction")) != VERIFIER_END_LABEL:
        raise QuoteError(f"expected exactly one rule out of Quote Verifier, to END, labelled {VERIFIER_END_LABEL!r}; found "
                         f"{[(pick(r, 'proceedAction'), pick(r, 'toBlockId')) for r in temp]}: edit by hand")
    lb, lr = blocks_of(legacy), rules_of(legacy)
    dg = find_block(lb, typ=DOCGEN_TYPE)
    qa = find_block(lb, name=APPROVER_NAME)
    lqv = find_block(lb, name="Quote Verifier")
    lend = [b for b in lb if btype(b) == "END"]
    if btype(qa) != "INTERNAL_ACTOR" or len(lend) != 1:
        raise QuoteError("the legacy workflow does not have the expected Quotation Approver (INTERNAL_ACTOR) and one END")

    def legacy_rule(src, dst):
        hits = [r for r in lr if pick(r, "fromBlockId") == pick(src, "id") and pick(r, "toBlockId") == pick(dst, "id")]
        if len(hits) != 1:
            raise QuoteError(f"expected one legacy rule {bname(src)} -> {bname(dst)}, found {len(hits)}")
        return hits[0]
    r_dg, r_qa, r_end = legacy_rule(lqv, dg), legacy_rule(dg, qa), legacy_rule(qa, lend[0])
    taken = {pick(b, "id") for b in blocks}
    if pick(dg, "id") in taken or pick(qa, "id") in taken or {pick(r, "id") for r in (r_dg, r_qa, r_end)} & {pick(r, "id") for r in rules}:
        raise QuoteError("a legacy block or rule id is already used in the clone")
    dgb, qab = copy.deepcopy(dg), copy.deepcopy(qa)
    left = pick(qv, "left")
    if isinstance(left, (int, float)):
        put(dgb, "left", left + 300.0)
        put(qab, "left", left + 600.0)
        for b in (dgb, qab):
            if isinstance(pick(qv, "top"), (int, float)):
                put(b, "top", pick(qv, "top"))

    def retarget(r, src_id, dst_id):
        r = copy.deepcopy(r)
        put(r, "fromBlockId", src_id)
        put(r, "toBlockId", dst_id)
        return r
    rules = [r for r in rules if pick(r, "id") != pick(temp[0], "id")]
    rules += [retarget(r_dg, qv_id, pick(dgb, "id")), retarget(r_qa, pick(dgb, "id"), pick(qab, "id")), retarget(r_end, pick(qab, "id"), end_id)]
    idx = next(i for i, b in enumerate(blocks) if pick(b, "id") == end_id)
    blocks[idx:idx] = [dgb, qab]
    put(j, "blocks", blocks)
    put(j, "rules", rules)
    notes = [f"Document Generate and {APPROVER_NAME} copied from the legacy workflow (settings and assignees kept); rules: "
             f"Quote Verifier --{pick(r_dg, 'proceedAction')}--> Document Generate --{pick(r_qa, 'proceedAction')}--> {APPROVER_NAME} --{pick(r_end, 'proceedAction')}--> END",
             f"the temporary Quote Verifier -> END rule ({VERIFIER_END_LABEL!r}) was removed"]
    st = pick(j, "settings", {}) or {}
    gen = pick(st, "general")
    if isinstance(gen, dict):
        put(gen, "description", "Generic Agent Builder version of RFQ Process: Document Preparation, FTL Qualify and FTL Quote as Agent nodes, then Quote Verifier, Document Generate and the Approver as in the hard-coded workflow.")
    problems = validate(j)
    if problems:
        raise QuoteError("the result failed its own checks:\n  - " + "\n  - ".join(problems))
    return j, notes


def build_all(generic: dict, legacy: dict) -> tuple[dict | None, list[str], list[str]]:
    """(designer JSON, notes, steps added). Adds whatever is missing: the Quote node (`quote`), then the Document Generate step (`docgen`).
    Nothing missing -> (None, [...], [])."""
    j, notes, steps = generic, [], []
    if not has_quote_node(j):
        j, n = build_quote(j, legacy)
        notes += n
        steps.append("quote")
    if not has_docgen(j):
        j, n = build_docgen(j, legacy)
        notes += n
        steps.append("docgen")
    if not steps:
        return None, ["the clone already has the FTL Quote node and the Document Generate step: nothing to add"], []
    return j, notes, steps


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


def read_options(spec) -> dict:
    """What the form builder stores for a choice control (apps/web form-builder: QuestionSettings.tsx, helpers/tableColumnOptions.ts):
    settings.specific.customOptions = the static list as ONE string, split on commas, or on new lines when settings.specific.separateOptionsUsing == "NEWLINE";
    settings.specific.optionsType / optionsSource = CUSTOM | MASTER | REPOSITORY | PREDEFINED | EXISTING | ASSIGN_PARENT_FIELD | USER_LIST (unset = CUSTOM);
    MASTER reads a column of another form (specific.masterFormId, masterFormColumn); table columns keep the same keys and also
    settings.lookupSettings.optionsSource (API | MASTER | PREDEFINED | USER_LIST; unset = LOOKUP = the static list). An `options` array of strings or
    {label|name|value|id} objects is read too (what the API's own form reader accepts).
    Returns {"options": list|None, "source": str, "note": str}; options is None when the list is not inline (dynamic source) or not found."""
    if not isinstance(spec, dict):
        return {"options": None, "source": "?", "note": "no control"}
    settings = spec.get("settings") or {}
    specific = settings.get("specific") or {}
    lookup = settings.get("lookupSettings") or {}
    source = str(specific.get("optionsType") or specific.get("optionsSource") or lookup.get("optionsSource") or "CUSTOM").upper()
    if source == "LOOKUP":
        source = "CUSTOM"
    if source == "CUSTOM":
        raw = specific.get("customOptions")
        if isinstance(raw, str) and raw.strip():
            sep = "\n" if str(specific.get("separateOptionsUsing") or "").upper() == "NEWLINE" else ","
            parts = [x.strip() for x in raw.replace("\r\n", "\n").split(sep)]
            return {"options": [x for x in parts if x], "source": "CUSTOM", "note": f"customOptions split on {'new lines' if sep == chr(10) else 'commas'}"}
        for holder in (specific, settings, spec):
            for key in ("options", "choices", "items"):
                v = holder.get(key) if isinstance(holder, dict) else None
                if isinstance(v, list) and v:
                    return {"options": [str((o.get("label") or o.get("name") or o.get("value") or o.get("id")) if isinstance(o, dict) else o) for o in v], "source": "CUSTOM", "note": f"{key} array"}
        return {"options": None, "source": "CUSTOM", "note": "custom list is empty / not found"}
    detail = {k: specific.get(k) for k in ("masterFormId", "masterFormColumn") if specific.get(k)}
    return {"options": None, "source": source, "note": f"options come from a dynamic source ({source}) {detail or ''}: not stored in the form JSON"}


def _options(spec) -> list[str] | None:
    return read_options(spec)["options"]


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
            found[fid] = {"label": str(f.get("label") or f.get("name") or fid), "type": typ, "parent": None, "options": _options(f), "opt": read_options(f), "raw": f}
            if typ == "TABLE":
                for c in ((f.get("settings") or {}).get("specific") or {}).get("tableColumns") or []:
                    cid = str(c.get("id") or c.get("name") or "")
                    if cid:
                        found[cid] = {"label": str(c.get("label") or c.get("name") or cid), "type": str(c.get("type") or "SHORT_TEXT").upper(), "parent": fid,
                                      "options": _options(c), "opt": read_options(c), "raw": c}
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


SELECT_TYPES = ("SINGLE_SELECT", "DROPDOWN", "SELECT", "SINGLE_CHOICE")


def mapped_selects(controls: dict[str, dict], node: dict | None = None) -> list[tuple[str, str, dict]]:
    form = (node or quote_node())["form"]
    ids = [(m["path"], m["controlJsonId"]) for m in form["mapping"] if m["kind"] == "field"]
    ids += [(f"{m['path']}.{c['path']}", c["columnJsonId"]) for m in form["mapping"] if m["kind"] == "table" for c in m["columns"]]
    return [(where, cid, controls[cid]) for where, cid in ids if cid in controls and controls[cid]["type"] in SELECT_TYPES]


def options_report(controls: dict[str, dict], node: dict | None = None) -> list[str]:
    """Options of every mapped single-select (top-level or table column): the mapper refuses a value not on the list and warns."""
    out = []
    for where, cid, c in mapped_selects(controls, node):
        o, opt = c.get("options"), c.get("opt") or {}
        if o is None:
            why = opt.get("note") or "options not readable from the form JSON (shape unknown)"
            out.append(f"{where} -> {c['label']} ({cid[:8]}): NO inline options: {why}")
        else:
            out.append(f"{where} -> {c['label']} ({cid[:8]}): {len(o)} option(s) [{opt.get('source', '?')}], first {min(len(o), 12)}: {o[:12]}")
    return out


def options_diagnostics(controls: dict[str, dict], node: dict | None = None, limit: int = 3000) -> list[str]:
    """For every mapped single-select whose options could not be read: the raw keys and a truncated JSON of the control, so the real shape can be learned
    from one run (a form definition holds no secrets; still look before pasting)."""
    out = []
    for where, cid, c in mapped_selects(controls, node):
        if c.get("options") is not None:
            continue
        raw = c.get("raw")
        if raw is None:
            out.append(f"{where} ({cid}): no raw control (offline snapshot): run `plan` against the live form")
            continue
        specific = ((raw.get("settings") or {}).get("specific") or {}) if isinstance(raw, dict) else {}
        out.append(f"{where} ({cid}): keys {sorted(raw)}; settings keys {sorted(raw.get('settings') or {})}; settings.specific keys {sorted(specific)}")
        out.append("  json: " + json.dumps(raw, default=str)[:limit] + (" ...[truncated]" if len(json.dumps(raw, default=str)) > limit else ""))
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


def _key(x) -> str:
    """The guard's comparison (AgentOutputMapper GuardCell / the top-level guard): trimmed, case-insensitive; nothing else is normalised."""
    return str(x).strip().lower()


EMIT_HINT = {
    "code": "the options ARE price-book codes: the mapping (Product <- line `code`) is right; the agent must emit the price-book `code` exactly (case and surrounding spaces do not matter).",
    "description": ("the options are price-book DESCRIPTIONS, so a line `code` would be refused by the guard (every line goes to review). Either change the mapping of the three Product "
                    "columns from `code` to `description` (the agent must then emit the price-book description character for character, and a validator should check "
                    "description == the book's), or change the form options to the codes."),
    "sku": ("the options are SKUs: the line has no `sku` field in output.schema.json, so a `code` would be refused. Add `sku` to the line schema (and the mapping), or change "
            "the form options to the codes."),
    None: "the options match no price-book key: the form's Product options and the price book are out of step; fix the options (or the price book) before any run.",
}


def product_option_report(options: list[str], rows: list[dict]) -> dict:
    """Compare the form's Product options with the price book (priced rows only). Per key (code, description, sku): how many rows have a matching option.
    best = the key with the most matches (None if none match). missing_codes = priced rows whose value for the BEST key (code if none) has no option."""
    opts = {_key(o) for o in options}
    quotable = [r for r in rows if r.get("price_cad")]
    by_key = {k: sum(1 for r in quotable if r.get(k) and _key(r[k]) in opts) for k in ("code", "description", "sku")}
    best = max(by_key, key=lambda k: by_key[k]) if any(by_key.values()) else None
    by_key["aliases"] = sum(1 for r in quotable if r.get("aliases") and _key(r["aliases"]) in opts)   # info only: old codes are not what the agent emits
    key = best or "code"
    missing = sorted(r["code"] for r in quotable if not (r.get(key) and _key(r[key]) in opts))
    unused = sorted(o for o in options if _key(o) not in {_key(r.get(key, "")) for r in quotable})
    return {"options": len(options), "quotable_rows": len(quotable), "by_key": by_key, "best_key": best, "missing_codes": missing, "options_not_in_book": unused,
            "emit": EMIT_HINT[best]}


def single_select_guard(options: list[str], value: str) -> str | None:
    """Port of AgentMapperCore's top-level guard: the option as spelled on the form, or None (refused with an invalid_option warning)."""
    for o in options:
        if o.strip().lower() == value.strip().lower():
            return o.strip()
    return None


RUNBOOK = """\
Runbook (nonprod only; the password is typed by the person running each command, at its prompt):
  0. DONE by Seth beforehand (Staff console > Tenants and models > "Agent Builder setup" > install the FTL Quote agent bundle: agent, tables, rule books, EST series).
     `plan` below checks it read-only (agent ftl-quote published; Product options vs price book). The EST series is reported by the Staff install; this script cannot read it.
  1. API_BASE=https://dev.ezofis.com/api python3 scripts/agent-builder-rfq-quote.py plan
       read: "agent preflight" says ftl-quote is published; "mapping check" has no PROBLEMS; the Product options report lists price-book codes with no option
       (an unknown code in a Product cell is refused with a warning and goes to review: fix the form options or the price book before the first ticket).
       If the options are not inline (MASTER / REPOSITORY / ...), `plan` prints DIAG lines with the control's keys and JSON: paste them back so the shape can be handled.
       The report also says which price-book key the options match and what the agent must emit.
  2. API_BASE=... python3 scripts/agent-builder-rfq-quote.py apply                 # dry run: shows the write and the backup path
  3. APPLY=1 API_BASE=... python3 scripts/agent-builder-rfq-quote.py apply        # backup, PUT, read back, verify. Keep the backup path it prints.
     The clone must be a DRAFT (status 0) for apply; if it was published, set it back to draft in the designer first (the script never changes publishing).
     Tickets Pending/Running on it stop apply unless FORCE=1 (their current step is not changed by the PUT, but check that none sits on Quote Verifier).
  4. Open "RFQ Process (generic)" in the designer and look at the new FTL Quote step. Then start ONE ticket with scripts/agent-builder-rfq-generic.py start FILE.eml
     (REAL MODEL CALLS) and read the Quote Estimator tab.
  Undo: APPLY=1 API_BASE=... python3 scripts/agent-builder-rfq-quote.py rollback   (restores the newest backup; BACKUP_FILE=path to choose one)
Still unverified (needs nonprod): the live clone's block shapes, the live Product options, that the API re-emits the saved JSON compatibly with the checks above.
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
    """The part of the legacy RFQ Process that matters here (names, types and rule labels as in the real workflow; ids are the real block / rule ids)."""
    def blk(i, typ, label, left, users=()):
        return {"id": i, "type": typ, "settings": {"label": label, "users": list(users), "groups": [], **({"toolType": "documentGenerate", "template": "t1"} if typ == DOCGEN_TYPE else {})}, "left": left, "top": 0}

    def rule(i, f, t, label):
        return {"id": i, "fromBlockId": f, "toBlockId": t, "proceedAction": label, "action": label, "left": 0, "top": 0, "confirm": False, "remarks": False, "signature": False, "passwordAccess": False}
    b = [blk("voa4kidmS8LwxCuyNr3Q4", "INTERNAL_ACTOR", "Quote Verifier", 1200, ["u1"]), blk("AI5kFBfl5BtdN44uh0gzc", DOCGEN_TYPE, "Document Generate Agent", 1350),
         blk("w6IzhVmPU210jZ6twq1S8", "INTERNAL_ACTOR", APPROVER_NAME, 1450, ["u2"]), blk("jQJgDpb0KddEfBQ4dV9YD", "END", "Quotation Ready", 1500)]
    r = [rule("GqDnrgQBrEc7awel7Rlll", "voa4kidmS8LwxCuyNr3Q4", "AI5kFBfl5BtdN44uh0gzc", "Generate PDF"),
         rule("FE1Pn5yitiJnr40DqfT1e", "AI5kFBfl5BtdN44uh0gzc", "w6IzhVmPU210jZ6twq1S8", "Generated"),
         rule("mANy6WryhXRot7F8qjgew", "w6IzhVmPU210jZ6twq1S8", "jQJgDpb0KddEfBQ4dV9YD", "Approve")]
    return {"blocks": b, "rules": r}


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


# ------------------------------------------------------------------ live: read, check, write
def _wid(w: dict) -> str:
    return str(w.get("id") or w.get("Id"))


def agents_report(agents_payload) -> dict:
    """From GET /agent-builder/agents?status=published: which of the three agents are there, with their current version (read-only)."""
    rows = (agents_payload or {}).get("agents", []) if isinstance(agents_payload, dict) else []
    by = {a.get("slug"): a for a in rows if isinstance(a, dict)}
    return {slug: (None if slug not in by else {"status": by[slug].get("status"), "version": by[slug].get("current_version") or by[slug].get("currentVersion")})
            for slug in ("document-preparation", "ftl-qualify", "ftl-quote")}


def instances_in_flight(instances_payload) -> int:
    rows = instances_payload if isinstance(instances_payload, list) else next((instances_payload.get(k) for k in ("items", "instances", "data", "results") if isinstance(instances_payload, dict) and isinstance(instances_payload.get(k), list)), [])
    return sum(1 for r in rows if isinstance(r, dict) and str(pick(r, "status")) in ("0", "1", "Pending", "Running"))


def block_sig(j: dict) -> set:
    return {(pick(b, "id"), btype(b), bname(b)) for b in blocks_of(j)}


def rule_sig(j: dict) -> set:
    return {(pick(r, "id"), pick(r, "fromBlockId"), pick(r, "toBlockId"), str(pick(r, "proceedAction"))) for r in rules_of(j)}


def agent_nodes(j: dict) -> dict:
    return {pick(b, "id"): pick(pick(b, "settings", {}), "agentNode") for b in blocks_of(j) if btype(b) == "AGENT"}


def verify_saved(expected: dict, saved: dict) -> list[str]:
    """What was read back must be what was sent, as far as it matters: same blocks (id, type, name), same rules (id, from, to, label), identical agent nodes
    (so Document Preparation, FTL Qualify and the new FTL Quote are unchanged / present), the Quote node wired as planned. Returns the problems."""
    out = []
    if block_sig(expected) != block_sig(saved):
        out.append(f"blocks differ: only expected {sorted(block_sig(expected) - block_sig(saved), key=str)}, only saved {sorted(block_sig(saved) - block_sig(expected), key=str)}")
    if rule_sig(expected) != rule_sig(saved):
        out.append(f"rules differ: only expected {sorted(rule_sig(expected) - rule_sig(saved), key=str)}, only saved {sorted(rule_sig(saved) - rule_sig(expected), key=str)}")
    e_nodes, s_nodes = agent_nodes(expected), agent_nodes(saved)
    for bid, node in e_nodes.items():
        if bid not in s_nodes:
            out.append(f"agent node {bid} is missing in the saved workflow")
        elif json.dumps(node, sort_keys=True) != json.dumps(s_nodes[bid], sort_keys=True):
            out.append(f"agent node {bid} was saved differently from what was sent")
    return out


def list_items(data) -> list:
    """GET /Workflows answers {"items": [ListWorkflowsItem...]} (camelCase: id, name, status, ...); older shapes are tolerated."""
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for k in ("items", "workflows", "data", "results"):
            if isinstance(data.get(k), list):
                return data[k]
    return []


ACCESS_HINT = (
    "GET /Workflows (and GET /Workflows/{id}) only return workflows the signed-in user may access: an unrestricted user (by role) sees all, anyone else only the "
    "workflows they created or were given security on. The tenant is also taken from TENANT_ID (X-Tenant-Id). So 'not found' usually means this login cannot see the "
    "workflow (not the creator / not an admin) or the wrong TENANT_ID, not that it does not exist. Sign in as the user who created it, or an admin of the FTL tenant."
)


def resolve_workflow(s, part2, name: str, wid: str | None) -> tuple[dict, str]:
    """(GET /Workflows/{id} body, id). By id when given (the name is then only CHECKED); otherwise by name from the list. On failure exits with what was seen
    (counts and workflow NAMES of the list, never ids) and why that can happen."""
    seen: list[str] = []
    if wid:
        code, wf = s.call("GET", f"/Workflows/{wid}")
        if code == 200 and isinstance(wf, dict):
            got = str(pick(wf, "name") or "").strip()
            if got and got.lower() != name.lower():
                sys.exit(f"workflow {wid} is named {got!r}, expected {name!r}: nothing done")
            return wf, wid
        print(f"GET /Workflows/{wid} answered HTTP {code}; trying the list by name", file=sys.stderr)
    code, data = s.call("GET", "/Workflows")
    items = list_items(data)
    seen = sorted({str(pick(w, "name") or "?") for w in items if isinstance(w, dict)})
    hits = [w for w in items if isinstance(w, dict) and str(pick(w, "name") or "").strip().lower() == name.lower()]
    if len(hits) == 1:
        rid = str(pick(hits[0], "id"))
        code, wf = s.call("GET", f"/Workflows/{rid}")
        if code == 200 and isinstance(wf, dict):
            return wf, rid
        sys.exit(f"found {name!r} in the list but GET /Workflows/{rid} answered HTTP {code}")
    sys.exit(f"expected one workflow named {name!r}, found {len(hits)}. GET /Workflows answered HTTP {code} with {len(items)} workflow(s)"
             + (f" named {seen[:40]}" if seen else "") + ". " + ACCESS_HINT)


class Env:
    """Everything `plan` and `apply` read, gathered once (GET only)."""


def gather(s, part2) -> Env:
    e = Env()
    wanted = os.environ.get("WORKFLOW_ID", DEFAULT_WORKFLOW_ID).lower()
    e.wf, e.wid = resolve_workflow(s, part2, GENERIC_NAME, wanted)
    e.wid = e.wid.lower()
    if e.wid != wanted:
        sys.exit(f"the workflow named {GENERIC_NAME!r} has id {e.wid}, expected {wanted} (WORKFLOW_ID): nothing done")
    e.generic, e.key = part2.designer_json(e.wf)
    lwf, _ = resolve_workflow(s, part2, LEGACY_NAME, os.environ.get("LEGACY_WORKFLOW_ID") or None)
    e.legacy, _ = part2.designer_json(lwf)
    e.errors = []
    e.out, e.notes, e.steps, e.built = None, [], [], False
    try:
        e.out, e.notes, e.steps = build_all(e.generic, e.legacy)
        e.built = True
    except QuoteError as ex:
        e.errors.append(f"cannot build the change: {ex}")
    if str(pick(e.wf, "formId")).lower() != FORM_ID:
        e.errors.append(f"the clone's form is {pick(e.wf, 'formId')}, not {FORM_ID}")
    if str(pick(e.wf, "status")) not in ("0", "Draft"):
        e.errors.append(f"the clone is not a draft (status {pick(e.wf, 'status')}): publishing state must not be changed by this script")
    code, form = s.call("GET", f"/form/{FORM_ID}")
    e.live_form = code == 200 and form is not None
    e.controls = controls_from_form_json(pick(form, "formJson", form) if isinstance(form, dict) else form) if e.live_form else controls_from_snapshot()
    e.node = quote_node()
    e.mapping_problems, _ = check_mapping(e.controls, e.node)
    e.mapping_problems += [f"path not in the output schema: {x}" for x in schema_path_problems(node_paths(e.node))]
    code, ag = s.call("GET", "/agent-builder/agents?status=published")
    e.agents = agents_report(ag) if code == 200 else None
    e.agents_http = code
    code, inst = s.call("GET", f"/Workflows/{e.wid}/instances")
    e.in_flight = instances_in_flight(inst) if code == 200 else None
    return e


def print_env(e: Env) -> None:
    print(f"clone {GENERIC_NAME!r} {e.wid} status {pick(e.wf, 'status')} (0 = draft), form {pick(e.wf, 'formId')}; in-flight tickets: {e.in_flight}")
    print("agent preflight (GET /agent-builder/agents?status=published):",
          f"HTTP {e.agents_http}" if e.agents is None else "")
    for slug, v in (e.agents or {}).items():
        print(f"  {slug}: " + ("NOT published / not installed" if v is None else f"{v['status']} v{v['version']}"))
    print("notes:", *e.notes, sep="\n  ")
    print("would add:", ", ".join({"quote": "the FTL Quote node + its routes", "docgen": "Document Generate + Quotation Approver after Quote Verifier"}[x] for x in e.steps) if e.steps else "NOTHING (already complete)")
    if e.out is not None:
        print("routes after the change:", *summary(e.out), sep="\n")
    if "quote" in e.steps:
        node = pick(pick(find_block(blocks_of(e.out), bid=QUOTE_ID), "settings"), "agentNode")
        print("FTL Quote node settings (mapping list shortened):")
        print(json.dumps({k: v for k, v in node.items() if k != "form"} | {"form": {k: v for k, v in node["form"].items() if k != "mapping"} | {"mappingEntries": len(node["form"]["mapping"])}}, indent=2))
    print(f"form: {'live' if e.live_form else 'SNAPSHOT ONLY (live read failed)'}; mapping check:", "every id exists, no calculated control mapped, paths in the schema" if not e.mapping_problems else "PROBLEMS:")
    for p_ in e.mapping_problems:
        print("  -", p_)
    print("single-select options the mapper will enforce:", *[f"  {x}" for x in options_report(e.controls, e.node)], sep="\n")
    for line in options_diagnostics(e.controls, e.node):
        print("  DIAG", line)
    code_col = next(c["columnJsonId"] for m in e.node["form"]["mapping"] if m["path"] == "quotes[0].lines" for c in m["columns"] if c["path"] == "code")
    opts = (e.controls.get(code_col) or {}).get("options")
    if opts:
        rep = product_option_report(opts, price_book_rows())
        print(f"Product options vs price book: {rep['options']} option(s), {rep['quotable_rows']} priced price-book rows; rows with a matching option by key {rep['by_key']}; best key: {rep['best_key']}")
        print(f"  price-book rows with NO matching option ({len(rep['missing_codes'])}, first 30): {rep['missing_codes'][:30]}")
        print(f"  options that match no price-book row ({len(rep['options_not_in_book'])}, first 30): {rep['options_not_in_book'][:30]}")
        print("  what the agent must emit:", rep["emit"])
    else:
        print("Product options vs price book: NOT COMPARED, the Product options are not inline in the form JSON (see the DIAG lines above: source and raw control).")
    for x in e.errors:
        print("!!", x)


def blockers(e: Env) -> list[str]:
    out = list(e.errors) + list(e.mapping_problems)
    if "quote" not in e.steps:
        pass                                   # the agent is only needed to ADD the Quote node
    elif e.agents is None:
        out.append(f"cannot read the agents list (HTTP {e.agents_http})")
    elif not e.agents.get("ftl-quote") or str(e.agents["ftl-quote"]["status"]).lower() not in ("active", "published"):
        out.append("agent ftl-quote is not installed and published for this tenant (run the Staff console install first)")
    if e.in_flight and os.environ.get("FORCE") != "1":
        out.append(f"{e.in_flight} ticket(s) Pending/Running on this workflow; changing the definition under them is unsafe (FORCE=1 to override)")
    return out


def plan(emit: str | None) -> int:
    part2 = load_part2()
    e = gather(part2.Session(), part2)
    print_env(e)
    if emit and e.out is not None:
        Path(emit).write_text(json.dumps(e.out, indent=2))
        print("wrote the would-be designer JSON to the LOCAL file", emit, "(nothing was sent anywhere)")
    if e.built and not e.steps:
        print("apply would do nothing: the clone already has everything this script adds.")
        print(RUNBOOK)
        print("plan done: nothing was written to nonprod")
        return 0
    b = blockers(e)
    print("apply would be refused because:" if b else "apply would be allowed (checks above are clean).", *[f"  - {x}" for x in b], sep="\n" if b else " ")
    print(RUNBOOK)
    print("plan done: nothing was written to nonprod")
    return 1 if b else 0


def backup_dir() -> Path:
    return Path(os.environ.get("BACKUP_DIR", str(Path.home() / "agent-builder-backups"))).expanduser()


def save_backup(wid: str, designer: dict) -> Path:
    import time
    d = backup_dir()
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"rfq-generic-{wid}-{time.strftime('%Y%m%dT%H%M%S')}.json"
    path.write_text(json.dumps(designer, indent=2))
    if path.stat().st_size == 0 or json.loads(path.read_text()) != designer:
        sys.exit(f"the backup {path} did not round-trip: nothing was written to nonprod")
    return path


def read_saved(s, part2, wid: str) -> dict:
    code, wf = s.call("GET", f"/Workflows/{wid}")
    if code != 200 or not isinstance(wf, dict):
        sys.exit(f"cannot read the workflow back ({code})")
    return part2.designer_json(wf)[0]


def apply() -> int:
    part2 = load_part2()
    s = part2.Session()
    e = gather(s, part2)
    print_env(e)
    if e.built and not e.steps:
        print("nothing to do: the clone already has everything this script adds. Nothing written, no backup made.")
        return 0
    b = blockers(e)
    if b:
        print("REFUSED, nothing written:", *[f"  - {x}" for x in b], sep="\n")
        return 1
    path = backup_dir() / f"rfq-generic-{e.wid}-<timestamp>.json"
    if not part2.write_gate(f"PUT /Workflows/{e.wid} with the designer JSON that adds {' and '.join(e.steps)} to '{GENERIC_NAME}' (the Quote node and/or the Document Generate step; unpublished; backup first at {path}; '{LEGACY_NAME}' is not touched)"):
        return 0
    path = save_backup(e.wid, e.generic)
    print("backup saved:", path)
    code, out = s.call("PUT", f"/Workflows/{e.wid}", e.out)
    print("PUT:", code, json.dumps(out)[:300] if out is not None else "")
    if code not in (200, 204):
        print(f"the PUT failed; the workflow should be unchanged. Backup kept at {path}")
        return 1
    problems = verify_saved(e.out, read_saved(s, part2, e.wid))
    if problems:
        print("VERIFY FAILED after the write:", *[f"  - {x}" for x in problems], f"Restore with: APPLY=1 BACKUP_FILE={path} python3 scripts/agent-builder-rfq-quote.py rollback", sep="\n")
        return 1
    print("verified: the saved workflow contains what was added (" + ", ".join(e.steps) + ") and the other nodes and rules are as planned. Undo with: rollback (backup", path, ")")
    return 0


def newest_backup(wid: str) -> Path:
    env_file = os.environ.get("BACKUP_FILE")
    if env_file:
        return Path(env_file).expanduser()
    files = sorted(backup_dir().glob(f"rfq-generic-{wid}-*.json"))
    if not files:
        sys.exit(f"no backup for {wid} in {backup_dir()}")
    return files[-1]


def rollback() -> int:
    part2 = load_part2()
    s = part2.Session()
    wanted = os.environ.get("WORKFLOW_ID", DEFAULT_WORKFLOW_ID).lower()
    _, got = resolve_workflow(s, part2, GENERIC_NAME, wanted)
    if got.lower() != wanted:
        sys.exit(f"expected exactly the workflow {wanted} named {GENERIC_NAME!r}: nothing done")
    wid = wanted
    path = newest_backup(wid)
    backup = json.loads(path.read_text())
    if not isinstance(backup, dict) or not blocks_of(backup):
        sys.exit(f"{path} is not a designer JSON")
    current = read_saved(s, part2, wid)
    print(f"backup {path}: {len(blocks_of(backup))} blocks, {len(rules_of(backup))} rules; current workflow: {len(blocks_of(current))} blocks, {len(rules_of(current))} rules")
    if not part2.write_gate(f"PUT /Workflows/{wid} with the backup {path} (restores '{GENERIC_NAME}' to its saved state)"):
        return 0
    code, out = s.call("PUT", f"/Workflows/{wid}", backup)
    print("PUT:", code, json.dumps(out)[:300] if out is not None else "")
    if code not in (200, 204):
        return 1
    problems = verify_saved(backup, read_saved(s, part2, wid))
    print("restored and verified" if not problems else "VERIFY FAILED:\n  - " + "\n  - ".join(problems))
    return 1 if problems else 0


def main() -> int:
    argv = sys.argv[1:]
    emit = argv[argv.index("--emit") + 1] if "--emit" in argv and argv.index("--emit") + 1 < len(argv) else None
    if argv[:1] == ["selftest"]:
        return selftest(emit)
    if argv[:1] == ["plan"]:
        return plan(emit)
    if argv[:1] == ["apply"]:
        return apply()
    if argv[:1] == ["rollback"]:
        return rollback()
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main())
