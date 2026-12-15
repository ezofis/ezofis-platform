"""Model presets for the Test Console.

Selecting a preset in the UI (GET /console/llm-presets + POST
/console/llm-config with default_preset_id) applies model, api_base,
api_key, and api_version on the shared LLMAdapter so chat uses that
deployment immediately — no restart.

API keys are stored in catalog_models when the catalog DB is available;
otherwise they come from .env via Settings (`QWEN_MAC_API_KEY`,
`AZURE_SOUTH_INDIA_API_KEY`, `AZURE_EAST_US_API_KEY`). The presets list
endpoint never returns api_key values.
"""
from __future__ import annotations

import os

from typing import Any, Optional

from app.config import get_settings

# api_base is the OpenAI-compatible root (…/v1) or Azure resource root —
# not the full /chat/completions URL. api_key_attr/api_base_attr map to
# Settings fields loaded from .env — code-review finding #16: api_base
# used to be a hardcoded literal here with no env override at all (unlike
# api_key, which already went through Settings); now both follow the same
# pattern, defaulting to today's values (app/config.py) so behavior is
# unchanged out of the box. Empty api_version clears Azure api-version.
MODEL_PRESETS: list[dict[str, Any]] = [
    {
        "id": "ezofis-gpu-box",
        "label": "ezofis-gpu-box",
        "model": "openai/qwen3.5-9b",
        "model_version": None,
        "region": "Canada Central (ACI)",
        "api_base_attr": "qwen_mac_api_base",
        "api_key_attr": "qwen_mac_api_key",
        "api_version": "",
    },
    {
        "id": "gpt-4.1-nano",
        "label": "gpt-4.1-nano",
        "model": "azure/gpt-4.1-nano",
        "model_version": "2025-04-14",
        "region": "South India",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-01-01-preview",
    },
    {
        "id": "gpt-5-nano",
        "label": "gpt-5-nano",
        "model": "azure/gpt-5-nano",
        "model_version": None,
        "region": "South India",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-01-01-preview",
    },
    {
        "id": "gpt-4.1-mini",
        "label": "gpt-4.1-mini",
        "model": "azure/gpt-4.1-mini",
        "model_version": "2025-04-14",
        "region": "South India",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-01-01-preview",
    },
    {
        "id": "gpt-5.4-mini",
        "label": "gpt-5.4-mini",
        "model": "azure/gpt-5.4-mini",
        "model_version": "2026-03-17",
        "region": "Canada Central",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-01-01-preview",
    },
    {
        "id": "gpt-5.4-nano",
        "label": "gpt-5.4-nano",
        "model": "azure/gpt-5.4-nano",
        "model_version": "2026-03-17",
        "region": "Canada Central",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-01-01-preview",
    },
    {
        # Azure OpenAI deployment "gpt-6-luna" in the same resource as the other azure_south_india presets (endpoint and key come
        # from Settings, nothing is hard-coded). Function tools together with reasoning need the Responses API, so api_style is
        # "responses"; reasoning_effort is the default (none | low | medium | high) and can be overridden per run.
        "id": "gpt-6-luna",
        "label": "gpt-6-luna",
        "model": "azure/gpt-6-luna",
        "model_version": "2026-09-22",
        "region": "Canada Central",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-04-01-preview",
        "api_style": "responses",
        "reasoning_effort": "low",
    },
    {
        # Azure OpenAI deployment "gpt-6-sol", a stronger model than gpt-6-luna, for long or exacting runs. Same resource, Responses API
        # and settings as gpt-6-luna; the default reasoning effort is "medium" and can be overridden per run.
        "id": "gpt-6-sol",
        "label": "gpt-6-sol",
        "model": "azure/gpt-6-sol",
        "model_version": "2026-09-22",
        "region": "Canada Central",
        "api_base_attr": "azure_south_india_api_base",
        "api_key_attr": "azure_south_india_api_key",
        "api_version": "2025-04-01-preview",
        "api_style": "responses",
        "reasoning_effort": "medium",
    },
    {
        "id": "gpt-4o-mini",
        "label": "gpt-4o-mini",
        "model": "azure/gpt-4o-mini",
        "model_version": "2024-07-18",
        "region": "East US",
        "api_base_attr": "azure_east_us_api_base",
        "api_key_attr": "azure_east_us_api_key",
        "api_version": "2025-01-01-preview",
    },
]

