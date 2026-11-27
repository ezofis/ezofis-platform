"""Credits for Agent Builder runs: 1 credit per finished run, through the API's credit ledger (the AP agent's own client).

The runner calls the charger after a run is finished and stored (``AgentRunner.run_version``); see that call for which runs are charged
(succeeded or review, never a failed run, an idempotent repeat or a run asked by another agent). Switched on by the setting
``agent_builder_charge_credits`` (off by default): only then does ``api.build_runner`` give the runner a charger.
"""
from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable, Optional

logger = logging.getLogger("orchestrator.agent_builder.credits")

ACTIVITY_TYPE = "AGENT_BUILDER"
CREDITS_PER_RUN = 1

# charger(tenant_id=, agent=, run_id=, status=, instance_id=, tokens_in=, tokens_out=)
CreditCharger = Callable[..., Awaitable[None]]


def ezofis_credit_charger(ezofis: Any) -> CreditCharger:
    """A charger over ``EzofisClient.charge_activity_credit``: activity AGENT_BUILDER, sub-activity = the agent's slug, identified by the
    ticket the run worked on (the run id for Try it / test runs). A refused or failed charge is logged; it never fails the run."""

    async def charge(*, tenant_id: str, agent: str, run_id: str, status: str, instance_id: Optional[str] = None,
                     tokens_in: int = 0, tokens_out: int = 0) -> None:
        result = await ezofis.charge_activity_credit(
            tenant_id=tenant_id,
            skill_id=agent,
            identify=str(instance_id or run_id),
            credit=CREDITS_PER_RUN,
            remarks=f"Agent run {run_id} ({status})",
            usage={"prompt_tokens": tokens_in, "completion_tokens": tokens_out, "total_tokens": tokens_in + tokens_out},
            activity_type=ACTIVITY_TYPE,
        )
        if isinstance(result, dict) and result.get("status") == "failed":
            logger.warning("agent_run_credit_refused", extra={"run_id": run_id, "agent": agent, "status_code": result.get("status_code")})

    return charge
