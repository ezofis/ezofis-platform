"""Phase 2 (P2-A): inputs.files[].blob_path through the tenant blob reader (fake reader), the size cap, the local-path refusal, and the
server-side preparation of `inputs.documents` for agents that declare them (the Qualify inputs gap). No real storage, no real model."""
import base64
import json

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

pytest.importorskip("pymupdf")

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import files as F  # noqa: E402
from app.agent_builder.docprep import textlayer as tl  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit  # noqa: E402

T, OTHER = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
RUNS = f"/internal/agent-builder/tenants/{T}/agent-runs"
PDF = S.text_pdf()
SCAN = S.scanned_pdf()


def hdr(role="tenant_admin", tenant=T):
    return {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": "someone@example.com", "X-Tenant-Id": tenant}


# ------------------------------------------------------------------ path validation
@pytest.mark.parametrize("path", ["inbox/2026/11/14/aaaa_spec.pdf", "a.pdf", "folder with space/f (1).pdf", "x/y/z.eml"])
def test_good_blob_paths(path):
    assert F.validate_blob_path(path) == path


@pytest.mark.parametrize("path", ["", "  ", "/abs.pdf", "../x.pdf", "a/../../b.pdf", "a/./b.pdf", "a//b.pdf", "a/b/", "a\\b.pdf", "https://x.blob.core.windows.net/c/b.pdf",
                                   "ezts" + "a" * 32 + "/b.pdf", "EZTS" + "A" * 32 + "/b.pdf", "a?sv=1", "a#frag", "a\x00b", " lead.pdf", "x" * 1025, None, 5, ["a"]])
def test_bad_blob_paths_are_refused(path):
    with pytest.raises(ValueError):
        F.validate_blob_path(path)


def test_a_folder_that_merely_starts_with_the_prefix_is_fine():
    assert F.validate_blob_path("eztsreports/a.pdf") == "eztsreports/a.pdf"


def test_validate_files_rules():
    ok = F.validate_files([{"blob_path": "in/a.pdf"}, {"name": "b.pdf", "content_b64": "QQ=="}], allow_local_paths=False)
    assert ok[0]["name"] == "a.pdf" and ok[1]["name"] == "b.pdf"
    for bad in ["x", [1], [{}], [{"blob_path": "a", "content_b64": "QQ=="}], [{"blob_path": "a", "extra": 1}], [{"path": "/etc/passwd"}], [{"content_b64": 5}],
                [{"blob_path": "a", "name": ""}], [{"blob_path": "a"}] * 51]:
        with pytest.raises(ValueError):
            F.validate_files(bad, allow_local_paths=False)
    assert F.validate_files([{"path": "/data/x.pdf"}], allow_local_paths=True)[0]["path"] == "/data/x.pdf"


# ------------------------------------------------------------------ RunFiles
class Reader:
    def __init__(self, blobs):
        self.blobs, self.calls = blobs, []

    def __call__(self, tenant_id, path, max_bytes):
        self.calls.append((tenant_id, path, max_bytes))
        if path not in self.blobs.get(tenant_id, {}):
            raise F.BlobProblem("file_not_found", "missing")
        data = self.blobs[tenant_id][path]
        if len(data) > max_bytes:
            raise F.BlobProblem("file_too_large", f"{len(data)} bytes")
        return data


def test_run_files_reads_each_path_once_and_remembers_failures():
    r = Reader({T: {"a.pdf": PDF}})
    rf = F.RunFiles(T, r, 10_000_000)
    assert rf.fetch("a.pdf") == PDF and rf.fetch("a.pdf") == PDF
    for _ in range(2):
        with pytest.raises(F.BlobProblem):
            rf.fetch("gone.pdf")
    assert [c[1] for c in r.calls] == ["a.pdf", "gone.pdf"]


def test_run_files_enforces_the_cap_even_when_the_reader_does_not():
    rf = F.RunFiles(T, lambda t, p, m: b"x" * 50, 10)
    with pytest.raises(F.BlobProblem) as e:
        rf.fetch("a")
    assert e.value.reason == "file_too_large"


def test_prepare_files_reads_blob_paths_through_the_bound_run_files():
    rf = F.RunFiles(T, Reader({T: {"in/spec.pdf": PDF, "in/scan.pdf": SCAN}}), 10_000_000)
    token = F.current_run_files.set(rf)
    try:
        prep = tl.prepare_files([{"name": "spec.pdf", "blob_path": "in/spec.pdf"}, {"name": "scan.pdf", "blob_path": "in/scan.pdf"},
                                 {"name": "gone.pdf", "blob_path": "in/gone.pdf"}])
    finally:
        F.current_run_files.reset(token)
    st = {d["name"]: (d["status"], d["reason"]) for d in prep["documents"].values()}
    assert st["spec.pdf"] == ("ok", None)
    assert st["scan.pdf"][0] == "needs_ocr"  # no OCR anywhere: a scan is reported, not read
    assert st["gone.pdf"] == ("unreadable", "file_not_found")


def test_blob_path_without_a_bound_reader_is_unreadable_not_a_crash():
    prep = tl.prepare_files([{"name": "a.pdf", "blob_path": "in/a.pdf"}])
    assert next(iter(prep["documents"].values()))["reason"] == "storage_unavailable"


# ------------------------------------------------------------------ the API
def make_app(repo, script, reader, monkeypatch, **settings):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    for k, v in settings.items():
        monkeypatch.setattr(config._base_settings(), k, v, raising=False)
    app = FastAPI()
    app.include_router(run_api.router)
    app.state.agent_builder_blob_reader = reader
    app.state.agent_builder_runner_factory = lambda request, r: make_runner(r, script())[0]

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    return app


def tool_results(repo, name):
    out = []
    for steps in repo.steps.values():
        out += [s["response"] for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name") == name]
    return out


def docprep_repo():
    repo = MemoryRepo(T)
    repo.add_agent_version(definition(tools=["list_attachments", "read_attachment", "submit_output"]))
    return repo


def test_blob_paths_are_read_from_the_tenant_of_the_path_and_shown_to_the_tools(monkeypatch):
    repo = docprep_repo()
    reader = Reader({T: {"inbox/spec.pdf": PDF, "inbox/scan.pdf": SCAN}, OTHER: {"inbox/spec.pdf": b"OTHER TENANT"}})
    app = make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], reader, monkeypatch)
    with TestClient(app) as c:
        files = [{"name": "spec.pdf", "blob_path": "inbox/spec.pdf"}, {"name": "scan.pdf", "blob_path": "inbox/scan.pdf"}]
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"files": files}}, headers=hdr())
    assert r.status_code == 200 and r.json()["status"] == "succeeded", r.text
    assert {c_[0] for c_ in reader.calls} == {T}  # never another tenant's container
    docs = {d["name"]: d["status"] for d in tool_results(repo, "list_attachments")[0]["documents"]}
    assert docs == {"spec.pdf": "ok", "scan.pdf": "needs_ocr"}
    run = next(iter(repo.runs.values()))
    assert run["input_refs"]["blob_files"] == ["inbox/spec.pdf", "inbox/scan.pdf"] and run["input_refs"]["actor_role"] == "tenant_admin"
    assert reader.calls and all(c_[1] in ("inbox/spec.pdf", "inbox/scan.pdf") for c_ in reader.calls) and len(reader.calls) == 2  # read once, not per tool call


