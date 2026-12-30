"""Model layer for the generic runner (design section 5, spike S4).

Deliberately separate from ``app.llm.adapter.LLMAdapter``: that adapter returns
text only and forwards no ``tools``, ``temperature`` or ``seed``. The runner
needs the whole assistant message (including tool calls), so it has its own
small client path. Two seams:

* ``ModelClient``   - one chat-completions turn with tools.
* ``ModelResolver`` - which model a tenant's agent runs on ("tenant_default" now,
  "tenant_byo" = the tenant's own default model from ``app.agent_builder.byo``).

Secrets (API keys) live only inside ``ModelConfig`` and are never part of any
``repr``, log line, run step or error text produced here.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Literal, Optional, Protocol, runtime_checkable

logger = logging.getLogger("orchestrator.agent_builder")


class ModelError(RuntimeError):
    """A model call failed for good (after retries / fallbacks). The run becomes
    ``failed``; no output is ever invented."""

    def __init__(self, message: str, *, kind: str = "model_error", retryable: bool = False, tried: Optional[list[dict[str, Any]]] = None):
        super().__init__(message)
        self.kind = kind
        self.retryable = retryable
        # One entry per model tried, in order: {"model": slug, "error": "RateLimitError(429)", "attempts": 4}. Never holds keys or hosts.
        self.tried: list[dict[str, Any]] = list(tried or [])


class ModelResolutionError(ModelError):
    def __init__(self, message: str):
        super().__init__(message, kind="model_resolution")


class ModelLookupUnavailable(ModelResolutionError):
    """The tenant's model selection could not be READ (the database refused or dropped the connection). Nothing is known about
    the selection, so this is not "no model configured": the run fails as ``service_unavailable``, a temporary failure the
    workflow engine re-runs by itself. A person has nothing to fix."""

    def __init__(self, message: str):
        super().__init__(message)
        self.kind = "service_unavailable"


# ----------------------------------------------------------------- data types
@dataclass
class ToolCall:
    id: str
    name: str
    arguments: str  # raw JSON text exactly as the model produced it


@dataclass
class ToolChoice:
    """``auto`` | ``required`` (any tool) | ``tool`` (force the named tool)."""

    mode: Literal["auto", "required", "tool"] = "auto"
    name: Optional[str] = None


@dataclass
class ModelRequest:
    messages: list[dict[str, Any]]
    tools: list[dict[str, Any]] = field(default_factory=list)  # OpenAI function-tool definitions
    tool_choice: ToolChoice = field(default_factory=ToolChoice)
    temperature: Optional[float] = None
    seed: Optional[int] = None
    max_tokens: Optional[int] = None
    timeout_s: Optional[float] = None
    reasoning_effort: Optional[str] = None  # none | low | medium | high; None = the preset's default
    # Stable per tenant + agent + version: lets the provider route repeated rounds to the same prompt cache. Sent only where the provider
    # accepts it (a provider that rejects the parameter is retried without it); never carries names or content (a short hash).
    cache_key: Optional[str] = None


@dataclass
class Usage:
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: int = 0  # part of prompt_tokens the provider served from its prompt cache (0 when not reported)

    @property
    def total(self) -> int:
        return self.prompt_tokens + self.completion_tokens


@dataclass
class ModelResponse:
    content: Optional[str]
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: Usage = field(default_factory=Usage)
    model: str = ""  # model actually used for this call (may be a fallback)
    finish_reason: Optional[str] = None
    dropped_params: list[str] = field(default_factory=list)  # e.g. "temperature (reasoning model)"
    latency_ms: int = 0
    attempts: int = 1
    fell_back: bool = False
    # The models that failed before this one answered, as in ``ModelError.tried``. Empty when the selected model answered.
    skipped: list[dict[str, Any]] = field(default_factory=list)
    system_fingerprint: Optional[str] = None
    reasoning_tokens: int = 0
    reasoning_effort: Optional[str] = None  # the effort this call was really sent with (request, else model, else provider default)
    retry_waits_s: list[float] = field(default_factory=list)  # seconds slept between attempts (429/5xx backoff, Retry-After)
    # Responses API: the output items to send back on the next call (reasoning items with encrypted content, function calls).
    # Kept on the assistant message under ``_provider_items``; the chat client leaves every ``_`` key out of what it sends.
    provider_items: Optional[list[dict[str, Any]]] = None
    # Chat API of a provider that takes the model's reasoning back (OpenRouter): ``{"model": ..., "fields": {...}}``, kept on the assistant
    # message under ``_reasoning`` and sent back only to the same model. Never stored with the run.
    reasoning: Optional[dict[str, Any]] = None

    def assistant_message(self) -> dict[str, Any]:
        msg: dict[str, Any] = {"role": "assistant", "content": self.content}
        if self.provider_items:
            msg["_provider_items"] = self.provider_items
        if self.reasoning and self.tool_calls:  # a turn without a tool call (cut off, or plain text) has nothing to continue
            msg["_reasoning"] = self.reasoning
        if self.tool_calls:
            msg["tool_calls"] = [
                {"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.arguments}}
                for c in self.tool_calls
            ]
        return msg


@runtime_checkable
class ModelClient(Protocol):
    async def complete(self, request: ModelRequest) -> ModelResponse: ...


# ---------------------------------------------------------------- resolution
@dataclass
class ModelCapabilities:
    tools: bool = True
    temperature: bool = True
    seed: bool = True
    reasoning: bool = False  # gpt-5* family: max_completion_tokens, no temperature


@dataclass
class ModelConfig:
    """One concrete model endpoint. ``api_key`` is excluded from ``repr``."""

    model: str  # provider model string, e.g. "azure/gpt-5.4-nano"
    api_base: str = ""
    api_version: str = ""
    api_key: str = field(default="", repr=False)
    preset: Optional[str] = None  # catalog slug when known
    api_style: str = "chat"  # "chat" (chat completions) | "responses" (Responses API: function tools together with reasoning)
    reasoning_effort: Optional[str] = None  # the preset's default effort
    is_reasoning_model: Optional[bool] = None  # explicit capability from tenant settings; None = guess from the model name
    key_is_token: bool = False  # `api_key` holds a Microsoft Entra ID token (Azure only)

    def __repr__(self) -> str:  # never show the key, even by accident
        return f"ModelConfig(model={self.model!r}, api_base={self.api_base!r}, preset={self.preset!r})"


def capabilities_for(model: str, reasoning: Optional[bool] = None) -> ModelCapabilities:
    """Capabilities by model family (spike S4). Self-hosted Qwen is NOT assumed to
    support native tool calls (the server needs its tool flags), except Qwen 3.5,
    whose EZOFIS server was set up for them, and Qwen 4, which hosted providers
    (OpenRouter) offer with tools. A server that rejects the request still moves
    on to the next model of the chain."""
    name = (model or "").lower().split("/")[-1]
    if reasoning is True:  # the tenant said so (custom Azure deployment names cannot be recognised)
        return ModelCapabilities(tools=True, temperature=False, seed=True, reasoning=True)
    if reasoning is None and name.startswith(("gpt-5", "gpt-6", "o1", "o3", "o4")):
        return ModelCapabilities(tools=True, temperature=False, seed=True, reasoning=True)
    if "qwen" in name and not name.startswith(("qwen3.5", "qwen4")):
        return ModelCapabilities(tools=False, temperature=True, seed=True)
    return ModelCapabilities()


@dataclass
class ResolvedModel:
    label: str  # recorded as run.model_ref, e.g. "tenant_default:gpt-5.4-nano"
    primary: ModelConfig
    fallbacks: list[ModelConfig] = field(default_factory=list)

    @property
    def capabilities(self) -> ModelCapabilities:
        return capabilities_for(self.primary.model, self.primary.is_reasoning_model)


@runtime_checkable
class ModelResolver(Protocol):
    async def resolve(self, tenant_id: str, agent_slug: str, source: str) -> ResolvedModel: ...


class StaticModelResolver:
    """Always returns the same model (tests, CLI with an explicit preset)."""

    def __init__(self, resolved: ResolvedModel):
        self._resolved = resolved

    async def resolve(self, tenant_id: str, agent_slug: str, source: str) -> ResolvedModel:
        return self._resolved


def _config_from_overrides(d: dict[str, Any], preset: Optional[str]) -> ModelConfig:
    return ModelConfig(
        model=str(d.get("model") or ""),
        api_base=str(d.get("api_base") or ""),
        api_version=str(d.get("api_version") or ""),
        api_key=str(d.get("api_key") or ""),
        preset=preset,
        api_style=str(d.get("api_style") or "chat"),
        reasoning_effort=d.get("reasoning_effort") or None,
    )


class TenantDefaultResolver:
    """"tenant_default" through the existing preset mechanism in ``app/llm``.

    * With a catalog store: the tenant's choice for the catalog agent slug
      ``catalog_agent_slug`` (default ``agent-builder``) via
      ``apply_tenant_agent_llm`` (tenant default model + its fallbacks). That
      function never mutates the shared adapter.
    * When the catalog holds NO selection for the tenant (neither for the agent nor a customer default), the system default
      preset of the environment (``DEFAULT_LLM_PRESET``) runs, recorded as ``system_default:<preset>``. A selection that
      exists but cannot be used (no API key) is still an error, and so is a lookup that fails.
    * Without a catalog (CLI, tests) an explicit ``preset_id`` is required. We
      never fall back silently to the console's process-wide default model:
      what ran must be knowable (benchmarks).
    * With ``byo_provider`` the tenant's own default model (Settings) wins over the catalog default; it has no fallbacks.
    * With ``agent_model_key`` one agent can have its own model: ``async (tenant_id, agent slug) -> catalog key | None``
      (``agent_models.model_key_lookup``). It wins over ``catalog_agent_slug`` and keeps the fallbacks configured there.
    """

    def __init__(
        self, catalog: Any = None, *, preset_id: Optional[str] = None, catalog_agent_slug: str = "agent-builder",
        byo_provider: Optional[Callable[[str], Awaitable[Optional[ResolvedModel]]]] = None,
        agent_model_key: Optional[Callable[[str, str], Awaitable[Optional[str]]]] = None,
    ):
        self._catalog = catalog
        self._preset_id = preset_id
        self._slug = catalog_agent_slug
        self._byo = byo_provider
        self._agent_model_key = agent_model_key

    async def resolve(self, tenant_id: str, agent_slug: str, source: str) -> ResolvedModel:
        """Order: explicit ``preset_id`` (run option) > the tenant's BYO default > this agent's own model > the catalog default.
        ``tenant_byo`` means the BYO default is REQUIRED (error when there is none); ``tenant_default`` uses it when present."""
        if source not in ("tenant_default", "tenant_byo"):
            raise ModelResolutionError(f"unknown model source {source!r}")
        if not self._preset_id and self._byo is not None:
            byo = await self._byo(tenant_id)
            if byo is not None:
                return byo
        if source == "tenant_byo" and not self._preset_id:
            raise ModelResolutionError("this agent needs the tenant's own model, but no default model is configured in Settings")
        # lazy imports: keeps this module importable without the catalog/litellm stack
        from app.llm.model_presets import resolve_preset_overrides

        if self._preset_id:
            ov = resolve_preset_overrides(self._preset_id)
            if not ov:
                raise ModelResolutionError(f"model preset {self._preset_id!r} is unknown or has no API key")
            return ResolvedModel(
                label=f"preset:{self._preset_id}", primary=_config_from_overrides(ov, self._preset_id), fallbacks=[]
            )
        if self._catalog is None:
            raise ModelResolutionError("no catalog store and no explicit model preset: cannot resolve tenant_default")

        from app.catalog.tenant_llm import apply_tenant_agent_llm

        own_key = await self._own_model_key(tenant_id, agent_slug)
        key = own_key or self._slug
        sel = await apply_tenant_agent_llm(self._catalog, tenant_id, key)
        ov = sel.get("overrides")
        if not ov and not sel.get("default_slug"):
            system = await self._system_default(tenant_id, key)
            if system is not None:
                return system
        slug = sel.get("default_slug")
        if not ov and own_key:
            raise ModelResolutionError(f"the model chosen for this agent ({slug}) is switched off or has no API key; choose another one")
        if not ov:
            raise ModelResolutionError(
                f"tenant has no usable default model for catalog agent {self._slug!r} (missing selection or API key)"
            )
        chain = sel.get("fallback_chain") or []
        if own_key:  # an agent chooses its main model only: the fallbacks stay the ones set for all Agent Builder agents
            shared = await apply_tenant_agent_llm(self._catalog, tenant_id, self._slug)
            chain = [f for f in (shared.get("fallback_chain") or []) if f.get("model") != ov.get("model")]
        fallbacks = [_config_from_overrides(f, None) for f in chain if f.get("model")]
        return ResolvedModel(
            label=f"tenant_default:{slug or ov.get('model')}", primary=_config_from_overrides(ov, slug), fallbacks=fallbacks
        )

    async def _own_model_key(self, tenant_id: str, agent_slug: str) -> Optional[str]:
        """The catalog key of this agent's own model. A failed lookup stops the run: it must not quietly use another model."""
        if self._agent_model_key is None:
            return None
        try:
            return await self._agent_model_key(tenant_id, agent_slug)
        except Exception as exc:
            logger.warning("agent_builder_model_lookup_failed", extra={"error_type": type(exc).__name__})
            raise ModelLookupUnavailable(
                f"the agent's model selection could not be read ({type(exc).__name__}); try again shortly"
            ) from exc

    async def _system_default(self, tenant_id: str, key: str) -> Optional[ResolvedModel]:
        """The environment's default preset, only when the catalog really has nothing for this tenant."""
        from app.llm import model_presets

        # apply_tenant_agent_llm turns a failed lookup into an empty answer; ask again so that a database problem is never
        # mistaken for "nothing selected".
        try:
            slugs = await self._catalog.resolve_tenant_agent_llm_slugs((tenant_id or "").strip(), key)
        except Exception as exc:
            logger.warning("agent_builder_model_lookup_failed", extra={"error_type": type(exc).__name__})
            raise ModelLookupUnavailable(
                f"the tenant's model selection could not be read ({type(exc).__name__}); try again shortly"
            ) from exc
        if (slugs.get("default_slug") or "").strip():
            # The first read (inside apply_tenant_agent_llm) failed and was reported as empty; this one worked: a passing
            # database problem, not a missing selection.
            raise ModelLookupUnavailable("the tenant's model selection could not be read on the first try; try again shortly")
        preset = model_presets.DEFAULT_PRESET_ID
        ov = model_presets.resolve_preset_overrides(preset)
        if not ov:
            return None
        return ResolvedModel(label=f"system_default:{preset}", primary=_config_from_overrides(ov, preset), fallbacks=[])


