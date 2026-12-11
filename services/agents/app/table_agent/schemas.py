"""Request and response shapes for POST /api/agents/tables/draft (mirror TableAiService.cs)."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

# The column types of a data table (DataTableColumnTypes.All in the API).
ColumnType = Literal[
    "TEXT", "LONG_TEXT", "NUMBER", "CURRENCY", "DATE", "DATETIME", "BOOLEAN", "EMAIL", "PHONE", "URL", "TABLE"
]
MAX_COLUMNS = 60
MAX_ROWS = 20


class InnerColumn(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    type: ColumnType = "TEXT"


class Column(BaseModel):
    """`id` names a column the table already has; a new column has none."""

    id: Optional[str] = Field(default=None, max_length=40)
    label: str = Field(min_length=1, max_length=100)
    type: ColumnType = "TEXT"
    # TABLE columns only: the columns of the rows inside each row.
    columns: list[InnerColumn] = Field(default_factory=list, max_length=30)


class CurrentColumn(BaseModel):
    """A column as the screen has it now: its name may still be empty."""

    id: str = Field(max_length=40)
    label: str = Field(default="", max_length=200)
    type: str = Field(default="TEXT", max_length=20)
    columns: list[dict] = Field(default_factory=list, max_length=100)


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=2000)


class DraftRequest(BaseModel):
    tenant_id: Optional[str] = Field(default=None, alias="tenantId", max_length=64)
    user_id: Optional[str] = Field(default=None, alias="userId", max_length=64)
    locale: str = Field(default="en", max_length=10)
    message: str = Field(min_length=1, max_length=4000)
    name: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=1000)
    columns: list[CurrentColumn] = Field(default_factory=list, max_length=200)
    history: list[ChatTurn] = Field(default_factory=list, max_length=20)

    model_config = {"populate_by_name": True}


class DraftResponse(BaseModel):
    reply: str
    name: str = ""
    description: str = ""
    columns: list[Column] = Field(default_factory=list)
    # Sample rows, only when asked for: column label -> value.
    rows: list[dict[str, str]] = Field(default_factory=list)
    clear_rows: bool = Field(default=False, alias="clearRows")
    # How it got to the answer, in short steps the person can open.
    thinking: list[str] = Field(default_factory=list)
    # Tokens of every model call (repairs included): the API charges credits for them.
    usage: Optional[dict[str, int]] = None

    model_config = {"populate_by_name": True}