# DEFAULT_LLM_PRESET picks the starting model for an environment whose models differ from production's (for example nonprod, which
# only has the gpt-5.4 deployments). Unset keeps the original default. A choice saved from the Test Console still wins.
DEFAULT_PRESET_ID = (os.environ.get("DEFAULT_LLM_PRESET") or "ezofis-gpu-box").strip()

# Populated from catalog_models at startup (and after Catalog UI edits).
# None => use the hardcoded MODEL_PRESETS list.
_runtime_presets: Optional[list[dict[str, Any]]] = None


def set_runtime_presets(presets: Optional[list[dict[str, Any]]]) -> None:
    """Replace the in-memory preset list with catalog_models rows (or clear).

    Catalog rows store the key in `api_key` and their own `api_base`
    literal. Built-in slugs also keep `api_key_attr`/`api_base_attr` so an
    empty catalog key/base still resolves from .env.
    """
    global _runtime_presets
    if presets is None:
        _runtime_presets = None
        return
    by_id = {row["id"]: row for row in MODEL_PRESETS}
    enriched: list[dict[str, Any]] = []
    for preset in presets:
        row = dict(preset)
        hardcoded = by_id.get(str(row.get("id") or ""))
        if hardcoded and hardcoded.get("api_key_attr") and not row.get("api_key_attr"):
            row["api_key_attr"] = hardcoded["api_key_attr"]
        if hardcoded and hardcoded.get("api_base_attr") and not row.get("api_base") and not row.get("api_base_attr"):
            row["api_base_attr"] = hardcoded["api_base_attr"]
        enriched.append(row)
    _runtime_presets = enriched


def _preset_source() -> list[dict[str, Any]]:
    if _runtime_presets:
        return _runtime_presets
    return MODEL_PRESETS


def get_preset(preset_id: str) -> Optional[dict[str, Any]]:
    for preset in _preset_source():
        if preset["id"] == preset_id:
            return preset
    return None


def _resolve_preset_field(preset: dict[str, Any], *, literal_key: str, attr_key: str) -> Optional[str]:
    """Shared resolution rule (ultrareview reuse/simplification fix — this
    used to be two near-identical hand-copies, one for api_key and one for
    api_base, differing only in field names and the empty-value fallback):
    an explicit literal on `preset` (e.g. a catalog row's own column) wins;
    otherwise resolved from Settings/.env via `<field>_attr`. Returns None
    if neither is set."""
    if preset.get(literal_key):
        return preset[literal_key]
    attr = preset.get(attr_key)
    if not attr:
        return None
    return getattr(get_settings(), attr, None) or None


def resolve_api_key(preset: dict[str, Any]) -> Optional[str]:
    return _resolve_preset_field(preset, literal_key="api_key", attr_key="api_key_attr")


def resolve_api_base(preset: dict[str, Any]) -> str:
    """Public (not `_`-prefixed): also called from app/catalog/store.py's
    `seed_defaults`, which needs the identical literal-or-Settings
    resolution when first writing built-in presets into catalog_models."""
    return _resolve_preset_field(preset, literal_key="api_base", attr_key="api_base_attr") or ""


def list_presets_public() -> list[dict[str, Any]]:
    """Safe for the wire — never includes api_key."""
    return [
        {
            "id": p["id"],
            "label": p["label"],
            "model": p["model"],
            "model_version": p.get("model_version"),
            "region": p.get("region"),
            "api_base": resolve_api_base(p),
            "api_version": p.get("api_version") or None,
            "has_api_key": bool(resolve_api_key(p)),
        }
        for p in _preset_source()
    ]


