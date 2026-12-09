"""FTL Qualify: a disqualify is held until the documents have been read and the products they name are addressed."""
from app.agent_builder.disqualify_gate import check

DOCS = {"spec": {"pages": [{"page": 12, "text": "Install new guide shoe assemblies."},
                           {"page": 14, "text": "Install new GAL hoistway door equipment."},
                           {"page": 17, "text": "Install new heavy-duty Wittur SGV Supra Linear Door\nOperator."}]}}
NO = {"decision": "disqualify", "project_type": "modernization", "matched_items": [], "excluded_items": []}


def ids(output, *, read=frozenset({12, 14, 17}), agent="ftl-qualify", by_reference=frozenset({"spec"})):
    return [e["id"] for e in check(agent, output, DOCS, set(by_reference), {"spec": set(read)} if read is not None else {})]


def test_unread_pages_and_unaddressed_products_are_both_reported():
    errors = check("ftl-qualify", NO, DOCS, {"spec"}, {"spec": {12, 14}})
    assert [e["id"] for e in errors] == ["READ-ALL", "PRODUCT-MENTIONS"]
    assert "spec page 17" in errors[0]["message"]
    assert "door_operator: spec page 17" in errors[1]["message"] and "SGV Supra Linear Door Operator" in errors[1]["message"]
    assert ids(NO, read=None) == ["READ-ALL", "PRODUCT-MENTIONS"]
    assert ids(NO, read=None, by_reference=frozenset()) == ["PRODUCT-MENTIONS"]  # included in the prompt, so already seen


def test_a_product_is_addressed_by_matching_it_or_excluding_it_with_the_page_that_names_it():
    assert ids(NO) == ["PRODUCT-MENTIONS"]
    assert ids({**NO, "matched_items": [{"category": "door_operator"}]}) == []
    elsewhere = {"item": "door operator", "reason": "not requested", "evidence": {"doc_id": "spec", "page": 14, "quote": "hoistway door equipment"}}
    assert ids({**NO, "excluded_items": [elsewhere]}) == ["PRODUCT-MENTIONS"]
    there = {"item": "door operator", "reason": "other unit", "evidence": {"doc_id": "spec", "page": 17, "quote": "Door Operator"}}
    assert ids({**NO, "excluded_items": [there]}) == []


def test_only_a_qualify_agent_disqualify_that_is_not_new_construction_is_held():
    assert ids({**NO, "decision": "needs_review"}, read=None) == []
    assert ids({**NO, "project_type": "new_construction"}, read=None) == []
    assert ids(NO, read=None, agent="ftl-quote") == []
