"""FTL Qualify as data (WP8): the validators that replace the legacy code overrides, one scenario per override, plus runs through the
runner (scripted model, REAL CEL engine). A failing check is repaired or ends in review; nothing overrides the model's answer."""
import json
import re

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import definition_from_dict  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from tests.agent_builder import ftl_support as F  # noqa: E402
from tests.agent_builder.runner_support import MemoryRepo, make_runner, submit  # noqa: E402

V = F.Validate()


# ----------------------------------------------------------------- definition
def test_definition_loads_publishes_cleanly_and_uses_only_implemented_tools():
    d = F.definition()
    assert d.agent == "ftl-qualify" and d.kind == "decide"
    assert [r.name for r in d.rulebooks] == ["ftl-overrides", "ftl-rulebook"]  # ORDER = precedence: the written overrides win
    assert [(r.name, r.kind) for r in d.resources] == [("ftl-price-book", "table")]
    from app.agent_builder.tools import IMPLEMENTED
    assert set(d.tools) <= IMPLEMENTED and "submit_output" in d.tools
    assert check_definition_validators(d, known_rule_ids=set(F.RULE_IDS), known_tables={"ftl-price-book"}) == []
    assert d.model.source == "tenant_default"  # no model picker, no key, no preset in the definition


def test_text_has_no_references_to_legacy_code_backstops_or_other_services():
    d = F.definition()
    text = " ".join([d.instructions, *[s.body for s in d.skills], *[r.body for r in d.rules]])
    for needle in ("in code", "auto_overridden", "_enforce", "search_pricelist", "submit_qualification_decision", "SURVEY_FACTS_JSON", "deterministic", "Estimator"):
        assert needle not in text, needle
    # the decisions of the legacy skill are all there: the five steps and the worked material
    names = [s.name for s in d.skills]
    assert [n for n in names if n.startswith("step-")] == ["step-1-ground-every-item", "step-2-triage", "step-3-door-package-coupling",
                                                          "step-4-qualify-threshold", "step-5-project-type", "step-6-matching-and-output"]
    assert all(s.mode == "on_demand" for s in d.skills if s.name.startswith("step-")) and len(d.rules) == 4 and all(r.mode == "on_demand" for r in d.rules)
    assert "harmonic" in text and "PART 1" in text and "Formula System Power Supply" in text


def test_prompt_is_short_and_states_the_policy_up_front():
    from app.agent_builder.runner.prompt import build_system_prompt

    d = F.definition()
    prompt = build_system_prompt(d, {}, {}, d.output.json_schema)
    assert len(prompt) < 19_500  # raised for the unit-groups fields and paragraph; was about 38,000 with every step and guide always on (16_000 before the message-is-not-a-request line)
    assert sum(len(s.body) for s in d.skills if s.mode == "always") < 3_000
    head = d.instructions
    assert head.index("Default: QUALIFY") < head.index("Decide in this order") < head.index("## How you work")
    assert "needs_review is only for missing or unreadable content" in head
    assert {"load_skill", "load_rule"} <= set(d.tools)
    assert "step-5-project-type" in prompt and "load_skill" in prompt  # the on-demand catalogue is in the prompt
    # no case data in the prompt: no file names, project names or labels of the benchmark
    for needle in ("Monfort", "Bannermount", "Coventry", "Bloor", "Wonderland", "Hurontario", "Guelph", "Telegram Mews"):
        assert needle not in prompt


def test_output_schema_lists_decision_reasons_and_line_references():
    p = F.definition().output.json_schema["properties"]
    assert p["decision"]["enum"] == ["qualify", "disqualify", "needs_review"]
    assert {"matched_items", "excluded_items", "reasons", "rule_ids", "flags", "ai_insight"} <= set(p)
    assert set(p["matched_items"]["items"]["properties"]["evidence"]["required"]) == {"doc_id", "page", "quote"}
    assert set(p["reasons"]["items"]["properties"]["ref"]["required"]) == {"doc_id", "page", "quote"}


