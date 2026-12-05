"""Independent shared presentation for the five V2 Master workspaces."""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class AddedColumn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(pattern=r"^master_[a-z0-9_]+$", max_length=100)
    label: str = Field(min_length=1, max_length=120)
    type: Literal["text", "number", "choice", "date", "person"]
    options: list[str] = Field(default_factory=list, max_length=200)


class ColumnLook(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str | None = None
    color: str | None = None
    hidden: bool | None = None
    values: dict[str, str] | None = None
    valueColor: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    valueStyle: Literal["pill", "text"] | None = None


class PopupTab(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    place: Literal["tab", "overview"] = "tab"
    hidden: bool = False
    label: str | None = Field(default=None, max_length=60)


class MasterDesign(BaseModel):
    model_config = ConfigDict(extra="forbid")
    headerColor: str | None = None
    headerSize: Literal["sm", "md", "lg", "xl"] | None = None
    headerCase: Literal["upper", "normal"] | None = None
    fontSize: Literal["sm", "md", "lg", "xl"] | None = None
    fontFamily: str | None = None
    headerFont: str | None = None
    headerWeight: Literal["auto", "400", "500", "600", "700"] | None = None
    rowWeight: Literal["auto", "400", "500", "600"] | None = None
    headerSpacing: Literal["tight", "normal", "wide"] | None = None
    headerTextColor: str | None = None
    rowTextColor: str | None = None
    rowHeight: Literal["compact", "normal", "comfortable"] | None = None
    stripes: bool | None = None
    gridLines: bool | None = None
    filterHeight: Literal["sm", "md", "lg"] | None = None
    filterText: Literal["sm", "md", "lg"] | None = None
    buttonColor: str | None = None
    headerStyle: Literal["soft", "solid", "plain"] | None = None
    stripeStyle: Literal["light", "strong", "tint"] | None = None
    hover: bool | None = None
    tabular: bool | None = None
    corners: Literal["square", "rounded", "pill"] | None = None
    buttonStyle: Literal["solid", "soft", "outline"] | None = None
    popup: Literal["center", "side", "full"] | None = None
    popupTabs: list[PopupTab] | None = None
    popupParts: dict[Literal["chart", "variants", "notes"], bool] | None = None
    excludedPages: list[str] | None = None


class MasterLook(BaseModel):
    model_config = ConfigDict(extra="forbid")
    design: MasterDesign | None = None
    pinnedColumns: list[str] | None = Field(default=None, max_length=2)
    accent: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    headerStyle: Literal["soft", "solid", "plain"] | None = None
    headerCase: Literal["upper", "normal"] | None = None
    rowHeight: Literal["compact", "normal", "roomy"] | None = None
    columns: dict[str, ColumnLook] = Field(default_factory=dict)
    order: list[str] = Field(default_factory=list)
    sections: dict[str, str] = Field(default_factory=dict)
    statuses: dict[str, dict[str, str]] = Field(default_factory=dict)
    addedColumns: list[AddedColumn] = Field(default_factory=list, max_length=100)
    # Which optional blocks each page shows at the top (off unless listed here).
    topBlocks: dict[str, list[Literal["lists", "stats", "banner", "plan"]]] = Field(default_factory=dict)

    def settings(self):
        return self.model_dump(exclude_none=True)
