"""A Prompt agent step that keeps its own prompt and answer format (no real LLM or OCR calls)."""
import asyncio
import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agents.prompt_agent import PromptAgent
from app.agents.prompt_agent_prompts import router as prompts_router
from app.agents.prompt_inputs import page_limit, read_files
from app.agents.prompt_format import clean_fields, missing_required, sample_fields
from tests.test_prompt_agent_step import FakeCatalog, FakeLlm, _fakes, _job, _run

FIELDS = [{"name": "supplier", "type": "text", "required": True}, {"name": "total", "type": "number", "required": False}]


class ScriptedLlm(FakeLlm):
    """One prepared answer per call."""

    async def chat_completion(self, messages, **overrides):
        self.content = self.answers.pop(0)
        return await super().chat_completion(messages, **overrides)

    def __init__(self, *answers):
        super().__init__("")
        self.answers = list(answers)


def _own(monkeypatch, llm, output_format, **extra):
    _fakes(monkeypatch)
    job = {**_job("own"), "prompt_text": "Read the supplier.", "output_format": output_format, **extra}
    return _run(PromptAgent(llm, catalog_store=FakeCatalog(), dispatcher=object()), job)["prompt_result"]


def test_own_prompt_runs_with_its_format_and_model(monkeypatch):
    llm = ScriptedLlm('{"supplier": "Acme", "total": null}')
    result = _own(monkeypatch, llm, {"kind": "json", "fields": FIELDS}, model="gpt-5.4-mini")

    assert (result["status"], result["json"]) == ("SUCCEEDED", {"supplier": "Acme", "total": None})
    messages, overrides = llm.calls[0]
    assert messages[0]["content"].startswith("Read the supplier.")
    assert '"supplier": "text"' in messages[0]["content"]
    assert overrides["model"] == "azure/gpt-5.4-mini"


def test_an_empty_required_field_fails_and_keeps_the_answer(monkeypatch):
    result = _own(monkeypatch, ScriptedLlm('{"supplier": " ", "total": 5}'), {"kind": "json", "fields": FIELDS})

    assert result["status"] == "FAILED"
    assert result["error"] == "Required but empty: supplier"
    assert result["json"]["total"] == 5


def test_a_bad_answer_is_asked_for_once_more(monkeypatch):
    llm = ScriptedLlm("sorry", '{"supplier": "Acme"}')
    assert _own(monkeypatch, llm, {"kind": "json", "fields": FIELDS})["status"] == "SUCCEEDED"
    assert len(llm.calls) == 2

    llm = ScriptedLlm("sorry", "[]")
    assert _own(monkeypatch, llm, {"kind": "json", "fields": FIELDS})["status"] == "FAILED"


def test_a_text_answer_stays_text(monkeypatch):
    result = _own(monkeypatch, ScriptedLlm("A short summary."), {"kind": "text"})
    assert (result["status"], result["text"], result["json"]) == ("SUCCEEDED", "A short summary.", None)


def test_own_prompt_without_a_format_does_not_call_the_model(monkeypatch):
    llm = ScriptedLlm()
    assert _own(monkeypatch, llm, None)["status"] == "FAILED"
    assert llm.calls == []


def test_required_fields_are_checked_in_every_row_and_zero_or_no_counts_as_filled():
    fields = clean_fields([
        {"name": "paid", "type": "yes_no", "required": True},
        {"name": "lines", "type": "list", "fields": [{"name": "qty", "type": "number", "required": True}]},
    ])
    assert missing_required(fields, {"paid": False, "lines": [{"qty": 0}]}) == []
    assert missing_required(fields, {"paid": None, "lines": [{"qty": 1}, {}]}) == ["paid", "lines.qty"]


def test_a_json_sample_in_the_prompt_gives_the_fields():
    fields = sample_fields('Read it. Skip {this}. Answer:\n{"no": "A1", "total": 1.5, "paid": true, "lines": [{"item": "x", "qty": 1}]}\nThanks')
    assert [(f["name"], f["type"]) for f in fields] == [("no", "text"), ("total", "number"), ("paid", "yes_no"), ("lines", "list")]
    assert [f["name"] for f in fields[3]["fields"]] == ["item", "qty"]
    assert sample_fields("Summarise the document.") is None
    assert sample_fields('A list: [{"a": 1}]') is None


def _format(monkeypatch, prompt, answer=""):
    _fakes(monkeypatch)
    app = FastAPI()
    app.state.llm_adapter = llm = FakeLlm(answer)
    app.include_router(prompts_router)
    return TestClient(app).post("/api/agents/prompt-agent/prompt/format", json={"prompt": prompt}), llm


def test_format_uses_the_sample_without_asking_ai(monkeypatch):
    response, llm = _format(monkeypatch, 'Answer {"supplier": "Acme"}')
    assert response.json()["source"] == "sample"
    assert llm.calls == []


