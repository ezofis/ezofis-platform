"""Dashboard numbers come from each widget's own column and aggregation (no guesses)."""
from datetime import date

from app.dashboard.widgets import (
    hydrate_from_spec,
    parse_amount,
    rebind_numeric_value_columns,
)

ROWS = [
    {"InvoiceNo": "INV-2026-7001", "InvoiceAmount": "1,000.50", "Supplier": "Apex", "InvoiceDate": "2026-09-03"},
    {"InvoiceNo": "INV-2026-7002", "InvoiceAmount": "2,000.00", "Supplier": "Apex", "InvoiceDate": "2026-10-04"},
    {"InvoiceNo": "INV-2026-7003", "InvoiceAmount": "500", "Supplier": "Bluepeak", "InvoiceDate": "2026-10-20"},
    {"InvoiceNo": "INV-2026-7004", "InvoiceAmount": None, "Supplier": None, "InvoiceDate": None},
]


def test_invoice_numbers_are_not_amounts():
    assert parse_amount("INV-2026-7002") is None
    assert parse_amount("$5,203.65") == 5203.65
    assert parse_amount("5,203.65 CAD") == 5203.65


def test_sum_over_a_text_column_uses_the_amount_column():
    kpis = [{"id": "invoice_totals", "agg": "sum", "columns": {"value": "InvoiceNo"}, "data_field": "InvoiceNo"}]
    rebind_numeric_value_columns(kpis, ROWS)
    assert kpis[0]["columns"]["value"] == "InvoiceAmount"
    data = hydrate_from_spec(rows=ROWS, kpis=kpis, charts=[], today=date(2026, 11, 5))
    assert data["kpis"]["invoice_totals"]["value"] == 3500.5


def test_vendor_chart_sums_amounts_per_vendor_and_skips_blanks():
    charts = [{"id": "by_vendor", "type": "bar", "agg": "sum", "columns": {"group": "Supplier", "value": "InvoiceAmount"}}]
    data = hydrate_from_spec(rows=ROWS, kpis=[], charts=charts, today=date(2026, 11, 5))
    chart = data["charts"]["by_vendor"]
    assert chart["categories"] == ["Apex", "Bluepeak"]
    assert chart["values"] == [3000.5, 500.0]


def test_date_grouping_is_by_month():
    charts = [{"id": "monthly", "type": "line", "agg": "count", "columns": {"group": "InvoiceDate"}}]
    data = hydrate_from_spec(rows=ROWS, kpis=[], charts=charts, today=date(2026, 11, 5))
    assert data["charts"]["monthly"]["categories"] == ["Sep 2026", "Oct 2026"]
    assert data["charts"]["monthly"]["values"] == [1.0, 2.0]
