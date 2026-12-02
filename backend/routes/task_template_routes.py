"""
Task Template: its own saved workspace, kept apart from Task Management.

The template page keeps its whole board (spaces, folders, boards/lists, columns,
priorities, tasks) as one JSON document in task_template_state. Nothing on it ever
reaches Task Management: the template is where Task Management's design is tried out.

The design (colours, rows, cards, pills) is the one thing that does reach Task
Management, and only when someone presses Publish on the template's Customize: it is
kept in task_template_design and both pages draw with it.
"""
import json
import threading
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from auth import check_section_access, require_section, settings_user_names
from database import get_db
from routes import task_management_routes as tm
from services.task_template_demo import DEMO_MARK, with_demo

router = APIRouter(prefix="/api/task-template", tags=["task-template"])
SECTIONS = ["task_management"]

# ponytail: one process-wide lock around saves; production runs one uvicorn process (as task_management_routes assumes).
_save_lock = threading.Lock()
_ready = False


def _ensure() -> None:
    """Tables once per process; an empty template gets the demo board once."""
    global _ready
    if _ready:
        return
    with _save_lock, get_db(write=True) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS task_template_state (
            id         INTEGER PRIMARY KEY CHECK (id = 1),
            state      TEXT NOT NULL,
            version    INTEGER NOT NULL DEFAULT 0,
            updated_by TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')))""")
        conn.execute("""CREATE TABLE IF NOT EXISTS task_template_design (
            id         INTEGER PRIMARY KEY CHECK (id = 1),
            design     TEXT NOT NULL,
            version    INTEGER NOT NULL DEFAULT 0,
            updated_by TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')))""")
        row = conn.execute("SELECT state, version FROM task_template_state WHERE id = 1").fetchone()
        state = json.loads(row["state"]) if row else {}
        if not state.get("tasks") and not state.get(DEMO_MARK):
            seeded = with_demo(state, settings_user_names(), date.today())
            conn.execute("""INSERT INTO task_template_state (id, state, version, updated_by) VALUES (1, ?, ?, 'Task Template demo')
                            ON CONFLICT(id) DO UPDATE SET state = excluded.state, version = excluded.version,
                                updated_by = excluded.updated_by, updated_at = datetime('now')""",
                         (json.dumps(seeded, ensure_ascii=False), (row["version"] if row else 0) + 1))
    _ready = True


# ---------------------------------------------------------------- the board
class StateIn(BaseModel):
    state: dict
    version: int = Field(ge=0)  # the saved version this board was built on


@router.get("/state")
def get_state(version: Optional[int] = Query(None, ge=0), user: dict = Depends(require_section(SECTIONS))):
    """The saved template. With ?version= the page asks only whether someone has saved since."""
    _ensure()
    with get_db() as conn:
        row = conn.execute("SELECT state, version FROM task_template_state WHERE id = 1").fetchone()
    current = row["version"] if row else 0
    if version == current:
        return {"version": current, "unchanged": True}
    return {"version": current, "state": json.loads(row["state"]) if row else None, "me": tm._me(user), "users": settings_user_names()}


@router.put("/state")
def save_state(req: StateIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """Save the whole template. Task Management is never touched."""
    _ensure()
    with _save_lock:
        with get_db() as conn:
            row = conn.execute("SELECT version FROM task_template_state WHERE id = 1").fetchone()
        current = row["version"] if row else 0
        if req.version != current:
            raise HTTPException(status_code=409, detail="Someone else just changed the Task Template. Their changes are loaded; please try again.")
        with get_db(write=True) as conn:
            conn.execute("""INSERT INTO task_template_state (id, state, version, updated_by) VALUES (1, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET state = excluded.state, version = excluded.version,
                                updated_by = excluded.updated_by, updated_at = datetime('now')""",
                         (json.dumps(req.state, ensure_ascii=False), current + 1, tm._who(user)))
    return {"version": current + 1}


# ---------------------------------------------------------------- the design (Customize → Publish)
# Only fixed choices are accepted, never colours or CSS: the page maps each choice to its
# own company-standard values (accents are Task Management's list colours in shades that
# keep white button text readable).
Accent = Literal["teal", "green", "blue", "orange", "rose", "slate"]


class CardFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    people: bool = True
    due: bool = True
    priority: bool = True
    tags: bool = True
    subtasks: bool = True
    marks: bool = True  # the style and "has a description" marks


TabId = Literal["overview", "steps", "checklist", "files", "tags", "activity", "stepboard", "tree", "path", "pics", "status", "proof", "fresh", "tools", "reports", "report"]


class PopupTab(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: TabId
    place: Literal["tab", "overview"] = "tab"
    hidden: bool = False


class OverviewParts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lights: bool = True
    details: bool = True
    subtasks: bool = True
    notes: bool = True
    files: bool = True


class DetailFields(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    status: bool = True
    assignee: bool = True
    priority: bool = True
    start_end: bool = Field(True, alias="start-end")
    due_date: bool = Field(True, alias="due-date")
    list: bool = True
    style: bool = True
    content_type: bool = Field(True, alias="content-type")


class Extras(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lights: bool = False
    next: bool = False
    progress: bool = False
    due: bool = False


class TabViews(BaseModel):
    """How each pop-up tab opens for everyone (a person's own saved view still wins for them)."""
    model_config = ConfigDict(extra="forbid")
    steps: Optional[Literal["sheet", "board"]] = None
    checklist: Optional[Literal["sheet", "board"]] = None
    files: Optional[Literal["list", "cards"]] = None
    activity: Optional[Literal["all", "comments", "changes"]] = None
    order: Optional[Literal["newest", "oldest"]] = None


class CustomBlock(BaseModel):
    """A block written in Customize and shown in every task's pop-up: a note, numbered steps, or a link."""
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^c[a-z0-9]{1,15}$")
    title: str = Field(min_length=1, max_length=40)
    kind: Literal["note", "steps", "link"] = "note"
    text: str = Field("", max_length=2000)
    url: str = Field("", max_length=500, pattern=r"^(https?://\S+)?$")
    color: Optional[Accent] = None
    place: Literal["tab", "top", "bottom"] = "top"
    hidden: bool = False


class TaskDesign(BaseModel):
    model_config = ConfigDict(extra="forbid")
    views: Optional[TabViews] = None
    custom: Optional[list[CustomBlock]] = Field(None, max_length=8)
    accent: Optional[Accent] = None  # None = Task Management's own purple
    rows: Optional[Literal["compact", "normal", "roomy"]] = None
    stripes: Optional[bool] = None
    lines: Optional[bool] = None
    headers: Optional[Literal["normal", "upper"]] = None  # retired: column names are the company's upper-case header pills; kept so older designs still validate
    groups: Optional[Literal["bar", "tint", "plain"]] = None
    pills: Optional[Literal["soft", "solid", "outline"]] = None
    cards: Optional[Literal["compact", "normal", "roomy"]] = None
    columns: Optional[Literal["narrow", "normal", "wide"]] = None
    edge: Optional[Literal["none", "column"]] = None
    late: Optional[Literal["subtle", "strong"]] = None
    done: Optional[Literal["normal", "faded"]] = None
    popup: Optional[Literal["center", "side", "full"]] = None
    canvas: Optional[Literal["plain", "soft", "tinted", "framed"]] = None
    header: Optional[Literal["standard", "compact", "divided"]] = None
    tabstyle: Optional[Literal["segmented", "underline", "pills"]] = None
    panel: Optional[Literal["standard", "tinted", "minimal"]] = None
    active: Optional[Literal["soft", "bar", "solid"]] = None
    toolbar: Optional[Literal["outline", "soft", "ghost"]] = None
    card: Optional[CardFields] = None
    tabs: Optional[list[PopupTab]] = Field(None, max_length=20)
    sections: Optional[OverviewParts] = None
    fields: Optional[DetailFields] = None
    split: Optional[Literal["side", "stacked"]] = None
    show: Optional[Extras] = None


class DesignIn(BaseModel):
    design: TaskDesign
    version: int = Field(ge=0)  # the published version the editor started from


def _can_publish(user: dict) -> bool:
    return user.get("role") == "admin" or check_section_access(user, SECTIONS[0], True)


def _design_payload(row, user: dict) -> dict:
    return {
        "design": json.loads(row["design"]) if row else {}, "version": row["version"] if row else 0,
        "updated_by": row["updated_by"] if row else None, "updated_at": row["updated_at"] if row else None,
        "can_publish": _can_publish(user),
    }


@router.get("/design")
def get_design(user: dict = Depends(require_section(SECTIONS))):
    """The published design: Task Management and the template both draw with it."""
    _ensure()
    with get_db() as conn:
        row = conn.execute("SELECT design, version, updated_by, updated_at FROM task_template_design WHERE id = 1").fetchone()
    return _design_payload(row, user)


@router.put("/design")
def publish_design(req: DesignIn, user: dict = Depends(require_section(SECTIONS, need_edit=True))):
    """Publish: from now on Task Management draws with this design, for everyone."""
    _ensure()
    with _save_lock:
        with get_db(write=True) as conn:
            row = conn.execute("SELECT version FROM task_template_design WHERE id = 1").fetchone()
            current = row["version"] if row else 0
            if req.version != current:
                raise HTTPException(status_code=409, detail="Someone else published a design a moment ago. It is loaded now; check it and publish again.")
            conn.execute("""INSERT INTO task_template_design (id, design, version, updated_by) VALUES (1, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET design = excluded.design, version = excluded.version,
                                updated_by = excluded.updated_by, updated_at = datetime('now')""",
                         (json.dumps(req.design.model_dump(exclude_none=True, by_alias=True), ensure_ascii=False), current + 1, tm._who(user)))
            saved = conn.execute("SELECT design, version, updated_by, updated_at FROM task_template_design WHERE id = 1").fetchone()
    return _design_payload(saved, user)
