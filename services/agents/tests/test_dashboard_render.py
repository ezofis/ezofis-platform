"""The dashboard page shows real figures only: nothing made up when data is missing."""

import asyncio
import json
import re

from app.dashboard import requests_source
from app.dashboard.insights import generate_insights
from app.dashboard.render import render_dashboard_html
from app.dashboard.widgets import load_data


def _row(no, status, waiting_long="No", days=None, approver=None, submitter="Asha", created="2026-12-01T09:00:00"):
    return {
        "request_no": no, "status": status, "current_stage": "Verifier", "waiting_approver": approver,
        "waiting_age": "0-3 days" if status == "Waiting" else None, "waiting_over_3_days": waiting_long,
        "submitted_by": submitter, "created_at": created, "decided_at": None, "days_to_decision": days,
    }


ROWS = [
    _row("REQ-1", "Waiting", "Yes", approver="Ravi"),
    _row("REQ-2", "Waiting", approver="Ravi", submitter="Meena"),
    _row("REQ-3", "Waiting", approver="Kumar"),
    _row("REQ-4", "Approved", days=2.0, created="2026-11-05T09:00:00"),
    _row("REQ-5", "Rejected", days=1.0),
]


def _dashboard(rows):
    kpis, charts = requests_source.widgets()
    data = load_data(data_requirements={}, rows=rows, columns=list(requests_source.COLUMNS), kpis=kpis, charts=charts)
    return {"title": "Document Approval dashboard", "kpis": kpis, "charts": charts, "data": data, "insights": []}


def _page(rows):
    return render_dashboard_html(_dashboard(rows), rows=rows)


def _cards(page):
    return re.findall(r'<div class="kpi-value">(.*?)</div>', page.split("const DATA")[0])


def _payload(page):
    return json.loads(re.search(r"const DATA = (.*?);\n", page).group(1))


def test_cards_show_the_server_figures():
    # total, waiting, approved, rejected, average days, waiting over 3 days
    assert _cards(_page(ROWS)) == ["5", "3", "1", "1", "1.5", "1"]


def test_charts_carry_their_own_grouping():
    series = _payload(_page(ROWS))["chartSeries"]
    assert series["waiting_approver"] == {"labels": ["Ravi", "Kumar"], "values": [2.0, 1.0]}
    assert series["by_month"]["labels"] == ["Nov 2026", "Dec 2026"]


def test_no_data_shows_no_data():
    page = _page([])
    assert _payload(page)["rows"] == []
    assert _cards(page) == ["0", "0", "0", "0", "—", "0"]
    for made_up in ("REQUEST_NO-1001", "REC-1001", "#101", "Conversion rate improved", "vs last period"):
        assert made_up not in page


def test_no_trend_without_two_months_to_compare():
    assert 'class="delta' not in _page(ROWS).split("const DATA")[0]


def test_no_rows_means_no_insights_and_no_model_call():
    kpis, charts = requests_source.widgets()
    out = asyncio.run(generate_insights(repository_name="x", kpis=kpis, charts=charts, data={"row_count": 0}))
    assert out == []
