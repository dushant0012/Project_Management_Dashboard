import {
  Activity, BarChart3, CalendarDays, CalendarRange, CheckCircle2, ChevronsUpDown, CircleDot, Filter, Flag,
  CalendarClock, Clapperboard, ClipboardCheck, LayoutTemplate, Link2, ListChecks, ListTodo, Rocket, NotebookPen, StickyNote, Table2, Target, UserPlus, Users, Wand2, Wrench,
} from "lucide-react";
import { MediaCreationBody } from "./MediaCreationBody";
import { WhiteboardBody } from "./WhiteboardBody";
import {
  ACTIVITY_BUCKETS, ACTIVITY_FIELDS, AnalyticsActivityBody, ApprovalsBody, AssignBody, AssigneeBody, CalendarBody, ChartBody, CHART_GROUPS, CHART_METRICS,
  CHART_TYPES, COLUMN_SOURCES, ColumnFilterBody, DateBody, DROPDOWN_SOURCES,
  DropdownBody, LinksBody, NotesBody, PriorityBody, ProgressStatusBody, SHEET_FIELDS,
  CombinedNotesBody, DeadlineRiskBody, QuickTaskBody, ScheduleChecklistBody, SHEET_MODES, SheetBody, TodoBody,
} from "./widgets";
import type { WidgetCategory, WidgetDef } from "./types";

/* The component catalogue. Adding a widget means one object here plus one body
   function — the panel, the library, the picker, the settings form and the
   saved layout all pick it up with no further wiring.

   `blurb` is written for someone who has never built a dashboard: what it
   shows, in one plain sentence, no jargon. */
