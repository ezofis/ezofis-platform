"""po_match — invoice ↔ purchase order (masters via Ezofis client)."""
from __future__ import annotations

import json
from typing import Any

from app.ap_skills.name_embedder import embedder_from
from app.ap_skills.po_text import po_label
from app.ap_skills.types import (
    ApContext,
    ApSkillResult,
    decision_from_score,
    field_number,
    field_text,
    invoice_amount_for_po,
    invoice_from,
    line_description,
    line_name_candidates,
    name_similarity,
    po_vendor_names,
)

SKILL_ID = "po_match"

# Form labels Core writes from AIAGENTResponse.po_row (fill-only onto ezfb).
# invoice_keys: skip when the invoice already has that field.
_PO_ROW_SCALARS: tuple[tuple[str, tuple[str, ...], tuple[str, ...]], ...] = (
    (
        "PO Amount",
        ("PO Amount", "PO_Amount", "total", "amount"),
        ("PO Amount", "PO_Amount", "po_amount"),
    ),
    (
        "Currency",
        ("currency", "Currency"),
        ("currency", "Currency"),
    ),
    (
        "PO Date",
        ("PO Date", "PO_Date", "po_date", "poDate"),
        ("PO Date", "PO_Date", "po_date"),
    ),
    (
        "Due Date",
        ("Due Date", "Due_Date", "due_date"),
        ("Due Date", "Due_Date", "due_date"),
    ),
    (
        "Terms",
        ("Terms", "TERMS", "terms"),
        ("Terms", "TERMS", "terms"),
    ),
    (
        "Buyer",
        ("Buyer", "Buyer Name", "buyer"),
        ("Buyer", "Buyer Name", "buyer"),
    ),
    (
        "Supplier Id",
        ("Supplier Id", "Supplier ID", "supplier_id", "supplierId"),
        ("Supplier Id", "Supplier ID", "supplier_id", "supplierId"),
    ),
    (
        "Supplier Address",
        ("Supplier Address", "Supplier_Address", "supplier_address", "Vendor Address", "vendor_address"),
        ("Supplier Address", "supplier_address", "Vendor Address", "vendor_address"),
    ),
    (
        "Ship To Address",
        ("Ship To Address", "Ship_To_Address", "ship_to_address", "ship_to"),
        ("Ship To Address", "ship_to_address", "ship_to"),
    ),
    (
        "Vendor",
        ("vendor", "supplier", "Vendor", "Supplier", "Vendor Name", "supplierName"),
        ("vendor", "supplier", "Vendor", "Supplier", "Vendor Name"),
    ),
)


