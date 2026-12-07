/** Shapes shared by every v2 page. They mirror backend/v2/contract.py. */

export type FieldType = "text" | "number" | "percent" | "currency" | "date" | "status" | "image" | "url";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  summary: "sum" | "none";
  description: string;
}

export type FieldValue = string | number | null | undefined;

export interface Row {
  id: string;
  parent_id: string | null;
  group: string | null;
  title: string;
  subtitle: string;
  fields: Record<string, FieldValue>;
  /** Problems the source already knows about (e.g. from a Communication board). */
  findings?: SourceFinding[];
  /** Our written opinion on the row. */
  review?: Review;
  /** The same numbers for the previous period of equal length. */
  prev?: Record<string, FieldValue>;
  /** Week-by-week numbers for the line charts: this period, and the period before. */
  trend?: { labels: string[]; series: Record<string, number[]>; prev?: Record<string, number[]> };
  /** Owner, pinned, and findings someone dismissed. */
  meta?: RowMeta;
  /** Extra detail for the pop-up (e.g. each store's status, price and links). */
  detail?: {
    stores?: Record<string, StoreDetail>;
    tags?: string;
    notes?: string;
    /** Opens the record in its admin (e.g. Shopify). */
    admin_url?: string;
    label?: string;
    /** What each store really has: live price range, stock, listing issues. */
    sync?: Record<string, StoreSync>;
    /** Launch checklist: is it set up to sell, and how it does against its vendor's usual. */
    launch?: { checks: { label: string; done: boolean }[]; done: number; listed: string | null; views: number; vendor_views: number; sold: number; vendor_sold: number };
  };
}

export interface StoreDetail {
  label: string;
  status: string;
  price: number | null;
  compare_at: number | null;
  admin: string;
  url: string;
  id?: string;
}

export interface StoreSync {
  listed: boolean;
  variants: number | null;
  live_price: [string | number, string | number] | null;
  price_ok: boolean | null;
  stock: number | null;
  issues: string[];
}

export interface Dismissal {
  reason: string;
  by: string;
  at: string;
  until: string | null;
}

export interface RowMeta {
  owner: string;
  pinned: boolean;
  dismissed: Record<string, Dismissal>;
  /** Values for the columns the team added itself (Customize → Add a column). */
  custom?: Record<string, string | number>;
}

/** A column the team added itself; its values live in each row's meta.custom. */
export interface AddedColumn {
  key: string;
  label: string;
  type: "text" | "number" | "choice" | "date" | "person";
  /** For "choice": the options to pick from. */
  options?: string[];
}

/** A task status column renamed for this page only: name, colour, emoji. */
export interface TaskStatusLook {
  label?: string;
  color?: string;
  emoji?: string;
}

export interface SourceFinding {
  key: string;
  label: string;
  severity: "problem" | "attention";
  message: string;
  source: string;
  fix: string[];
  /** What only a person can do. */
  human?: string;
  task_title?: string | null;
}

export interface Review {
  verdict: string;
  tone: "good" | "warn" | "bad" | "neutral";
  good: string[];
  wrong: string[];
  next: string;
}

export interface PageData {
  fields: FieldDef[];
  rows: Row[];
  meta: {
    start?: string;
    end?: string;
    last_synced_at?: string | null;
    latest_data_date?: string | null;
    groups?: { key: string; label: string }[];
    /** Fields the source has no data for yet; totals show "–" instead of 0. */
    unavailable?: string[];
    /** Stores this page can be filtered by (rows carry a "store" field). */
    stores?: string[];
    /** The previous period the `prev` numbers come from. */
    previous?: { start: string; end: string };
    /** Server-side pages (big catalogues): how many rows match, and which slice this is. */
    server?: boolean;
    total?: number;
    offset?: number;
    limit?: number;
    health_counts?: Record<string, number>;
    /** The page's status (Problem, Good…) comes from its checks in the browser, so the status filter runs here. */
    client_status?: boolean;
    totals?: Record<string, number | null>;
    store_keys?: Record<string, string>;
    vendors?: [string, number][];
    /** Work lists: groups worth acting on, with how many records are in each. */
    lists?: { key: string; label: string; hint: string; tone: string; count: number; value: number; value_label: string }[];
    suggested_focus?: string[];
    window?: number;
    windows?: { key: string; label: string }[];
    cost_visible?: boolean;
    /** The source can fill missing numbers with sample values, and whether it did. */
    supports_sample?: boolean;
    sample?: boolean;
    [key: string]: unknown;
  };
}

export interface SeriesData {
  metrics: { key: string; label: string; type: FieldType }[];
  points: Record<string, string | number>[];
}

/** A row with its children attached, as the table and pop-up use it. */
export interface TreeRow extends Row {
  children: TreeRow[];
}

export interface DateRange {
  start: string;
  end: string;
}

/** One box on the map. k: who is in charge (own), covered (ok), a problem (warn), an opportunity (idea), or no one in charge (gap). */
export interface MapLeaf { k?: "own" | "ok" | "warn" | "idea" | "gap"; t: string; d?: string; plan?: string; pct?: number | string; link?: string }
export interface MapBranch { id: string; name: string; order?: number; pct?: number | string; status?: "red" | "amber" | "green"; leaves?: MapLeaf[] }
export interface PlanMap { center?: string; leads?: string; owner?: string; title?: string; updated?: string; branches?: MapBranch[] }

