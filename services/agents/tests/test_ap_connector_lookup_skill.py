"""A QuickBooks / Sage PO source always runs its lookup skill right before po_match."""
from app.ap_skills.planner import ensure_connector_po_lookup

DEFAULT = ["extract_invoice", "po_match", "duplicate_detect", "vendor_validate", "backorder_detect",
           "finalize_decision", "workflow_move_next"]


def test_quickbooks_master_source_adds_the_lookup_before_po_match():
    out = ensure_connector_po_lookup(DEFAULT, document_job={"master_source": "QuickBooks"})
    assert out[:3] == ["extract_invoice", "po_lookup_quickbooks", "po_match"]
    assert DEFAULT[1] == "po_match", "the input list is not changed"


def test_quickbooks_resource_or_threshold_also_counts():
    assert "po_lookup_quickbooks" in ensure_connector_po_lookup(DEFAULT, document_job={"resource": "QUICKBOOKS"})
    assert "po_lookup_quickbooks" in ensure_connector_po_lookup(DEFAULT, thresholds={"po_resource": "qb"})


def test_sage_adds_its_own_lookup():
    out = ensure_connector_po_lookup(DEFAULT, document_job={"resource": "SAGE"})
    assert out.index("po_lookup_sage") == out.index("po_match") - 1


def test_already_listed_is_not_added_twice():
    skills = ["extract_invoice", "po_lookup_quickbooks", "po_match"]
    assert ensure_connector_po_lookup(skills, document_job={"master_source": "QuickBooks"}) == skills


def test_master_form_and_sap_runs_are_unchanged():
    assert ensure_connector_po_lookup(DEFAULT, document_job={"master_source": "InternalForm"}) == DEFAULT
    assert ensure_connector_po_lookup(DEFAULT, document_job={"resource": "SAP"}) == DEFAULT
    assert ensure_connector_po_lookup(DEFAULT, document_job={}) == DEFAULT


def test_no_po_match_means_nothing_to_add():
    assert ensure_connector_po_lookup(["extract_invoice"], document_job={"resource": "QUICKBOOKS"}) == ["extract_invoice"]
