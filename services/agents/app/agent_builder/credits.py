"""Credits for Agent Builder runs, through the API's credit ledger (the AP agent's own client).

The rule (app/core/credit_rule.py): **1 credit for every 2,000 tokens** the run used (input + output, the whole run including agents it
asked), rounded up. A run on the tenant's own model (BYOM, ``model_ref`` ``tenant_byo:...``) pays for its tokens on the tenant's own AI bill,
so it is **1 credit per run** whatever its size. A run that used no tokens on the EZOFIS model costs nothing.

The runner calls the charger after a run is finished and stored (``AgentRunner.run_version``); see that call for which runs are charged
(succeeded or review, never a failed run, an idempotent repeat or a run asked by another agent). Switched on by the setting
``agent_builder_charge_credits`` (on by default): only then does ``api.build_runner`` give the runner a charger.
"""
from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable, Optional

from app.core.credit_rule import credits_for_tokens

logger = logging.getLogger("orchestrator.agent_builder.credits")

ACTIVITY_TYPE = "AGENT_BUILDER"
BYOM_CREDITS_PER_RUN = 1
BYOM_MODEL_PREFIX = "tenant_byo:"

# charger(tenant_id=, agent=, run_id=, status=, instance_id=, tokens_in=, tokens_out=, model_ref=)
CreditCharger = Callable[..., Awaitable[None]]


def run_credits(tokens_in: int, tokens_out: int, model_ref: Optional[str] = None) -> int:
    """Credits for one finished run: 1 per run on the tenant's own model, else 1 per 2,000 tokens (rounded up)."""
    if (model_ref or "").startswith(BYOM_MODEL_PREFIX):
        return BYOM_CREDITS_PER_RUN
    return credits_for_tokens(int(tokens_in or 0) + int(tokens_out or 0))


def ezofis_credit_charger(ezofis: Any) -> CreditCharger:
    """A charger over ``EzofisClient.charge_activity_credit``: activity AGENT_BUILDER, sub-activity = the agent's slug, identified by the
    ticket the run worked on (the run id for Try it / test runs). A refused or failed charge is logged; it never fails the run."""

    async def charge(*, tenant_id: str, agent: str, run_id: str, status: str, instance_id: Optional[str] = None,
                     tokens_in: int = 0, tokens_out: int = 0, model_ref: Optional[str] = None) -> None:
        credit = run_credits(tokens_in, tokens_out, model_ref)
        if credit <= 0:
            return
        result = await ezofis.charge_activity_credit(
            tenant_id=tenant_id,
            skill_id=agent,
            identify=str(instance_id or run_id),
            credit=credit,
            remarks=f"Agent run {run_id} ({status})",
            usage={"prompt_tokens": tokens_in, "completion_tokens": tokens_out, "total_tokens": tokens_in + tokens_out},
            activity_type=ACTIVITY_TYPE,
        )
        if isinstance(result, dict) and result.get("status") == "failed":
            logger.warning("agent_run_credit_refused", extra={"run_id": run_id, "agent": agent, "status_code": result.get("status_code")})

    return charge
