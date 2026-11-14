"""Resources package + runner + REAL CEL engine, end to end on PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL).

A synthetic rule book (Excel, rule ids) and price book (Excel, prices in dollars as text like "$125.00", an alias
column of old codes) and a manual (docx) are imported through ``ingest_resource`` with the fake embedder. A toy
agent then runs with a scripted model: its validators use ``lookup`` against the imported price book and ``has_rule``
against the imported rule ids; ``search_memory`` reads the imported manual (active revision only)."""
import copy
import json

import pytest

pytest.importorskip("cel_expr_python")
pytest.importorskip("openpyxl")

from app.agent_builder.definition import DefinitionError  # noqa: E402
from app.agent_builder.resources import FakeEmbedder, IngestOptions, TableImportConfig, ingest_resource  # noqa: E402
from app.agent_builder.resources.embedder import RetryingEmbedder  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.store.resources_repo import ResourcesRepository  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.resource_fixtures import make_docx, make_xlsx  # noqa: E402
from tests.agent_builder.runner_support import make_runner  # noqa: E402
from tests.agent_builder.test_validators_e2e import tool_message  # noqa: E402

pytestmark = needs_db

INPUTS = {"ticket": {"subject": "Quote", "body": "Two C1 please."}}

RULES_XLSX = make_xlsx({"Rules": [
    ["Rule ID", "Category", "Trigger", "Agent Action", "Severity"],
    ["QUAL-5", "Project", "New construction", "Disqualify", "Critical"],
    ["RT-2", "Routing", "Freight above 450", "Send to review", "Medium"],
]})
PRICES_XLSX = make_xlsx({"Prices": [
    ["Product Code", "Description", "Price CAD", "Old Code"],
    ["C1", "Clutch", "$125.00", "OLD-1"],
    ["C2", "Bracket", "40", None],
]})
PRICES_V2_XLSX = make_xlsx({"Prices": [["Product Code", "Description", "Price CAD"], ["C1", "Clutch", "$130.00"], ["C2", "Bracket", "40"]]})
MANUAL_V1 = make_docx([("h1", "Hinges"), ("p", "Fire rated doors need three hinges per leaf.")])
MANUAL_V2 = make_docx([("h1", "Hinges"), ("p", "Fire rated doors need four hinges per leaf after the revision.")])

DEFN = {
    "agent": "toy-xlsx",
    "instructions": "Quote using the price book; cite rule ids when sending to review.",
    "tools": ["submit_output", "lookup", "get_rule", "search_memory"],
    "rulebooks": [{"name": "qual"}],
    "resources": [{"name": "price_book", "kind": "table"}, {"name": "manual", "kind": "document"}],
    "model": {"source": "tenant_default", "params": {"temperature": 0, "max_tool_rounds": 3, "timeout_s": 5}},
    "output": {
        "json_schema": {"type": "object", "properties": {
            "summary": {"type": "string"}, "decision": {"type": "string", "enum": ["ok", "needs_review"]},
            "lines": {"type": "array", "items": {"type": "object", "properties": {
                "code": {"type": "string"}, "qty": {"type": "integer"}, "unit_price": {"type": "number"}}, "required": ["code", "qty", "unit_price"]}},
            "rule_ids": {"type": "array", "items": {"type": "string"}}},
            "required": ["summary", "decision", "lines"]},
        "routing": {"field": "decision", "map": {"ok": "DONE", "needs_review": "NEEDS_REVIEW"}},
    },
    "validators": [
        {"id": "V-PRICE", "applies_to": "lines", "message": "unit_price must match the imported price book",
         "expect": 'lines.all(l, money(l.unit_price) == money(lookup("price_book", l.code)["Price CAD"]))'},
        {"id": "V-CITE", "when": 'decision == "needs_review"', "applies_to": "rule_ids", "message": "a review must cite rule RT-2",
         "expect": 'has_rule(output, "RT-2")'},
    ],
    "on_failure": {"max_repairs": 2, "outcome": "needs_review", "reason": "validator_errors"},
}


def out(price=125.0, code="C1", decision="ok", rule_ids=None):
    o = {"summary": "s", "decision": decision, "lines": [{"code": code, "qty": 2, "unit_price": price}]}
    if rule_ids is not None:
        o["rule_ids"] = rule_ids
    return o


def sub(o):
    return tool_turn(("submit_output", {"output": copy.deepcopy(o)}))