def test_every_legacy_override_has_a_validator():
    ids = {v.id for v in F.definition().validators}
    # new construction, unknown type, ambiguous-item threshold, zero items / lone detector, ai_insight clamp, safeties, power supply, catalog ref
    assert {"FTL-NEWCON", "FTL-UNKNOWN", "FTL-THRESHOLD", "FTL-ZERO", "FTL-LONE", "FTL-INSIGHT", "FTL-SAFETY", "FTL-POWER-SUPPLY", "FTL-CATALOG"} <= ids
    assert len(ids) >= 10 and all(re.match(r"^FTL-[A-Z-]+$", i) for i in ids)


# -------------------------------------------------------- a valid output passes
async def test_clean_outputs_pass_for_each_decision():
    assert await V.errors(F.output()) == []
    assert await V.errors(F.output("disqualify", "new_construction")) == []
    assert await V.errors(F.output("needs_review", "unknown")) == []
    assert await V.errors(F.output("disqualify", "modernization", items=[])) == []


# ------------------------------------------------ one scenario per legacy override
async def test_new_construction_must_disqualify_even_with_grounded_items():  # _enforce_new_construction_disqualify
    assert await V.errors(F.output("qualify", "new_construction")) == ["FTL-NEWCON"]
    assert await V.errors(F.output("needs_review", "new_construction")) == ["FTL-NEWCON"]
    assert await V.errors(F.output("disqualify", "new_construction")) == []


async def test_new_construction_needs_a_quote_that_does_not_say_modernization():
    # The shortcut seen on 8 Dec: a "modernization" RFQ with unreadable attachments labelled new_construction to disqualify it.
    assert await V.errors(F.output("disqualify", "new_construction", project_type_evidence=None)) == ["FTL-NEWCON-EVIDENCE"]
    no_proof = F.output("disqualify", "new_construction")
    del no_proof["project_type_evidence"]
    assert await V.errors(no_proof) == ["FTL-NEWCON-EVIDENCE"]
    for quote in ("Please see the tender for the 10 Example Street elevator modernization project",
                  "MODERNISATION OF TWO PASSENGER ELEVATORS"):
        said_modern = F.output("disqualify", "new_construction", project_type_evidence={"doc_id": "email", "page": None, "quote": quote})
        assert await V.errors(said_modern) == ["FTL-NEWCON-EVIDENCE"], quote
    blank_doc = F.output("disqualify", "new_construction", project_type_evidence={**F.NEWCON_EVIDENCE, "doc_id": ""})
    assert await V.errors(blank_doc) == ["FTL-NEWCON-EVIDENCE"]
    assert await V.errors(F.output("disqualify", "new_construction")) == []  # a PART 1 GENERAL quote is proof
    # the other project types do not need it
    assert await V.errors(F.output("qualify", "modernization")) == []
    assert await V.errors(F.output("needs_review", "unknown", project_type_evidence={"doc_id": "email", "page": None, "quote": "modernization"})) == []


def test_instructions_ask_for_proof_of_new_construction():
    text = F.definition().instructions
    assert "project_type_evidence" in text and "never new_construction" in text and "use unknown" in text


async def test_unknown_project_type_settles_the_decision_by_itself():  # _enforce_unknown_project_type_needs_review
    assert await V.errors(F.output("disqualify", "unknown")) == ["FTL-UNKNOWN"]  # grounded item => needs_review
    assert await V.errors(F.output("qualify", "unknown")) == ["FTL-UNKNOWN"]
    assert await V.errors(F.output("needs_review", "unknown")) == []
    # zero grounded items wins over unknown: disqualify, not review
    assert await V.errors(F.output("needs_review", "unknown", items=[])) == ["FTL-UNKNOWN"]
    assert await V.errors(F.output("disqualify", "unknown", items=[])) == []
    # unreadable scans (ftl-q-008 style): zero items because the spec could not be read => review, not disqualify
    assert await V.errors(F.output("disqualify", "unknown", items=[], missing_content=True)) == ["FTL-UNKNOWN"]
    assert await V.errors(F.output("needs_review", "unknown", items=[], missing_content=True)) == []
    assert await V.errors(F.output("needs_review", "unknown", items=[F.item("detector")], missing_content=True)) == []
    # a lone detector counts as zero here too
    assert await V.errors(F.output("needs_review", "unknown", items=[F.item("detector")])) == ["FTL-UNKNOWN"]


