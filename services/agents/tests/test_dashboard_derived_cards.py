from datetime import date

from app.dashboard.propose import _normalize_kpis
from app.dashboard.widgets import _hydrate_kpi_spec

ROWS = [
    {"EmployeeID": "EMP-1", "DocumentDate": "2026-01-05", "file_type": "pdf", "created_at_utc": "2026-12-30"},
    {"EmployeeID": "EMP-1", "DocumentDate": "2026-03-09", "file_type": "pdf", "created_at_utc": "2026-12-30"},
    {"EmployeeID": "EMP-2", "DocumentDate": "2026-12-02", "file_type": "png", "created_at_utc": "2026-12-30"},
]


def _value(label, rows=ROWS):
    return _hydrate_kpi_spec(rows, {"label": label, "agg": "count"}, date(2026, 12, 30))


def test_dated_this_month_counts_the_document_date_not_the_upload():
    assert _value("Documents dated this month")["value"] == 1
    assert _value("Documents dated this month", ROWS[:2])["value"] == 0


def test_oldest_and_newest_document_date():
    assert _value("Oldest document date")["value"] == "2026-01-05"
    assert _value("Newest document date")["value"] == "2026-12-02"


def test_average_per_employee_and_share_by_file_type():
    assert _value("Average documents per employee")["value"] == 1.5
    share = _value("Share of records by file type")
    assert (share["value"], share["unit"]) == (66.7, "% pdf")


def test_blank_when_the_column_is_missing():
    assert _value("Average documents per vendor")["unmeasured"] is True
    assert _value("Oldest document date", [{"EmployeeID": "EMP-1"}])["unmeasured"] is True


def test_format_count_counts_different_formats_not_documents():
    assert _value("Document format count")["value"] == 2
    assert _value("Number of file types", ROWS[:2])["value"] == 1
    assert _value("Document format count", [{"EmployeeID": "EMP-1"}])["unmeasured"] is True


def test_top_employee_by_volume_names_the_employee_or_the_tie():
    assert _value("Top employee by document volume")["value"] == "EMP-1 (2)"
    assert _value("Top employee by document volume", ROWS[1:])["value"] == "2 tied (1)"


def test_pdf_and_non_pdf_counts_follow_the_file_type():
    assert _value("PDF document count")["value"] == 2
    assert _value("Non-PDF document count")["value"] == 1
    assert _value("Non-PDF document count", ROWS[:2])["value"] == 0
    assert _value("Image files")["value"] == 1
    assert _value("PDF document count", [{"EmployeeID": "EMP-1"}])["unmeasured"] is True


def test_cards_the_ai_words_itself_are_worked_out():
    assert _value("Active employees with at least one document")["value"] == 2
    assert _value("Highest document count for a single employee")["value"] == 2
    share = _value("PDF document share")
    assert (share["value"], share["unit"]) == (66.7, "%")
    assert _value("Largest document share held by a single employee")["value"] == 66.7


def test_a_long_card_name_is_not_cut_before_it_is_calculated():
    name = "Active employees with at least one document"
    [card] = _normalize_kpis([{"name": name, "agg": "count"}], ["EmployeeID"])
    assert card["label"] == name
    assert _hydrate_kpi_spec(ROWS, card, date(2026, 12, 31))["value"] == 2


def test_date_cards_use_the_date_the_designer_named():
    rows = [
        {"PODate": "2026-05-20", "InvoiceDate": "2026-12-27"},
        {"PODate": "2026-05-20", "InvoiceDate": "2026-05-02"},
    ]
    month = {"label": "Documents dated this month", "agg": "count", "data_field": "InvoiceDate", "columns": {}}
    newest = {"label": "Newest document date", "data_field": "InvoiceDate"}

    assert _hydrate_kpi_spec(rows, month, date(2026, 12, 30))["value"] == 1
    assert _hydrate_kpi_spec(rows, newest, date(2026, 12, 30))["value"] == "2026-12-27"


def test_date_cards_prefer_the_invoice_date_when_the_designer_named_no_date():
    rows = [{"PODate": "2026-05-20", "DueDate": "2027-01-28", "InvoiceDate": "2026-12-27"}]
    month = {"label": "Documents dated this month", "agg": "count", "data_field": "id", "columns": {}}

    assert _hydrate_kpi_spec(rows, month, date(2026, 12, 30))["value"] == 1
