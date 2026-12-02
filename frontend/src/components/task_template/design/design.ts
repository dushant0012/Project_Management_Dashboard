/*
 * Task Management's design: what Task Template › Customize changes and Publish sends to
 * Task Management. Only fixed choices; design.css maps each one to company-standard values.
 * A page draws with it by marking <html> while it is open (useApplyDesign), so the other
 * pages that share the tm- classes (Audit, the health pages…) keep their own look.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { request } from "../../../lib/api";

import "./design.css";

export type Density = "compact" | "normal" | "roomy";
export type Accent = "teal" | "green" | "blue" | "orange" | "rose" | "slate";
export type CardField = "people" | "due" | "priority" | "tags" | "subtasks" | "marks";
export type TaskDesign = {
  accent?: Accent;
  rows?: Density;
  stripes?: boolean;
  lines?: boolean;
  groups?: "bar" | "tint" | "plain";
  pills?: "solid" | "soft" | "outline";
  cards?: Density;
  columns?: "narrow" | "normal" | "wide";
  /** Board cards edged in their column's colour (the status or list colour). */
  edge?: "none" | "column";
  /** Late tasks: just the red date (subtle) or a red edge on the card and Sheet row (strong). */
  late?: "subtle" | "strong";
  /** Finished cards fade on the Board so open work reads first. */
  done?: "normal" | "faded";
  /** Where a task's pop-up opens: in the middle, as a panel on the right with the board still in view, or over the whole page. */
  popup?: "center" | "side" | "full";
  /** The main page: its canvas, header, tabs, spaces panel, the open item in it, and the toolbar. */
  canvas?: "plain" | "soft" | "tinted" | "framed";
  header?: "standard" | "compact" | "divided";
  tabstyle?: "segmented" | "underline" | "pills";
  panel?: "standard" | "tinted" | "minimal";
  active?: "soft" | "bar" | "solid";
  toolbar?: "outline" | "soft" | "ghost";
  card?: Partial<Record<CardField, boolean>>;
  /** The task pop-up's tabs for everyone (a person's own Tabs layout still wins for them). */
  tabs?: PopupTab[];
  /** Overview parts that are hidden (false). */
  sections?: Partial<Record<OverviewPart, boolean>>;
  /** Overview details that are hidden (false). */
  fields?: Partial<Record<DetailField, boolean>>;
  /** Subtasks and notes side by side (default) or one under the other. */
  split?: "side" | "stacked";
  /** Work-at-a-glance extras on Board cards and Sheet rows that are shown (true). */
  show?: Partial<Record<Extra, boolean>>;
  /** How each pop-up tab opens for everyone; a person's own saved view still wins for them. */
  views?: TabViews;
  /** Blocks written here and shown in every task's pop-up. */
  custom?: CustomBlock[];
};
/** Any pop-up's block id: Task Management's own, or the audit pop-up's (the Audit Template keeps its own tabs list). */
export type PopupTab = { id: string; place: "tab" | "overview"; hidden: boolean };
export type OverviewPart = "lights" | "details" | "subtasks" | "notes" | "files" | "tiles";
export type DetailField = "status" | "assignee" | "priority" | "start-end" | "due-date" | "list" | "style" | "content-type"
  | "owner" | "last-checked" | "next-check" | "progress" | "last-change";
export type TabViews = {
  steps?: "sheet" | "board"; checklist?: "sheet" | "board"; files?: "list" | "cards";
  activity?: "all" | "comments" | "changes"; order?: "newest" | "oldest";
};
export type CustomBlock = {
  id: string; title: string; kind: "note" | "steps" | "link"; text: string; url: string;
  color?: Accent; place: "tab" | "top" | "bottom"; hidden?: boolean;
};
/** Each tab's views, the first being Task Management's own. label names it in the review; short, beside its switch. */
export const TAB_VIEWS: { key: keyof TabViews; tab: string; label: string; short: string; options: { value: string; label: string }[] }[] = [
  { key: "steps", tab: "steps", label: "Subtasks open as", short: "View", options: [{ value: "sheet", label: "Sheet" }, { value: "board", label: "Board" }] },
  { key: "checklist", tab: "checklist", label: "Rules open as", short: "View", options: [{ value: "sheet", label: "Sheet" }, { value: "board", label: "Board" }] },
  { key: "files", tab: "files", label: "Files show as", short: "View", options: [{ value: "list", label: "List" }, { value: "cards", label: "Cards" }] },
  { key: "activity", tab: "activity", label: "Activity shows", short: "View", options: [{ value: "all", label: "All" }, { value: "comments", label: "Comments" }, { value: "changes", label: "Changes" }] },
  { key: "order", tab: "activity", label: "Activity order", short: "Order", options: [{ value: "newest", label: "Newest" }, { value: "oldest", label: "Oldest" }] },
];
export const CUSTOM_KINDS: { value: CustomBlock["kind"]; label: string; hint: string }[] = [
  { value: "note", label: "Note", hint: "A short guide everyone reads" },
  { value: "steps", label: "Steps", hint: "Each line becomes a numbered step" },
  { value: "link", label: "Link", hint: "A button to a sheet, doc or SOP" },
];
export const safeUrl = (url: string) => (/^https?:\/\/\S+$/i.test(url.trim()) ? url.trim() : "");
export type Extra = "lights" | "next" | "progress" | "due";