async def test_one_ambiguous_independent_item_is_enough_to_qualify():  # _enforce_ambiguous_item_qualify_threshold
    gov = F.item("governor", match="ambiguous")
    assert await V.errors(F.output("needs_review", "modernization", items=[gov])) == ["FTL-THRESHOLD"]
    assert await V.errors(F.output("disqualify", "modernization", items=[gov])) == ["FTL-THRESHOLD"]
    assert await V.errors(F.output("qualify", "modernization", items=[gov])) == []
    # a cleanly matched operator + detector pair also counts
    pair = [F.item("door_operator"), F.item("detector")]
    assert await V.errors(F.output("disqualify", "modernization", items=pair)) == ["FTL-THRESHOLD"]
    assert await V.errors(F.output("qualify", "modernization", items=pair)) == []


async def test_lone_detector_or_operator_cannot_qualify_and_power_supply_does_not_count():  # _enforce_unsupported_operator_lone_detector + Step 3
    both_fail = ["FTL-LONE", "FTL-ZERO"]  # a lone item is zero grounded items: qualify is wrong twice over
    assert await V.errors(F.output("qualify", "modernization", items=[F.item("detector")])) == both_fail
    assert await V.errors(F.output("qualify", "modernization", items=[F.item("door_operator")])) == both_fail
    ps = [F.item("detector"), F.item("power_supply")]
    assert await V.errors(F.output("qualify", "modernization", items=ps)) == both_fail
    assert await V.errors(F.output("qualify", "unknown", items=[F.item("detector")])) == ["FTL-LONE", "FTL-UNKNOWN"]
    assert await V.errors(F.output("disqualify", "modernization", items=ps)) == []  # the confirmed case: disqualify, power supply listed with the detector


async def test_zero_grounded_items_is_a_confident_disqualify_unless_content_is_missing():  # Step 4 mirror case
    assert await V.errors(F.output("needs_review", "modernization", items=[])) == ["FTL-ZERO"]
    assert await V.errors(F.output("needs_review", "modernization", items=[], missing_content=True)) == []
    assert await V.errors(F.output("qualify", "modernization", items=[])) == ["FTL-LONE", "FTL-ZERO"]


async def test_insight_prefix_is_checked_and_length_is_clamped_by_the_platform():  # _fit_inbox_insight
    assert await V.errors(F.output("qualify", ai_insight="Skip — wrong prefix for a qualify")) == ["FTL-INSIGHT"]
    assert await V.errors(F.output("needs_review", "unknown", ai_insight="Review — governor listed, but the scope table says retain.")) == []
    assert await V.errors(F.output(ai_insight="P" * 120)) == ["FTL-INSIGHT"]  # right length, wrong start
    assert await V.errors(F.output(ai_insight="Pursue — " + "x" * 200)) == []  # too long is NOT rejected (models cannot count characters) ...
    assert await V.errors(F.output(ai_insight="Pursue — " + "x" * 500)) == ["FTL-INSIGHT"]  # ... unless absurdly long
    # ... the platform cuts it to the inbox length after validation (computed field), the model's text is not rewritten otherwise
    long = F.output(ai_insight="Pursue — " + "word " * 40)
    fin = await V.v.finalize(long, V.ctx)
    assert len(fin.output["ai_insight"]) == 120 and fin.output["ai_insight"].endswith("...") and fin.output["ai_insight"].startswith("Pursue — word")
    short = F.output()
    assert (await V.v.finalize(short, V.ctx)).output["ai_insight"] == short["ai_insight"]


# ------------------------------------------------------ the quote-alignment checks
async def test_car_safeties_are_ambiguous_and_flagged_for_engineering():
    ok = F.item("car_safety", match="ambiguous")
    assert await V.errors(F.output(items=[ok])) == []
    assert await V.errors(F.output(items=[F.item("car_safety", match="exact")])) == ["RT-014"]  # validators with a rule_id report that rule id
    assert await V.errors(F.output(items=[F.item("car_safety", match="ambiguous", review=False)])) == ["FTL-AMBIGUOUS", "RT-014"]