def test_staff_acting_on_a_tenant_reads_that_tenants_container(monkeypatch):
    repo = docprep_repo()
    reader = Reader({T: {"a.pdf": PDF}})
    app = make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], reader, monkeypatch)
    with TestClient(app) as c:
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"files": [{"blob_path": "a.pdf"}]}}, headers=hdr("staff", OTHER))
    assert r.status_code == 200 and reader.calls[0][0] == T


@pytest.mark.parametrize("path", ["../other/x.pdf", "/x.pdf", "ezts" + "b" * 32 + "/x.pdf", "https://a.blob.core.windows.net/c/x.pdf"])
def test_a_path_that_could_reach_another_tenant_is_a_422_and_no_run(monkeypatch, path):
    repo = docprep_repo()
    reader = Reader({T: {"x.pdf": PDF}})
    with TestClient(make_app(repo, lambda: [], reader, monkeypatch)) as c:
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"files": [{"blob_path": path}]}}, headers=hdr())
    assert r.status_code == 422 and not repo.runs and not reader.calls


def test_a_file_over_the_cap_becomes_an_unreadable_document_not_a_failed_run(monkeypatch):
    repo = docprep_repo()
    big = PDF + b"\x00" * 5000
    reader = Reader({T: {"big.pdf": big, "ok.pdf": PDF}})
    app = make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], reader, monkeypatch, agent_builder_max_file_bytes=len(PDF) + 100)
    with TestClient(app) as c:
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"files": [{"name": "big.pdf", "blob_path": "big.pdf"}, {"name": "ok.pdf", "blob_path": "ok.pdf"}]}}, headers=hdr())
    assert r.status_code == 200 and r.json()["status"] == "succeeded"
    docs = {d["name"]: (d["status"], d["reason"]) for d in tool_results(repo, "list_attachments")[0]["documents"]}
    assert docs == {"big.pdf": ("unreadable", "file_too_large"), "ok.pdf": ("ok", None)}
    assert reader.calls[0][2] == len(PDF) + 100  # the cap is passed to the reader so it can refuse before downloading


def test_the_default_cap_is_100mb_and_far_above_the_body_cap():
    st = config.get_settings()
    assert st.agent_builder_max_file_bytes == 100_000_000 > st.agent_builder_max_input_bytes * 10


def test_content_b64_still_works_for_small_files_and_the_body_cap_still_applies(monkeypatch):
    repo = docprep_repo()
    app = make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], Reader({}), monkeypatch, agent_builder_max_input_bytes=8000)
    with TestClient(app) as c:
        small = [{"name": "spec.pdf", "content_b64": base64.b64encode(PDF).decode()}]
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"files": small}}, headers=hdr())
        assert r.status_code == 200 and tool_results(repo, "list_attachments")[0]["documents"][0]["status"] == "ok"
        huge = [{"name": "spec.pdf", "content_b64": base64.b64encode(PDF * 40).decode()}]
        assert c.post(RUNS, json={"agent": "toy", "inputs": {"files": huge}}, headers=hdr()).status_code == 413