export const OVERVIEW_PARTS: { value: OverviewPart; label: string; hint: string }[] = [
  { value: "lights", label: "Traffic lights", hint: "Coloured labels at the top of the Overview" },
  { value: "details", label: "Details", hint: "Status, people, dates, list and the rest" },
  { value: "subtasks", label: "Subtasks", hint: "The subtask list beside the notes" },
  { value: "notes", label: "Notes", hint: "The main note and any extra notes" },
  { value: "files", label: "Files", hint: "The small files area under the notes" },
];
export const DETAIL_FIELDS: { value: DetailField; label: string }[] = [
  { value: "status", label: "Status" }, { value: "assignee", label: "Assignee" }, { value: "priority", label: "Priority" },
  { value: "start-end", label: "Start – End" }, { value: "due-date", label: "Due date" }, { value: "list", label: "List" },
  { value: "style", label: "Style" }, { value: "content-type", label: "Content type" },
];
/** The Audit Template's pop-up: the Overview parts and details its own pop-up has (same design, other words). */
export const AUDIT_OVERVIEW_PARTS: { value: OverviewPart; label: string; hint: string }[] = [
  { value: "tiles", label: "Summary tiles", hint: "ID, category, priority and status at the top of the Overview" },
  { value: "details", label: "Details", hint: "Owner, dates, progress and the check's own fields" },
  { value: "notes", label: "Notes and steps", hint: "Where to look, what to count and the pass criteria" },
];
export const AUDIT_DETAIL_FIELDS: { value: DetailField; label: string }[] = [
  { value: "owner", label: "Owner" }, { value: "last-checked", label: "Last checked" }, { value: "next-check", label: "Next check" },
  { value: "progress", label: "Progress" }, { value: "last-change", label: "Last change" },
];
const ALL_PARTS = [...OVERVIEW_PARTS, ...AUDIT_OVERVIEW_PARTS.filter((part) => !OVERVIEW_PARTS.some((known) => known.value === part.value))];
const ALL_FIELDS = [...DETAIL_FIELDS, ...AUDIT_DETAIL_FIELDS];
/** Work at a glance, in the Audit Template's words (the same four switches). */
export const AUDIT_EXTRAS: { value: Extra; label: string; hint: string }[] = [
  { value: "lights", label: "Priority light", hint: "The check's priority as a coloured light on its card and Sheet row" },
  { value: "next", label: "Next step", hint: "The first open subtask, under the check's name" },
  { value: "progress", label: "Progress bar", hint: "How far the subtasks are, as a thin bar on the card" },
  { value: "due", label: "Next-check countdown", hint: "“2d late”, “Due today”, “In 3d” beside the check" },
];

export const EXTRAS: { value: Extra; label: string; hint: string }[] = [
  { value: "lights", label: "Traffic lights", hint: "A task's coloured labels on its card and Sheet row" },
  { value: "next", label: "Next action", hint: "The one step that moves the task forward, under its name" },
  { value: "progress", label: "Progress bar", hint: "How far the subtasks are, as a thin bar on the card" },
  { value: "due", label: "Due countdown", hint: "“2d late”, “Due today”, “In 3d” beside the task" },
];
type Choice = "rows" | "groups" | "pills" | "cards" | "columns" | "edge" | "late" | "done" | "popup"
  | "canvas" | "header" | "tabstyle" | "panel" | "active" | "toolbar" | "split";

