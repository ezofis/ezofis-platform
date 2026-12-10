"""The built-in Document Preparation agent (WP7): definition, tools, and runs with a scripted model + the REAL CEL engine.

A failing validator is repaired and, if it stays wrong, ends in review: a preparation result that claims 'prepared' for a document
that needs OCR is never accepted."""
import json
from pathlib import Path

import pytest

pytest.importorskip("cel_expr_python")
pytest.importorskip("pymupdf")

from app.agent_builder.definition import load_definition_file  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402
from tests.agent_builder.runner_support import MemoryRepo, make_runner, submit  # noqa: E402

DEF_PATH = Path(__file__).resolve().parents[2] / "app" / "agent_builder" / "builtin" / "document-preparation.yaml"


def definition():
    return load_definition_file(DEF_PATH)


def details(**over):
    base = {"project_name": "10 Example Street Modernization", "customer_name": "Example Elevator Co", "contact_name": "Pat Example",
            "contact_email": "pat@example.com", "contact_phone": None, "deadline": "September 30, 2026", "site_address": "10 Example Street",
            "request_summary": "Modernize three passenger elevators."}
    return {**base, **over}


def doc(doc_id, name, kind, status, reason=None, pages=None, role="supporting"):
    return {"doc_id": doc_id, "name": name, "kind": kind, "status": status, "reason": reason, "page_count": pages, "role": role}


def result(status, documents, **over):
    out = {"status": status, "summary": "Prepared.", "spec_doc_id": "email-att1", "documents": documents, **details(), "headings": [],
           "needs_ocr": [d["name"] for d in documents if d["status"] == "needs_ocr"], "unreadable": [d["name"] for d in documents if d["status"] == "unreadable"],
           "warnings": []}
    return {**out, **over}


MESSAGE = doc("email", "rfq.eml (message)", "email_body", "ok", role="message")
SPEC = doc("email-att1", "spec.pdf", "pdf", "ok", pages=2, role="specification")
SCAN = doc("email-att2", "scan.pdf", "pdf", "needs_ocr", "no_text_layer", role="supporting")
INPUTS = {"files": S.files_input(("rfq.eml", S.eml([("spec.pdf", S.text_pdf(), "application/pdf"), ("scan.pdf", S.scanned_pdf(), "application/pdf")])))}


async def world(inputs=INPUTS):
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition().to_dict())
    return repo, vid


# ------------------------------------------------------------------ definition
def test_definition_loads_has_no_ocr_tool_and_passes_the_static_publish_check():
    """OCR is done by the platform before the agent runs (docprep/ocr.py), never by a tool the model can call."""
    d = definition()
    assert d.agent == "document-preparation" and d.kind == "extract"
    assert set(d.tools) == {"list_attachments", "read_email", "read_attachment", "detect_headings", "read_form_fields", "load_skill", "submit_output"}
    assert not [t for t in d.tools if "ocr" in t.lower()]
    text = DEF_PATH.read_text()
    assert "through the OCR service" in text and "OCR can misread characters" in text
    assert check_definition_validators(d) == []


# ----------------------------------------------------------------------- tools
async def run_tool(name, args, files):
    d = definition()
    ctx = ToolContext(repo=None, agent_id="a", definition=d, inputs={"files": files})
    res = await registry_for(d.tools).execute(name, json.dumps(args), ctx)
    return res


async def test_list_attachments_reports_platform_statuses_and_overall_status():
    res = await run_tool("list_attachments", {}, INPUTS["files"])
    assert res.ok
    c = res.content
    by = {d["name"]: d["status"] for d in c["documents"]}
    assert by == {"rfq.eml (message)": "ok", "spec.pdf": "ok", "scan.pdf": "needs_ocr"}
    assert c["overall_status"] == "partial" and c["needs_ocr"] == ["scan.pdf"] and c["email"]["subject"].startswith("RFQ")


async def test_read_attachment_pages_and_needs_ocr_returns_no_text():
    ok = (await run_tool("read_attachment", {"doc_id": "email-att1", "page_start": 2, "page_end": 2}, INPUTS["files"])).content
    assert ok["pages"] == [2, 2] and "[page 2]" in ok["text"] and "door operators" in ok["text"] and "[page 1]" not in ok["text"]
    scan = (await run_tool("read_attachment", {"doc_id": "email-att2"}, INPUTS["files"])).content
    assert scan["status"] == "needs_ocr" and scan["text"] == "" and "OCR" in scan["next_step"]


async def test_tools_reject_unknown_documents_and_model_supplied_paths():
    bad = await run_tool("read_attachment", {"doc_id": "../../etc/passwd"}, INPUTS["files"])
    assert not bad.ok and "unknown document" in bad.error
    extra = await run_tool("read_attachment", {"doc_id": "email", "path": "/etc/passwd"}, INPUTS["files"])
    assert not extra.ok and "invalid arguments" in extra.error  # additionalProperties: false
    none = await run_tool("list_attachments", {}, [])
    assert not none.ok and "no input files" in none.error


async def test_read_email_headings_and_form_fields():
    files = S.files_input(("form.pdf", S.form_pdf()))
    ff = (await run_tool("read_form_fields", {"doc_id": "file"}, files)).content
    assert ff["form_fields"][0]["value"] == "4"
    hd = (await run_tool("detect_headings", {"doc_id": "email-att1"}, INPUTS["files"])).content
    assert any("PART 2" in h["text"] for h in hd["headings"])
    em = (await run_tool("read_email", {}, INPUTS["files"])).content
    assert "Pat Example" in em["text"] and em["from"].startswith("Pat Example")


