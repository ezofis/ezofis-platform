"""Phase 2 (P2-A): per-node run overrides (node_note, validator_severity), `source`, and the run record's effective config."""
import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import api as run_api
from app.agent_builder.definition import definition_from_dict
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, validate_overrides
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.runner_support import GOOD, MemoryRepo, RuleValidator, definition, err, make_runner, submit

T = "11111111-1111-1111-1111-111111111111"
RUNS = f"/internal/agent-builder/tenants/{T}/agent-runs"
HDR = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "workflow_engine", "X-Actor": "workflow-engine", "X-Tenant-Id": T}


def with_validators(loosen=None):
    d = definition(validators=[{"id": "V-ERR", "severity": "error", "expect": "true", "message": "an error"},
                               {"id": "V-WARN", "severity": "warn", "expect": "true", "message": "a warning"}])
    if loosen is not None:
        d["on_failure"] = {**d["on_failure"], "allow_node_loosen": loosen}
    return definition_from_dict(d)


def test_valid_overrides_are_normalized():
    d = with_validators()
    assert validate_overrides(d, None) == {} and validate_overrides(d, {}) == {}
    got = validate_overrides(d, {"node_note": "  be brief  ", "validator_severity": {"V-WARN": "error", "V-ERR": "error"}})
    assert got == {"node_note": "be brief", "validator_severity": {"V-WARN": "error", "V-ERR": "error"}}
    assert validate_overrides(d, {"node_note": "   "}) == {}


@pytest.mark.parametrize("bad", [5, {"unknown": 1}, {"node_note": 5}, {"node_note": "x" * 1001}, {"validator_severity": []},
                                 {"validator_severity": {"V-WARN": "fatal"}}, {"validator_severity": {"NOPE": "error"}}])
def test_bad_overrides_are_refused(bad):
    with pytest.raises(ValueError):
        validate_overrides(with_validators(), bad)


def test_loosening_an_error_needs_the_definition_to_allow_it():
    with pytest.raises(ValueError, match="cannot be loosened"):
        validate_overrides(with_validators(), {"validator_severity": {"V-ERR": "warn"}})
    with pytest.raises(ValueError):
        validate_overrides(with_validators(loosen=False), {"validator_severity": {"V-ERR": "warn"}})
    assert validate_overrides(with_validators(loosen=True), {"validator_severity": {"V-ERR": "warn"}}) == {"validator_severity": {"V-ERR": "warn"}}
    assert validate_overrides(with_validators(), {"validator_severity": {"V-WARN": "warn"}})  # same level is fine


def test_apply_overrides_changes_a_copy_only():
    d = with_validators()
    out = apply_overrides(d, {"node_note": "Be brief.", "validator_severity": {"V-WARN": "error"}})
    assert out.instructions.endswith("## Note for this node\nBe brief.") and d.instructions == "You qualify requests."
    assert {v.id: v.severity for v in out.validators} == {"V-ERR": "error", "V-WARN": "error"}
    assert {v.id: v.severity for v in d.validators} == {"V-ERR": "error", "V-WARN": "warn"}
    assert apply_overrides(d, {}) is d


def app_for(repo, fake_holder):
    config._base_settings().gateway_admin_key = GATEWAY_KEY
    app = FastAPI()
    app.include_router(run_api.router)

    def factory(request, r):
        runner, fake = make_runner(r, [submit(GOOD)], validator_factory=lambda d: RuleValidator(lambda out, ctx: []))
        fake_holder["fake"] = fake
        return runner

    app.state.agent_builder_runner_factory = factory

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    return app


