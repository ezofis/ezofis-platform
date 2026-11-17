"""Full flow of the Quote agent through the runner with a scripted (stub) model and the REAL definition, validators, tools and data tables:
the model must call derive_variant (required_tools), Quote 2/3 come from its result, and a forbidding fact gives the table's 'no option' reason."""
import csv
import json
from decimal import Decimal

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin import BUILTIN_DIR, builtin_definition  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from tests.agent_builder.runner_support import MemoryRepo, make_runner, submit  # noqa: E402
from tests.agent_builder.test_ftl_quote_definition import NO_COMPARE, quote  # noqa: E402
from tests.agent_builder.test_ftl_quote_parity_example import AD, CL, DET, OP, PANEL, RES, TOOL, _line, output  # noqa: E402

ASSETS = BUILTIN_DIR / "ftl_quote_assets"
REPLACE_SENTENCE = "The specification replaces the existing car door panels with new doors."
ALTERNATE_SENTENCE = "Add alternate: new car doors priced separately from the base bid."
INPUTS = {"email": {"subject": "RFQ", "body": f"Please quote. {REPLACE_SENTENCE} {ALTERNATE_SENTENCE}"}, "documents": {}}


def ev(fact, quote):
    return {fact: {"doc_id": "email", "page": None, "quote": quote}}


def rows(name):
    return list(csv.DictReader(open(ASSETS / name, encoding="utf-8")))


async def world():
    repo = MemoryRepo()
    vid = repo.add_agent_version(builtin_definition("ftl-quote").to_dict())
    aid = repo.versions[vid]["agent_id"]
    keys = ["QUOTE-002", "QUOTE-003", "DOOR-004", "DOOR-005", "DOOR-006", "DOOR-008", "DET-001", "DET-002", "RT-014", "RT-015", "RT-001", "RT-004", "OTIS-001", "BUNDLE-001"]
    repo.add_rulebook(aid, "ftl-overrides", [{"rule_key": "DOOR-005", "category": "Car Door", "when_text": "w", "then_text": "t"}])
    repo.add_rulebook(aid, "ftl-rulebook", [{"rule_key": k, "category": "c", "when_text": f"when {k}", "then_text": f"then {k}"} for k in keys])
    book = []
    for r in rows("ftl-quote-price-book.csv"):
        row = {"code": r["code"], "category": r["category"], "automation_status": r["automation_status"], "description": r["description"]}
        if r["price_cad"] != "":
            row["price_cad_cents"] = int(Decimal(r["price_cad"]) * 100)
        book.append(row)
    repo.add_table(aid, "ftl-price-book", ["code"], book)
    repo.add_table(aid, "ftl-freight", ["place"], [{"place": "gta", "rate_cad_cents": 37500}])
    repo.add_table(aid, "ftl-recommendations", ["key"], rows("ftl-recommendations.csv"))
    return repo, vid


def tool_results(request, n):
    return [json.loads(m["content"]) for m in request.messages if m["role"] == "tool"][-n:]


def q1_lines(base):
    return [{k: l[k] for k in ("code", "category", "qty", "unit_price", "description")} for l in base["quotes"][0]["lines"]]


def as_schema_line(src, i, rule_ids):
    l = _line(src["code"], src["category"], src["qty"], needs_engineering_review=bool(src.get("needs_engineering_review")), note=src.get("note", ""), rule_ids=rule_ids)
    l["line_no"] = i
    l["unit_price"] = src["unit_price"]
    l["line_total"] = src["qty"] * src["unit_price"]
    return l


def final_output(req, base, flags):
    """What the scripted model submits: Quote 1 as built, Quotes 2/3 from the two tool results of the previous turn."""
    r2, r3 = tool_results(req, 2)
    o = json.loads(json.dumps(base))
    compare = NO_COMPARE()
    for idx, (r, v) in enumerate(((r2, 2), (r3, 3))):
        if r["status"] == "generated":
            lines = [as_schema_line(l, i, r["rule_ids"] if l.get("source") else []) for i, l in enumerate(r["lines"], 1)]
            o["quotes"][v - 1] = quote(v, lines, rule_ids=r["rule_ids"], reason=r["reason"])
            compare[idx] = {"variant": v, "total_delta": 0, "added": r["added"], "removed": r["removed"], "changed": [{"what": "Car door", "from": "adaptor", "to": "universal door"}],
                            "summary": r["reason"]}
        else:
            o["quotes"][v - 1] = quote(v)
            o["quotes"][v - 1]["reason"] = r["reason"]
    o["compare"] = compare
    return submit(o)


def derive_turn(base, facts2, facts3, evidence=None):
    lines = q1_lines(base)
    common = {"table": "ftl-recommendations", "price_table": "ftl-price-book", "lines": lines}
    return tool_turn(("derive_variant", {**common, "variant": 2, "facts": facts2, "evidence": evidence or {}}),
                     ("derive_variant", {**common, "variant": 3, "facts": facts3, "evidence": evidence or {}}))