/** Task Management as it looks today: a design only stores what differs from this. */
const DEFAULTS = {
  rows: "normal", groups: "bar", pills: "solid", cards: "normal", columns: "normal", edge: "none", late: "subtle", done: "normal", popup: "center",
  canvas: "plain", header: "standard", tabstyle: "segmented", panel: "standard", active: "soft", toolbar: "outline", split: "side",
} as const;

/** Task Management's list colours, in the shade a button needs for its white text (4.5:1).
 *  The last one is Task Management's current purple (no accent stored), kept so a design can go back to it. */
export const ACCENTS: { value: Accent | undefined; label: string; swatch: string }[] = [
  { value: "teal", label: "Teal", swatch: "#08827E" }, { value: "green", label: "Green", swatch: "#00854E" },
  { value: "blue", label: "Blue", swatch: "#3358FF" }, { value: "orange", label: "Orange", swatch: "#AC6302" },
  { value: "rose", label: "Rose", swatch: "#DF2F4B" }, { value: "slate", label: "Slate", swatch: "#64748B" },
  { value: undefined, label: "Current purple", swatch: "#7B68EE" },
];

export const CHOICES: Record<Choice, { label: string; options: { value: string; label: string }[] }> = {
  rows: { label: "Row height", options: [{ value: "compact", label: "Compact" }, { value: "normal", label: "Normal" }, { value: "roomy", label: "Roomy" }] },
  groups: { label: "Group colour", options: [{ value: "bar", label: "Bar" }, { value: "tint", label: "Tint" }, { value: "plain", label: "Plain" }] },
  pills: { label: "Status pills", options: [{ value: "solid", label: "Solid" }, { value: "soft", label: "Soft" }, { value: "outline", label: "Outline" }] },
  cards: { label: "Card spacing", options: [{ value: "compact", label: "Compact" }, { value: "normal", label: "Normal" }, { value: "roomy", label: "Roomy" }] },
  columns: { label: "Column width", options: [{ value: "narrow", label: "Narrow" }, { value: "normal", label: "Normal" }, { value: "wide", label: "Wide" }] },
  edge: { label: "Card edge", options: [{ value: "none", label: "None" }, { value: "column", label: "Column colour" }] },
  late: { label: "Late tasks", options: [{ value: "subtle", label: "Subtle" }, { value: "strong", label: "Stand out" }] },
  done: { label: "Done cards", options: [{ value: "normal", label: "Normal" }, { value: "faded", label: "Faded" }] },
  popup: { label: "Task pop-up", options: [{ value: "center", label: "Centre" }, { value: "side", label: "Side panel" }, { value: "full", label: "Full screen" }] },
  canvas: { label: "Page canvas", options: [{ value: "plain", label: "Plain" }, { value: "soft", label: "Soft" }, { value: "tinted", label: "Tinted" }, { value: "framed", label: "Framed" }] },
  header: { label: "Page header", options: [{ value: "standard", label: "Standard" }, { value: "compact", label: "Compact" }, { value: "divided", label: "Divided" }] },
  tabstyle: { label: "Tabs", options: [{ value: "segmented", label: "Segmented" }, { value: "underline", label: "Underline" }, { value: "pills", label: "Pills" }] },
  panel: { label: "Spaces panel", options: [{ value: "standard", label: "Standard" }, { value: "tinted", label: "Tinted" }, { value: "minimal", label: "Minimal" }] },
  active: { label: "Open board", options: [{ value: "soft", label: "Soft" }, { value: "bar", label: "Accent bar" }, { value: "solid", label: "Solid" }] },
  toolbar: { label: "Toolbar buttons", options: [{ value: "outline", label: "Outline" }, { value: "soft", label: "Soft" }, { value: "ghost", label: "Ghost" }] },
  split: { label: "Subtasks and notes", options: [{ value: "side", label: "Side by side" }, { value: "stacked", label: "Stacked" }] },
};
/** One line each, for the main page's option cards. */
export const PAGE_HINTS: Record<"canvas" | "header" | "tabstyle" | "panel" | "active" | "toolbar", Record<string, string>> = {
  canvas: { plain: "One clean surface, as today", soft: "Boards float on a quiet grey canvas", tinted: "A whisper of the accent behind everything", framed: "The page sits as a raised sheet" },
  header: { standard: "Title, search and actions as today", compact: "Tighter spacing, more room for tasks", divided: "A clear line between the top and the tasks" },
  tabstyle: { segmented: "A soft group, the open one raised", underline: "Plain words, the open one underlined", pills: "Rounded pills, the open one filled" },
  panel: { standard: "A white panel with a line beside it", tinted: "The panel takes a tint of the accent", minimal: "No panel colour, no line: just the list" },
  active: { soft: "A light accent fill", bar: "A bar in the accent on the left", solid: "Filled with the accent, white text" },
  toolbar: { outline: "Bordered pills, as today", soft: "Filled grey pills, no border", ghost: "Just the words until hovered" },
};
/** The task pop-up's layouts, described for Customize's layout cards. */
export const POPUP_LAYOUTS: { value: "center" | "side" | "full"; label: string; description: string }[] = [
  { value: "center", label: "Centre", description: "The big pop-up in the middle, as today" },
  { value: "side", label: "Side panel", description: "Opens on the right; the board stays in view" },
  { value: "full", label: "Full screen", description: "The whole page for one task, no distractions" },
];

