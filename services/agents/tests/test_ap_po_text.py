"""AP messages write a PO number once: "PO-1001 found.", never "PO PO-1001 found."."""
import pytest

from app.ap_skills import po_auto_master
from app.ap_skills.po_text import po_label


@pytest.mark.parametrize(
    "po_number, label",
    [
        ("4500123", "PO 4500123"),
        ("PO-1001", "PO-1001"),
        ("po 1001", "po 1001"),
        ("P.O. 77", "P.O. 77"),
        ("PO#55", "PO#55"),
        ("POLAR-9", "PO POLAR-9"),
        (4500069456, "PO 4500069456"),
        ("  PO-7  ", "PO-7"),
    ],
)
def test_po_label(po_number, label):
    assert po_label(po_number) == label


def test_sandbox_messages_use_the_shared_rule():
    assert po_auto_master.po_label is po_label
    assert "PO PO" not in po_auto_master.notice("PO-1001", generated=False)


@pytest.mark.parametrize(
    "template",
    [
        "{} found.",
        "{} was not found.",
        "QuickBooks {} not found.",
        "Sage {} found.",
        "SAP {} found (source=x).",
    ],
)
def test_connector_style_messages_never_say_po_po(template):
    assert "PO PO" not in template.format(po_label("PO-1001"))