export const REGISTRY: WidgetDef[] = [
  {
    id: "date",
    label: "Date Filter",
    blurb: "Pick a date range, see how many tasks fall in it, and narrow the board to them.",
    Icon: CalendarDays,
    category: "FILTERS",
    accent: "text-indigo-600 dark:text-indigo-300",
    tint: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
    defaults: { field: "due_date", preset: "week", range: "all" },
    fields: [      {
        key: "field", type: "select", label: "Which date should it read",
        help: "Every task carries several dates — choose the one you care about.",
        options: [
          { value: "due_date", label: "Due date" },
          { value: "start_date", label: "Start date" },
          { value: "end_date", label: "End date" },
          { value: "created_at", label: "Created date" },
        ],
      },
    ],
    Body: DateBody,
  },
  {
    id: "assign",
    label: "Assign",
    blurb: "Your team roster — tap a name to show only their tasks on the board.",
    Icon: UserPlus,
    category: "ACTIONS",
    accent: "text-violet-600 dark:text-violet-300",
    tint: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
    defaults: {},
    fields: [],
    Body: AssignBody,
  },
  {
    id: "dropdown",
    label: "Dropdown",
    blurb: "Four WList-style dropdown templates for channels, personas, assignees, and stores.",
    Icon: ChevronsUpDown,
    category: "FILTERS",
    accent: "text-sky-600 dark:text-sky-300",
    tint: "bg-sky-500/10 text-sky-600 dark:text-sky-300",
    defaults: { channelValue: "Instagram", personaValue: "All personas", assigneeValue: "Felya Sof", storeValue: "All stores" },
    fields: [],
    Body: DropdownBody,
  },  /* "Prompt Fields" is deliberately not registered. Dropping it from REGISTRY
     removes it from REGISTRY_BY_ID and the tools gallery in one move, and a
     layout somebody already saved with it simply skips that instance
     (PanelHost:237 drops widgets whose id it cannot resolve) instead of
     breaking their panel. */
  {
    id: "calendar",
    label: "Calendar",
    blurb: "A month at a glance - tap any day to leave yourself a note on it.",
    Icon: CalendarRange,
    category: "NOTES",
    accent: "text-emerald-600 dark:text-emerald-300",
    tint: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300",
    defaults: {},
    fields: [],
    Body: CalendarBody,
  },  {
    id: "schedule_checklist",
    label: "Checklist",
    blurb: "Daily and weekly process checklists with Monday–Friday and Monday–Sunday schedules.",
    Icon: ClipboardCheck,
    category: "NOTES",
    accent: "text-teal-600 dark:text-teal-300",
    tint: "bg-teal-500/10 text-teal-600 dark:text-teal-300",
    defaults: { activeTab: "mon_fri", selectedDay: "Mon", schedules: { mon_fri: {}, mon_sun: {} } },
    fields: [],
    Body: ScheduleChecklistBody,
  },
  {
    id: "column_filter",
    label: "Column Filter",
    blurb: "Pick a column and tick the values you want to keep on the board.",
    Icon: Filter,
    category: "FILTERS",
    accent: "text-rose-600 dark:text-rose-300",
    tint: "bg-rose-500/10 text-rose-600 dark:text-rose-300",
    defaults: { column: "status", values: [] },
    fields: [
      {
        key: "column", type: "select", label: "Which column to filter on",
        help: "The values fill themselves in from the live board — nobody has to keep the list up to date.",
        options: COLUMN_SOURCES,
      },
    ],
    Body: ColumnFilterBody,
  },
  /* "Tools" is deliberately not registered. Its body rendered seven icon
     buttons (Palette, Camera, Metrics, Scale, Crop, Render, Target) plus an
     "Add" tile and not one of them carried an onClick — it took no settings and
     no board data either, so it was a mockup that shipped in the Designer role
     preset and did nothing when clicked. Same handling as Prompt Fields: gone
     from REGISTRY, so gone from REGISTRY_BY_ID and the gallery, and any layout
     already holding it just skips the instance. */
  {
    id: "approvals",
    label: "Approval Queue",
    blurb: "Everything sitting on a manager, with approve and reject on it.",
    Icon: CheckCircle2,
    category: "ACTIONS",
    accent: "text-amber-600 dark:text-amber-300",
    tint: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
    defaults: {},
    fields: [],
    Body: ApprovalsBody,
  },
  {
    id: "deadline_risk",
    label: "Deadline Risk",
    blurb: "What is already late, and what is due today or tomorrow — worst first.",
    Icon: CalendarClock,
    category: "INSIGHTS",
    accent: "text-rose-600 dark:text-rose-300",
    tint: "bg-rose-500/10 text-rose-600 dark:text-rose-300",
    defaults: { includeUnassigned: true },
    fields: [],
    Body: DeadlineRiskBody,
  },
  {
    id: "quick_task_dispatcher",
    label: "Quick Task",
    blurb: "One tap to put a routine task on the board, from your own presets.",
    Icon: Rocket,
    category: "ACTIONS",
    accent: "text-indigo-600 dark:text-indigo-300",
    tint: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
    defaults: { presets: [], assignee: "" },
    fields: [],
    Body: QuickTaskBody,
  },
  {
    id: "links",
    label: "Quick Links",
    blurb: "Keep the Drive folder, the sheet, anything — one click away.",
    Icon: Link2,
    category: "ACTIONS",
    accent: "text-orange-600 dark:text-orange-300",
    tint: "bg-orange-500/10 text-orange-600 dark:text-orange-300",
    defaults: { links: [] },
    fields: [],
    Body: LinksBody,
  },
  {
    /* "Overall Progress" and "Status Breakdown" merged here. Both counted the
       same statuses over the same total, so they were two slots saying one
       thing. The id stays `progress` because saved layouts carry it; `status`
       is aliased in REGISTRY_BY_ID below rather than kept as a second entry. */
    id: "progress",
    label: "Progress & Status",
    blurb: "How far the board has got, how that splits by status, and where it sits by stage.",
    Icon: Target,
    category: "INSIGHTS",
    accent: "text-indigo-600 dark:text-indigo-300",
    tint: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
    defaults: { view: "overview" },
    fields: [],
    Body: ProgressStatusBody,
  },
  {
    id: "analytics",
    label: "Analytics & Activity",
    blurb: "Board analytics and task activity trends in one insight tool.",
    Icon: BarChart3,
    category: "INSIGHTS",
    accent: "text-indigo-600 dark:text-indigo-300",
    tint: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
    defaults: { metric: "count", groupBy: "stage", chartType: "bar", range: "90d", bucket: "day", field: "created_at" },
    fields: [
      { key: "metric", type: "select", label: "Analytics metric", options: CHART_METRICS },
      { key: "groupBy", type: "select", label: "Analytics grouping", options: CHART_GROUPS },
      { key: "chartType", type: "select", label: "Analytics chart", options: CHART_TYPES },
      { key: "bucket", type: "select", label: "Activity grouping", options: ACTIVITY_BUCKETS },
      { key: "field", type: "select", label: "Activity date", options: ACTIVITY_FIELDS },
    ],
    Body: AnalyticsActivityBody,
  },  {
    id: "assignee",
    label: "Workload",
    blurb: "Who is carrying how many tasks right now.",
    Icon: Users,
    category: "INSIGHTS",
    accent: "text-violet-600 dark:text-violet-300",
    tint: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
    defaults: {},
    fields: [],
    Body: AssigneeBody,
  },
  {
    id: "priority",
    label: "Priority Mix",
    blurb: "How much of the board is urgent versus low priority.",
    Icon: Flag,
    category: "INSIGHTS",
    accent: "text-amber-600 dark:text-amber-300",
    tint: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
    defaults: {},
    fields: [],
    Body: PriorityBody,
  },
  {
    id: "sheet",
    label: "Sheet View",
    blurb: "An editable grid, laid out the way the Google Sheet is.",
    Icon: Table2,
    category: "DATA",
    accent: "text-teal-600 dark:text-teal-300",
    tint: "bg-teal-500/10 text-teal-600 dark:text-teal-300",
    defaults: { mode: "manual", fields: ["task", "owner", "status", "progress"] },
    fields: [
      {
        key: "mode", type: "select", label: "Where does the data come from",
        help: "“Fill from the board” builds the rows out of your live tasks. “Type it myself” gives you an empty grid you control.",
        options: SHEET_MODES,
      },
      {
        key: "fields", type: "chips", label: "Columns to show",
        help: "Only used when the sheet is filled from the board. Tap to add or remove a column.",
        options: SHEET_FIELDS,
      },
      { key: "sheetName", type: "text", label: "Sheet name", placeholder: "Sheet1" },
      { key: "sheetUrl", type: "text", label: "Link to the real sheet", placeholder: "https://docs.google.com/…", help: "Adds an open button to the header." },
    ],
    Body: SheetBody,
  },
  {
    id: "whiteboard",
    label: "Whiteboard",
    blurb: "Pin pictures in a row and write a note next to each one — drag them into the order you want.",
    Icon: LayoutTemplate,
    category: "MEDIA & ASSETS",
    accent: "text-cyan-600 dark:text-cyan-300",
    tint: "bg-cyan-500/10 text-cyan-600 dark:text-cyan-300",
    /* Images live in settings, so they ride the panel's existing localStorage +
       /api/preferences save and survive a hard refresh with no new plumbing.
       That is also why WhiteboardBody shrinks every uploaded file first. */
    defaults: { items: [], layout: "list" },
    fields: [
      {
        key: "layout", type: "select", label: "Arrange the cards as",
        help: "List reads well in the narrow side panel; grid uses the space once you widen the tool or drop it into a tab.",
        options: [
          { value: "list", label: "One per row (list)" },
          { value: "grid", label: "Side by side (grid)" },
        ],
      },
    ],
    Body: WhiteboardBody,
  },
  {
    id: "media_creation",
    label: "Media Creation",
    blurb: "One shelf for the shoot: pictures, videos that play in place, and every link the job needs.",
    Icon: Clapperboard,
    category: "MEDIA & ASSETS",
    accent: "text-violet-600 dark:text-violet-300",
    tint: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
    defaults: { pill: "images", images: [], videos: [], resources: [] },
    fields: [
      {
        key: "pill", type: "select", label: "Open on which tab",
        help: "Which of the three shelves shows first when the tool opens.",
        options: [
          { value: "images", label: "Images" },
          { value: "videos", label: "Videos" },
          { value: "resources", label: "Resource links" },
        ],
      },
    ],
    Body: MediaCreationBody,
  },
  {
    id: "notes",
    label: "Notes",
    blurb: "To-do list, private scratchpad, and colored sticky notes in one place.",
    Icon: NotebookPen,
    category: "NOTES",
    accent: "text-amber-600 dark:text-amber-300",
    tint: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
    defaults: { rows: [], text: "", notes: [] },
    fields: [],
    Body: CombinedNotesBody,
  },
];

