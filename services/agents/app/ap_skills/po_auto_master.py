"""Sandbox accounts only: add a missing PO to the workflow's PO master form from the invoice itself.

A new sandbox has no PO master data, so every invoice would end as "PO not found". In a sandbox, when the PO master
form has no record for the invoice's PO number, po_match adds one record built from the invoice and then matches as
usual. Rules:

- only tenants whose catalog ``Environment`` is ``sandbox`` (sign-up sandboxes and the sandbox of an App);
- only Master Form PO sources (po_match never calls this for SAP, HANA, QuickBooks or Sage: those are the
  customer's real ERP);
- one record per missing PO number (the write matches on the PO number column, so it never adds a duplicate);
- an invoice without a PO number gets a generated ``AUTO-####`` number;
- the user is told while the run is going (progress messages the web shows as toasts) and on the request
  (``notice``, shown as a banner).
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, Optional

from app.ap_skills.types import ApContext, field_number, field_text

logger = logging.getLogger("orchestrator.ap_po_auto_master")

AUTO_PREFIX = "AUTO-"
SANDBOX = "sandbox"

_CACHE_SECONDS = 300.0
_environment_cache: dict[str, tuple[float, Optional[str]]] = {}

# PO master columns, compared after _norm. Several vendor columns can all be filled (code + name masters).
_VENDOR_COL_NORMS = ("suppliername", "vendorname", "supplier", "vendor")
# First match wins: a PO Amount column before a generic Total / Amount, Gross Amount last.
_AMOUNT_COL_NORMS = ("poamount", "total", "amount", "grossamount")
_CURRENCY_COL_NORMS = ("currency",)
_DATE_COL_NORMS = ("podate", "documentdate", "date")
_LINE_GRID_COL_NORMS = ("polineitem", "polineitems", "podetail", "lineitems", "lineitem")

# Invoice line field -> PO grid column names (compared after _norm). Same vocabulary as form_lines._SEMANTIC.
_LINE_COLUMNS: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("item_no", "Item No", ("itemno", "partnumber", "materialid", "sku", "item")),
    ("description", "Description", ("description", "itemdescription", "materialdescription")),
    ("qty", "Quantity", ("quantity", "qty", "orderquantity")),
    ("uom", "UOM", ("uom", "unitofmeasure", "unit")),
    ("price", "Unit Price", ("unitprice", "price", "rate", "unitcost", "netprice")),
    ("amount", "Amount", ("amount", "lineamount", "extended", "extprice", "netvalue", "extendedamount")),
)


def _norm(value: Any) -> str:
    return "".join(ch for ch in str(value or "").lower() if ch.isalnum())


def clear_cache() -> None:
    _environment_cache.clear()


async def tenant_environment(tenant_id: str) -> Optional[str]:
    """The tenant's catalog Environment (``live`` / ``sandbox``), cached for a few minutes. None when unknown."""
    tid = str(tenant_id or "").strip().lower()
    if not tid:
        return None
    now = time.monotonic()
    cached = _environment_cache.get(tid)
    if cached and now - cached[0] < _CACHE_SECONDS:
        return cached[1]
    from app.ap_pipeline.resolve import get_catalog_store

    fetch = getattr(get_catalog_store(), "fetch_tenant_environment", None)
    if fetch is None:
        return None
    try:
        environment = await fetch(tid)
    except Exception as exc:  # noqa: BLE001 - unknown means "not a sandbox"
        logger.warning("ap_po_auto_environment_failed", extra={"error_type": type(exc).__name__})
        environment = None
    _environment_cache[tid] = (now, environment)
    return environment


async def can_auto_add(ctx: ApContext, form_id: Optional[str]) -> bool:
    """True only in a sandbox tenant with a PO master form the agent can read and write."""
    if not form_id or ctx.store is None or not hasattr(ctx.store, "ezfb_po_master_layout"):
        return False
    if not hasattr(ctx.ezofis, "upsert_form_entry"):
        return False
    return await tenant_environment(ctx.tenant_id) == SANDBOX


async def next_auto_po_number(ctx: ApContext, form_id: str) -> Optional[str]:
    """``AUTO-0001``, ``AUTO-0002``, ... one more than the highest AUTO number already in the PO master."""
    layout = await ctx.store.ezfb_po_master_layout(tenant_id=ctx.tenant_id, form_id=form_id, auto_prefix=AUTO_PREFIX)
    if not layout or not layout.get("po_columns"):
        return None
    return f"{AUTO_PREFIX}{int(layout.get('highest_auto') or 0) + 1:04d}"


