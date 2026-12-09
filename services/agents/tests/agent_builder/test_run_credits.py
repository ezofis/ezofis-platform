"""Credits for Agent Builder runs (app/agent_builder/credits.py): 1 credit per 2,000 tokens (1 per run on the tenant's own model),
off unless the runner has a charger.

Charged: succeeded and review. Not charged: failed, an idempotent repeat, a run asked by another agent. A charging problem never fails a
run. No network, no LLM: a fake model script and a fake charger."""
import asyncio
from types import SimpleNamespace

from app.agent_builder.credits import ACTIVITY_TYPE, ezofis_credit_charger, run_credits
from app.core.credit_rule import credits_for_tokens, total_tokens
from app.agent_builder.runner import error_turn
from app.agent_builder.tools.services import Lineage
from tests.agent_builder.runner_support import GOOD, MemoryRepo, RuleValidator, definition, err, make_runner, submit


class FakeCharger:
    def __init__(self, fail: bool = False):
        self.calls: list[dict] = []
        self.fail = fail

    async def __call__(self, **kw):
        if self.fail:
            raise RuntimeError("billing API down")
        self.calls.append(kw)


async def run_once(script, *, charger=None, defn=None, validator=None, **run_kw):
    repo = MemoryRepo()
    vid = repo.add_agent_version(defn or definition())
    kw = {"credit_charger": charger}
    if validator is not None:
        kw["validator_factory"] = lambda d: validator
    runner, _ = make_runner(repo, script, **kw)
    env = await runner.run_version(vid, {}, **run_kw)
    return repo, runner, vid, env


async def test_a_succeeded_run_is_charged_once_with_the_agent_and_the_ticket():
    charger = FakeCharger()
    _, _, _, env = await run_once([submit(GOOD)], charger=charger, workflow_id="wf-1", instance_id="inst-1", activity_id="act-1")
    assert env["status"] == "succeeded"
    call = charger.calls[0]
    assert len(charger.calls) == 1
    assert call["tenant_id"] == "tenant-a" and call["agent"] == "toy" and call["status"] == "succeeded"
    assert call["run_id"] == env["run_id"] and call["instance_id"] == "inst-1"
    assert call["tokens_in"] > 0


async def test_a_review_run_is_charged():
    charger = FakeCharger()
    defn = definition(validators=[{"id": "V-1", "expect": "true"}])
    _, _, _, env = await run_once([submit(GOOD)] * 4, charger=charger, defn=defn, validator=RuleValidator(lambda o, c: [err()]))
    assert env["status"] == "review"
    assert [c["status"] for c in charger.calls] == ["review"]


async def test_a_failed_run_is_not_charged():
    charger = FakeCharger()
    _, _, _, env = await run_once([error_turn("model down")] * 4, charger=charger)
    assert env["status"] == "failed"
    assert charger.calls == []


async def test_an_idempotent_repeat_is_not_charged_twice():
    charger = FakeCharger()
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition())
    runner, _ = make_runner(repo, [submit(GOOD), submit(GOOD)], credit_charger=charger)
    first = await runner.run_version(vid, {}, instance_id="inst-1", activity_id="act-1")
    again = await runner.run_version(vid, {}, instance_id="inst-1", activity_id="act-1")
    assert first["run_id"] == again["run_id"]
    assert len(charger.calls) == 1


async def test_a_run_asked_by_another_agent_is_part_of_that_run_and_not_charged():
    charger = FakeCharger()
    _, _, _, env = await run_once([submit(GOOD)], charger=charger, lineage=Lineage(depth=1, chain=("parent", "toy")))
    assert env["status"] == "succeeded"
    assert charger.calls == []


async def test_without_a_charger_nothing_is_charged_and_a_failing_charger_never_fails_the_run():
    _, _, _, env = await run_once([submit(GOOD)])
    assert env["status"] == "succeeded"
    _, _, _, env = await run_once([submit(GOOD)], charger=FakeCharger(fail=True))
    assert env["status"] == "succeeded"


# ------------------------------------------------------------------ the charger over the AP agent's credit client
class FakeEzofis:
    def __init__(self, answer=None):
        self.calls: list[dict] = []
        self.answer = answer or {"status": "charged"}

    async def charge_activity_credit(self, **kw):
        self.calls.append(kw)
        return self.answer