export const REGISTRY_BY_ID: Record<string, WidgetDef> = {
  ...Object.fromEntries(REGISTRY.map((w) => [w.id, w])),
  // Alias "chart" to "analytics" for backward compatibility with saved layouts
  chart: REGISTRY.find((w) => w.id === "analytics")!,
  activity: REGISTRY.find((w) => w.id === "analytics")!,
  /* "To Do" reads as `todo` to anyone adding it by name, while its stored id is
     still `checklist`. Both resolve to the one definition. */
  checklist: REGISTRY.find((w) => w.id === "notes")!,
  todo: REGISTRY.find((w) => w.id === "notes")!,
  /* A layout saved before the merge still names the old Status Breakdown; it
     resolves to the merged widget instead of being dropped. */
  status: REGISTRY.find((w) => w.id === "progress")!,
  sticky_notes: REGISTRY.find((w) => w.id === "notes")!,
};

export const CATEGORIES: WidgetCategory[] = [
  "FILTERS",
  "INSIGHTS",
  "ACTIONS",
  "DATA",
  /* Declared on WidgetCategory since the type was written, but never listed
     here — so the category existed and nothing could be filed under it. The
     Whiteboard and Media Creation tools are the first two that need it. */
  "MEDIA & ASSETS",
  "NOTES",
];