async def run(script_builder):
    repo, vid = await world()
    base = output()
    runner, fake = make_runner(repo, script_builder(base), validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    return repo, fake, env


def test_the_definition_requires_the_tool():
    d = builtin_definition("ftl-quote")
    assert d.required_tools == ["derive_variant"] and "derive_variant" in d.tools


async def test_tool_called_then_quote_2_is_the_universal_door_swap_and_quote_3_has_no_option():
    repo, fake, env = await run(lambda base: [derive_turn(base, {}, {}), lambda req: final_output(req, base, {})])
    assert env["status"] == "succeeded", (env["status"], env.get("warnings"), env.get("review"))
    out = env["output"]
    q2, q3 = out["quotes"][1], out["quotes"][2]
    assert q2["status"] == "generated" and "QUOTE-002" in q2["rule_ids"] and q2["subtotal"] == 9908.32 and q2["total"] == 11196.40
    assert [l["code"] for l in q2["lines"]][1] == PANEL and AD not in [l["code"] for l in q2["lines"]]
    assert q3["status"] == "no_valid_option" and q3["lines"] == [] and q3["reason"].startswith("No consultant / customer alternate")
    assert out["compare"][0]["total_delta"] == 1732.60 and out["compare"][1]["total_delta"] == -9463.80


async def test_forbidding_facts_give_the_tables_no_option_reason():
    facts = {"rfq_replaces_doors": True}
    repo, fake, env = await run(lambda base: [derive_turn(base, facts, facts, ev("rfq_replaces_doors", REPLACE_SENTENCE)), lambda req: final_output(req, base, facts)])
    assert env["status"] == "succeeded", (env["status"], env.get("warnings"))
    q2 = env["output"]["quotes"][1]
    assert q2["status"] == "no_valid_option" and q2["lines"] == [] and q2["total"] == 0
    assert q2["reason"].startswith("No approved FTL recommendation rule applies to this scope (QUOTE-002)")
    assert env["output"]["compare"][0]["added"] == [] and env["output"]["compare"][0]["total_delta"] == -9463.80


async def test_alternate_fact_builds_quote_3_only_when_it_differs_from_quote_2():
    # the RFQ prices new doors only as an alternate: Quote 2 must not offer the swap, Quote 3 does (QUOTE-003)
    f2 = {"rfq_prices_doors_as_alternate": True}
    repo, fake, env = await run(lambda base: [derive_turn(base, f2, f2, ev("rfq_prices_doors_as_alternate", ALTERNATE_SENTENCE)), lambda req: final_output(req, base, f2)])
    assert env["status"] == "succeeded", (env["status"], env.get("warnings"))
    q2, q3 = env["output"]["quotes"][1:]
    assert q2["status"] == "no_valid_option" and q3["status"] == "generated" and "QUOTE-003" in q3["rule_ids"] and PANEL in [l["code"] for l in q3["lines"]]


async def test_submitting_before_calling_the_tool_is_refused_and_does_not_use_a_repair():
    repo, vid = await world()
    base = output()
    script = [submit(base), derive_turn(base, {}, {}), lambda req: final_output(req, base, {})]
    runner, fake = make_runner(repo, script, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"
    steps = repo.steps[env["run_id"]]
    assert [s["kind"] for s in steps].count("repair") == 0
    refusal = tool_results(fake.requests[1], 1)[0]
    assert "derive_variant" in json.dumps(refusal)


async def test_a_true_fact_without_evidence_or_with_an_invented_quote_is_refused_and_the_echo_lands_in_the_result():
    wrong = {"rfq_prices_doors_as_alternate": True}  # the REQ-18 mistake: an alternate the RFQ never mentions
    repo, vid = await world()
    base = output()
    inputs = {"email": {"subject": "RFQ", "body": "Please quote the door package. Existing doors stay."}, "documents": {}}
    script = [derive_turn(base, wrong, wrong),
              derive_turn(base, wrong, wrong, ev("rfq_prices_doors_as_alternate", "new car doors are an alternate")),  # invented quote
              derive_turn(base, {}, {}),
              lambda req: final_output(req, base, {})]
    runner, fake = make_runner(repo, script, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, inputs)
    assert env["status"] == "succeeded", (env["status"], env.get("warnings"))
    first = tool_results(fake.requests[1], 2)
    assert all("need evidence" in json.dumps(r) and "rfq_prices_doors_as_alternate: no evidence" in json.dumps(r) for r in first)
    second = tool_results(fake.requests[2], 2)
    assert all("does not appear" in json.dumps(r) for r in second)
    assert env["output"]["quotes"][1]["status"] == "generated"  # the honest call (all facts false) derives the swap


async def test_true_fact_with_a_real_quote_is_echoed_with_its_evidence():
    f = {"rfq_replaces_doors": True}
    repo, fake, env = await run(lambda base: [derive_turn(base, f, f, ev("rfq_replaces_doors", REPLACE_SENTENCE)), lambda req: final_output(req, base, f)])
    r2 = tool_results(fake.requests[1], 2)[0]
    assert r2["facts"] == f and r2["evidence"]["rfq_replaces_doors"]["quote"] == REPLACE_SENTENCE and r2["evidence"]["rfq_replaces_doors"]["doc_id"] == "email"
