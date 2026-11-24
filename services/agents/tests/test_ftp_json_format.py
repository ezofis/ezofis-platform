"""The JSON file the FTP agent uploads next to the document: the client format only."""
from app.tools.file_preparation import prepare_files

REMARKS = {
    "unique ref no": "20261124_105936_MJB-61",
    "Request No": "MJB-61",
    "From": "ap@example.com",
    "Email_Subject": "Invoice 9969197-1",
    "Received Filename": "9969197_1_invoice.pdf",
}

OCR = {
    "invoice_header": {
        "Document Type": "Invoice",
        "Company Name": "Example Logistics, Inc.",
        "invoice No": "9969197-1",
        "PO No.": "1090732",
        "Invoice Total (net)": "2250.00",
        "Bank Name": None,
    },
    "line_items": [{"lineNo": "1", "Item description": "Prime Board", "Line Amount": "2250.00"}],
}


def test_json_is_the_client_format_with_the_full_ocr_result():
    result = prepare_files(OCR, valid=True, file_bytes=b"%PDF", filename="9969197_1_invoice.pdf", remarks=REMARKS)

    assert result["json"] == {
        "OCRresult": {"invoice_header": OCR["invoice_header"], "line_items": OCR["line_items"]},
        "unique_ref_no": "MJB-61",
        "Email_from": "ap@example.com",
        "Email_subject": "Invoice 9969197-1",
        "received_filename": "9969197_1_invoice.pdf",
    }
    assert [f["name"] for f in result["files"]] == ["20261124_105936_MJB-61.pdf", "20261124_105936_MJB-61.json"]


def test_unprocessed_files_use_the_same_format():
    result = prepare_files({}, valid=False, filename="letter.pdf", remarks=REMARKS)

    assert result["json"]["OCRresult"] == {"invoice_header": {}, "line_items": []}
    assert result["json"]["unique_ref_no"] == "MJB-61"