# Progress messages sent while the run is still going. The web turns them into toasts
# (apps/web .../requests/utils/apPoRecordToasts.ts matches these exact texts).
# {po} is po_label(...): "PO 1005" for a bare number, "PO-1001" as is when the number already starts with PO.
PROGRESS_PO_NOT_FOUND = "No purchase order found: {po}"
PROGRESS_PO_GENERATED = "No PO number on this invoice: generated {po}"
PROGRESS_PO_ADDED = "Purchase order added: {po}"
# The request page polls every 5 seconds: keep each message long enough to be seen before the next step's progress.
NOTICE_HOLD_SECONDS = 6.0
_NOTICE_PERCENT = 56


async def announce(ctx: ApContext, template: str, po_number: str) -> None:
    """Report one PO-records progress message now and hold it for one poll. No-op outside a progress run."""
    progress = getattr(ctx, "progress", None)
    if progress is None or not getattr(progress, "enabled", False):
        return
    try:
        await progress.report("EXTRACTING", template.format(po=po_label(po_number)), _NOTICE_PERCENT)
    except Exception as exc:  # noqa: BLE001 - progress is best-effort
        logger.warning("ap_po_auto_progress_failed", extra={"error_type": type(exc).__name__})
        return
    if NOTICE_HOLD_SECONDS > 0:
        await asyncio.sleep(NOTICE_HOLD_SECONDS)


# "PO", "P.O." at the start of the number, followed by a separator or a digit ("PO-1001", "PO 45", "PO1234").
_PO_PREFIX = re.compile(r"^p\.?o\.?(?=[\s#:_.\-]|\d)", re.IGNORECASE)


def po_label(po_number: str) -> str:
    """``PO 1005`` for a bare number; a number that already starts with PO (``PO-1001``) is kept as is."""
    text = str(po_number or "").strip()
    return text if _PO_PREFIX.match(text) else f"PO {text}"


def notice(po_number: str, *, generated: bool) -> str:
    """One-line message for the request (the web also shows it as two toasts)."""
    label = po_label(po_number)
    if generated:
        return (
            f"This invoice has no PO number. We generated {label} and added it to your purchase order "
            "records from this invoice."
        )
    return (
        f"{label} was not in your purchase order records. We added it to your purchase order records "
        "from this invoice."
    )


def _first_column(by_norm: dict[str, str], norms: tuple[str, ...]) -> Optional[str]:
    for norm in norms:
        if norm in by_norm:
            return by_norm[norm]
    return None


def _number(value: Optional[float]) -> Any:
    if value is None:
        return None
    return int(value) if float(value).is_integer() else round(float(value), 4)


def _invoice_amount(invoice: dict[str, Any], *, gross: bool) -> Optional[float]:
    total = field_number(invoice, "total", "amount", "invoice_total", "total_due")
    if not gross:
        return total
    subtotal = field_number(invoice, "subtotal", "sub_total", "net_amount")
    if subtotal is not None:
        return subtotal
    tax = field_number(invoice, "tax", "tax_amount", "vat")
    if total is not None and tax is not None:
        return total - tax
    return total


def encode_lines(invoice: dict[str, Any], controls: Optional[list[dict[str, Any]]] = None) -> list[dict[str, Any]]:
    """Invoice lines as PO grid rows. Keys are the grid columns' jsonIds when the form has them, else plain labels.

    form_lines.decode_form_line_items reads both shapes back.
    """
    lines = invoice.get("line_items") or invoice.get("lines") or []
    if not isinstance(lines, list):
        return []
    json_ids: dict[str, str] = {}
    for control in controls or []:
        if not isinstance(control, dict):
            continue
        json_id = str(control.get("json_id") or control.get("jsonId") or "").strip()
        name = _norm(control.get("name") or control.get("column_name") or control.get("columnName"))
        if not json_id or not name:
            continue
        for key, _label, aliases in _LINE_COLUMNS:
            if key not in json_ids and name in aliases:
                json_ids[key] = json_id
    # jsonIds only when the grid's own columns were found; otherwise labels keep the row readable.
    use_ids = "description" in json_ids and len(json_ids) >= 2
    rows: list[dict[str, Any]] = []
    for line in lines:
        if not isinstance(line, dict):
            continue
        values = {
            "item_no": field_text(line, "item_no", "item_number", "part_number", "sku"),
            "description": field_text(line, "description", "Description", "item", "name"),
            "qty": _number(field_number(line, "qty", "quantity", "Quantity")),
            "uom": field_text(line, "uom", "UOM", "unit"),
            "price": _number(field_number(line, "price", "unit_price", "rate", "Unit Price")),
            "amount": _number(field_number(line, "amount", "line_amount", "total", "Amount")),
        }
        row: dict[str, Any] = {}
        for key, label, _aliases in _LINE_COLUMNS:
            value = values.get(key)
            if value in (None, ""):
                continue
            column = json_ids.get(key) if use_ids else label
            if column:
                row[column] = value
        if row:
            rows.append(row)
    return rows