def test_run_api_applies_and_records_overrides_and_source():
    repo = MemoryRepo(T)
    repo.add_agent_version(with_validators().to_dict())
    holder = {}
    with TestClient(app_for(repo, holder)) as c:
        body = {"agent": "toy", "inputs": {}, "overrides": {"node_note": "Prefer metric units.", "validator_severity": {"V-WARN": "error"}},
                "source": {"kind": "workflow", "node": "act_qualify"}}
        r = c.post(RUNS, json=body, headers=HDR)
    assert r.status_code == 200, r.text
    system = holder["fake"].requests[0].messages[0]["content"]
    assert "## Note for this node\nPrefer metric units." in system
    refs = next(iter(repo.runs.values()))["input_refs"]
    assert refs["effective_config"] == {"agent_version": 1, "node_note": "Prefer metric units.", "validator_severity": {"V-WARN": "error"}}
    assert refs["source"] == {"kind": "workflow", "node": "act_qualify"} and refs["actor_role"] == "workflow_engine"
    assert repo.versions[next(iter(repo.versions))]["definition"]["instructions"] == "You qualify requests."  # the stored version is untouched


@pytest.mark.parametrize("extra", [
    {"overrides": {"validator_severity": {"V-ERR": "warn"}}},
    {"overrides": {"node_note": "x" * 1001}},
    {"overrides": {"mystery": 1}},
    {"source": {"kind": "magic", "node": "a"}},
    {"source": {"kind": "test", "node": "bad node!"}},
    {"source": {"kind": "test", "extra": 1}},
    {"source": "workflow"},
])
def test_bad_overrides_and_sources_are_a_422_before_any_run(extra):
    repo = MemoryRepo(T)
    repo.add_agent_version(with_validators().to_dict())
    with TestClient(app_for(repo, {})) as c:
        r = c.post(RUNS, json={"agent": "toy", "inputs": {}, **extra}, headers=HDR)
    assert r.status_code == 422 and not repo.runs


def test_a_tightened_severity_changes_the_run_outcome():
    """A validator that only warned now blocks: the same output ends in review instead of succeeding."""
    repo = MemoryRepo(T)
    repo.add_agent_version(with_validators().to_dict())
    from app.agent_builder.api import router  # noqa: F401

    def factory(request, r):
        v = lambda definition: RuleValidator(lambda out, ctx: [err("warn turned error", id="V-WARN")] if any(x.id == "V-WARN" and x.severity == "error" for x in definition.validators) else [])  # noqa: E731
        return make_runner(r, [submit(GOOD)] * 4, validator_factory=v)[0]

    app = app_for(repo, {})
    app.state.agent_builder_runner_factory = factory
    with TestClient(app) as c:
        plain = c.post(RUNS, json={"agent": "toy", "inputs": {}}, headers=HDR).json()
        tight = c.post(RUNS, json={"agent": "toy", "inputs": {}, "overrides": {"validator_severity": {"V-WARN": "error"}}}, headers=HDR).json()
    assert plain["status"] == "succeeded" and tight["status"] == "review"


# ---------------------------------------------------------------- record_sources: each workflow node picks its own master form
PO_FORM = "85dc9cd7-63ef-4d19-a23e-b13159c87534"
OTHER_FORM = "0b5e6a51-1f0e-4a52-9a43-7c2d1e9f0a11"


def with_records():
    d = definition()
    d["tools"] = [*d.get("tools", []), "find_record"]
    d["records"] = [{"name": "po_master", "description": "The PO master.", "form": "PO Master"},
                    {"name": "vendors", "description": "Vendor list.", "form_id": PO_FORM}]
    return definition_from_dict(d)


def test_record_sources_point_a_master_at_another_form_for_the_run_only():
    d = with_records()
    got = validate_overrides(d, {"record_sources": {"po_master": OTHER_FORM.upper()}})
    assert got == {"record_sources": {"po_master": OTHER_FORM}}
    applied = apply_overrides(d, got)
    by_name = {r.name: r for r in applied.records}
    assert by_name["po_master"].form_id == OTHER_FORM and by_name["po_master"].form is None
    assert by_name["vendors"].form_id == PO_FORM  # a master the node does not name keeps the agent's form
    assert {r.name: r.form for r in d.records}["po_master"] == "PO Master"  # the stored definition is unchanged
    assert validate_overrides(d, {"record_sources": {}}) == {}


@pytest.mark.parametrize("bad", [{"record_sources": []}, {"record_sources": {"nope": OTHER_FORM}},
                                 {"record_sources": {"po_master": "PO Master"}}, {"record_sources": {"po_master": 5}}])
