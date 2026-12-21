"""The Prompt agent — skill pack + one user message, raw text back.

Not Chat: no EZOFIS chat persona, no session history, no memories.
System instructions come from `skills/prompt/` (SKILL.md + rules/*.mdc).
Does not parse or validate JSON even when the prompt asked for JSON.
`reply` is a status line; the model text lives in `prompt_result.text`.
"""
from __future__ import annotations

import json
import re
import time
from typing import Any, Optional

from app.llm.adapter import LLMAdapter
from app.llm.model_presets import apply_preset, get_preset
from app.prompt_skills import rules as prompt_rules

_SUCCESS_REPLY = "Prompt executed successfully."


STEP_MODEL = "gpt-5.4-nano"
STEP_PARSE_ERROR = "The model answer was not valid JSON."


def _parse_json(text: str) -> Optional[Any]:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", (text or "").strip())
    try:
        return json.loads(cleaned)
    except ValueError:
        return None


class PromptAgent:
    def __init__(self, llm_adapter: LLMAdapter, *, catalog_store: Any = None, dispatcher: Any = None):
        self._llm = llm_adapter
        self._catalog = catalog_store
        self._dispatcher = dispatcher

    async def handle(
        self,
        *,
        session_id: str,
        message: str,
        history: list[dict[str, str]],
        document_job: Optional[dict[str, Any]] = None,
        **_: Any,
    ) -> dict:
        """Returns {"reply": str, "usage": dict | None, "prompt_result": dict}."""
        job = document_job or {}
        if (job.get("prompt_step") or "").strip():
            return await self._run_step(job)
        prompt = (job.get("prompt") or message or "").strip()
        if not prompt:
            raise ValueError("message is required for intent=prompt.")
        model = (job.get("model") or "").strip() or None

        previous = {
            "model": getattr(self._llm, "_model", None),
            "api_base": getattr(self._llm, "_api_base", None),
            "api_key": getattr(self._llm, "_api_key", None),
            "api_version": getattr(self._llm, "_api_version", None),
            "preset_id": getattr(self._llm, "_preset_id", None),
        }
        switched = False
        if model:
            if get_preset(model):
                apply_preset(self._llm, model)
                switched = True
            elif model != previous["model"] and not (
                previous["model"] and previous["model"].endswith("/" + model)
            ):
                self._llm.configure(model=model)
                switched = True

        try:
            result = await self._llm.chat_completion(
                [
                    {"role": "system", "content": await prompt_rules.async_system_prompt()},
                    {"role": "user", "content": prompt},
                ]
            )
        finally:
            if switched:
                self._llm.configure(
                    model=previous["model"] or model,
                    api_base=previous["api_base"] if previous["api_base"] is not None else "",
                    api_key=previous["api_key"] if previous["api_key"] is not None else "",
                    api_version=(
                        previous["api_version"] if previous["api_version"] is not None else ""
                    ),
                    preset_id=(
                        previous["preset_id"] if previous["preset_id"] is not None else ""
                    ),
                )

        content = result.get("content")
        text = "" if content is None else str(content)
        return {
            "reply": _SUCCESS_REPLY,
            "usage": result.get("usage"),
            "prompt_result": {"text": text},
        }


    async def _run_step(self, job: dict[str, Any]) -> dict:
        """Workflow step mode: prompt from the table (tenant, workflow, step), OCR of the file, one LLM call, JSON back.

        Never raises for a missing prompt, OCR failure or bad JSON: `prompt_result.status` is FAILED with `error` set.
        """
        started = time.perf_counter()
        step = str(job.get("prompt_step") or "").strip()
        tenant_id = str(job.get("tenant_id") or "").strip()
        workflow_id = str(job.get("workflow_id") or "").strip()

        def failed(error: str, usage: Optional[dict] = None, text: str = "") -> dict:
            return {
                "reply": f"Prompt agent failed: {error}",
                "usage": usage,
                "prompt_result": {
                    "step": step, "status": "FAILED", "error": error, "text": text, "json": None,
                    "ms": round((time.perf_counter() - started) * 1000),
                },
            }

        if not tenant_id or not workflow_id:
            return failed("tenant_id and workflow_id are required.")
        saved = await self._catalog.get_prompt_agent_prompt(tenant_id, workflow_id, step) if self._catalog else None
        if not saved or not (saved.get("prompt") or "").strip():
            return failed(f"No prompt is saved for step '{step}' of this workflow.")

        text = ""
        filepath = (job.get("filepath") or "").strip()
        if filepath:
            from app.tools.ocr_tool import run_ocr_tool
            from app.tools.pipeline import DispatcherOcrEngine

            ocr = await run_ocr_tool(
                DispatcherOcrEngine(self._dispatcher), filepath=filepath, pageno=job.get("pageno") or "-1",
                tenant_id=tenant_id,
            )
            if ocr.get("status") == "FAILED":
                return failed(f"OCR failed: {ocr.get('error')}")
            text = ocr.get("text") or ""

        from app.llm.burgr_route import suppress_routing
        from app.llm.model_presets import resolve_preset_overrides

        preset = (saved.get("model") or "").strip() or STEP_MODEL
        overrides = resolve_preset_overrides(preset)
        if overrides is None:
            return failed(f"Unknown model preset or no API key: {preset}")
        overrides.pop("api_style", None)
        messages = [
            {"role": "system", "content": saved["prompt"]},
            {"role": "user", "content": f"Document Text:\n{text}" if text else "No document text was found."},
        ]
        token = suppress_routing.set(True)  # use exactly the chosen model
        try:
            result = await self._llm.chat_completion(messages, **overrides)
        finally:
            suppress_routing.reset(token)

        content = str(result.get("content") or "")
        usage = result.get("usage")
        parsed = _parse_json(content)
        if parsed is None:
            return failed(STEP_PARSE_ERROR, usage, content)
        return {
            "reply": "Prompt executed successfully.",
            "usage": usage,
            "prompt_result": {
                "step": step, "status": "SUCCEEDED", "error": None, "text": content, "json": parsed,
                "model": overrides.get("model"), "ocr_chars": len(text),
                "ms": round((time.perf_counter() - started) * 1000),
            },
        }
