"""The credit rule for AI work: 1 credit for every 2,000 tokens (input + output), rounded up.

The same rule lives in the API (``ActivityCreditTypes.CreditsForTokens``); keep the two in step.
"""
from __future__ import annotations

import math
from typing import Any, Optional

TOKENS_PER_CREDIT = 2000


def credits_for_tokens(total_tokens: int) -> int:
    """1 credit per 2,000 tokens, rounded up: 1-2,000 -> 1, 2,001-4,000 -> 2. No tokens -> 0 credits."""
    tokens = int(total_tokens or 0)
    return math.ceil(tokens / TOKENS_PER_CREDIT) if tokens > 0 else 0


def total_tokens(usage: Optional[dict[str, Any]]) -> int:
    """Tokens in an LLM usage dict (prompt_tokens / completion_tokens / total_tokens): total_tokens, or input + output."""
    if not isinstance(usage, dict):
        return 0
    total = int(usage.get("total_tokens") or 0)
    if total > 0:
        return total
    return int(usage.get("prompt_tokens") or 0) + int(usage.get("completion_tokens") or 0)