def test_bad_record_sources_are_refused(bad):
    with pytest.raises(ValueError):
        validate_overrides(with_records(), bad)


async def test_the_records_section_lists_the_masters_a_step_can_point_elsewhere():
    from app.agent_builder.draft_api import READ_SECTIONS, WRITE_SECTIONS, section_value

    assert "records" in READ_SECTIONS and "records" not in WRITE_SECTIONS  # read only: the form is chosen per workflow step
    got = await section_value(None, {"definition": with_records().to_dict()}, "records")
    assert got == [{"name": "po_master", "description": "The PO master.", "form": "PO Master", "form_id": None, "optional": False,
                    "entity": None, "connector_id": None},
                   {"name": "vendors", "description": "Vendor list.", "form": None, "form_id": PO_FORM, "optional": False,
                    "entity": None, "connector_id": None}]


# ---------------------------------------------------------------- optional masters: each workflow chooses one, or the work is skipped
VENDOR_FORM = "3c1f8e52-6a7b-4c9d-8e0f-1a2b3c4d5e6f"


def with_optional_master(**vendor):
    d = definition()
    d["tools"] = [*d.get("tools", []), "find_record"]
    d["records"] = [{"name": "po_master", "description": "The PO master.", "form": "PO Master"},
                    {"name": "vendor_master", "description": "The vendor master.", "optional": True, **vendor}]
    return definition_from_dict(d)


def test_an_optional_master_needs_no_form_and_keeps_older_hashes():
    from app.agent_builder.definition import DefinitionError

    d = with_optional_master()
    assert {r.name: r.optional for r in d.records} == {"po_master": None, "vendor_master": True}
    assert "optional" not in d.to_dict()["records"][0]  # unset stays out of the stored form (content hash of older agents)
    plain = definition()
    plain["tools"] = [*plain.get("tools", []), "find_record"]
    plain["records"] = [{"name": "po_master", "form": "PO Master", "optional": False}]
    assert "optional" not in definition_from_dict(plain).to_dict()["records"][0]
    plain["records"] = [{"name": "po_master"}]  # not optional: a form is still required
    with pytest.raises((DefinitionError, ValueError)):
        definition_from_dict(plain)


def test_an_optional_master_the_workflow_did_not_choose_is_removed_and_the_model_is_told():
    d = with_optional_master()
    run = resolve_optional_records(d)
    assert [r.name for r in run.records] == ["po_master"] and "find_record" in run.tools
    assert "`vendor_master`: not chosen for this workflow" in run.instructions
    assert [r.name for r in d.records] == ["po_master", "vendor_master"]  # the stored definition is unchanged


def test_an_optional_master_the_workflow_chose_is_kept():
    d = with_optional_master()
    run = resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"vendor_master": VENDOR_FORM}})))
    assert {r.name: r.form_id for r in run.records}["vendor_master"] == VENDOR_FORM
    assert "`vendor_master`: available" in run.instructions and "not chosen" not in run.instructions


def test_a_definition_default_form_counts_as_chosen():
    run = resolve_optional_records(with_optional_master(form="Vendor Master"))
    assert [r.name for r in run.records] == ["po_master", "vendor_master"]


def test_only_optional_masters_and_none_chosen_drops_find_record():
    d = definition()
    d["tools"] = [*d.get("tools", []), "find_record"]
    d["records"] = [{"name": "vendor_master", "optional": True}]
    run = resolve_optional_records(definition_from_dict(d))
    assert run.records is None and "find_record" not in run.tools


def test_an_agent_without_optional_masters_is_unchanged():
    d = with_records()
    assert resolve_optional_records(d) is d
    assert resolve_optional_records(definition_from_dict(definition())) is not None


def test_record_sources_on_an_agent_without_records_is_a_clear_error():
    with pytest.raises(ValueError, match="unknown master"):
        validate_overrides(definition_from_dict(definition()), {"record_sources": {"vendor_master": VENDOR_FORM}})
