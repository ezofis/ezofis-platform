"""The suggested "## KPI cards" brief becomes those cards only, and no card shows a wrong figure."""

from datetime import date

from app.dashboard.analyzer import analyze_prompt_heuristic
from app.dashboard.propose import _bind_widget_columns
from app.dashboard.widgets import _hydrate_kpi_spec, parse_amount

BRIEF = """# QA Retest Docs Analytics Dashboard

## Business context
- Status is not populated, so the dashboard should focus on document counts.

## KPI cards
- Total retest documents
- Active employees represented
- Documents per employee, average
- Most documented employee
- PDF share of all documents
- Other file types count

## Charts
- Bar chart: document count by employee.
- Donut chart: file type mix.
- Ranked table: employees sorted by document count.
- Trend line: document volume over time, if a date field becomes available later.

## Filters
- Employee
- File type

## Exceptions and follow-up
- Flag employees with no retest documents on file.
"""


def test_cards_and_charts_come_only_from_their_own_sections():
    spec = analyze_prompt_heuristic(BRIEF, {"repository_name": "QA Retest Docs"}, ["EmployeeID", "file_type"])
    assert [k["metric"] for k in spec["kpis"]] == [
        "Total retest documents", "Active employees represented", "Documents per employee, average",
        "Most documented employee", "PDF share of all documents", "Other file types count",
    ]
    assert [c["type"] for c in spec["charts"]] == ["bar", "donut", "line"]
    assert not any(c["title"].startswith(("-", "#")) for c in spec["charts"])


def test_identifiers_are_not_numbers():
    for text in ("EMP-100", "PO 7781", "INV-2026-6001", "REQ-2", "2026-12-29"):
        assert parse_amount(text) is None, text


def test_amounts_still_read():
    for text, value in (
        ("1582.00", 1582.0), ("$1,582.50", 1582.5), ("CAD 1,582", 1582.0), ("1582 USD", 1582.0),
        ("-$5", -5.0), ("$-5", -5.0), ("(1,200.00)", -1200.0), ("Rs. 450", 450.0), ("12%", 12.0), ("3 days", 3.0),
    ):
        assert parse_amount(text) == value, text


def test_a_plain_count_is_not_shown_for_a_share():
    rows = [{"file_type": "application/pdf"}]
    for label in ("PDF share of all documents", "Other file types count", "Documents per employee"):
        assert _hydrate_kpi_spec(rows, {"label": label, "agg": "count"}, date(2026, 12, 30))["value"] is None, label
    assert _hydrate_kpi_spec(rows, {"label": "Total retest documents", "agg": "count"}, date(2026, 12, 30))["value"] == 1


def test_by_employee_means_the_employee_id_column():
    columns = ["file_type", "id", "EmployeeID"]
    charts = [{"title": "Document Count By Employee", "type": "bar", "columns": {"group": "file_type"}}]
    kpis = [{"label": "Active employees represented", "agg": "distinct", "columns": {}}]
    _bind_widget_columns(kpis, charts, [], columns)
    assert charts[0]["columns"]["group"] == "EmployeeID"
    assert kpis[0]["columns"]["value"] == "EmployeeID"


def test_no_number_to_average_shows_no_figure():
    rows = [{"id": 7, "EmployeeID": "EMP-100"}]
    for agg, column in (("avg", "id"), ("avg", "EmployeeID"), ("max", "EmployeeID")):
        spec = {"label": "Average", "agg": agg, "columns": {"value": column}}
        assert _hydrate_kpi_spec(rows, spec, date(2026, 12, 30))["value"] is None, (agg, column)