def test_local_paths_are_refused_unless_enabled(monkeypatch, tmp_path):
    repo = docprep_repo()
    f = tmp_path / "spec.pdf"
    f.write_bytes(PDF)
    body = {"agent": "toy", "inputs": {"files": [{"path": str(f)}]}}
    with TestClient(make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], Reader({}), monkeypatch)) as c:
        assert c.post(RUNS, json=body, headers=hdr()).status_code == 422 and not repo.runs
    with TestClient(make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], Reader({}), monkeypatch, agent_builder_allow_local_paths=True)) as c:
        assert c.post(RUNS, json=body, headers=hdr()).status_code == 200


def test_async_runs_read_blobs_in_the_background_task_too(monkeypatch):
    repo = docprep_repo()
    reader = Reader({T: {"a.pdf": PDF}})
    app = make_app(repo, lambda: [tool_turn(("list_attachments", {})), submit(GOOD)], reader, monkeypatch)
    with TestClient(app) as c:
        r = c.post(RUNS, json={"agent": "toy", "mode": "async", "inputs": {"files": [{"blob_path": "a.pdf"}]}}, headers=hdr("workflow_engine"))
        assert r.status_code == 202
        rid = r.json()["run_id"]
        for _ in range(100):
            if repo.runs[rid]["status"] != "running":
                break
            import time

            time.sleep(0.05)
    assert repo.runs[rid]["status"] == "succeeded"
    assert tool_results(repo, "list_attachments")[0]["documents"][0]["status"] == "ok"
    assert repo.runs[rid]["input_refs"]["actor_role"] == "workflow_engine"


# ------------------------------------------------------------------ Qualify inputs gap: server-side preparation
def qualify_like_repo():
    repo = MemoryRepo(T)
    repo.add_agent_version(definition(inputs={"documents": ["documents"], "fields": ["email"]}))
    return repo


def test_files_are_prepared_server_side_for_an_agent_that_declares_documents(monkeypatch):
    repo = qualify_like_repo()
    eml = S.eml([("spec.pdf", PDF, "application/pdf"), ("scan.pdf", SCAN, "application/pdf")])
    reader = Reader({T: {"inbox/rfq.eml": eml}})
    seen = {}

    def script():
        def see(req):
            seen["user"] = next(m["content"] for m in req.messages if m["role"] == "user")
            return submit(GOOD)

        return [see]

    with TestClient(make_app(repo, script, reader, monkeypatch)) as c:
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"files": [{"name": "rfq.eml", "blob_path": "inbox/rfq.eml"}]}}, headers=hdr())
    assert r.status_code == 200 and r.json()["status"] == "succeeded", r.text
    run = next(iter(repo.runs.values()))
    assert run["input_refs"]["documents"] == ["email", "email-att1", "email-att2"]
    assert "Provide new closed loop door operators" in seen["user"]       # the specification's text reached the model
    assert "email-att2" in seen["user"].split("Unreadable attachments")[1]  # the scan is listed as unreadable, not guessed
    assert "inbox/rfq.eml" in json.dumps(run["input_refs"]["blob_files"])


def test_caller_prepared_documents_are_left_alone(monkeypatch):
    repo = qualify_like_repo()
    reader = Reader({})
    docs = {"d1": {"name": "x.txt", "kind": "text", "status": "ok", "text": "hello", "unreadable": False}}
    with TestClient(make_app(repo, lambda: [submit(GOOD)], reader, monkeypatch)) as c:
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"documents": docs, "files": [{"blob_path": "a.pdf"}]}}, headers=hdr())
    assert r.status_code == 200 and next(iter(repo.runs.values()))["input_refs"]["documents"] == ["d1"]


def test_an_agent_without_declared_documents_gets_no_server_side_preparation(monkeypatch):
    repo = docprep_repo()
    with TestClient(make_app(repo, lambda: [submit(GOOD)], Reader({T: {"a.pdf": PDF}}), monkeypatch)) as c:
        c.post(RUNS, json={"agent": "toy", "inputs": {"files": [{"blob_path": "a.pdf"}]}}, headers=hdr())
    assert next(iter(repo.runs.values()))["input_refs"]["documents"] == []


async def test_prepare_inputs_is_cached_by_content_hash_across_agents():
    """Document Preparation then Qualify on the same bytes parse once."""
    from app.agent_builder.definition import definition_from_dict

    cache = tl.PrepCache()
    files = [{"name": "spec.pdf", "content_b64": base64.b64encode(PDF).decode()}]
    tl.prepare_files(files, cache=cache)
    tl.prepare_files(files, cache=cache)
    assert cache.parses == 1
    d = definition_from_dict(definition(inputs={"documents": ["documents"]}))
    before = tl.DEFAULT_CACHE.parses
    await F.prepare_inputs(d, {"files": files}, None)
    await F.prepare_inputs(d, {"files": files}, None)
    assert tl.DEFAULT_CACHE.parses - before <= 1
