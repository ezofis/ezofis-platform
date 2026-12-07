"""Request and response shapes for POST /api/agents/retention/draft (mirror RetentionContracts.cs)."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

Action = Literal["no_action", "archive", "soft_delete", "permanent_delete"]
Unit = Literal["days", "months", "years"]
Match = Literal["all", "any"]
Op = Literal["equals", "not_equals", "contains", "greater_than", "less_than"]


class TriggerSource(BaseModel):
    key: str = Field(max_length=120)
    label: str = Field(max_length=200)
    kind: str = Field(default="field", max_length=20)
    role: Optional[str] = Field(default=None, max_length=20)


class ConditionField(BaseModel):
    key: str = Field(max_length=120)
    label: str = Field(max_length=200)
    data_type: str = Field(default="text", alias="dataType", max_length=20)
    operators: list[str] = Field(default_factory=list, max_length=10)
    options: list[str] = Field(default_factory=list, max_length=50)

    model_config = {"populate_by_name": True}


class ExistingPolicy(BaseModel):
    name: str = Field(max_length=200)
    action: str = Field(max_length=24)
    trigger_source: str = Field(default="", alias="triggerSource", max_length=120)

    model_config = {"populate_by_name": True}


class DraftRequest(BaseModel):
    """`mode`: `suggest` = suggest a rule from the field names (for the chosen `action` if given);
    `prompt` = turn the admin's sentence into a rule."""

    mode: Literal["suggest", "prompt"] = "suggest"
    tenant_id: Optional[str] = Field(default=None, alias="tenantId", max_length=64)
    user_id: Optional[str] = Field(default=None, alias="userId", max_length=64)
    folder_name: str = Field(default="", alias="folderName", max_length=200)
    action: Optional[Action] = None
    prompt: Optional[str] = Field(default=None, max_length=1000)
    locale: str = Field(default="en", max_length=10)
    max_drafts: int = Field(default=1, alias="maxDrafts", ge=1, le=5)
    trigger_sources: list[TriggerSource] = Field(default_factory=list, alias="triggerSources", max_length=100)
    condition_fields: list[ConditionField] = Field(default_factory=list, alias="conditionFields", max_length=200)
    existing_policies: list[ExistingPolicy] = Field(default_factory=list, alias="existingPolicies", max_length=50)

    model_config = {"populate_by_name": True}


class DraftCondition(BaseModel):
    field: str
    op: Op
    value: str = Field(max_length=200)


class Draft(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: Optional[str] = Field(default=None, max_length=500)
    trigger_source: str = Field(alias="triggerSource")
    duration_value: int = Field(alias="durationValue", ge=1, le=36500)
    duration_unit: Unit = Field(alias="durationUnit")
    action: Action
    match_type: Match = Field(default="all", alias="matchType")
    conditions: list[DraftCondition] = Field(default_factory=list, max_length=10)
    require_approval: bool = Field(default=True, alias="requireApproval")
    notify_owner: bool = Field(default=False, alias="notifyOwner")
    reason: str = Field(default="", max_length=400)
    confidence: float = Field(default=0.5, ge=0, le=1)

    model_config = {"populate_by_name": True}


class DraftResponse(BaseModel):
    drafts: list[Draft] = Field(default_factory=list)
    question: Optional[str] = None
    warnings: list[str] = Field(default_factory=list)
    model: Optional[str] = None
    # Tokens of every model call (repairs included): the API charges 1 credit per 2,000 of them.
    usage: Optional[dict[str, int]] = None