async def test_power_supply_only_with_a_detector_that_has_no_operator():
    assert await V.errors(F.output("disqualify", items=[F.item("detector"), F.item("power_supply")])) == []
    both = [F.item("door_operator"), F.item("detector"), F.item("power_supply")]
    assert "DET-002" in await V.errors(F.output("qualify", items=both))  # reported under the rule id it enforces
    assert "DET-002" in await V.errors(F.output("disqualify", items=[F.item("power_supply")]))


async def test_catalog_ref_must_be_a_price_book_code_never_invented():
    assert await V.errors(F.output(items=[F.item("roller_guide", ref="WRG_ROLLER_GUIDE_RG100")])) == []
    assert await V.errors(F.output(items=[F.item("roller_guide", ref="WRG_MADE_UP_CODE")])) == ["FTL-CATALOG"]
    assert await V.errors(F.output(items=[F.item("roller_guide", ref="SGV2 clutch + car door lock assemblies")])) == ["FTL-CATALOG"]


async def test_items_need_evidence_and_cited_rules_must_exist():
    assert await V.errors(F.output(items=[F.item(quote="ab")])) == ["FTL-GROUNDED"]  # a quote shorter than 3 characters is no evidence (submit_output also enforces the schema)
    bad = F.item()
    bad["evidence"]["doc_id"] = ""
    assert await V.errors(F.output(items=[bad])) == ["FTL-GROUNDED"]
    assert await V.errors(F.output(rule_ids=["QUAL-001", "DET-002"])) == []
    assert await V.errors(F.output(rule_ids=["QUAL-001", "MADE-UP-9"])) == ["FTL-RULE-IDS"]


# -------------------------------------------------------------- through the runner
async def world():
    repo = MemoryRepo()
    vid = repo.add_agent_version(F.definition().to_dict())
    aid = repo.versions[vid]["agent_id"]
    repo.add_rulebook(aid, "ftl-overrides", [{"rule_key": "DOOR-005", "category": "Car Door", "when_text": "override", "then_text": "override text"}])
    repo.add_rulebook(aid, "ftl-rulebook", [{"rule_key": k, "category": c, "when_text": f"when {k}", "then_text": f"then {k}", "status": "required"} for k, c in F.RULE_IDS.items()])
    repo.add_table(aid, "ftl-price-book", ["code"], F.PRICE_BOOK)
    return repo, vid


INPUTS = {"email": {"subject": "RFQ 10 Example Street"}, "documents": {"email-att1": {"name": "spec.pdf", "pages": [{"page": 3, "text": "Provide new roller guides for car 1"}]}}}


def feedback(request):
    return json.loads(next(m for m in reversed(request.messages) if m["role"] == "tool")["content"])


async def test_publish_check_passes_against_the_real_rule_ids_and_table():
    repo, vid = await world()
    issues = await publish_check(repo, repo.versions[vid])
    assert issues == []