/** One step of a skill, the same shape as a subtask: who does it and where it is. */
export interface SkillStep {
  id: string;
  text: string;
  /** Who does this step: the bot, a person, someone's yes, or a login we need. */
  doer?: "bot" | "person" | "approval" | "access";
  /** The person's name, when a person does it or has to approve it. */
  who?: string;
  status?: "Open" | "Working on it" | "Stuck" | "Done";
  /** How long it should take, in minutes. */
  minutes?: number;
}

/** A saved way of doing something. Set to daily / weekly / monthly it becomes a routine. */
export interface Skill {
  title: string;
  summary?: string;
  why?: string;
  ask?: string;
  /** Steps, like a task's subtasks. Older skills kept them as plain lines. */
  steps?: (string | SkillStep)[];
  rules?: string[];
  stores?: string[];
  skillStatus?: string;
  priority?: number;
  lastRun?: string;
  /** Saved on one task's Skills tab; left out for a skill the whole page owns. */
  taskId?: number;
  /** Work that never goes away: due again every day, week or month ("once" is a single date). */
  routine?: "none" | "daily" | "weekly" | "monthly" | "once";
  /** Weekly: the day it runs, 1 Monday to 7 Sunday. */
  weekday?: number;
  /** Monthly: the day of the month it runs, 1 to 31. */
  monthday?: number;
  /** Once: the day it has to be done (YYYY-MM-DD). */
  on?: string;
  /** The periods it has been done ("d2026-12-06", "w2026-12-01", "m2026-12"). */
  runs?: string[];
}

/** A page's team workspace (what used to live on its Communication board). */
export interface Workspace {
  _updated_at?: string;
  _updated_by?: string;
  team?: { bot?: string; lead?: string; owner?: string; direction?: string };
  goal?: string;
  numbers?: { label: string; now: string; target: string; note?: string }[];
  stop?: { t: string; why: string }[];
  plan?: { id: string; t: string; what?: string; why?: string; how?: string[]; human?: string; area?: string; status?: string; priority?: number; pct?: number }[];
  audits?: { id: string; name: string; checks?: string; where?: string; find?: string; needs?: string; freq?: string; status?: string; lastRun?: string; priority?: number; lastResult?: string[] }[];
  skills?: Skill[];
  /** The page's mind map (same as the Communication board's Map): the page in the middle,
   *  one branch per area, and short leaves that point at plan items. */
  map?: PlanMap;
}

/** How a page looks, set by the team in Customize and saved for everyone. */
export interface ColumnLook {
  /** Header name shown instead of the built-in one. */
  label?: string;
  /** Header colour (hex). */
  color?: string;
  /** Hidden for everyone by default (people can still show it for themselves). */
  hidden?: boolean;
  /** Pill colour per value, e.g. { "flow": "#0d9488" } (keys lower-case). */
  values?: Record<string, string>;
  /** One colour for every value in the column (hex), shown as a pill or as the text colour. */
  valueColor?: string;
  valueStyle?: "pill" | "text";
}

export interface PageLook {
  design?: import("../lib/masterShared").MasterLook;
  /** Numbers switched on from the pop-up's Analytics: "first" shows on the page's Main overview, "second" on the pop-up's Overview. */
  /** Master template only: dashboards the team marked done. */
  dashboardsDone?: string[];
  overviewPins?: { first?: string[]; second?: string[]; third?: string[]; firstTabs?: string[]; secondTabs?: string[]; thirdTabs?: string[] };
  /** AI master template only: which optional top blocks each page shows (off unless listed). */
  topBlocks?: Record<string, ("lists" | "stats" | "banner" | "plan")[]>;
  pinnedColumns?: string[];
  _updated_at?: string;
  _updated_by?: string;
  title?: string;
  description?: string;
  /** Main colour for buttons, tabs and highlights (hex). */
  accent?: string;
  headerStyle?: "soft" | "solid" | "plain";
  headerCase?: "upper" | "normal";
  rowHeight?: "compact" | "normal" | "roomy";
  columns?: Record<string, ColumnLook>;
  /** Column keys in the order to show them. */
  order?: string[];
  /** New names for the page tabs (Overview, Plan, Tasks…). */
  sections?: Record<string, string>;
  /** New names for groups (Campaigns, Flows…). */
  groups?: Record<string, string>;
  /** Vendors the team works on; the page shows only these unless "All vendors" is chosen. */
  focusVendors?: string[];
  /** New names / colours for the audit statuses. */
  statuses?: Record<string, { label?: string; color?: string }>;
  /** The team's own flag column beside Priority: its name and its choices. */
  customFlag?: { label: string; options: { label: string; color: string }[] };
  /** The page's categories: the board's columns, and the areas on the Plan map. */
  categories?: { label: string; color: string }[];
  /** Columns the team added (values saved per row). */
  addedColumns?: AddedColumn[];
  /** Who sees each page tab (Overview, Plan, Tasks…): names; missing or empty = everyone. Admins always see all. */
  tabAccess?: Record<string, string[]>;
  /** The task board's status columns on this page: own name, colour, emoji. */
  taskStatuses?: Record<string, TaskStatusLook>;
  /** Audit pages with the Board view (SEO, Customer Service, Ads): how the Board's columns and cards look. */
  board?: import("./templates/audit/board").BoardLook;
}
