"""Old AP agent copies label a PO from QuickBooks/Xero as "EZOFIS DB"; submit_output names the real system (name_po_system)."""
from types import SimpleNamespace

from app.agent_builder.tools.builtin import name_po_system


def ctx(*calls):
    return SimpleNamespace(tool_results={"find_record": list(calls)})


def call(source="po_master", found=True, system="Xero"):
    result = {"source": source, "found": found, "records": []}
    if system is not None:
        result["system"] = system
    return {"arguments": {"source": source}, "result": result}


def out(label="EZOFIS DB"):
    return {"ap_result": {"decision": "Matched", "source_type": label}, "other": 1}


def test_an_old_copy_names_the_system_the_po_came_from():
    got = name_po_system(out(), ctx(call(found=False, system="QuickBooks"), call(system="Xero")))
    assert got["ap_result"] == {"decision": "Matched", "source_type": "Xero"} and got["other"] == 1


def test_nothing_changes_without_a_connected_po():
    for calls in [(), (call(system=None),), (call(found=False),), (call(source="vendor_master"),)]:
        assert name_po_system(out(), ctx(*calls)) == out()


def test_a_label_already_computed_is_kept():
    for label in ["QuickBooks", "Not validated"]:
        assert name_po_system(out(label), ctx(call())) == out(label)
    assert name_po_system({"x": 1}, ctx(call())) == {"x": 1}