# ------------------------------------------------------------------- full runs
async def test_partial_preparation_succeeds_and_routes_PARTIAL():
    repo, vid = await world()
    script = [tool_turn(("list_attachments", {})), tool_turn(("read_email", {}), ("read_attachment", {"doc_id": "email-att1"})),
              submit(result("partial", [MESSAGE, SPEC, SCAN]))]
    runner, fake = make_runner(repo, script, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "PARTIAL"
    assert env["output"]["needs_ocr"] == ["scan.pdf"] and fake.calls == 3
    tool_msg = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert tool_msg["overall_status"] == "partial"


async def test_only_scan_gives_needs_ocr_status():
    files = S.files_input(("scan.pdf", S.scanned_pdf()))
    repo, vid = await world()
    out = result("needs_ocr", [doc("file", "scan.pdf", "pdf", "needs_ocr", "no_text_layer")], spec_doc_id=None, **details(project_name=None, customer_name=None, contact_name=None, contact_email=None, deadline=None, site_address=None, request_summary=None),
                 warnings=["No text layer: add the platform OCR agent before this agent."])
    runner, _ = make_runner(repo, [tool_turn(("list_attachments", {})), submit(out)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, {"files": files})
    assert env["status"] == "succeeded" and env["outcome"] == "NEEDS_OCR"


async def test_claiming_prepared_with_a_scan_is_repaired_then_accepted():
    repo, vid = await world()
    wrong = result("prepared", [MESSAGE, SPEC, SCAN])
    runner, fake = make_runner(repo, [tool_turn(("list_attachments", {})), submit(wrong), submit(result("partial", [MESSAGE, SPEC, SCAN]))],
                               validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "PARTIAL"
    feedback = json.loads(next(m for m in reversed(fake.requests[2].messages) if m["role"] == "tool")["content"])
    assert feedback["accepted"] is False and feedback["errors"][0]["id"] == "DP-PREPARED"


async def test_stubborn_wrong_status_ends_in_review_not_a_guess():
    repo, vid = await world()
    wrong = result("prepared", [MESSAGE, SPEC, SCAN])
    runner, _ = make_runner(repo, [submit(wrong)] * 3, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and env["outcome"] == "NEEDS_REVIEW" and env["output"] is None
    assert any(w["rule"] == "DP-PREPARED" for w in env["warnings"])


async def test_inconsistent_ocr_list_and_missing_reason_are_rejected():
    repo, vid = await world()
    bad = result("partial", [MESSAGE, SPEC, doc("email-att2", "scan.pdf", "pdf", "needs_ocr", None)], needs_ocr=[])
    runner, _ = make_runner(repo, [submit(bad)] * 3, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    ids = {w["rule"] for w in env["warnings"]}
    assert env["status"] == "review" and {"DP-OCR-LIST", "DP-REASON"} <= ids


async def test_spec_must_be_a_readable_document():
    repo, vid = await world()
    bad = result("partial", [MESSAGE, SPEC, SCAN], spec_doc_id="email-att2")
    runner, _ = make_runner(repo, [submit(bad)] * 3, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and {w["rule"] for w in env["warnings"]} == {"DP-SPEC"}


async def test_missing_project_and_customer_is_only_a_warning():
    repo, vid = await world()
    out = result("prepared", [MESSAGE, SPEC], **details(project_name=None))
    runner, _ = make_runner(repo, [submit(out)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "READY"
    assert [w["rule"] for w in env["warnings"]] == ["DP-FIELDS"]


# ---- P2-I replay fix: scanned specification + readable message
SCAN_ONLY_INPUTS = {"files": S.files_input(("rfq.eml", S.eml([("scan.pdf", S.scanned_pdf(), "application/pdf")])))}


async def test_scanned_pdf_with_a_readable_message_is_needs_ocr_and_partial_is_refused():
    repo, vid = await world()
    docs = [MESSAGE, doc("email-att1", "scan.pdf", "pdf", "needs_ocr", "no_text_layer", role="supporting")]
    good = result("needs_ocr", docs, spec_doc_id=None)
    wrong = result("partial", docs, spec_doc_id="email")
    runner, fake = make_runner(repo, [tool_turn(("list_attachments", {})), submit(wrong), submit(good)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, SCAN_ONLY_INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "NEEDS_OCR"
    listed = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert listed["overall_status"] == "needs_ocr"
    feedback = json.loads(next(m for m in reversed(fake.requests[2].messages) if m["role"] == "tool")["content"])
    assert feedback["accepted"] is False and "DP-PARTIAL" in {e["id"] for e in feedback["errors"]}


async def test_unreadable_specification_with_no_ocr_remedy_is_failed():
    repo, vid = await world()
    docs = [MESSAGE, doc("email-att1", "broken.pdf", "pdf", "unreadable", "unreadable_pdf", role="supporting")]
    runner, _ = make_runner(repo, [submit(result("failed", docs, spec_doc_id=None, unreadable=["broken.pdf"]))], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, SCAN_ONLY_INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "FAILED"


def test_the_definition_asks_for_no_reasoning():
    assert definition().model.params.reasoning_effort == "none"