@pytest.fixture
async def seeded(pool, repo):
    rrepo = ResourcesRepository(pool, "tenant-a")
    emb = RetryingEmbedder(FakeEmbedder())
    draft = await repo.import_definition(DEFN)
    aid = draft["agent_id"]

    async def imp(name, data, filename, kind, **kw):
        r = await ingest_resource(rrepo, emb, agent_id=aid, name=name, data=data, filename=filename,
                                  options=IngestOptions(kind=kind, **kw))
        assert r.ok, r.error
        return r

    await imp("qual", RULES_XLSX, "rules.xlsx", "rulebook")
    await imp("price_book", PRICES_XLSX, "prices.xlsx", "table", table=TableImportConfig(key_columns=["Product Code"], alias_columns=["Old Code"]))
    await imp("manual", MANUAL_V1, "manual.docx", "document")
    return {"repo": repo, "draft": draft, "aid": aid, "imp": imp}


async def test_publish_check_uses_the_imported_rule_ids(seeded):
    repo, draft = seeded["repo"], seeded["draft"]
    assert await publish_check(repo, draft) == []
    pub = await repo.publish_version(draft["id"], check=publish_check)  # the good draft publishes
    assert pub["state"] == "published"
    bad = {**DEFN, "validators": [{"id": "V-X", "expect": 'has_rule(output, "RT-99")'}]}  # RT-99 is not in the imported rule book
    saved = await repo.import_definition(bad, note="unknown rule")
    with pytest.raises(DefinitionError) as exc:
        await repo.publish_version(saved["id"], check=publish_check)
    assert "RT-99" in str(exc.value)
    assert (await repo.get_version(saved["id"]))["state"] == "draft"
    assert (await repo.get_agent(pub["agent_id"]))["current_version_id"] == pub["id"]


async def test_validators_use_imported_price_book_alias_and_rule_ids(seeded):
    repo = seeded["repo"]
    v = await repo.publish_version(seeded["draft"]["id"], check=publish_check)

    def second(request):
        (err,) = tool_message(request)["errors"]
        assert err["id"] == "V-PRICE" and err["path"] == "lines"
        return sub(out(125.0))

    # wrong price is repaired; "$125.00" in the sheet matched 125.0 dollars
    runner, fake = make_runner(repo, [sub(out(99.0)), second], validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS)
    assert env["status"] == "succeeded" and fake.calls == 2

    # the old code (alias column) resolves to the same row
    runner, _ = make_runner(repo, [sub(out(125.0, code="OLD-1"))], validator_factory=cel_validator_factory())
    assert (await runner.run_version(v["id"], INPUTS, instance_id="i", activity_id="a"))["status"] == "succeeded"

    # a review must cite an imported rule id: first without, then with RT-2 in rule_ids
    def third(request):
        assert tool_message(request)["errors"][0]["id"] == "V-CITE"
        return sub(out(125.0, decision="needs_review", rule_ids=["RT-2"]))

    runner, _ = make_runner(repo, [sub(out(125.0, decision="needs_review")), third], validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS, instance_id="i2", activity_id="a2")
    assert env["status"] == "succeeded" and env["outcome"] == "NEEDS_REVIEW"
    # an id of the rule book that the output does not cite in a named field does not count
    runner, _ = make_runner(repo, [sub({**out(125.0, decision="needs_review"), "summary": "RT-2"})] * 3, validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS, instance_id="i3", activity_id="a3")
    assert env["status"] == "review" and env["review"]["errors"][0]["id"] == "V-CITE"


async def test_new_price_book_revision_is_used_and_run_records_revisions(seeded):
    repo = seeded["repo"]
    v = await repo.publish_version(seeded["draft"]["id"], check=publish_check)
    await seeded["imp"]("price_book", PRICES_V2_XLSX, "prices2.xlsx", "table", table=TableImportConfig(key_columns=["Product Code"]))
    runner, _ = make_runner(repo, [sub(out(130.0))], validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS)  # latest-active price book is revision 2 ($130.00)
    assert env["status"] == "succeeded"
    run = await repo.get_run(env["run_id"])
    assert run["resource_revisions"]["rulebooks"] == {"qual": 1}
    assert run["resource_revisions"]["resources"]["price_book"] == 2
    # the old price no longer passes (the aliases of revision 1 are gone with it)
    runner, _ = make_runner(repo, [sub(out(125.0))] * 3, validator_factory=cel_validator_factory())
    assert (await runner.run_version(v["id"], INPUTS, instance_id="i9", activity_id="a9"))["status"] == "review"


async def test_search_memory_reads_only_the_active_manual_revision(seeded):
    repo = seeded["repo"]
    v = await repo.publish_version(seeded["draft"]["id"], check=publish_check)
    await seeded["imp"]("manual", MANUAL_V2, "manual2.docx", "document")
    runner, fake = make_runner(repo, [tool_turn(("search_memory", {"query": "hinges fire doors"})), sub(out())], validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS)
    assert env["status"] == "succeeded"
    found = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    texts = " ".join(r["text"] for r in found["results"])
    assert "four hinges" in texts and "three hinges" not in texts  # superseded revision's chunks are not searched
