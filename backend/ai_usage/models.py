from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field


class SourceConfig(BaseModel):
    id: str
    name: str
    spreadsheet_id: str
    sheet_gid: int
    transport: Literal["google_sheets", "viktor_api"] = "google_sheets"
    refresh_seconds: int | None = Field(default=None, ge=30)
    header_row: int = Field(default=1, ge=1)
    timezone: str = "Asia/Kolkata"
    date_format: str | None = None
    default_currency: str | None = None
    default_unit: str | None = None
    granularity: Literal["task_run", "daily_summary", "monthly_summary"] = "task_run"
    source_kind: Literal["usage", "routine_inventory"] = "usage"
    default_cost_status: Literal["reported", "estimated", "subscription_covered", "unavailable"] | None = None
    column_map: dict[str, str] = Field(default_factory=dict)
    monthly_subscription_usd: Decimal | None = None
    weekly_allocation_usd: Decimal | None = None

    @property
    def url(self):
        if self.transport == "viktor_api":
            return "https://viktor.com/docs/public-api"
        return f"https://docs.google.com/spreadsheets/d/{self.spreadsheet_id}/edit#gid={self.sheet_gid}"


class UsageRecord(BaseModel):
    id: str
    provider: str
    provider_name: str
    account: str
    task: str
    routine: str | None = None
    person: str | None = None
    team: str | None = None
    occurred_at: datetime
    usage_date: date
    quantity: Decimal | None = None
    unit: str | None = None
    cost: Decimal | None = None
    currency: str = "UNKNOWN"
    cost_status: Literal["reported", "estimated", "subscription_covered", "unavailable"] = "unavailable"
    charge_type: Literal["metered", "subscription"] = "metered"
    granularity: str = "task_run"
    source_reference: str
    source_row: int
    threads: Decimal | None = None
    source_type: str = "google_sheets"
    credit_breakdown: dict[str, Decimal] = Field(default_factory=dict)


class RoutineRecord(BaseModel):
    id: str
    provider: str
    provider_name: str
    name: str
    bot: str | None = None
    schedule: str | None = None
    runs_per_week: str | None = None
    runs_per_day: str | None = None
    usage_share: str | None = None
    paused: bool = False
    kind: Literal["routine", "non_routine"] = "routine"
    source_reference: str
    source_row: int
    weekly_allocated_usd: Decimal | None = None
    monthly_projected_usd: Decimal | None = None
    allocation_is_upper_bound: bool = False


class BudgetInput(BaseModel):
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    warning_percent: int = Field(default=80, ge=1, le=100)