async def run(ctx: ApContext) -> ApSkillResult:
    invoice = invoice_from(ctx)
    po_number = field_text(invoice, "po_number", "poNumber", "po")
    # Sandbox accounts only (po_auto_master): an invoice without a PO number gets a generated AUTO-#### PO.
    po_generated = False
    sandbox_form_id: str | None = None
    if not po_number:
        sandbox_form_id = await _sandbox_master_form_id(ctx)
        if sandbox_form_id:
            from app.ap_skills import po_auto_master

            po_number = await po_auto_master.next_auto_po_number(ctx, sandbox_form_id)
            po_generated = bool(po_number)
    if not po_number:
        return ApSkillResult(
            skill_id=SKILL_ID,
            data={
                "po_number": None,
                "po": None,
                "score": 0,
                "decision": "NOT_MATCHED",
                "reason": "Invoice has no PO number.",
            },
        )

    po = None
    auto_notice: str | None = None
    sap_lookup_reason: str | None = None
    for connector_skill in ("po_lookup_sap", "po_lookup_quickbooks", "po_lookup_sage"):
        artifact = ctx.artifacts.get(connector_skill) or {}
        if not isinstance(artifact, dict) or artifact.get("skipped"):
            continue
        if isinstance(artifact.get("po"), dict):
            po = artifact["po"]
            break
        if connector_skill == "po_lookup_sap" and artifact.get("po_number"):
            # SAP ran and missed / failed — keep its reason if form master also misses.
            sap_lookup_reason = str(artifact.get("reason") or "").strip() or None
    if not po:
        job = ctx.document_job or {}
        from app.ap_skills.hana_po import wants_form_po_master

        # Connector masters (SAP/HANA/QB/Sage): do not fall back to form/ezfb.
        if not wants_form_po_master(job, thresholds=ctx.thresholds):
            reason = sap_lookup_reason or f"{po_label(po_number)} was not found."
            return ApSkillResult(
                skill_id=SKILL_ID,
                data={
                    "po_number": po_number,
                    "po": None,
                    "score": 0,
                    "decision": "NOT_MATCHED",
                    "reason": reason,
                },
            )

        form_id, invoice_form_id = await _master_form_ids(ctx, job)
        if not form_id and invoice_form_id:
            return ApSkillResult(
                skill_id=SKILL_ID,
                data={
                    "po_number": po_number,
                    "po": None,
                    "score": 0,
                    "decision": "NOT_MATCHED",
                    "reason": (
                        f"{po_label(po_number)} was not validated: PoMaster form id is missing "
                        "(refusing to use the invoice form as PO master)."
                    ),
                },
            )
        po = await ctx.ezofis.lookup_po(
            tenant_id=ctx.tenant_id,
            po_number=po_number,
            form_id=form_id,
        )
        # Live Core has no GET /masters/po yet — read ezfb_*_items on the tenant DB.
        if not po and form_id and ctx.store is not None and hasattr(ctx.store, "lookup_ezfb_po"):
            try:
                po = await ctx.store.lookup_ezfb_po(
                    tenant_id=ctx.tenant_id,
                    form_id=form_id,
                    po_number=po_number,
                )
            except Exception:
                po = None
        # Sandbox accounts only: add the missing PO to the PO master from this invoice, then match as usual.
        if not po:
            sandbox_form_id = sandbox_form_id or await _sandbox_master_form_id(ctx)
            if sandbox_form_id:
                from app.ap_skills import po_auto_master

                if not po_generated:
                    # Told right away, while the run goes on (the web shows it as a toast).
                    await po_auto_master.announce(ctx, po_auto_master.PROGRESS_PO_NOT_FOUND, po_number)
                po = await po_auto_master.add_po_from_invoice(
                    ctx, invoice, form_id=sandbox_form_id, po_number=po_number
                )
                if po:
                    auto_notice = po_auto_master.notice(po_number, generated=po_generated)
                    if po_generated:
                        # Later steps and the request read the PO number from the invoice.
                        invoice["po_number"] = po_number
                        await po_auto_master.announce(ctx, po_auto_master.PROGRESS_PO_GENERATED, po_number)
                    await po_auto_master.announce(ctx, po_auto_master.PROGRESS_PO_ADDED, po_number)
    if not po and po_generated:
        # The generated number was never saved: the invoice still has no PO number.
        return ApSkillResult(
            skill_id=SKILL_ID,
            data={
                "po_number": None,
                "po": None,
                "score": 0,
                "decision": "NOT_MATCHED",
                "reason": "Invoice has no PO number.",
            },
        )
    if not po:
        reason = sap_lookup_reason or f"{po_label(po_number)} was not found."
        return ApSkillResult(
            skill_id=SKILL_ID,
            data={
                "po_number": po_number,
                "po": None,
                "score": 0,
                "decision": "NOT_MATCHED",
                "reason": reason,
            },
        )

    approved = int(ctx.thresholds.get("approved") or ctx.settings.ap_approved_threshold)
    partial = int(ctx.thresholds.get("partial") or ctx.settings.ap_partial_threshold)
    tolerance = float(ctx.thresholds.get("amount_tolerance") or ctx.settings.ap_amount_tolerance)

    score = 30.0
    reasons: list[str] = [f"{po_label(po_number)} found."]
    inv_vendor = field_text(invoice, "vendor", "supplier")
    po_vendor = field_text(po, "vendor", "supplier", "Vendor Name", "Vendor")
    name_score = await _name_score_fn(ctx, invoice, po if isinstance(po, dict) else {}, inv_vendor, po_vendor)
    sim = name_score(inv_vendor, po_vendor) if inv_vendor and po_vendor else 0.0
    # A master with a vendor code and a separate vendor name: the invoice may carry either one.
    if inv_vendor:
        for other in po_vendor_names(po)[1:]:
            other_sim = name_score(inv_vendor, other)
            if other_sim > sim:
                sim, po_vendor = other_sim, other

    # One LLM call for every text comparison (supplier, addresses, terms) and the line pairing.
    # Numbers stay in code below; without an answer the embedding / letter scores above are kept.
    from app.ap_skills.agent_validation_response import _field_matching, _invoice_lines, _line_matching, _po_lines
    from app.ap_skills.text_compare_llm import compare_with_llm, verdict_score

    po_dict = po if isinstance(po, dict) else {}
    comparison = await compare_with_llm(
        ctx,
        invoice,
        po_dict,
        po_vendor_names=po_vendor_names(po_dict),
        invoice_lines=_invoice_lines(invoice),
        po_lines=_po_lines(po_dict),
    )
    llm_fields: dict[str, Any] = (comparison or {}).get("fields") or {}
    llm_pairs = (comparison or {}).get("line_pairs")
    supplier_verdict = llm_fields.get("supplier")
    llm_sim = verdict_score(supplier_verdict)
    if llm_sim is not None:
        sim = llm_sim
        po_vendor = str(supplier_verdict.get("po_value") or po_vendor)
        name_score = _with_supplier_verdict(name_score, inv_vendor, po_vendor_names(po_dict), llm_sim)
    score += round(30.0 * sim, 2)
    if sim >= 0.85:
        reasons.append("Vendor matches PO.")
    elif inv_vendor and po_vendor:
        reasons.append("Vendor differs from PO vendor.")
    elif not po_vendor:
        reasons.append("PO master has no vendor.")

    inv_total = invoice_amount_for_po(invoice, po if isinstance(po, dict) else None)
    po_total = field_number(po, "total", "amount")
    if inv_total is not None and po_total is not None and po_total != 0:
        delta = abs(inv_total - po_total) / abs(po_total)
        if delta <= tolerance:
            score += 30.0
            reasons.append("Totals match within tolerance.")
        else:
            reasons.append("Totals differ.")
    elif inv_total is None or po_total is None:
        reasons.append("Missing total on invoice or PO.")

    line_matching = _line_matching(invoice, po_dict, text_score=name_score, llm_pairs=llm_pairs)
    if line_matching:
        average = sum(float(row.get("Line Score") or 0) for row in line_matching) / len(line_matching)
        score += round(10.0 * average / 100.0, 2)
        reasons.append(f"Line items score {average:.0f}%.")

    score = min(100.0, round(score, 2))
    decision = decision_from_score(score, approved=approved, partial=partial)
    # Full MATCHED requires real master evidence: PO amount + strong vendor match.
    # PO-number-only (or amount echo without vendor) must stay partial / not matched.
    if decision == "MATCHED" and (po_total is None or sim < 0.85):
        decision = "PARTIALLY_MATCHED"
        reasons.append("Capped to partial: full match needs PO amount and matching vendor.")
    data: dict[str, Any] = {
        "po_number": po_number,
        "po": po,
        "score": score,
        "decision": decision,
        "vendor_similarity": sim,
        "reason": " ".join(reasons),
        "line_pairs": llm_pairs,
    }
    if auto_notice:
        data["notice"] = auto_notice
        data["po_auto_added"] = {"po_number": po_number, "generated": po_generated, "form_id": sandbox_form_id}
    if isinstance(po, dict) and po.get("form_id"):
        data["form_id"] = po.get("form_id")
    if isinstance(po, dict) and po.get("ezfb_table"):
        data["ezfb_table"] = po.get("ezfb_table")
    po_row = build_po_row(invoice, po if isinstance(po, dict) else {})
    if po_row:
        data["po_row"] = po_row
    data["field_matching"] = _field_matching(invoice, po_dict, text_score=name_score) + _llm_field_rows(
        invoice, po_dict, llm_fields
    )
    if llm_fields:
        data["text_compare"] = llm_fields
    data["line_matching"] = line_matching
    _stamp_invoice_line_scores(invoice, po_dict, matched=data["line_matching"])
    return ApSkillResult(
        skill_id=SKILL_ID,
        data=data,
    )


