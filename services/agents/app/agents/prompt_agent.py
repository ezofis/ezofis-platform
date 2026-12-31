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

from app.agents.prompt_format import clean_fields, instructions, missing_required
from app.agents.prompt_inputs import MAX_FILES, MAX_INPUT_CHARS, page_limit, read_files, user_message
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
        """Workflow step mode: OCR of the file, the prompt, one LLM call and the answer back.

        A step that keeps its own prompt sends it as `prompt_text` with its `output_format` (see `prompt_format`).
        Older steps have neither: their prompt is in the table (tenant, workflow, step) and the answer is JSON.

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
        own_prompt = str(job.get("prompt_text") or "").strip()
        if own_prompt:
            own_format = job.get("output_format") if isinstance(job.get("output_format"), dict) else {}
            fields = clean_fields(own_format.get("fields"))
            if own_format.get("kind") != "text" and not fields:
                return failed("The answer format of the step is not set.")
            saved = {"prompt": f"{own_prompt}\n\n{instructions(own_format)}", "model": job.get("model")}
        else:
            own_format, fields = None, []
            saved = await self._catalog.get_prompt_agent_prompt(tenant_id, workflow_id, step) if self._catalog else None
        if not saved or not (saved.get("prompt") or "").strip():
            return failed(f"No prompt is saved for step '{step}' of this workflow.")

        text = ""
        filepath = (job.get("filepath") or "").strip()
        sample = job.get("sample_bytes")  # a test run's uploaded file, read exactly like a request's file
        if own_prompt:
            from app.tools.pipeline import DispatcherOcrEngine

            paths = [p for p in (job.get("filepaths") or [filepath]) if p][:MAX_FILES]
            sources = [{"file_bytes": sample, "filename": job.get("sample_name")}] if sample else [{"filepath": p} for p in paths]
            text, error = await read_files(DispatcherOcrEngine(self._dispatcher), sources, page_limit(job.get("pages")), tenant_id)
            if error:
                return failed(f"OCR failed: {error}")
            asked = user_message(text, job.get("form_fields"), job.get("email"))
            if len(asked) > MAX_INPUT_CHARS:
                return failed("There is too much text for one run. Read fewer pages or files.")
        elif filepath:
            from app.tools.ocr_tool import run_ocr_tool
            from app.tools.pipeline import DispatcherOcrEngine

            ocr = await run_ocr_tool(
                DispatcherOcrEngine(self._dispatcher), filepath=filepath, pageno=job.get("pageno") or "-1",
                tenant_id=tenant_id,
            )
            if ocr.get("status") == "FAILED":
                return failed(f"OCR failed: {ocr.get('error')}")
            text = ocr.get("text") or ""
        if not own_prompt:
            asked = user_message(text, None, None)

        from app.llm.burgr_route import suppress_routing
        from app.llm.model_presets import resolve_preset_overrides

        preset = (saved.get("model") or "").strip() or STEP_MODEL
        overrides = resolve_preset_overrides(preset)
        if overrides is None:
            return failed(f"Unknown model preset or no API key: {preset}")
        overrides.pop("api_style", None)
        messages = [
            {"role": "system", "content": saved["prompt"]},
            {"role": "user", "content": asked},
        ]
        wants_text = own_format is not None and own_format.get("kind") == "text"
        parsed: Any = None
        for _ in range(2 if own_format is not None else 1):  # an own prompt gets a second try at an unusable answer
            token = suppress_routing.set(True)  # use exactly the chosen model
            try:
                result = await self._llm.chat_completion(messages, **overrides)
            finally:
                suppress_routing.reset(token)
            content = str(result.get("content") or "")
            usage = result.get("usage")
            parsed = None if wants_text else _parse_json(content)
            if content.strip() if wants_text else isinstance(parsed, dict) or (own_format is None and parsed is not None):
                break
        else:
            return failed("The model gave no answer." if wants_text else STEP_PARSE_ERROR, usage, content)

        if missing := missing_required(fields, parsed):
            answer = failed(f"Required but empty: {', '.join(missing)}", usage, content)
            answer["prompt_result"]["json"] = parsed
            return answer
        return {
            "reply": "Prompt executed successfully.",
            "usage": usage,
            "prompt_result": {
                "step": step, "status": "SUCCEEDED", "error": None, "text": content, "json": parsed,
                "model": overrides.get("model"), "ocr_chars": len(text),
                "ms": round((time.perf_counter() - started) * 1000),
            },
        }
