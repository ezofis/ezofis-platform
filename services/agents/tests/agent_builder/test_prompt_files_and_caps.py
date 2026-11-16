"""The prompt never carries file bytes, and the built-in agents cap their output (the 429-at-admission fix)."""
import base64
from pathlib import Path

import yaml

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.runner.prompt import build_user_message, select_fields

BUILTIN = Path(__file__).resolve().parents[2] / "app" / "agent_builder" / "builtin"


def definition(name: str):
    return definition_from_dict(yaml.safe_load((BUILTIN / f"{name}.yaml").read_text()))


def test_inline_file_bytes_never_reach_the_prompt_but_names_and_paths_do():
    big = base64.b64encode(b"%PDF-" + b"0" * 600_000).decode()
    inputs = {"files": [{"name": "scan.pdf", "content_b64": big}, {"name": "spec.pdf", "blob_path": "ezts1/a/spec.pdf"}], "subject": "RFQ"}
    d = definition("document-preparation")
    message, _ = build_user_message(d, inputs, {}, has_read_document=True)
    assert big[:200] not in message and len(message) < 2000
    assert "scan.pdf" in message and "ezts1/a/spec.pdf" in message and "RFQ" in message
    # the real inputs are untouched: the tools still read the bytes
    assert inputs["files"][0]["content_b64"] == big
    assert select_fields(d, inputs)["files"][0] == {"name": "scan.pdf"}


def test_dotted_files_paths_are_cleaned_too():
    d = definition("ftl-qualify")
    d.inputs.fields[:] = ["files", "email"]
    out = select_fields(d, {"files": [{"name": "a", "content_b64": "AAAA"}], "email": {"subject": "s"}})
    assert out["files"] == [{"name": "a"}] and out["email"] == {"subject": "s"}


def test_the_builtin_agents_cap_their_output():
    assert definition("document-preparation").model.params.max_tokens == 12000
    assert definition("ftl-qualify").model.params.max_tokens == 24000
