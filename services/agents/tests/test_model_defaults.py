"""Built-in model defaults point at a preset that exists and is not retiring soon."""
from __future__ import annotations

import pytest

from app.chatbot import search_plan
from app.config import Settings
from app.llm.model_presets import MODEL_PRESETS

RETIRING = {"gpt-5-nano"}  # Azure retirement 9 Feb 2027
PRESET_IDS = {preset["id"] for preset in MODEL_PRESETS}


@pytest.fixture
def default_settings(monkeypatch):
    for name in ("CLASSIFICATION_MODEL", "RAMCO_OCR_MODEL", "OCR_AGENT_MODEL"):
        monkeypatch.delenv(name, raising=False)
    return Settings(_env_file=None)


@pytest.mark.parametrize("field", ["classification_model", "ramco_ocr_model", "ocr_agent_model"])
def test_agent_model_defaults_use_gpt_5_4_nano(default_settings, field):
    value = getattr(default_settings, field)
    assert value == "gpt-5.4-nano"
    assert value in PRESET_IDS and value not in RETIRING


def test_keyword_preset_default_is_a_known_preset_that_is_not_retiring(monkeypatch):
    monkeypatch.delenv("CHATBOT_KEYWORD_PRESET", raising=False)
    # KEYWORD_PRESET_ID is read at import; with the variable unset it must be the code default.
    assert search_plan.KEYWORD_PRESET_ID in PRESET_IDS
    assert search_plan.KEYWORD_PRESET_ID not in RETIRING