def build_master_fields(
    invoice: dict[str, Any],
    *,
    po_number: str,
    po_column: str,
    columns: list[str],
    controls: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """One PO master record from the invoice, keyed by the master table's own column names."""
    by_norm: dict[str, str] = {}
    for column in columns or []:
        by_norm.setdefault(_norm(column), column)
    fields: dict[str, Any] = {po_column: po_number}

    vendor = field_text(invoice, "vendor", "supplier", "vendor_name", "supplier_name")
    if vendor:
        for norm in _VENDOR_COL_NORMS:
            if norm in by_norm:
                fields[by_norm[norm]] = vendor

    amount_column = _first_column(by_norm, _AMOUNT_COL_NORMS)
    if amount_column:
        amount = _invoice_amount(invoice, gross=_norm(amount_column) == "grossamount")
        if amount is not None:
            fields[amount_column] = _number(amount)

    currency = field_text(invoice, "currency", "Currency")
    currency_column = _first_column(by_norm, _CURRENCY_COL_NORMS)
    if currency and currency_column:
        fields[currency_column] = currency

    po_date = field_text(invoice, "po_date", "invoice_date", "date")
    date_column = _first_column(by_norm, _DATE_COL_NORMS)
    if po_date and date_column:
        fields[date_column] = po_date

    grid_column = _first_column(by_norm, _LINE_GRID_COL_NORMS)
    rows = encode_lines(invoice, controls)
    if grid_column and rows:
        fields[grid_column] = json.dumps(rows, default=str)
    return fields


def _po_from_invoice(invoice: dict[str, Any], *, po_number: str, form_id: str) -> dict[str, Any]:
    """The record just added, in po_match's PO shape (used only if reading it back fails)."""
    return {
        "po_number": po_number,
        "vendor": field_text(invoice, "vendor", "supplier") or None,
        "total": field_number(invoice, "total", "amount"),
        "currency": field_text(invoice, "currency") or None,
        "lines": [line for line in (invoice.get("line_items") or []) if isinstance(line, dict)],
        "source": "form",
        "form_id": form_id,
    }


async def add_po_from_invoice(
    ctx: ApContext,
    invoice: dict[str, Any],
    *,
    form_id: str,
    po_number: str,
) -> Optional[dict[str, Any]]:
    """Add the invoice's PO to the PO master form and return it as a PO. None when nothing was written."""
    layout = await ctx.store.ezfb_po_master_layout(tenant_id=ctx.tenant_id, form_id=form_id, auto_prefix=AUTO_PREFIX)
    po_columns = (layout or {}).get("po_columns") or []
    if not po_columns:
        logger.info("ap_po_auto_skipped", extra={"reason": "no_po_number_column", "form_id": form_id})
        return None
    controls: list[dict[str, Any]] = []
    if hasattr(ctx.store, "fetch_form_controls"):
        try:
            controls = await ctx.store.fetch_form_controls(tenant_id=ctx.tenant_id, form_id=form_id) or []
        except Exception:  # noqa: BLE001 - labels still work without the grid jsonIds
            controls = []
    fields = build_master_fields(
        invoice,
        po_number=po_number,
        po_column=po_columns[0],
        columns=list(layout.get("columns") or []),
        controls=controls,
    )
    saved = await ctx.ezofis.upsert_form_entry(
        tenant_id=ctx.tenant_id,
        form_id=form_id,
        fields=fields,
        match_column=po_columns[0],
        match_value=po_number,
    )
    if not saved:
        return None
    logger.info(
        "ap_po_auto_added",
        extra={"form_id": form_id, "po_number": po_number, "columns": sorted(fields)[:20]},
    )
    po = None
    if hasattr(ctx.store, "lookup_ezfb_po"):
        try:
            po = await ctx.store.lookup_ezfb_po(tenant_id=ctx.tenant_id, form_id=form_id, po_number=po_number)
        except Exception:  # noqa: BLE001 - fall back to the record we sent
            po = None
    return po or _po_from_invoice(invoice, po_number=po_number, form_id=form_id)