def apply_preset(adapter: Any, preset_id: str) -> bool:
    """Configure `adapter` from a preset. Returns False if id unknown.

    Mutates the adapter's own process-wide default — only appropriate for
    the Console's explicit "Save default" action (app/main.py's POST
    /console/llm-config) and startup. Per-request/per-tenant selection
    (app/catalog/tenant_llm.py, AP/OCR document jobs) must use
    `resolve_preset_overrides()` below instead, which never mutates shared
    state — see LLMAdapter.chat_completion's docstring for why."""
    preset = get_preset(preset_id)
    if preset is None:
        return False
    adapter.configure(
        model=preset["model"],
        api_base=resolve_api_base(preset),
        api_key=resolve_api_key(preset) or "",
        # Empty string clears a previous Azure api_version.
        api_version=preset.get("api_version") if preset.get("api_version") is not None else "",
        preset_id=preset["id"],
    )
    return True


def resolve_preset_overrides(preset_id: str) -> Optional[dict[str, Any]]:
    """Same lookup as `apply_preset`, but returned as data instead of
    applied by mutation — pass the result as **kwargs into
    `LLMAdapter.chat_completion(messages, **overrides)`, scoping the
    preset to that one call. Returns None if `preset_id` is unknown or
    has no usable API key."""
    preset = get_preset(preset_id)
    if preset is None or not preset_has_api_key(preset_id):
        return None
    out = {
        "model": preset["model"],
        "api_base": resolve_api_base(preset),
        "api_key": resolve_api_key(preset) or "",
        "api_version": preset.get("api_version") if preset.get("api_version") is not None else "",
    }
    for extra in ("api_style", "reasoning_effort"):  # only the Agent Builder runner reads these; other callers ignore unknown keys
        if preset.get(extra):
            out[extra] = preset[extra]
    return out


def preset_call_overrides(model: Optional[str]) -> Optional[dict[str, Any]]:
    """Full overrides when `model` is a preset id (what the Console model
    pickers send), else None so the value is treated as a plain model name."""
    name = (model or "").strip()
    if not name or get_preset(name) is None:
        return None
    return resolve_preset_overrides(name)


def keyed_preset_overrides() -> list[dict[str, Any]]:
    """Every catalog preset that has an API key, as chat_completion overrides.

    Includes models added in the catalog UI (for example gpt-5.4-nano), not
    only the five presets hardcoded in this file. slug and label are attached
    so a router can match a returned name back to the row.
    """
    rows: list[dict[str, Any]] = []
    for preset in _preset_source():
        preset_id = str(preset.get("id") or "")
        if not preset_id or not preset_has_api_key(preset_id):
            continue
        overrides = resolve_preset_overrides(preset_id)
        if not overrides:
            continue
        overrides = dict(overrides)
        overrides["slug"] = preset_id
        overrides["label"] = preset.get("label") or preset_id
        rows.append(overrides)
    return rows


def preset_has_api_key(preset_id: str) -> bool:
    preset = get_preset(preset_id)
    if preset is None:
        return False
    return bool(resolve_api_key(preset))


# Model families that are reasoning models: they reject `max_tokens`/temperature and take `max_completion_tokens`
# and `reasoning_effort` instead.
_REASONING_MODEL_MARKERS = ("gpt-5", "gpt-6")


def is_reasoning_model(model: Optional[str]) -> bool:
    """True when `model` (a model name as sent to LiteLLM, e.g. "azure/gpt-6-luna") is a reasoning model: its name is
    in a reasoning family, or a preset with that model sets `reasoning_effort` or the Responses API."""
    name = (model or "").strip().lower()
    if not name:
        return False
    if any(marker in name for marker in _REASONING_MODEL_MARKERS):
        return True
    bare = name.split("/", 1)[1] if name.startswith("openai/") else name
    for preset in _preset_source():
        preset_model = str(preset.get("model") or "").strip().lower()
        if preset_model and preset_model in (name, bare):
            if preset.get("reasoning_effort") or preset.get("api_style") == "responses":
                return True
    return False


def resolve_default_preset_id(preferred: str) -> str:
    """Pick a default preset that has an API key in .env, else keep preferred."""
    if preset_has_api_key(preferred):
        return preferred
    if preset_has_api_key(DEFAULT_PRESET_ID):
        return DEFAULT_PRESET_ID
    for preset in MODEL_PRESETS:
        pid = preset["id"]
        if preset_has_api_key(pid):
            return pid
    return preferred