async def _master_form_ids(ctx: ApContext, job: dict[str, Any]) -> tuple[str | None, str | None]:
    """(PO master form id, invoice form id) for a Master Form PO source.

    InternalForm: Workflow PoMaster form (master_form_id); invoice form_id is write-back only.
    Prefer Core-stamped master_form_id, then tenant thresholds. Never treat the invoice
    write-back form as the PO master (extract writes InvoiceAmount/PO# there → false MATCH).
    """
    thresholds = ctx.thresholds or {}
    invoice_form_id = (
        str(ctx.form_id or "").strip()
        or str(job.get("form_id") or job.get("formid") or job.get("formId") or "").strip()
        or None
    )
    form_id = (
        str(job.get("master_form_id") or job.get("masterFormId") or "").strip()
        or str(
            thresholds.get("master_form_id")
            or thresholds.get("po_master_form_id")
            or ""
        ).strip()
        or None
    )
    if form_id and invoice_form_id and form_id.lower() == invoice_form_id.lower():
        form_id = None
    if not form_id:
        from app.ap_skills.po_master_resolve import recover_master_form_id

        form_id = await recover_master_form_id(
            job,
            ezofis=ctx.ezofis,
            tenant_id=ctx.tenant_id,
            invoice_form_id=invoice_form_id,
        ) or None
    return form_id, invoice_form_id


