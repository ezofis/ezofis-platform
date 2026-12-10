"""The two checks that ask about the run itself: was the whole document read, and are the named items addressed."""
from app.agent_builder.builtin import builtin_definition_dict
from app.agent_builder.checks_model import compile_builder
from app.agent_builder.run_facts import RunFacts, parse_terms, unaddressed, unread

DOCS = {"spec": {"pages": [{"page": 12, "text": "Install new guide shoe assemblies."},
                           {"page": 14, "text": "Install new GAL hoistway door equipment."},
                           {"page": 17, "text": "Install new heavy-duty Wittur SGV Supra Linear Door\nOperator."}]}}
TERMS = ["door_operator: door operator", "detector: door detector | light curtain"]


def facts(read=frozenset({12, 14, 17}), by_reference=frozenset({"spec"})):
    return RunFacts(DOCS, set(by_reference), {"spec": set(read)} if read is not None else {})


def test_unread_pages():
    assert unread(facts()) == []
    assert unread(facts(read={12, 14})) == ["spec page 17"]
    assert unread(facts(read=None)) == ["spec (not read at all)"]
    assert unread(facts(read=None, by_reference=frozenset())) == []  # included in the prompt, so already seen


def test_terms_match_over_line_breaks_hyphens_and_plurals_but_not_inside_words():
    [(name, pattern)] = parse_terms(["door_operator: door operator"])
    assert name == "door_operator" and all(pattern.search(t) for t in ("Door\nOperator", "door-operators"))
    assert not pattern.search("indoor operator")


def test_a_name_is_addressed_by_matching_it_or_ruling_it_out_with_a_page_that_names_it():
    lines = unaddressed(facts(), TERMS, [], [])
    assert len(lines) == 1 and lines[0].startswith("door_operator: spec page 17:") and "SGV Supra Linear Door Operator" in lines[0]
    assert unaddressed(facts(), TERMS, [{"category": "door_operator"}], []) == []
    elsewhere = {"item": "door operator", "reason": "not requested", "evidence": {"doc_id": "spec", "page": 14, "quote": "hoistway door equipment"}}
    assert unaddressed(facts(), TERMS, [], [elsewhere])
    there = {**elsewhere, "evidence": {"doc_id": "spec", "page": 17, "quote": "Door Operator"}}
    assert unaddressed(facts(), TERMS, [], [there]) == []


def test_the_shipped_qualify_checks_are_what_their_plain_form_compiles_to():
    shipped = {v["id"]: v for v in builtin_definition_dict("ftl-qualify")["validators"]}
    for check_id in ("FTL-READ-ALL", "FTL-MENTIONS", "FTL-NEWCON-MODERN"):
        check = shipped[check_id]
        compiled = compile_builder(check["builder"])
        assert (compiled["when"], compiled["expect"]) == (check["when"], check["expect"])
