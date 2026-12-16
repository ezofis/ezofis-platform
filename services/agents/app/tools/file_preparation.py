"""File Preparation tool — renames the document and the invoice JSON to the unique ref.

Produces up to two files: `{ref}{ext}` (the document, when given) and `{ref}.json`.
The JSON is the client format (see `ftp_json`) for both the processed and the unprocessed folder.
"""
from __future__ import annotations

import json
import mimetypes
import posixpath
from typing import Any, Optional

from app.tools.invoice_mapping import remark as _remark, safe_name
from app.tools.invoice_scorer import invoice_parts

TOOL_ID = "file_preparation"
DEFAULT_EXTENSION = ".pdf"

# The client's field order. The extraction is read back from a jsonb column, which sorts keys by length,
# so the file puts them back in this order. Fields not listed keep their place after these.
HEADER_ORDER = (
    "Document Type", "FID number", "Company Name", "Company Address",
    "BuyerName Billto", "BuyerAddress Billto", "BuyerName Shipto", "BuyerAddress Shipto",
    "invoice No", "invoice Date", "Due Date", "purchase_order_number", "purchase_order_Date",
    "Delivery Doc No", "Delivery Doc Date", "Currency", "Taxable Amount", "Tax Amount",
    "discount", "Charge", "Round Off", "Grand Total", "Payment Terms", "Notes_Remarks",
    "Bank Account Name", "bank Account No", "Bank Name",
)
LINE_ORDER = (
    "lineNo", "Item Number", "Item description", "quantity", "UOM",
    "Rate", "Rate Per", "Discount Amt", "Discount %", "Line Amount",
)


def _in_order(row: Any, order: tuple[str, ...]) -> dict[str, Any]:
    """`row` with the keys in `order` first (when present), then any other keys as they were."""
    source = row if isinstance(row, dict) else {}
    out = {key: source[key] for key in order if key in source}
    out.update((key, value) for key, value in source.items() if key not in out)
    return out


def unique_ref(
    *,
    remarks: Optional[dict[str, Any]] = None,
    source_name: Optional[str] = None,
    instance_id: Optional[str] = None,
) -> str:
    """remarks "unique ref no", else the source file name without extension, else instance id."""
    name = posixpath.basename((source_name or "").replace("\\", "/"))
    ref = (
        _remark(remarks, "unique ref no", "unique_ref_no", "uniqueRefNo")
        or (posixpath.splitext(name)[0] if name else None)
        or instance_id
        or "document"
    )
    return safe_name(str(ref))


def ftp_json(
    ocr_json: dict[str, Any],
    *,
    remarks: Optional[dict[str, Any]],
    ref: str,
    source_name: str,
) -> dict[str, Any]:
    """The JSON file uploaded next to the document (client format):

    {"OCRresult": {"invoice_header": {...}, "line_items": [...]}, "unique_ref_no", "Email_from",
    "Email_subject", "received_filename"}. The OCR result is passed on exactly as the OCR agent returned it
    (all its fields, no renaming). `unique_ref_no` is the request number.
    """
    header, items = invoice_parts(ocr_json)
    return {
        "OCRresult": {
            "invoice_header": _in_order(header, HEADER_ORDER),
            "line_items": [_in_order(item, LINE_ORDER) if isinstance(item, dict) else item for item in items],
        },
        "unique_ref_no": _remark(remarks, "Request No", "request_no", "requestNo") or ref,
        "Email_from": _remark(remarks, "From", "emailFrom", "Email_from"),
        "Email_subject": _remark(remarks, "Email_Subject", "emailSubject", "Subject", "Email_subject"),
        "received_filename": _remark(remarks, "Received Filename", "received_filename") or source_name or None,
    }


def _extension(source_name: str, content_type: Optional[str]) -> str:
    ext = posixpath.splitext(source_name)[1].lower()
    if ext:
        return ext
    guessed = mimetypes.guess_extension((content_type or "").split(";")[0].strip()) if content_type else None
    return guessed or DEFAULT_EXTENSION


def prepare_files(
    ocr_json: Optional[dict[str, Any]],
    *,
    valid: bool,
    null_ratio: float = 0.0,
    file_bytes: Optional[bytes] = None,
    filename: Optional[str] = None,
    content_type: Optional[str] = None,
    remarks: Optional[dict[str, Any]] = None,
    filepath: Optional[str] = None,
    tenant_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    repository_id: Optional[str] = None,
    instance_id: Optional[str] = None,
    env_type: Optional[str] = None,
    document_type: Optional[str] = None,
    model_display: Optional[str] = None,
) -> dict[str, Any]:
    """Returns {tool, status, valid, unique_ref, files, json, error}. Never raises.

    A missing/empty extraction is written as `{}` (it scores as not valid).

    `files` is [{name, content_type, size, data}] — `data` holds the bytes for the
    Folder Mover; strip it before returning over HTTP.
    """
    ocr_json = ocr_json if isinstance(ocr_json, dict) else {}
    source_name = posixpath.basename((filepath or filename or "").replace("\\", "/"))
    ref = unique_ref(remarks=remarks, source_name=source_name, instance_id=instance_id)
    # Same shape for the processed and the unprocessed folder.
    content = ftp_json(ocr_json, remarks=remarks, ref=ref, source_name=source_name)
    json_bytes = json.dumps(content, ensure_ascii=False, indent=2).encode("utf-8")

    files: list[dict[str, Any]] = []
    if file_bytes:
        doc_type = content_type or mimetypes.guess_type(source_name)[0] or "application/octet-stream"
        files.append(
            {
                "name": f"{ref}{_extension(source_name, content_type)}",
                "content_type": doc_type,
                "size": len(file_bytes),
                "data": file_bytes,
            }
        )
    files.append({"name": f"{ref}.json", "content_type": "application/json", "size": len(json_bytes), "data": json_bytes})
    return {
        "tool": TOOL_ID,
        "status": "SUCCEEDED",
        "valid": valid,
        "unique_ref": ref,
        "files": files,
        "json": content,
        "error": None,
    }
