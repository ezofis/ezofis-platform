import pytest
from app.dashboard.render import render_dashboard_html


def test_repository_dropdown_and_enterprise_scoping():
    dashboard = {
        "title": "RFQ Documents",
        "repository_name": "RFQ Documents",
        "message": "Complete lifecycle monitoring",
        "kpis": [
            {"id": "total_rfqs", "label": "Total RFQs", "value": 30},
            {"id": "won_rfqs", "label": "Won RFQs", "value": 10},
        ],
        "charts": [
            {"id": "status_overview", "title": "Status Overview", "type": "bar"},
        ],
        "tables": [
            {"columns": ["rfq_no", "customer", "status", "quote_value"]},
        ],
        "filters": [
            {"id": "equipment", "label": "Equipment", "field": "equipment"},
        ],
        "data": {
            "kpis": {"total_rfqs": {"value": 30}},
            "charts": {"status_overview": {"categories": ["Won", "Lost"], "values": [10, 5]}},
        },
    }

    rows = [
        {"rfq_no": "RFQ-1", "customer": "Acme", "status": "Won", "quote_value": 100, "equipment": "Crane"},
        {"rfq_no": "RFQ-2", "customer": "Beta", "status": "Lost", "quote_value": 50, "equipment": "Pump"},
    ]
    html = render_dashboard_html(dashboard, message="RFQ Process", rows=rows)

    # 1. Check repository name in dataset and header
    assert "RFQ Documents" in html
    assert '"repository": "RFQ Documents"' in html


def test_empty_source_shows_no_made_up_rows_or_numbers():
    dashboard = {
        "title": "Empty",
        "repository_name": "Empty",
        "kpis": [{"id": "total", "label": "Total Amount", "agg": "sum", "columns": {"value": "Amount"}}],
        "charts": [{"id": "by_vendor", "title": "By Vendor", "type": "bar", "columns": {"group": "Supplier"}}],
    }
    html = render_dashboard_html(dashboard, message="x", rows=[])
    assert '"rows": []' in html
    assert "+12%" not in html.split("<script>")[0]
    assert "Conversion rate improved by 14%" not in html
    assert "No insights yet" in html

    # 2. Check filter capabilities in JavaScript
    assert "getRowVal" in html
    assert "getFilteredRows" in html
    assert "resetAllFilters" in html
    assert "Timeframe:" in html
    assert "Status:" in html
    assert "clearFilter" in html
    assert "clearDynFilter" in html


def test_vessel_repository_and_filters():
    dashboard = {
        "title": "Vessel Call Operations",
        "repository_name": "Vessel Call Operations",
        "message": "Port operations intelligence",
        "kpis": [
            {"id": "total_calls", "label": "Total Vessel Calls", "value": 24},
        ],
        "charts": [
            {"id": "port_distribution", "title": "Port Distribution", "type": "bar"},
        ],
    }

    html = render_dashboard_html(dashboard, message="Vessel Calls")

    assert "Vessel Call Operations" in html
    assert "regSearch" in html
    assert "globalSearch" in html