/** Ready-made looks: one click sets a whole design, then any setting can be fine-tuned. */
/** elsewhere: the words for an editor without Task Management's own sections (the Audit Template), where a look sets only the rest. */
export const PRESETS: { key: string; label: string; description: string; elsewhere?: string; design: TaskDesign }[] = [
  { key: "current", label: "As it is today", description: "Task Management's own design", elsewhere: "Its own design, as it is now", design: {} },
  { key: "clean", label: "Clean", description: "Soft canvas, underlined tabs, teal, cards edged in their column's colour", elsewhere: "Teal, soft pills, tinted groups, edged cards; items open at the side",
    design: { accent: "teal", canvas: "soft", tabstyle: "underline", active: "bar", toolbar: "soft", groups: "tint", pills: "soft", edge: "column", popup: "side", show: { due: true } } },
  { key: "studio", label: "Studio", description: "The page as a framed sheet, quiet panel, blue accents", elsewhere: "Blue, soft pills, plain groups: quiet and clean",
    design: { accent: "blue", canvas: "framed", tabstyle: "underline", panel: "minimal", active: "bar", groups: "plain", pills: "soft", show: { lights: true, due: true } } },
  { key: "command", label: "Command", description: "Everything at a glance: lights, next action, progress, countdown", elsewhere: "Teal, compact rows, late work in red, done work faded, edged cards",
    design: { accent: "teal", header: "compact", toolbar: "soft", rows: "compact", late: "strong", done: "faded", edge: "column", popup: "side", show: { lights: true, next: true, progress: true, due: true } } },
  { key: "calm", label: "Calm", description: "Quiet slate, outlined pills, more room to breathe",
    design: { accent: "slate", panel: "minimal", toolbar: "ghost", groups: "plain", pills: "outline", rows: "roomy", cards: "roomy", stripes: false } },
  { key: "compact", label: "Compact", description: "A slim top and tight rows: more tasks on one screen", elsewhere: "Blue, tight rows and cards, narrow columns: more on one screen",
    design: { accent: "blue", header: "compact", toolbar: "soft", rows: "compact", cards: "compact", columns: "narrow", card: { marks: false }, show: { due: true } } },
  { key: "focus", label: "Focus", description: "Framed page, late work stands out, a task opens full screen", elsewhere: "Green, late work stands out, done work fades, items open full screen",
    design: { accent: "green", canvas: "framed", tabstyle: "pills", active: "solid", late: "strong", done: "faded", edge: "column", popup: "full", card: { tags: false, marks: false }, show: { next: true, due: true } } },
  { key: "bold", label: "Bold", description: "Warm orange, a divided header, filled tabs and tinted columns", elsewhere: "Warm orange, tinted columns, late work in red, edged cards",
    design: { accent: "orange", canvas: "tinted", header: "divided", tabstyle: "pills", panel: "tinted", active: "solid", groups: "tint", late: "strong", edge: "column", show: { lights: true } } },
];
export const SWITCHES = { stripes: "Striped rows", lines: "Column lines" } as const;
export const CARD_FIELDS: { value: CardField; label: string; hint: string }[] = [
  { value: "people", label: "People", hint: "Who the task is assigned to" },
  { value: "due", label: "Due date", hint: "The date chip, red when late" },
  { value: "priority", label: "Priority", hint: "The priority flag" },
  { value: "tags", label: "Tags", hint: "The task's tags" },
  { value: "subtasks", label: "Subtasks", hint: "The subtask count and list" },
  { value: "marks", label: "Style and description marks", hint: "The style number and the description icon" },
];

