"""AP skill types, ids, and shared helpers."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional, Protocol

# Default pipeline when payload.skills is omitted/null.
# Always ends with finalize_decision then workflow_move_next.
PHASE1_SKILL_ORDER: tuple[str, ...] = (
    "extract_invoice",
    "po_match",
    "duplicate_detect",
    "vendor_validate",
    "backorder_detect",
    "finalize_decision",
    "workflow_move_next",
)

# Deterministic order for all known skills. Opt-in skills (QB/Sage/GL/GRN/…)
# run only when listed in payload.skills.
ALL_SKILL_ORDER: tuple[str, ...] = (
    "extract_invoice",
    "po_lookup_sap",
    "po_lookup_quickbooks",
    "po_lookup_sage",
    "po_match",
    "gl_match",
    "grn_match",
    "duplicate_detect",
    "vendor_validate",
    "matter_validate",
    "backorder_detect",
    "finalize_decision",
    "workflow_progress",
    "workflow_move_next",
)

PHASE1_SKILLS = set(PHASE1_SKILL_ORDER)
ALL_SKILLS = set(ALL_SKILL_ORDER)
# Back-compat alias used by runner default plan.
DEFAULT_SKILL_ORDER = PHASE1_SKILL_ORDER


class ApSkillError(ValueError):
    """Fail-closed skill error — safe to surface as HTTP 400."""


class ApRunInProgressError(ApSkillError):
    """Raised when a document job targets a (tenant_id, item_key) that
    already has a "running" ap_runs row — a genuinely concurrent duplicate
    submission (a retry that arrived while the first attempt is still in
    flight), not merely a sequential retry after completion (see
    ApSkillRunner.run's dedupe-window short-circuit for that case
    instead). Safe to surface as HTTP 409 — see app/main.py."""


@dataclass
class ApSkillResult:
    skill_id: str
    data: dict[str, Any]
    credits: int = 1


@dataclass
class ApContext:
    tenant_id: str
    item_key: str
    run_id: str
    session_id: str
    invoice_json: Optional[dict[str, Any]]
    artifacts: dict[str, Any]
    settings: Any
    ezofis: Any
    llm: Any = None
    dispatcher: Any = None
    store: Any = None
    document_job: dict[str, Any] = field(default_factory=dict)
    thresholds: dict[str, Any] = field(default_factory=dict)
    form_id: Optional[str] = None
    # Frozen LLMAdapter.chat_completion(**overrides) dicts resolved once by
    # app/main.py's chat() handler (tenant/explicit model, or a snapshot of
    # the adapter's current default) — never None once ApSkillRunner builds
    # this context. Every ctx.llm.chat_completion(...) call in this package
    # MUST pass `**(ctx.llm_overrides or {})` (or the fallback dict on
    # retry) rather than relying on the shared adapter's ambient state; see
    # app/catalog/tenant_llm.py's module docstring for why.
    llm_overrides: Optional[dict[str, Any]] = None
    llm_fallback_overrides: Optional[dict[str, Any]] = None
    # Name-only embedder (text-embedding-3-small). None keeps letter matching.
    name_embedder: Any = None
    # ApProgressReporter for this run (None outside the runner). Skills may report extra progress messages.
    progress: Any = None


class ApSkill(Protocol):
    skill_id: str

    async def run(self, ctx: ApContext) -> ApSkillResult: ...


def require_artifact(ctx: ApContext, skill_id: str) -> dict[str, Any]:
    data = ctx.artifacts.get(skill_id)
    if not isinstance(data, dict) or not data:
        raise ApSkillError(
            f"Skill requires a stored '{skill_id}' artifact. "
            f"Run that skill first or include it in this request."
        )
    return data


def invoice_from(ctx: ApContext) -> dict[str, Any]:
    if ctx.invoice_json:
        return ctx.invoice_json
    extracted = ctx.artifacts.get("extract_invoice") or {}
    invoice = extracted.get("invoice") if isinstance(extracted, dict) else None
    if isinstance(invoice, dict) and invoice:
        return invoice
    raise ApSkillError(
        "Skill requires invoice data. Run extract_invoice first or pass invoice_json."
    )


def norm_token(value: str) -> str:
    """Lowercased, alnum-only normalization — the shared primitive several
    ap_skills modules each used to hand-roll their own copy of (ultrareview
    reuse fix): duplicate_detect/finalize_decision use it via `field_text`
    below, and extract_invoice's LLM-groundedness check (finding #6)
    imports it directly instead of re-defining it a fourth time."""
    return "".join(ch for ch in str(value or "").lower() if ch.isalnum())


_PLACEHOLDER_VALUES = frozenset(
    {
        "terms",
        "currency",
        "ponumber",
        "invoiceno",
        "invoicenumber",
        "vendorname",
        "vendor",
        "supplier",
        "matchedstatus",
        "documenttype",
        "invoicedate",
        "duedate",
        "invoiceamount",
        "buyer",
        "shiptoaddress",
        "invoice",
        "number",
        "na",
        "none",
        "null",
    }
)


_MEASURE_UNITS = frozenset(
    {
        "lb",
        "lbs",
        "kg",
        "kgs",
        "g",
        "oz",
        "pc",
        "pcs",
        "ea",
        "each",
        "unit",
        "units",
        "pk",
        "pkg",
    }
)


def _is_measure_only(text: str) -> bool:
    """True for a unit or a quantity plus a unit, such as ``4 lb`` or ``6 lb``."""
    parts = normalize_name(text).split()
    if len(parts) == 1:
        token = parts[0]
        if token in _MEASURE_UNITS:
            return True
        for unit in _MEASURE_UNITS:
            amount = token[: -len(unit)] if token.endswith(unit) else ""
            if amount.isdigit():
                return True
        return False
    if len(parts) == 2 and parts[0].isdigit() and parts[1] in _MEASURE_UNITS:
        return True
    return False


_LINE_NAME_KEYS = (
    "materialDescription",
    "material_description",
    "Material Description",
    "productName",
    "product_name",
    "Product Name",
    "itemName",
    "item_name",
    "Item Name",
    "description",
    "Description",
    "name",
    "item",
)


def _is_part_code(text: str) -> bool:
    """A single token that mixes letters and digits, such as ``NET-RTR-220``."""
    parts = normalize_name(text).split()
    if len(parts) != 1:
        return False
    token = parts[0]
    return any(ch.isalpha() for ch in token) and any(ch.isdigit() for ch in token)


def line_name_candidates(line: dict[str, Any]) -> list[str]:
    """Product name first, then a part code when both are stored on the line."""
    names: list[str] = []
    codes: list[str] = []
    for key in _LINE_NAME_KEYS:
        text = field_text(line, key)
        if not text or _is_measure_only(text):
            continue
        bucket = codes if _is_part_code(text) else names
        if text not in bucket and text not in names and text not in codes:
            bucket.append(text)
    return names + codes


_KIT_PARENS = re.compile(r"\(([^)]+)\)")


def kit_components(text: str) -> list[str]:
    """Pieces named inside parentheses on one kit line.

    ``Laptop Hardware Kit (Mouse, Charger, Keyboard, Docking Station)``
    returns the four pieces. A part code in parentheses is not a kit.
    """
    found = _KIT_PARENS.search(text or "")
    if not found or "," not in found.group(1):
        return []
    parts: list[str] = []
    for raw in found.group(1).split(","):
        piece = raw.strip(" .")
        if not piece or _is_part_code(piece) or _is_measure_only(piece):
            continue
        parts.append(piece)
    return parts if len(parts) >= 2 else []


def component_in_description(component: str, description: str) -> bool:
    left = normalize_name(component)
    right = normalize_name(description)
    return bool(left and right and (left in right or right in left))


def line_description(line: dict[str, Any]) -> str:
    """Product name used to pair PO and invoice lines.

    The material description is the name shown on the line table. A part
    code is used only when that name is absent. A unit by itself, such as
    ``4 lb``, is skipped.
    """
    candidates = line_name_candidates(line)
    return candidates[0] if candidates else ""


def field_text(data: dict[str, Any], *keys: str) -> str:
    for key in keys:
        value = data.get(key)
        if value is None:
            continue
        text = str(value).strip()
        if not text:
            continue
        token = norm_token(text)
        if token in _PLACEHOLDER_VALUES or token == norm_token(key):
            continue
        return text
    return ""


def field_number(data: dict[str, Any], *keys: str) -> Optional[float]:
    for key in keys:
        value = data.get(key)
        if value is None or value == "":
            continue
        try:
            return float(str(value).replace(",", "").replace("$", "").strip())
        except (TypeError, ValueError):
            continue
    return None


# A PO master whose only amount column is "Gross Amount" (no PO Amount / Total / Amount) marks its PO with this
# ``total_source``. A gross amount is before tax, so it is compared with the invoice amount before tax.
PO_TOTAL_FROM_GROSS = "gross"


def invoice_amount_for_po(invoice: dict[str, Any], po: Optional[dict[str, Any]]) -> Optional[float]:
    """The invoice amount to compare with the PO amount.

    Normally the invoice total. Only when the PO amount came from a master "Gross Amount" column: the invoice
    subtotal / gross amount, or the total minus the tax.
    """
    total = field_number(invoice, "total", "amount")
    if not isinstance(po, dict) or po.get("total_source") != PO_TOTAL_FROM_GROSS:
        return total
    gross = field_number(invoice, "subtotal", "gross_amount", "Gross Amount")
    if gross is not None:
        return gross
    tax = field_number(invoice, "tax", "tax_amount")
    if total is not None and tax:
        return round(total - tax, 2)
    return total


def po_vendor_names(po: Optional[dict[str, Any]]) -> list[str]:
    """The vendor values of a PO to compare an invoice vendor with: the usual vendor field, then the vendor name a
    master keeps next to a vendor code (for example Vendor = VND002, Vendor_Name = Bluecrest Components Ltd)."""
    if not isinstance(po, dict):
        return []
    names: list[str] = []
    for value in (field_text(po, "vendor", "supplier", "Vendor Name", "Vendor"), po.get("vendor_name")):
        text = str(value or "").strip()
        if text and text not in names:
            names.append(text)
    return names


def normalize_name(value: str) -> str:
    return "".join(ch for ch in value.lower() if ch.isalnum() or ch.isspace()).strip()


def name_similarity(left: str, right: str) -> float:
    a = normalize_name(left)
    b = normalize_name(right)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if a in b or b in a:
        return 0.85
    # OCR can drop or add spaces: compare once more without them.
    compact_a = a.replace(" ", "")
    compact_b = b.replace(" ", "")
    if compact_a == compact_b:
        return 1.0
    if compact_a in compact_b or compact_b in compact_a:
        return 0.85
    tokens_a = set(a.split())
    tokens_b = set(b.split())
    if not tokens_a or not tokens_b:
        return 0.0
    return len(tokens_a & tokens_b) / max(len(tokens_a | tokens_b), 1)


def decision_from_score(score: float, *, approved: int, partial: int) -> str:
    if score >= approved:
        return "MATCHED"
    if score >= partial:
        return "PARTIALLY_MATCHED"
    return "NOT_MATCHED"


DEFAULT_LINE_MATCH_FLOOR = 0.5


def match_lines_by_description(
    left_lines: list[dict[str, Any]],
    right_lines: list[dict[str, Any]],
    *,
    describe: Callable[[dict[str, Any]], str],
    floor: float = DEFAULT_LINE_MATCH_FLOOR,
    score_fn: Optional[Callable[[str, str], float]] = None,
) -> list[Optional[int]]:
    """Best `right_lines` index for each `left_lines` entry, by
    `name_similarity` on `describe(line)`. Returns a list the same length
    as `left_lines`; each entry is a `right_lines` index (each used at
    most once) or None if nothing scored at/above `floor`.

    Shared by backorder_detect.py (PO lines vs invoice lines) and
    grn_match.py (invoice lines vs GRN lines) — extracted here
    (ultrareview altitude fix) after both were found to have the same
    bug: matching two line-item lists purely by array position silently
    mispairs them whenever the two lists don't happen to list items in
    the same order, which is common (invoices/GRNs don't have to mirror
    PO line order). Falls back to position only when NEITHER list has a
    usable description anywhere to compare against, so a plain/unlabeled
    line list still gets a best-effort match rather than none.
    """
    has_any_description = any(describe(line) for line in right_lines)
    used: set[int] = set()
    matches: list[Optional[int]] = []
    for position, left_line in enumerate(left_lines):
        left_desc = describe(left_line)
        if not has_any_description or not left_desc:
            matches.append(position if position < len(right_lines) and position not in used else None)
            if position < len(right_lines):
                used.add(position)
            continue
        best_index: Optional[int] = None
        best_score = 0.0
        for index, right_line in enumerate(right_lines):
            if index in used:
                continue
            compare = score_fn or name_similarity
            score = compare(left_desc, describe(right_line))
            if score > best_score:
                best_index, best_score = index, score
        # best_index and best_score are always assigned together above, and
        # best_score starts below `floor` — so best_score >= floor already
        # implies best_index is not None.
        if best_score >= floor:
            used.add(best_index)
            matches.append(best_index)
        else:
            matches.append(None)
    return matches
