"""A workflow step may point the PO master at a connected system: ``record_sources: {"po_master": "connector:<id>"}``."""
import pytest

from app.agent_builder.builtin import builtin_definition
from app.agent_builder.overrides import apply_overrides, validate_overrides

CONNECTION = "11111111-2222-3333-4444-555555555555"


def test_the_po_master_is_read_live_from_the_connection():
    d = builtin_definition("ap-invoice")
    got = validate_overrides(d, {"record_sources": {"po_master": f" Connector:{CONNECTION.upper()} "}})
    assert got == {"record_sources": {"po_master": f"connector:{CONNECTION}"}}

    run = apply_overrides(d, got)
    po = {r.name: r for r in run.records}["po_master"]
    assert (po.connector_id, po.entity, po.key_fields) == (CONNECTION, "purchase_order", ["PO Number"])
    assert po.form is None and po.form_id is None and po.table_id is None and po.lookup_table is None
    assert "`po_master` is read live" in run.instructions


@pytest.mark.parametrize("bad", ["connector:", "connector:quickbooks"])
def test_a_bad_connection_id_is_refused(bad):
    with pytest.raises(ValueError, match="connector:<connection id>"):
        validate_overrides(builtin_definition("ap-invoice"), {"record_sources": {"po_master": bad}})


def test_only_the_po_master_can_be_read_from_a_connection():
    with pytest.raises(ValueError, match="cannot be read from a connected system"):
        validate_overrides(builtin_definition("ap-invoice"), {"record_sources": {"vendor_master": f"connector:{CONNECTION}"}})