async def _sandbox_master_form_id(ctx: ApContext) -> str | None:
    """The PO master form id when this run may auto-add a PO: sandbox tenant + Master Form source only."""
    from app.ap_skills import po_auto_master
    from app.ap_skills.hana_po import wants_form_po_master

    job = ctx.document_job or {}
    if not wants_form_po_master(job, thresholds=ctx.thresholds):
        return None
    form_id, _invoice_form_id = await _master_form_ids(ctx, job)
    if not form_id or not await po_auto_master.can_auto_add(ctx, form_id):
        return None
    return form_id


def _with_supplier_verdict(name_score, inv_vendor: str, po_names: list[str], llm_sim: float):
    """The same scorer, except the invoice vendor against any PO vendor name uses the LLM verdict."""
    from app.ap_skills.types import normalize_name

    inv_key = normalize_name(inv_vendor or "")
    po_keys = {normalize_name(name) for name in po_names if name}

    def score(left: str, right: str) -> float:
        if inv_key and normalize_name(left or "") == inv_key and normalize_name(right or "") in po_keys:
            return llm_sim
        return name_score(left, right)

    return score


def _llm_field_rows(invoice: dict[str, Any], po: dict[str, Any], llm_fields: dict[str, Any]) -> list[dict[str, Any]]:
    """Field-matching rows for the LLM-compared text fields (addresses, terms). Shown only; not part of the score."""
    from app.ap_skills.agent_validation_response import _display
    from app.ap_skills.text_compare_llm import TEXT_FIELDS, verdict_score

    rows: list[dict[str, Any]] = []
    for key, label, inv_keys, po_keys in TEXT_FIELDS:
        value = verdict_score(llm_fields.get(key))
        if value is None:
            continue
        rows.append(
            {
                "Field": label,
                "Invoice Value": _display(field_text(invoice, *inv_keys)),
                "PO Value": _display(field_text(po, *po_keys)),
                "Score": round(value * 100.0, 2),
            }
        )
    return rows


async def _name_score_fn(ctx: ApContext, invoice: dict[str, Any], po: dict[str, Any], inv_vendor: str, po_vendor: str):
    """Warm name embeddings, then return a sync 0..1 scorer. Falls back to letters."""
    from app.ap_skills.agent_validation_response import _invoice_lines, _po_lines

    texts = [inv_vendor, po_vendor]
    for line in _invoice_lines(invoice) + _po_lines(po):
        texts.extend(line_name_candidates(line))
    embedder = embedder_from(ctx)
    if embedder is not None:
        await embedder.warm(texts)
        return embedder.score
    return name_similarity


def _stamp_invoice_line_scores(
    invoice: dict[str, Any],
    po: dict[str, Any],
    *,
    matched: list | None = None,
) -> None:
    """Copy each line match score onto the invoice rows the ticket grid reads.

    The grid shows Amount from qty and price, and Score / Total from fields
    that extract_invoice does not set. An empty score renders as 0%, and the
    footer total stays 0.00.
    """
    lines = invoice.get("line_items")
    if not isinstance(lines, list) or not lines:
        return
    if matched is None:
        from app.ap_skills.agent_validation_response import _line_matching

        matched = _line_matching(invoice, po)
    for index, line in enumerate(lines):
        if not isinstance(line, dict):
            continue
        score = 0.0
        if index < len(matched):
            raw_score = matched[index].get("Line Score")
            if isinstance(raw_score, (int, float)):
                score = float(raw_score)
        line["score"] = score
        line["Score"] = score
        amount = field_number(line, "amount", "line_amount", "total")
        if amount is None:
            qty = field_number(line, "qty", "quantity")
            price = field_number(line, "price", "rate", "unit_price")
            if qty is not None and price is not None:
                amount = qty * price
        if amount is not None:
            line["amount"] = amount
            line["total"] = amount
            line["Total"] = amount