def _chars(value: Any) -> int:
    import json

    try:
        return len(json.dumps(value, ensure_ascii=False, default=str))
    except (TypeError, ValueError):
        return 0


def _sent_chars(m: dict[str, Any]) -> int:
    """Characters of one message as it goes to the provider: an assistant turn with provider items (Responses API) is sent as those items."""
    if m.get("role") == "assistant" and m.get("_provider_items"):
        return _chars(m["_provider_items"])
    kept = _chars(m["_reasoning"].get("fields")) if m.get("_reasoning") else 0
    return _chars({k: v for k, v in m.items() if not k.startswith("_")}) + kept


def _sha12(value: Any) -> str:
    import hashlib
    import json

    try:
        return hashlib.sha256(json.dumps(value, ensure_ascii=False, default=str, sort_keys=True).encode()).hexdigest()[:12]
    except (TypeError, ValueError):
        return ""


def prompt_breakdown(req: ModelRequest, sent: int = 0) -> dict[str, Any]:
    """Where this request's input characters go (numbers and short hashes only, no content), so the fixed prompt (system + tool specs)
    and the growing history can be told apart: ``system`` / ``tools`` / ``user`` (the first user message: input and documents) /
    ``assistant`` / ``tool_results`` / ``other_user`` (nudges) in chars, and ``added`` for the messages new since the previous round
    (``messages[sent:]``). ``system_sha`` and ``tools_sha`` must be identical on every round for a provider prefix cache to hit: a change
    shows up as a different hash between two rounds of the same run (the forced final rounds send fewer tools, so ``tools_sha`` changes there)."""
    system = tools = first_user = assistant = tool_results = other_user = 0
    added = {"assistant": 0, "tool_results": 0, "other_user": 0, "messages": 0}
    seen_user = False
    sys_sha = ""
    for idx, m in enumerate(req.messages):
        n = _sent_chars(m)
        role = m.get("role")
        if role == "system":
            system += n
            sys_sha = sys_sha or _sha12(m.get("content"))
            continue
        if role == "user" and not seen_user:
            seen_user, first_user = True, n
            continue
        key = {"assistant": "assistant", "tool": "tool_results"}.get(role, "other_user")
        if key == "assistant":
            assistant += n
        elif key == "tool_results":
            tool_results += n
        else:
            other_user += n
        if idx >= sent:
            added[key] += n
            added["messages"] += 1
    tools = _chars(req.tools)
    out = {"system_chars": system, "tools_chars": tools, "user_chars": first_user, "assistant_chars": assistant,
           "tool_result_chars": tool_results, "other_user_chars": other_user, "added_chars": added,
           "system_sha": sys_sha, "tools_sha": _sha12(req.tools)}
    out["fixed_chars"] = system + tools
    out["history_chars"] = first_user + assistant + tool_results + other_user
    return out


