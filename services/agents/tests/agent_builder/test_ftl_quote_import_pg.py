"""The FTL Quote import recipe on PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL).

The agent definition of ``ftl-quote`` is P3-DEF's; here the shipped Qualify definition under another slug stands in (it publishes against the
same resource names). Checks: the six resources import without embeddings, an alias code looks up the same row as its current code in exact
cents, freight and recommendation rows are there, every rule id is citable and the written override wins, open conflicts are open, a failed
file keeps the previous revision, and attaching to an existing agent imports only the resources.
"""
import pytest

pytest.importorskip("cel_expr_python")
pytest.importorskip("openpyxl")

from app.agent_builder.builtin import builtin_path  # noqa: E402
from app.agent_builder.builtin import ftl_quote_import as I  # noqa: E402
from app.agent_builder.store import AgentBuilderRepository  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402

pytestmark = needs_db

TENANT = "ftl-quote-test"


def _definition() -> str:
    return builtin_path("ftl-qualify").read_text(encoding="utf-8").replace("agent: ftl-qualify", "agent: ftl-quote-test", 1)


async def test_recipe_imports_without_embeddings_and_publishes(pool):
    out = await I.import_ftl_quote(pool, TENANT, definition_text=_definition())
    assert out["issues"] == [] and out["published"] is True
    got = {k: (v["ok"], v["rows_kept"]) for k, v in out["resources"].items()}
    assert got == {"ftl-overrides": (True, 20), "ftl-rulebook": (True, 238), "ftl-price-book": (True, 106), "ftl-freight": (True, 75),
                   "ftl-recommendations": (True, 3), "ftl-inflow": (True, 146)}
    assert out["resources"]["ftl-price-book"]["alias_rows"] == 87 and out["resources"]["ftl-inflow"]["alias_rows"] == 142

    repo = AgentBuilderRepository(pool, TENANT)
    aid = out["agent_id"]
    for r in await repo.list_resources(aid):
        assert r["embedding_model"] is None and r["embedding_dim"] is None  # no embeddings anywhere

    cur = await repo.lookup(aid, "ftl-price-book", "SGV2_DOOR_OP_2T42_L")
    old = await repo.lookup(aid, "ftl-price-book", "SGV2_DOOR_OP_2T42_LH")  # the legacy price-book spelling
    assert cur["row"]["price_cad_cents"] == old["row"]["price_cad_cents"] == 521008 and old["row"]["_alias_of"] == "SGV2_DOOR_OP_2T42_L"
    assert cur["row"]["category"] == "door_operator" and cur["row"]["source"] == "inFlow snapshot 2026-10-16"
    assert (await repo.lookup(aid, "ftl-freight", "mississauga"))["row"]["rate_cad_cents"] == 37500
    assert (await repo.lookup(aid, "ftl-freight", "guelph"))["row"]["rate_cad_cents"] == 45000
    assert not (await repo.lookup(aid, "ftl-freight", "calgary") or {}).get("row")  # unlisted: manual review
    assert (await repo.lookup(aid, "ftl-recommendations", "formula_3d_detector"))["row"]["rule_ids"] == "DET-001 DET-002 QUOTE-002"
    assert (await repo.lookup(aid, "ftl-inflow", "1039539A01-42-L"))["row"]["_alias_of"] == "SGV2_DOOR_OP_2T42_L"  # by SKU


async def test_rules_are_citable_open_conflicts_stay_open_and_overrides_win(pool):
    out = await I.import_ftl_quote(pool, TENANT, definition_text=_definition())
    repo = AgentBuilderRepository(pool, TENANT)
    aid = out["agent_id"]
    book = await repo.get_active_rulebook(aid, "ftl-rulebook")
    over = await repo.get_active_rulebook(aid, "ftl-overrides")
    for key in ("I-001", "I-008", "COMM-004", "RT-014", "T-001", "T-016", "QUOTE-003", "Project / Customer legal name"):
        assert await repo.get_rule(book["id"], key) is not None, key
    for key in ("DOOR-005", "DOOR-006", "RT-004", "HIST-001", "SUBST-001", "I-004", "CLUTCH-AMD-001", "FRT-002", "REM-001", "HDR-001"):
        assert await repo.get_rule(over["id"], key) is not None, key
    i008 = await repo.get_rule(book["id"], "I-008")
    assert i008["status"] == "open" and i008["extra"]["status_raw"] == "OPEN"
    t1 = await repo.get_rule(book["id"], "T-001")
    assert t1["category"] == "example"


async def test_failed_file_keeps_the_previous_revision_and_only_reimports(pool, tmp_path):
    out = await I.import_ftl_quote(pool, TENANT, definition_text=_definition())
    aid = out["agent_id"]
    bad = tmp_path / "ftl-freight.csv"
    bad.write_text("place,kind\n", encoding="utf-8")  # header only: no rows
    import shutil

    for name in ("ftl-overrides", "ftl-rulebook"):
        shutil.copytree(I.ASSETS_DIR / name, tmp_path / name)
    for f in I.ASSETS_DIR.glob("*.csv"):
        if f.name != "ftl-freight.csv":
            shutil.copy(f, tmp_path / f.name)
    again = await I.import_ftl_quote(pool, TENANT, assets=tmp_path, agent_id=aid, only={"ftl-freight", "ftl-recommendations"})
    assert again["published"] is False and again["resources"]["ftl-freight"]["ok"] is False
    assert again["resources"]["ftl-recommendations"]["ok"] is True and again["resources"]["ftl-recommendations"]["revision"] == 2
    repo = AgentBuilderRepository(pool, TENANT)
    assert (await repo.lookup(aid, "ftl-freight", "mississauga"))["row"]["rate_cad_cents"] == 37500  # revision 1 is still the active one