async def test_wrong_new_construction_qualify_is_repaired_with_the_rule_cited():
    repo, vid = await world()

    def second(request):
        fb = feedback(request)
        assert fb["accepted"] is False and [e["id"] for e in fb["errors"]] == ["FTL-NEWCON"]
        assert "New-construction" in fb["errors"][0]["message"]
        return submit(F.output("disqualify", "new_construction"))

    runner, fake = make_runner(repo, [submit(F.output("qualify", "new_construction")), second], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "DISQUALIFY" and env["output"]["decision"] == "disqualify" and fake.calls == 2
    assert [s["kind"] for s in repo.steps[env["run_id"]]].count("repair") == 1


async def test_stubborn_wrong_answer_goes_to_review_and_is_never_replaced_by_a_guess():
    repo, vid = await world()
    wrong = F.output("qualify", "modernization", items=[F.item("detector")])  # the Central-YMCA shape: lone detector
    answers = 1 + F.definition().on_failure.max_repairs  # the first answer and every repair
    runner, _ = make_runner(repo, [submit(wrong)] * answers, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and env["outcome"] == "NEEDS_REVIEW" and env["output"] is None
    assert sorted(w["rule"] for w in env["warnings"]) == ["FTL-LONE", "FTL-ZERO"]
    assert env["review"]["rejected_output"]["decision"] == "qualify"  # shown to the reviewer only, flagged as not accepted


async def test_valid_qualify_runs_with_tools_and_routes():
    repo, vid = await world()
    ok = F.output("qualify", "modernization", items=[F.item("governor", match="ambiguous", ref="OL35-RC")], rule_ids=["QUAL-001", "DOOR-005"])
    script = [tool_turn(("lookup", {"table": "ftl-price-book", "key": "OL35-RC"}), ("search_rules", {"query": "panel adaptor override"})), submit(ok)]
    runner, fake = make_runner(repo, script, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "QUALIFY"
    tool_msgs = [json.loads(m["content"]) for m in fake.requests[1].messages if m["role"] == "tool"]
    assert tool_msgs[0]["found"] is True and tool_msgs[0]["row"]["price_cad"] == 2100.0
    system = fake.requests[0].messages[0]["content"]
    assert "ftl-overrides" in system and "(overrides ftl-overrides)" not in system and "OVERRIDDEN by ftl-overrides" in system  # DOOR-005 in both books
    assert "SAFE-001" in system  # rules whose status is a strength ('required') are in the prompt summary


async def test_written_override_wins_over_the_rule_book_through_get_rule():
    repo, vid = await world()
    d = definition_from_dict(repo.versions[vid]["definition"])
    aid = repo.versions[vid]["agent_id"]
    books = {n: await repo.get_active_rulebook(aid, n) for n in ("ftl-overrides", "ftl-rulebook")}
    ctx = ToolContext(repo=repo, agent_id=aid, definition=d, rulebooks=books)
    got = (await registry_for(["get_rule"]).execute("get_rule", json.dumps({"rule_key": "DOOR-005"}), ctx)).content
    assert got["source"] == "ftl-overrides r1" and got["then"] == "override text" and got["overrides"] == ["ftl-rulebook r1"]
    other = (await registry_for(["get_rule"]).execute("get_rule", json.dumps({"rule_key": "RT-014"}), ctx)).content
    assert other["source"] == "ftl-rulebook r1"


# ---- P2-I replay fixes
def test_a_message_that_is_not_a_request_is_missing_content_in_the_instructions():
    d = F.definition()
    assert "no specific unit request" in d.instructions and "not included or will follow" in d.instructions
    assert "set missing_content true and decide NEEDS_REVIEW, never DISQUALIFY" in d.instructions
    assert "leave missing_content false" in d.instructions


def test_a_runaway_run_ends_as_a_review_through_a_token_budget():
    assert F.definition().model.params.token_budget == 300000


async def test_unknown_type_with_missing_content_must_be_needs_review_not_disqualify():
    V = F.Validate()
    review = F.output("needs_review", "unknown", items=[], missing_content=True)
    assert await V.errors(review) == []
    disq = F.output("disqualify", "unknown", items=[], missing_content=True)
    assert "FTL-UNKNOWN" in await V.errors(disq)


# -------------------------------------------------------- several unit groups
async def test_only_the_groups_with_the_requested_make_can_be_requested():
    def out(first: str, second: str):
        groups = [F.group("Lobby cars", requested=first, equipment="Acme operator"), F.group("Tower cars", requested=second, equipment="Dover HD operator")]
        items = [{**F.item(), "unit_group": "Lobby cars" if first == "yes" else "Tower cars"}]
        return F.output(items=items, requested_make="Dover", unit_groups=groups)

    assert await V.errors(out("no", "yes")) == []
    assert await V.errors(out("yes", "no")) == ["FTL-UNITS-MAKE"]


async def test_units_must_be_listed_items_tied_to_them_and_unclear_ones_flagged():
    assert await V.errors(F.output(unit_groups=[])) == ["FTL-UNITS-LISTED"]
    assert await V.errors(F.output(unit_groups=[F.group(requested="no")])) == ["FTL-UNITS-ITEM"]
    unclear = [F.group(requested="unclear")]
    assert await V.errors(F.output(unit_groups=unclear)) == ["FTL-UNITS-UNCLEAR"]
    assert await V.errors(F.output(unit_groups=unclear, flags=["confirm_units"])) == []