def test_format_comes_from_ai_without_a_sample(monkeypatch):
    answer = json.dumps({"kind": "json", "fields": [*FIELDS, {"name": "x", "type": "odd"}, {"type": "text"}]})
    body = _format(monkeypatch, "Find the supplier and total.", f"```json\n{answer}\n```")[0].json()
    assert [(f["name"], f["type"], f["required"]) for f in body["fields"]] == [
        ("supplier", "text", True), ("total", "number", False), ("x", "text", False)]
    assert _format(monkeypatch, "Summarise it.", '{"kind": "text"}')[0].json() == {"kind": "text", "fields": [], "source": "ai"}


def test_format_errors(monkeypatch):
    assert _format(monkeypatch, " ")[0].status_code == 400
    assert _format(monkeypatch, "Find it.", "no idea")[0].status_code == 502


def _try(monkeypatch, llm, settings, file=None):
    seen = _fakes(monkeypatch)
    app = FastAPI()
    app.state.llm_adapter, app.state.dispatcher = llm, object()
    app.include_router(prompts_router)
    data = {"tenant_id": "t", "workflow_id": "w", "settings": json.dumps(settings)}
    files = {"file": file} if file else None
    return TestClient(app).post("/api/agents/prompt-agent/prompt/try", data=data, files=files), seen


def test_a_test_run_reads_the_sample_like_a_request_file(monkeypatch):
    llm = ScriptedLlm('{"supplier": "", "total": 5}')
    settings = {"prompt": "Read the supplier.", "model": "gpt-5.4-mini", "format": {"kind": "json", "fields": FIELDS}}
    response, seen = _try(monkeypatch, llm, settings, ("sample.pdf", b"%PDF", "application/pdf"))

    body = response.json()
    assert (body["status"], body["error"], body["json"]["total"]) == ("FAILED", "Required but empty: supplier", 5)
    assert (seen["file_bytes"], seen["filename"]) == (b"%PDF", "sample.pdf")
    assert llm.calls[0][1]["model"] == "azure/gpt-5.4-mini"


def test_a_test_run_needs_a_prompt_and_a_filled_file(monkeypatch):
    llm = ScriptedLlm()
    assert _try(monkeypatch, llm, {"prompt": " "})[0].status_code == 400
    assert _try(monkeypatch, llm, {"prompt": "Read."}, ("a.pdf", b"", "application/pdf"))[0].status_code == 400
    assert llm.calls == []


def test_the_step_reads_all_files_form_fields_and_the_email(monkeypatch):
    llm = ScriptedLlm("Done.")
    seen = _fakes(monkeypatch)
    job = {
        **_job("own"), "prompt_text": "Summarise.", "output_format": {"kind": "text"}, "pages": 2,
        "filepaths": ["a/one.pdf", "a/two.pdf"], "form_fields": [{"label": "Amount", "value": "10"}, {"label": "Empty", "value": ""}],
        "email": {"subject": "Hello", "from": "sam@example.com", "body": "Please check."},
    }
    result = _run(PromptAgent(llm, catalog_store=FakeCatalog(), dispatcher=object()), job)["prompt_result"]

    assert result["status"] == "SUCCEEDED"
    assert seen["max_pages"] == 2
    asked = llm.calls[0][0][1]["content"]
    for part in ("--- File 1: one.pdf ---", "--- File 2: two.pdf ---", "Amount: 10", "Subject: Hello", "From: sam@example.com"):
        assert part in asked
    assert "Empty" not in asked


def test_one_unreadable_file_of_several_is_named_and_none_readable_fails(monkeypatch):
    async def ocr(engine, *, filepath, **_):
        return {"status": "FAILED", "error": "bad file"} if "bad" in filepath else {"status": "SUCCEEDED", "text": "Total 10"}

    monkeypatch.setattr("app.tools.ocr_tool.run_ocr_tool", ocr)
    read = lambda *paths: asyncio.run(read_files(object(), [{"filepath": p} for p in paths], 5, "t"))
    text, error = read("bad.pdf", "good.pdf")
    assert error is None and "Total 10" in text and "could not be read" in text
    assert read("bad.pdf") == ("", "bad file")


def test_pages_stay_between_1_and_20_and_are_5_when_not_set():
    assert [page_limit(v) for v in (None, "x", 0, 2, 99)] == [5, 5, 1, 2, 20]


def test_too_much_text_fails_without_asking_the_model(monkeypatch):
    llm = ScriptedLlm()
    result = _own(monkeypatch, llm, {"kind": "text"}, email={"body": "x" * 400_001})
    assert "too much text" in result["error"]
    assert llm.calls == []


def test_a_test_run_uses_the_typed_form_fields_without_a_file(monkeypatch):
    llm = ScriptedLlm("Done.")
    settings = {"prompt": "Summarise.", "format": {"kind": "text"}, "sample": {"form_fields": [{"label": "Amount", "value": "10"}]}}
    assert _try(monkeypatch, llm, settings)[0].json()["status"] == "SUCCEEDED"
    assert llm.calls[0][0][1]["content"] == "Form Fields:\nAmount: 10"