def _invoice_has(invoice: dict[str, Any], *keys: str) -> bool:
    if field_text(invoice, *keys):
        return True
    return field_number(invoice, *keys) is not None


def _po_scalar(po: dict[str, Any], *keys: str) -> Any:
    text = field_text(po, *keys)
    if text:
        return text
    number = field_number(po, *keys)
    if number is None:
        return None
    if float(number).is_integer():
        return int(number)
    return number


def _po_line_mapped(po: dict[str, Any]) -> list[dict[str, Any]]:
    raw: Any = None
    for key in ("PO Line Item Mapped", "PO Line Item", "PO_Line_Item", "match_items", "lines", "items"):
        value = po.get(key)
        if value:
            raw = value
            break
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except (TypeError, ValueError, json.JSONDecodeError):
            return []
    if not isinstance(raw, list):
        return []
    mapped: list[dict[str, Any]] = []
    for row in raw:
        if not isinstance(row, dict) or not row:
            continue
        if any(key in row for key in ("Description", "Quantity", "Unit Cost", "Line", "Material Id", "Item Number")):
            # Already display-shaped (or partially); still fill SAP columns if missing.
            item = dict(row)
        else:
            item = {}
        line_id = (
            row.get("itemNumber")
            or row.get("item_number")
            or row.get("id")
            or row.get("Line")
            or row.get("line")
            or row.get("line_no")
        )
        if line_id not in (None, "") and "Line" not in item:
            item["Line"] = line_id
        if "Item Number" not in item and line_id not in (None, ""):
            item["Item Number"] = line_id

        for label, keys in (
            ("Item Category", ("itemCategory", "item_category", "Item Category")),
            ("Material Id", ("materialId", "material_id", "Material Id", "Part Number", "part_number", "item_no")),
            ("Material Description", ("materialDescription", "material_description", "description", "Description")),
            ("Material Group", ("materialGroup", "material_group", "Material Group")),
            ("Plant", ("plant", "Plant")),
            ("Unit of Measure", ("unitOfMeasure", "unit_of_measure", "UOM", "uom")),
            ("Price Unit", ("priceUnit", "price_unit", "Price Unit")),
        ):
            if item.get(label) not in (None, ""):
                continue
            text = field_text(row, *keys)
            if text:
                item[label] = text

        description = line_description(row)
        if description and "Description" not in item:
            item["Description"] = description
        if description and "Material Description" not in item:
            item["Material Description"] = description

        qty = field_number(row, "orderQuantity", "order_quantity", "qty", "Quantity", "quantity")
        if qty is not None:
            item.setdefault("Quantity", qty)
            item.setdefault("Order Quantity", qty)
        price = field_number(row, "netPrice", "net_price", "price", "Unit Cost", "unit_cost", "unit_price", "rate")
        if price is not None:
            item.setdefault("Unit Cost", price)
            item.setdefault("Net Price", price)
        amount = field_number(row, "netValue", "net_value", "amount", "Extended", "extended", "line_amount")
        if amount is not None:
            item.setdefault("Extended", amount)
            item.setdefault("Net Value", amount)
        if item:
            mapped.append(item)
    return mapped


def build_po_row(invoice: dict[str, Any], po: dict[str, Any]) -> dict[str, Any]:
    """PO Master fields that the invoice does not already have, keyed for Core po_row."""
    if not isinstance(po, dict) or not po:
        return {}
    # Offline ACME mocks skip form fill; configured SAP sample masters may fill.
    if po.get("mock") and str(po.get("source") or "").strip().lower() != "sap_sample":
        return {}
    row: dict[str, Any] = {}
    for label, po_keys, invoice_keys in _PO_ROW_SCALARS:
        if _invoice_has(invoice, *invoice_keys):
            continue
        value = _po_scalar(po, *po_keys)
        if value in (None, ""):
            continue
        row[label] = value
    if not _invoice_has(invoice, "PO Line Item", "PO_Line_Item", "PO Line Item Mapped"):
        lines = _po_line_mapped(po)
        if lines:
            row["PO Line Item Mapped"] = lines
    return row