/** Only what differs from Task Management's own look, so two designs compare as equal when they look equal. */
export function normalize(design: TaskDesign): TaskDesign {
  const out: TaskDesign = {};
  const choices = out as Record<string, unknown>;
  (Object.keys(DEFAULTS) as Choice[]).forEach((key) => { if (design[key] && design[key] !== DEFAULTS[key]) choices[key] = design[key]; });
  if (design.accent) out.accent = design.accent;
  if (design.stripes === false) out.stripes = false;
  if (design.lines === false) out.lines = false;
  const hidden = CARD_FIELDS.filter((field) => design.card?.[field.value] === false);
  if (hidden.length) out.card = Object.fromEntries(hidden.map((field) => [field.value, false]));
  if (design.tabs?.length) out.tabs = design.tabs.map(({ id, place, hidden: off }) => ({ id, place, hidden: Boolean(off) }));
  const parts = ALL_PARTS.filter((part) => design.sections?.[part.value] === false);
  if (parts.length) out.sections = Object.fromEntries(parts.map((part) => [part.value, false]));
  const fields = ALL_FIELDS.filter((field) => design.fields?.[field.value] === false);
  if (fields.length) out.fields = Object.fromEntries(fields.map((field) => [field.value, false]));
  const shown = EXTRAS.filter((extra) => design.show?.[extra.value]);
  if (shown.length) out.show = Object.fromEntries(shown.map((extra) => [extra.value, true]));
  const views = TAB_VIEWS.filter(({ key, options }) => design.views?.[key] && design.views[key] !== options[0].value);
  if (views.length) out.views = Object.fromEntries(views.map(({ key }) => [key, design.views![key]]));
  if (design.custom?.length) out.custom = design.custom.map(({ id, title, kind, text, url, color, place, hidden: off }) => ({ id, title, kind, text, url, ...(color ? { color } : {}), place, ...(off ? { hidden: true } : {}) }));
  return out;
}

/** The design the open page draws with, for code that builds a default once (the pop-up's tabs). */
let applied: TaskDesign = {};
export const appliedDesign = () => applied;
/** Audit pages draw through MasterLookScope, not useApplyDesign: it tells the pop-ups which design is open. */
export const setAppliedDesign = (design: TaskDesign) => { applied = normalize(design); };

export const sameDesign = (a: TaskDesign, b: TaskDesign) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));

/** What Publish would change, in words ("Row height: Normal → Compact"). */
export function describeChanges(from: TaskDesign, to: TaskDesign): string[] {
  const a = normalize(from), b = normalize(to);
  const out: string[] = [];
  const accent = (design: TaskDesign) => ACCENTS.find((item) => item.value === design.accent)?.label ?? "Current purple";
  if (a.accent !== b.accent) out.push(`Accent colour: ${accent(a)} → ${accent(b)}`);
  (Object.keys(CHOICES) as Choice[]).forEach((key) => {
    const word = (design: TaskDesign) => CHOICES[key].options.find((option) => option.value === (design[key] ?? DEFAULTS[key]))?.label;
    if (a[key] !== b[key]) out.push(`${CHOICES[key].label}: ${word(a)} → ${word(b)}`);
  });
  (Object.keys(SWITCHES) as (keyof typeof SWITCHES)[]).forEach((key) => {
    if ((a[key] ?? true) !== (b[key] ?? true)) out.push(`${SWITCHES[key]}: ${b[key] === false ? "off" : "on"}`);
  });
  CARD_FIELDS.forEach(({ value, label }) => {
    if ((a.card?.[value] ?? true) !== (b.card?.[value] ?? true)) out.push(`Card shows ${label.toLowerCase()}: ${b.card?.[value] === false ? "no" : "yes"}`);
  });
  EXTRAS.forEach(({ value, label }) => {
    if (Boolean(a.show?.[value]) !== Boolean(b.show?.[value])) out.push(`${label} on cards and rows: ${b.show?.[value] ? "on" : "off"}`);
  });
  if (JSON.stringify(a.tabs ?? null) !== JSON.stringify(b.tabs ?? null)) out.push(b.tabs ? "Pop-up tabs: new layout for everyone" : "Pop-up tabs: back to the standard layout");
  ALL_PARTS.forEach(({ value, label }) => {
    if ((a.sections?.[value] ?? true) !== (b.sections?.[value] ?? true)) out.push(`Pop-up Overview shows ${label.toLowerCase()}: ${b.sections?.[value] === false ? "no" : "yes"}`);
  });
  ALL_FIELDS.forEach(({ value, label }) => {
    if ((a.fields?.[value] ?? true) !== (b.fields?.[value] ?? true)) out.push(`Pop-up detail “${label}”: ${b.fields?.[value] === false ? "hidden" : "shown"}`);
  });
  TAB_VIEWS.forEach(({ key, label, options }) => {
    const word = (design: TaskDesign) => options.find((option) => option.value === (design.views?.[key] ?? options[0].value))?.label;
    if (word(a) !== word(b)) out.push(`${label}: ${word(a)} → ${word(b)}`);
  });
  const before = new Map((a.custom ?? []).map((block) => [block.id, JSON.stringify(block)]));
  const after = new Set((b.custom ?? []).map((block) => block.id));
  (b.custom ?? []).forEach((block) => {
    if (!before.has(block.id)) out.push(`Pop-up block “${block.title}”: added`);
    else if (before.get(block.id) !== JSON.stringify(block)) out.push(`Pop-up block “${block.title}”: changed`);
  });
  (a.custom ?? []).forEach((block) => { if (!after.has(block.id)) out.push(`Pop-up block “${block.title}”: removed`); });
  return out;
}

