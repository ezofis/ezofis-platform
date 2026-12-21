"""Prompt agent step mode (workflow Prompt agent step) and the prompt read/save endpoints.

The prompt comes from the catalog table by tenant, workflow and step; OCR and the model are fakes (no real LLM calls).
"""
import asyncio

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agents.prompt_agent import PromptAgent
from app.agents.prompt_agent_prompts import router as prompts_router

TENANT = "11111111-1111-4111-8111-111111111111"
WORKFLOW = "22222222-2222-4222-8222-222222222222"


class FakeCatalog:
    def __init__(self, prompts=None):
        self.prompts = dict(prompts or {})
        self.saved = []

    async def get_prompt_agent_prompt(self, tenant_id, workflow_id, step):
        prompt = self.prompts.get((tenant_id, workflow_id, step))
        return {"prompt": prompt, "model": None} if prompt else None

    async def save_prompt_agent_prompt(self, tenant_id, workflow_id, step, prompt, model=None):
        self.saved.append((tenant_id, workflow_id, step, prompt, model))
        self.prompts[(tenant_id, workflow_id, step)] = prompt


class FakeLlm:
    def __init__(self, content):
        self.content = content
        self.calls = []

    async def chat_completion(self, messages, **overrides):
        self.calls.append((messages, overrides))
        return {"content": self.content, "usage": {"prompt_tokens": 100, "completion_tokens": 10, "total_tokens": 110}}


def _fakes(monkeypatch, ocr_text="INVOICE NO 1 TOTAL DUE 10.00", ocr_status="SUCCEEDED"):
    seen = {}

    async def fake_ocr(engine, **kwargs):
        seen.update(kwargs)
        return {"status": ocr_status, "text": ocr_text, "error": None if ocr_status != "FAILED" else "bad file"}

    monkeypatch.setattr("app.tools.ocr_tool.run_ocr_tool", fake_ocr)
    monkeypatch.setattr(
        "app.llm.model_presets.resolve_preset_overrides",
        lambda preset: {"model": f"azure/{preset}", "api_base": "https://example.com", "api_key": "x", "api_version": ""},
    )
    return seen


def _job(step="classification", filepath="folder/file.pdf"):
    return {"prompt_step": step, "tenant_id": TENANT, "workflow_id": WORKFLOW, "filepath": filepath}


def _run(agent, job):
    return asyncio.run(agent.handle(session_id="s", message="Run the prompt.", history=[], document_job=job))


def test_step_mode_uses_the_saved_prompt_and_returns_json(monkeypatch):
    seen = _fakes(monkeypatch)
    llm = FakeLlm('```json\n{"label": "INVOICE", "reason": "Total due."}\n```')
    agent = PromptAgent(llm, catalog_store=FakeCatalog({(TENANT, WORKFLOW, "classification"): "Classify it."}), dispatcher=object())

    result = _run(agent, _job())

    pr = result["prompt_result"]
    assert pr["status"] == "SUCCEEDED"
    assert pr["json"] == {"label": "INVOICE", "reason": "Total due."}
    assert result["usage"]["total_tokens"] == 110
    messages, overrides = llm.calls[0]
    assert messages[0] == {"role": "system", "content": "Classify it."}
    assert "INVOICE NO 1" in messages[1]["content"]
    assert overrides["model"] == "azure/gpt-5.4-nano"
    assert seen["filepath"] == "folder/file.pdf"


def test_step_mode_without_a_saved_prompt_fails_without_calling_the_model(monkeypatch):
    _fakes(monkeypatch)
    llm = FakeLlm("{}")
    agent = PromptAgent(llm, catalog_store=FakeCatalog(), dispatcher=object())

    result = _run(agent, _job("ocr_to_json"))

    assert result["prompt_result"]["status"] == "FAILED"
    assert "No prompt is saved" in result["prompt_result"]["error"]
    assert llm.calls == []


def test_step_mode_reports_bad_json_as_failed(monkeypatch):
    _fakes(monkeypatch)
    llm = FakeLlm("not json")
    agent = PromptAgent(llm, catalog_store=FakeCatalog({(TENANT, WORKFLOW, "ocr_to_json"): "Extract."}), dispatcher=object())

    result = _run(agent, _job("ocr_to_json"))

    assert result["prompt_result"]["status"] == "FAILED"
    assert result["prompt_result"]["text"] == "not json"


def test_step_mode_reports_an_ocr_failure(monkeypatch):
    _fakes(monkeypatch, ocr_status="FAILED")
    llm = FakeLlm("{}")
    agent = PromptAgent(llm, catalog_store=FakeCatalog({(TENANT, WORKFLOW, "classification"): "Classify."}), dispatcher=object())

    result = _run(agent, _job())

    assert result["prompt_result"]["status"] == "FAILED"
    assert result["prompt_result"]["error"].startswith("OCR failed")
    assert llm.calls == []


def _client(catalog):
    app = FastAPI()
    app.state.catalog_store = catalog
    app.include_router(prompts_router)
    return TestClient(app)


def test_prompt_endpoints_save_and_read_by_tenant_workflow_and_step():
    catalog = FakeCatalog()
    client = _client(catalog)

    saved = client.put(
        "/api/agents/prompt-agent/prompt",
        json={"tenant_id": TENANT, "workflow_id": WORKFLOW, "step": "Classification", "prompt": "  Classify.  "},
    )
    read = client.get(f"/api/agents/prompt-agent/prompt?tenant_id={TENANT}&workflow_id={WORKFLOW}&step=classification")

    assert saved.status_code == 200, saved.text
    assert catalog.saved == [(TENANT, WORKFLOW, "classification", "Classify.", None)]
    assert read.json() == {"step": "classification", "prompt": "Classify.", "model": None}


def test_prompt_endpoints_refuse_an_unknown_step_or_an_empty_prompt():
    client = _client(FakeCatalog())

    bad_step = client.get(f"/api/agents/prompt-agent/prompt?tenant_id={TENANT}&workflow_id={WORKFLOW}&step=other")
    empty = client.put(
        "/api/agents/prompt-agent/prompt",
        json={"tenant_id": TENANT, "workflow_id": WORKFLOW, "step": "ocr_to_json", "prompt": "   "},
    )

    assert bad_step.status_code == 400
    assert empty.status_code == 400
