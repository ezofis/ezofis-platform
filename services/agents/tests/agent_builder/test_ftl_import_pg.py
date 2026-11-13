"""The FTL import recipe on PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL), with SYNTHETIC files named like FTL's.

Checks: the three files are imported as the recipe says (rule keys, alias codes, prices in cents), the definition is published through the
static publish check, the written override wins over the rule book, rules whose status is a strength ("Required") are visible, and a real
run through the runner (scripted model, REAL CEL engine) validates against the imported price book and rule ids."""
import json
from pathlib import Path

import pytest

pytest.importorskip("cel_expr_python")
pytest.importorskip("openpyxl")

from app.agent_builder.builtin.ftl_import import import_ftl_qualify  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.store import AgentBuilderRepository  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from tests.agent_builder import ftl_support as F  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.resource_fixtures import make_xlsx  # noqa: E402
from tests.agent_builder.runner_support import make_runner, submit  # noqa: E402

pytestmark = needs_db

RULEBOOK = make_xlsx({
    "Meta": [["key", "value"], ["workbook", "synthetic"]],
    "Decision Rules": [["rule_id", "category", "trigger_spec_says", "agent_action", "rule_status"],
                       ["DET-002", "Detector", "SGV2 package", "No separate power supply", "Required"],
                       ["DOOR-005", "Car Door", "Landing locks converted", "Push the universal car door", "Recommended"],
                       ["QUAL-001", "Qualification", "Initial enquiry review", "Record the initial result", "Required"],
                       ["SAFE-001", "Safety Gear", "Not explicitly in scope", "Do not quote it", "Block"]],
    "Review Triggers": [["trigger_id", "condition", "severity", "agent_response"],
                        ["RT-014", "Any safety gear selection", "BLOCK", "No safety SKU"], ["RT-018", "Survey incomplete", "BLOCK", "Hold the entrance"],
                        ["RT-004", "Retained car door without OEM", "BLOCK", "No adaptor SKU"]],
    "Required Inputs": [["family", "field", "mandatory"], ["Door", "Width", "yes"], ["Door", "Hand", "yes"]],
})
OVERRIDES = make_xlsx({
    "Overrides": [["Written overrides (synthetic)", None, None], ["id", "source", "summary"], ["OVR-1", "email", "panel adaptor default"]],
    "Decision Rules": [["rule_id", "category", "trigger_spec_says", "agent_action", "rule_status"],
                       ["DOOR-005", "Car Door", "Quote 1 carries adaptors", "OVERRIDE: adaptors in Quote 1", "Recommended"]],
})
PRICES = make_xlsx({"Price Book": [["code", "description", "price_cad", "aliases"],
                                   ["OL35-RC", "Governor remote", "$2,100.00", "OL35-RC-OLD, GOV-RC"], ["WRG_ROLLER_GUIDE_RG100", "Roller guide", "300", None]],
                    "Meta": [["source"], ["synthetic"]]})


@pytest.fixture
def assets(tmp_path: Path) -> Path:
    (tmp_path / "ftl-rulebook-v1.1.xlsx").write_bytes(RULEBOOK)
    (tmp_path / "ftl-written-overrides.xlsx").write_bytes(OVERRIDES)
    (tmp_path / "ftl-price-book-2026-09.xlsx").write_bytes(PRICES)
    return tmp_path


async def test_recipe_imports_publishes_and_the_agent_runs(pool, assets):
    out = await import_ftl_qualify(pool, "ftl-test", assets)
    assert out["issues"] == [] and out["published"] is True
    assert {k: (v["ok"], v["rows_kept"]) for k, v in out["resources"].items()} == {"ftl-rulebook": (True, 9), "ftl-overrides": (True, 2), "ftl-price-book": (True, 2)}

    repo = AgentBuilderRepository(pool, "ftl-test")
    aid = out["agent_id"]
    agent = await repo.get_agent(aid)
    assert agent["current_version_id"] == out["version_id"]
    # price book: exact lookup by code and by old code (alias), money in exact cents
    hit = await repo.lookup(aid, "ftl-price-book", "GOV-RC")
    assert hit["row"]["price_cad_cents"] == 210000 and hit["row"]["_alias_of"] == "OL35-RC"
    # composite keys of Required Inputs
    assert await repo.get_rule((await repo.get_active_rulebook(aid, "ftl-rulebook"))["id"], "Door / Width") is not None

    # precedence: the written override wins; status 'Required' rules are visible
    from app.agent_builder.definition import definition_from_dict
    d = definition_from_dict((await repo.get_version(out["version_id"]))["definition"])
    books = {n: await repo.get_active_rulebook(aid, n) for n in ("ftl-overrides", "ftl-rulebook")}
    ctx = ToolContext(repo=repo, agent_id=aid, definition=d, rulebooks=books)
    reg = registry_for(["get_rule", "search_rules"])
    door = (await reg.execute("get_rule", json.dumps({"rule_key": "DOOR-005"}), ctx)).content
    assert door["source"] == "ftl-overrides r1" and door["then"].startswith("OVERRIDE")
    found = (await reg.execute("search_rules", json.dumps({"query": "separate power supply SGV2"}), ctx)).content
    assert [r["rule_key"] for r in found["rules"]][:1] == ["DET-002"]

    # a run: lookup the code, cite imported rule ids, validators check against the imported data
    ok = F.output("qualify", "modernization", items=[F.item("governor", match="ambiguous", ref="OL35-RC")], rule_ids=["QUAL-001", "RT-014"])
    bad = F.output("qualify", "modernization", items=[F.item("governor", match="ambiguous", ref="OL35-XX")])
    runner, fake = make_runner(repo, [tool_turn(("lookup", {"table": "ftl-price-book", "key": "OL35-RC"})), submit(bad), submit(ok)], validator_factory=cel_validator_factory())
    env = await runner.run_version(out["version_id"], {"email": {"subject": "RFQ"}, "documents": {}})
    assert env["status"] == "succeeded" and env["outcome"] == "QUALIFY"
    fb = json.loads(next(m for m in reversed(fake.requests[2].messages) if m["role"] == "tool")["content"])
    assert [e["id"] for e in fb["errors"]] == ["FTL-CATALOG"]  # the unknown code was rejected against the imported price book


async def test_reimport_is_a_new_revision_and_a_missing_file_blocks_publishing(pool, assets):
    first = await import_ftl_qualify(pool, "ftl-test", assets)
    again = await import_ftl_qualify(pool, "ftl-test", assets)
    assert {v["revision"] for v in again["resources"].values()} == {2} and again["issues"] == []
    (assets / "ftl-written-overrides.xlsx").unlink()
    blocked = await import_ftl_qualify(pool, "ftl-test-2", assets)
    assert blocked["published"] is False and blocked["resources"]["ftl-overrides"]["ok"] is False and blocked["issues"]
    assert first["issues"] == []