/** The marks design.css reads; nothing beyond "data-td" means Task Management's own look. */
export function designAttributes(design: TaskDesign): Record<string, string> {
  const d = normalize(design);
  const out: Record<string, string> = { "data-td": "" };
  if (d.accent) out["data-td-accent"] = d.accent;
  (Object.keys(DEFAULTS) as Choice[]).forEach((key) => { if (d[key]) out[`data-td-${key}`] = String(d[key]); });
  if (d.stripes === false) out["data-td-stripes"] = "off";
  if (d.lines === false) out["data-td-lines"] = "off";
  if (d.card) out["data-td-hide"] = Object.keys(d.card).join(" ");
  if (d.sections) out["data-td-sec-hide"] = Object.keys(d.sections).join(" ");
  if (d.fields) out["data-td-field-hide"] = Object.keys(d.fields).join(" ");
  if (d.show) out["data-td-show"] = Object.keys(d.show).join(" ");
  if (d.views?.files) out["data-td-files"] = d.views.files;
  return out;
}

/** Draw the open page with this design (its pop-ups too: they are portals under <html>). */
export function useApplyDesign(design: TaskDesign) {
  const marks = JSON.stringify(designAttributes(design));
  applied = normalize(design);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const set = JSON.parse(marks) as Record<string, string>;
    Object.entries(set).forEach(([name, value]) => root.setAttribute(name, value));
    return () => Object.keys(set).forEach((name) => root.removeAttribute(name));
  }, [marks]);
}

type Published = { design: TaskDesign; version: number; updated_by: string | null; updated_at: string | null; can_publish: boolean };
// The last design seen, so Task Management opens in it at once instead of flashing the default first.
const CACHE_KEY = "tdo.task_design.v1";
const cached = (): Published | null => {
  try {
    const design = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    return design && typeof design === "object" ? { design, version: -1, updated_by: null, updated_at: null, can_publish: false } : null;
  } catch { return null; }
};

/** The published design; looked at again whenever the tab comes back, so a new publish shows without a reload. */
export function useTaskDesign() {
  const [state, setState] = useState<Published | null>(cached);
  // The version a publish is built on; a ref, so an Undo made after a publish still sends the newest one.
  const version = useRef(0);
  const keep = useCallback((next: Published) => {
    version.current = next.version;
    setState(next);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(next.design)); } catch { /* still shown, not remembered */ }
  }, []);
  const load = useCallback(() => request<Published>("/task-template/design").then(keep).catch(() => undefined), [keep]);
  useEffect(() => {
    void load();
    const again = () => { if (!document.hidden) void load(); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, [load]);
  /** Throws the server's words on a failure; a 409 (someone published first) loads theirs. */
  const publish = useCallback(async (design: TaskDesign) => {
    try {
      keep(await request<Published>("/task-template/design", { method: "PUT", body: JSON.stringify({ design: normalize(design), version: version.current }) }));
    } catch (error) {
      void load();
      throw error;
    }
  }, [keep, load]);
  return {
    design: state?.design ?? {}, loaded: Boolean(state && state.version >= 0),
    updatedBy: state?.updated_by ?? null, updatedAt: state?.updated_at ?? null, canPublish: Boolean(state?.can_publish), publish,
  };
}
