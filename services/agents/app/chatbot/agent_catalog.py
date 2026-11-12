"""On-demand agents the Chatbot can start on the active document.

The chatbot never runs these agents itself. It tells the web app to open the
document in the real file viewer on the agent's own screen (`ui_view`), and
that screen runs the agent and shows the result, exactly as when the user
clicks the button there. To offer another agent from the chat, add one entry
whose `ui_view` the web app knows (FolderExplorer's AppView).

Workflow agents (AP agent, FTL qualifier, ...) are not listed: they run because
the workflow that the chatbot starts has them on a stage.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class OnDemandAgent:
    agent_id: str
    title: str
    description: str
    # The file viewer screen that runs this agent (web FolderExplorer AppView).
    ui_view: str


ON_DEMAND_AGENTS: tuple[OnDemandAgent, ...] = (
    OnDemandAgent(
        agent_id="summary",
        title="AI Summary",
        description="Summarise the active document: what it is, a short summary and its key facts.",
        ui_view="aiSummary",
    ),
)


def get_agent(agent_id: str) -> Optional[OnDemandAgent]:
    key = (agent_id or "").strip().lower()
    return next((a for a in ON_DEMAND_AGENTS if a.agent_id == key), None)


def router_catalog() -> list[dict[str, str]]:
    """Entries the router may choose."""
    return [{"agent": a.agent_id, "description": a.description} for a in ON_DEMAND_AGENTS]