def test_the_charger_uses_activity_AGENT_BUILDER_one_credit_and_the_ticket_as_identify():
    ez = FakeEzofis()
    charge = ezofis_credit_charger(ez)
    asyncio.run(charge(tenant_id="t-1", agent="ap-generic", run_id="run-9", status="succeeded", instance_id="inst-1", tokens_in=10, tokens_out=5))
    asyncio.run(charge(tenant_id="t-1", agent="ap-generic", run_id="run-10", status="review", tokens_in=100))
    first, second = ez.calls
    assert first["activity_type"] == ACTIVITY_TYPE == "AGENT_BUILDER"
    assert first["skill_id"] == "ap-generic" and first["credit"] == 1 and first["identify"] == "inst-1"
    assert first["usage"] == {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
    assert second["identify"] == "run-10"  # Try it / test runs have no ticket


def test_one_credit_per_2000_tokens_rounded_up():
    ez = FakeEzofis()
    charge = ezofis_credit_charger(ez)
    for tokens_in, tokens_out in ((1500, 500), (1500, 501), (12000, 3173), (200000, 27704)):
        asyncio.run(charge(tenant_id="t-1", agent="a", run_id="r", status="succeeded", tokens_in=tokens_in, tokens_out=tokens_out))
    assert [c["credit"] for c in ez.calls] == [1, 2, 8, 114]


def test_a_run_with_no_tokens_is_not_charged():
    ez = FakeEzofis()
    asyncio.run(ezofis_credit_charger(ez)(tenant_id="t-1", agent="a", run_id="r", status="succeeded"))
    assert ez.calls == []


def test_a_run_on_the_tenants_own_model_is_one_credit_whatever_its_size():
    ez = FakeEzofis()
    charge = ezofis_credit_charger(ez)
    asyncio.run(charge(tenant_id="t-1", agent="a", run_id="r", status="succeeded", tokens_in=300000, tokens_out=2000,
                       model_ref="tenant_byo:my-gpt"))
    asyncio.run(charge(tenant_id="t-1", agent="a", run_id="r2", status="succeeded", tokens_in=300000, tokens_out=2000,
                       model_ref="tenant_default:gpt-6-luna"))
    assert [c["credit"] for c in ez.calls] == [1, 151]
    assert run_credits(0, 0, "tenant_byo:x") == 1


def test_credit_rule_helpers():
    assert [credits_for_tokens(t) for t in (0, -5, 1, 2000, 2001, 4000, 4001)] == [0, 0, 1, 1, 2, 2, 3]
    assert total_tokens({"total_tokens": 3145}) == 3145
    assert total_tokens({"prompt_tokens": 1000, "completion_tokens": 200}) == 1200
    assert total_tokens(None) == 0


def test_a_refused_charge_is_only_logged():
    charge = ezofis_credit_charger(FakeEzofis({"status": "failed", "status_code": 402}))
    asyncio.run(charge(tenant_id="t-1", agent="a", run_id="r", status="succeeded"))  # no exception


def test_the_AP_agent_keeps_its_own_activity_type():
    from app.integrations.ezofis_client import EzofisClient

    client = EzofisClient()
    asyncio.run(client.charge_activity_credit(tenant_id="t-1", skill_id="extract_invoice", identify="inv.pdf"))
    assert client.credit_charges[-1]["activityType"] == "AP_AGENT"
    asyncio.run(client.charge_activity_credit(tenant_id="t-1", skill_id="toy", identify="r", activity_type="AGENT_BUILDER"))
    assert client.credit_charges[-1]["activityType"] == "AGENT_BUILDER"


# ------------------------------------------------------------------ the setting decides whether the service's runner charges
def _request(ezofis):
    state = SimpleNamespace(ezofis_client=ezofis, agent_builder_validator_factory=object(), catalog_store=None)
    return SimpleNamespace(app=SimpleNamespace(state=state))


def test_build_runner_charges_only_when_the_setting_is_on(monkeypatch):
    from app.agent_builder import api as run_api
    from app.config import Settings

    ez = FakeEzofis()
    monkeypatch.setattr(run_api, "get_settings", lambda: Settings(agent_builder_charge_credits=False))
    assert run_api.build_runner(_request(ez), MemoryRepo())._credit_charger is None
    monkeypatch.setattr(run_api, "get_settings", lambda: Settings(agent_builder_charge_credits=True))
    assert run_api.build_runner(_request(ez), MemoryRepo())._credit_charger is not None


def test_the_setting_is_on_by_default(monkeypatch):
    monkeypatch.delenv("AGENT_BUILDER_CHARGE_CREDITS", raising=False)
    from app.config import Settings

    assert Settings().agent_builder_charge_credits is True
