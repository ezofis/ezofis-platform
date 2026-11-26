"""Back-order line pairing when descriptions do not match: by item / part number, then by quantity and unit price."""
from app.ap_skills.backorder_detect import _pair_unmatched_lines


def test_description_matches_are_kept():
    po = [{"description": "Router", "qty": 2, "price": 250}]
    inv = [{"description": "Router", "qty": 2, "price": 250}]
    assert _pair_unmatched_lines(po, inv, [0]) == [0]


def test_unmatched_po_line_pairs_by_item_number():
    po = [{"description": "Safety Barrier System", "item_no": "ICP-1001", "qty": 6, "price": 254}]
    inv = [{"description": "CHAMPION INDUSTRIAL TEST", "item_no": "ICP1001", "qty": 6, "price": 254}]
    assert _pair_unmatched_lines(po, inv, [None]) == [0]


def test_unmatched_po_line_pairs_by_quantity_and_price():
    po = [
        {"description": "Safety Barrier System", "qty": 6, "price": 254},
        {"description": "Emergency Lighting Kit", "qty": 9, "price": 270},
    ]
    inv = [
        {"description": "Power Distribution Unit", "qty": 9, "price": 270.0},
        {"description": "Industrial Control Panel", "qty": 6, "price": 254.0},
    ]
    assert _pair_unmatched_lines(po, inv, [None, None]) == [1, 0]


def test_an_invoice_line_is_used_once():
    po = [
        {"description": "A", "qty": 3, "price": 10},
        {"description": "B", "qty": 3, "price": 10},
    ]
    inv = [{"description": "X", "qty": 3, "price": 10}]
    assert _pair_unmatched_lines(po, inv, [None, None]) == [0, None]


def test_no_pair_when_quantity_differs_so_a_real_short_ship_stays_visible():
    po = [{"description": "Bracket", "qty": 9, "price": 39}]
    inv = [{"description": "Other text", "qty": 5, "price": 39}]
    assert _pair_unmatched_lines(po, inv, [None]) == [None]