def request_stats(req: ModelRequest, sent: Optional[int] = None) -> dict[str, Any]:
    """Numbers only (no content) describing one model request: what size Azure's admission and rate limits see. ``input_tokens_estimate`` is
    characters / 4 of the messages and tool schemas; ``max_output_tokens`` is None when no cap is sent (the model's own default applies).
    With ``sent`` (index of the first message new in this round) a ``breakdown`` of the characters by part is included, see ``prompt_breakdown``."""
    import json

    try:
        chars = len(json.dumps(req.messages, ensure_ascii=False, default=str)) + len(json.dumps(req.tools, ensure_ascii=False, default=str))
    except (TypeError, ValueError):
        chars = -1
    out = {
        "input_chars": chars, "input_tokens_estimate": chars // 4 if chars >= 0 else None, "n_messages": len(req.messages),
        "tools": len(req.tools), "max_output_tokens": req.max_tokens, "reasoning_effort": req.reasoning_effort,
    }
    if sent is not None:
        out["breakdown"] = prompt_breakdown(req, sent)
    return out


def redact(text: str, secrets: list[str]) -> str:
    """Remove any secret value from ``text`` (SDK errors can echo request details)."""
    for s in secrets:
        if s and len(s) >= 6:
            text = text.replace(s, "***")
    return text
