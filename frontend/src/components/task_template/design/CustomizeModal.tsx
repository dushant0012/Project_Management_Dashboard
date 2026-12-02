/*
 * Task Template › Customize: Task Management's design without code. It is the task pop-up's own
 * frame (WorkPopup: header, resize from any edge, Reset size, Escape, focus kept inside) with a
 * side panel of sections in four groups: a ready-made look to start from, the main page, the
 * Board and Sheet, and the task pop-up. Every change shows on this page at once (the page behind
 * and the preview are the real components); Publish sends it to Task Management for everyone.
 * The layout follows the pop-up's own width (container queries in design.css).
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, Columns3, Eye, EyeOff, Gauge, Layers, LayoutList, LayoutTemplate, ListChecks, Paintbrush, PanelRight, PanelsTopLeft,
  Maximize2, Minimize2, Plus, RotateCcw, Rows3, StickyNote, Trash2, TriangleAlert, X,
} from "lucide-react";
import { WorkPopup } from "../../task_management/popup/WorkPopup";
import { listName, type TaskDetail } from "../../task_management/model";
import { SampleBody } from "./PopupSample";
import { useEscapeLayer } from "../../task_management/escape";
import { BLOCKS, STANDARD } from "../../task_management/popup/blocks";
import {
  ACCENTS, CARD_FIELDS, CHOICES, CUSTOM_KINDS, DETAIL_FIELDS, EXTRAS, OVERVIEW_PARTS, PAGE_HINTS, POPUP_LAYOUTS, PRESETS, SWITCHES, TAB_VIEWS,
  describeChanges, normalize, safeUrl, sameDesign, type CustomBlock, type DetailField, type Extra, type OverviewPart, type PopupTab, type TaskDesign,
} from "./design";

/** What the pop-up and Overview sections list. Task Management's by default; the Audit Template brings its own (its pop-up has other tabs and details). */
export type EditorVocab = {
  blocks: Record<string, { label: string; icon: ReactNode; desc: string; standard: boolean }>;
  standard: readonly string[];
  parts: { value: OverviewPart; label: string; hint: string }[];
  fields: { value: DetailField; label: string }[];
  extras: { value: Extra; label: string; hint: string }[];
  /** Subtasks beside notes only exists in Task Management's Overview. */
  split: boolean;
  /** Section wording that names the item (task, check). */
  words?: Partial<Record<Section, { label?: string; short?: string; hint?: string; group?: string }>>;
};
const TASK_VOCAB: EditorVocab = {
  blocks: BLOCKS, standard: STANDARD, parts: OVERVIEW_PARTS, fields: DETAIL_FIELDS, extras: EXTRAS, split: true,
  // Each tab's view and the blocks you write are Task Management's own (its pop-up reads them).
  words: { tabs: { short: "Order, views, your own blocks", hint: "The pop-up's tabs for everyone: their order, which show, which sit inside the Overview, how each one opens, and blocks you write yourself. A person's own Tabs layout and views still win for them." } },
};

export type Section = "looks" | "page" | "look" | "sheet" | "board" | "card" | "glance" | "popup" | "tabs" | "overview";
export type PreviewMode = "board" | "sheet";
type Mode = PreviewMode | "page";
type SectionDef = { key: Section; group: string; label: string; short: string; hint: string; icon: typeof Paintbrush; color: string; keys: (keyof TaskDesign)[]; preview: Mode };
// Each section wears one of Task Management's list colours (model.ts GROUP_COLORS).
const SECTIONS: SectionDef[] = [
  { key: "looks", group: "Start", label: "Ready-made looks", short: "A whole look in one click", hint: "Pick a whole look in one click; every setting can still be changed after.", icon: LayoutTemplate, color: "#FF7575", keys: [], preview: "page" },
  { key: "page", group: "Main page", label: "Page look", short: "Canvas, header, tabs, panel", hint: "The page around the tasks: its canvas, header, tabs, spaces panel, the open board and the toolbar.", icon: PanelsTopLeft, color: "#0AA5A0", keys: ["canvas", "header", "tabstyle", "panel", "active", "toolbar"], preview: "page" },
  { key: "look", group: "Board & Sheet", label: "Colour & status", short: "Accent, groups, pills", hint: "Accent colour, group colour, status pills, and how late and done work shows.", icon: Paintbrush, color: "#FDAB3D", keys: ["accent", "groups", "pills", "late", "done"], preview: "board" },
  { key: "glance", group: "Board & Sheet", label: "Work at a glance", short: "Lights, next step, countdown", hint: "What a card and a Sheet row tell you without opening the task.", icon: Gauge, color: "#FF7575", keys: ["show"], preview: "board" },
  { key: "sheet", group: "Board & Sheet", label: "Sheet", short: "Rows and lines", hint: "How rows and lines look in the Sheet view.", icon: Rows3, color: "#64748B", keys: ["rows", "stripes", "lines"], preview: "sheet" },
  { key: "board", group: "Board & Sheet", label: "Board", short: "Cards and columns", hint: "Room inside each card, the width of each column and the card's edge.", icon: Columns3, color: "#00C875", keys: ["cards", "columns", "edge"], preview: "board" },
  { key: "card", group: "Board & Sheet", label: "Card fields", short: "What a card shows", hint: "What every Board card shows. The task's pop-up always has everything.", icon: ListChecks, color: "#E8697D", keys: ["card"], preview: "board" },
  { key: "popup", group: "Task pop-up", label: "Pop-up layout", short: "Centre, side or full screen", hint: "Where a task opens when it is clicked. Every tab and field is there in each layout.", icon: PanelRight, color: "#64748B", keys: ["popup"], preview: "board" },
  { key: "tabs", group: "Task pop-up", label: "Pop-up tabs", short: "Order, show, add blocks", hint: "The pop-up's tabs for everyone: their order, which show, which sit inside the Overview, and blocks to add. A person's own Tabs layout still wins for them.", icon: Layers, color: "#0AA5A0", keys: ["tabs", "views", "custom"], preview: "board" },
  { key: "overview", group: "Task pop-up", label: "Overview & details", short: "Parts, fields, layout", hint: "What the pop-up's Overview shows: its parts, which details, and how subtasks and notes sit.", icon: LayoutList, color: "#00C875", keys: ["sections", "fields", "split"], preview: "board" },
];
const POPUP_SECTIONS: Section[] = ["popup", "tabs", "overview"];
/** Task Management's own: shown only in Task Template's editor (it passes taskPage). */
const TASK_ONLY: Section[] = ["page", "glance", "tabs", "overview"];
const PAGE_KEYS = ["canvas", "header", "tabstyle", "panel", "active", "toolbar"] as const;
const defaultTabsOf = (standard: readonly string[]): PopupTab[] => standard.map((id) => ({ id, place: "tab", hidden: false }));

/** Arrow keys move the choice, as in any radio group or tab list; the picked one is the only Tab stop. */
function arrowKeys<T>(event: KeyboardEvent<HTMLElement>, values: T[], value: T, pick: (next: T) => void) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const index = (Math.max(0, values.indexOf(value)) + step + values.length) % values.length;
  pick(values[index]);
  event.currentTarget.querySelectorAll<HTMLElement>("[role=radio], [role=tab]")[index]?.focus();
}

function Segmented({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="td-seg" onKeyDown={(event) => arrowKeys(event, options.map((option) => option.value), value, onChange)}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="td-switch" onClick={() => onChange(!checked)}><span aria-hidden /></button>;
}

/** A setting: its name and hint, then the control (beside them, or under them when narrow or `stacked`). */
function Row({ label, hint, stacked, children }: { label: string; hint?: string; stacked?: boolean; children: ReactNode }) {
  return (
    <div className={`td-row${stacked ? " stacked" : ""}`}>
      <div className="td-row-text"><div className="td-row-label">{label}</div>{hint && <div className="td-row-hint">{hint}</div>}</div>
      <div className="td-row-control">{children}</div>
    </div>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="td-group"><h4>{title}{note && <small>{note}</small>}</h4>{children}</section>;
}

// The thumbnails' two columns: Task Management's TO DO and IN PROGRESS colours.
const THUMB_COLUMNS = [{ color: "#87909E", cards: 2 }, { color: "#4466FF", cards: 1 }];

/** A whole look in miniature: the spaces panel, the page's header, tabs and toolbar, and a board, all from the design's own settings. */
function Thumb({ design }: { design: TaskDesign }) {
  const accent = ACCENTS.find((item) => item.value === design.accent)?.swatch ?? ACCENTS[ACCENTS.length - 1].swatch;
  const label = (color: string): CSSProperties => design.pills === "soft" ? { background: `color-mix(in srgb, ${color} 18%, transparent)` }
    : design.pills === "outline" ? { boxShadow: `inset 0 0 0 1px ${color}` } : { background: color };
  const pad = design.cards === "compact" ? 3 : design.cards === "roomy" ? 6 : 4;
  const look = ["canvas", "header", "tabstyle", "panel", "active", "toolbar"].map((key) => `tp-${key}-${(design as Record<string, string | undefined>)[key] ?? "default"}`).join(" ");
  return (
    <span className={`tp ${look}`} style={{ "--tp-a": accent } as CSSProperties} aria-hidden>
      <span className="tp-side"><i /><i className="on" /><i /><i /></span>
      <span className="tp-page">
        <span className="tp-head"><b /><span className="tp-tools"><i /><i /></span></span>
        <span className="tp-tabs"><i className="on" /><i /><i /></span>
        <span className="tp-board">
          {THUMB_COLUMNS.map((column) => (
            <span key={column.color} className="tp-col" style={{ background: design.groups === "plain" ? undefined : `color-mix(in srgb, ${column.color} ${design.groups === "tint" ? 16 : 8}%, transparent)` }}>
              <span className="tp-label" style={label(column.color)} />
              {Array.from({ length: column.cards }, (_, index) => (
                <span key={index} className="tp-card" style={{ padding: pad, boxShadow: design.edge === "column" ? `inset 2px 0 0 ${column.color}` : undefined }}>
                  <span className="tp-line" /><span className="tp-line short" style={{ background: accent }} />
                  {design.show?.due && <span className="tp-due" />}
                </span>
              ))}
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

/** A task pop-up over the board, from the design's layout, tabs and Overview parts. */
/** named: the tabs carry Task Management's tab names; another page's editor gets plain bars. */
/** peek: the tab it opens on (a tab id, or "custom:<id>"), drawn in the view this design gives it. */
/** sample: a real task of the template, drawn in it instead of plain bars (Task Template's editor only); big: maximised. */
function PopupMock({ design, named = false, peek = "overview", vocab = TASK_VOCAB, sample, big = false }: { design: TaskDesign; named?: boolean; peek?: string; vocab?: EditorVocab; sample?: TaskDetail; big?: boolean }) {
  const layout = design.popup ?? "center";
  const audit = vocab !== TASK_VOCAB;
  // Blocks written in Customize and each tab's views are Task Management's own; another editor's mock leaves them out.
  const custom = audit ? [] : (design.custom ?? []).filter((block) => !block.hidden);
  const layoutTabs = (design.tabs ?? defaultTabsOf(vocab.standard)).filter((tab) => !tab.hidden);
  const tabs = [
    ...layoutTabs.filter((tab) => tab.place === "tab").map((tab) => ({ key: tab.id, label: vocab.blocks[tab.id]?.label })),
    ...custom.filter((block) => block.place === "tab").map((block) => ({ key: `custom:${block.id}`, label: block.title })),
  ];
  // A tab that isn't one of the pop-up's own tabs (hidden, or inside the Overview) shows the Overview.
  const first = tabs[0]?.key ?? "overview";
  const open = !audit && tabs.some((tab) => tab.key === peek) ? peek : first;
  const tint = (block: CustomBlock) => ({ ["--cb" as string]: ACCENTS.find((item) => item.value === block.color)?.swatch });
  const note = (place: "top" | "bottom") => custom.filter((block) => block.place === place).map((block) => (
    <span key={block.id} className="td-pop-note" style={tint(block)}>{named ? block.title : null}</span>
  ));
  const shows = (part: string) => design.sections?.[part as keyof NonNullable<TaskDesign["sections"]>] !== false;
  const fields = vocab.fields.filter((field) => design.fields?.[field.value] !== false).length;
  const one = design.split === "stacked" || !shows("subtasks") || !shows("notes");
  const lines = (count: number, className = "") => Array.from({ length: count }, (_, index) => <i key={index} className={className} />);
  const columns = (counts: number[]) => <span className="td-pm-cols">{counts.map((count, index) => <span key={index}>{lines(count)}</span>)}</span>;
  const view = (key: keyof NonNullable<TaskDesign["views"]>) => TAB_VIEWS.find((item) => item.key === key)!.options.find((option) => option.value === (design.views?.[key] ?? TAB_VIEWS.find((item) => item.key === key)!.options[0].value))!.label;
  const block = custom.find((item) => `custom:${item.id}` === open);
  const caption = (words: string) => named && <span className="td-pm-cap">{words}</span>;
  const body = block ? (
    <>
      {caption(`${block.title} · ${CUSTOM_KINDS.find((kind) => kind.value === block.kind)?.label}`)}
      <span className="td-pop-note big" style={tint(block)}>
        {block.kind === "link" ? <b className="td-pm-link" /> : lines(Math.min(5, Math.max(2, block.text.split("\n").filter((line) => line.trim()).length)), block.kind === "steps" ? "step" : "")}
      </span>
    </>
  ) : open === "steps" ? (
    <>{caption(`Subtasks · ${view("steps")}`)}{design.views?.steps === "board" ? columns([3, 2, 1]) : <span className="td-pm-rows">{lines(6, "tick")}</span>}</>
  ) : open === "checklist" ? (
    <>{caption(`Rules · ${view("checklist")}`)}{design.views?.checklist === "board" ? columns([3, 2]) : <span className="td-pm-rows">{lines(5, "tick")}</span>}</>
  ) : open === "files" ? (
    <>{caption(`Files & Sheets · ${view("files")}`)}{design.views?.files === "cards" ? <span className="td-pm-grid">{lines(6)}</span> : <span className="td-pm-rows">{lines(5, "file")}</span>}</>
  ) : open === "activity" ? (
    <>
      {caption(`Activity · ${view("activity")}, ${view("order").toLowerCase()} first`)}
      <span className="td-pm-rows">{(design.views?.activity === "comments" ? ["talk", "talk", "talk"] : design.views?.activity === "changes" ? ["log", "log", "log", "log", "log"] : ["talk", "log", "talk", "log"]).map((kind, index) => <i key={index} className={kind} />)}</span>
    </>
  ) : open !== first ? (
    <>{caption(tabs.find((tab) => tab.key === open)?.label ?? "")}<span className="td-pm-rows">{lines(4)}</span></>
  ) : audit ? (
    <>
      {shows("tiles") && <span className="td-pop-lights"><u style={{ background: "#00C875" }} /><u style={{ background: "#FDAB3D" }} /><u style={{ background: "#FF7575" }} /></span>}
      {shows("details") && fields > 0 && <span className="td-pop-fields">{Array.from({ length: fields }, (_, index) => <i key={index} />)}</span>}
      {shows("notes") && <span className="td-pop-split one"><i /></span>}
    </>
  ) : (
    <>
      {note("top")}
      {shows("lights") && <span className="td-pop-lights"><u style={{ background: "#00C875" }} /><u style={{ background: "#FDAB3D" }} /><u style={{ background: "#FF7575" }} /></span>}
      {shows("details") && fields > 0 && <span className="td-pop-fields">{Array.from({ length: fields }, (_, index) => <i key={index} />)}</span>}
      {(shows("subtasks") || shows("notes")) && <span className={`td-pop-split${one ? " one" : ""}`}>{shows("subtasks") && <i />}{shows("notes") && <i />}</span>}
      {shows("files") && <i className="td-pop-files" />}
      {note("bottom")}
      {layoutTabs.filter((tab) => tab.place === "overview").map((tab) => <span key={tab.id} className="td-pop-inov">{named ? vocab.blocks[tab.id]?.label : null}</span>)}
    </>
  );
  return (
    <>
      <span className={`td-pop-scrim ${layout}`} aria-hidden />
      <span className={`td-pop-mock ${layout}`} aria-hidden>
        <span className="td-pop-top">{sample ? <span className="td-ps-crumb">{listName(sample.task.board_list ?? "") || "Task"}</span> : <i className="crumb" />}<X size={12} /></span>
        {sample ? <b className="td-ps-title">{sample.task.image_label}</b> : <i className="title" />}
        {/* The strip starts a few tabs before the open one, so a tab far along still shows (like a scrolled strip). */}
        <span className="td-pop-tabs">{tabs.slice(Math.max(0, tabs.findIndex((tab) => tab.key === open) - 3)).map((tab) => <b key={tab.key} className={tab.key === open ? "on" : ""}>{named ? tab.label : null}</b>)}</span>
        <span className={`td-pop-body${sample ? " td-ps" : ""}`}>{sample && !audit
          ? <SampleBody design={design} sample={sample} open={open} custom={custom} inOverview={layoutTabs.filter((tab) => tab.place === "overview")} label={(id) => vocab.blocks[id]?.label} big={big} />
          : body}</span>
      </span>
    </>
  );
}

/** The preview with no empty bands: its content is drawn at full size, then scaled.
 *  Beside the settings (whole = false) it fills the box's width and the box is as tall as the scaled content (one taller
 *  than the box's max-height is cut at the bottom, the top of the page in view, like a screen).
 *  Maximised (whole = true) all of it shows: scaled to the room there is, and the box takes exactly that size.
 *  minHeight: room for the pop-up drawing laid over it; the content then covers all of that room. */
function Fit({ children, minHeight = 0, whole = false }: { children: ReactNode; minHeight?: number; whole?: boolean }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, width: 0, height: 0 });
  useLayoutEffect(() => {
    const box = outer.current, content = inner.current;
    if (!box || !content) return undefined;
    const measure = () => {
      // scrollWidth: anything wider than the box itself (a wide Sheet) is counted too.
      const width = content.scrollWidth, height = content.scrollHeight;
      const maxHeight = parseFloat(getComputedStyle(box).maxHeight) || Infinity;
      let room = box.parentElement?.clientWidth ?? 0;
      if (whole) {
        // The big panel is as wide as its content needs, so the room is the screen's, not the panel's.
        const frame = box.closest(".tm-modal") as HTMLElement | null;
        const style = frame && getComputedStyle(frame);
        room = frame && style ? Math.min(1400, frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) - 26 : room;
      } else if (box.parentElement) {
        const style = getComputedStyle(box.parentElement);
        room -= parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      }
      if (!width || !height || room <= 0) return;
      // At most 2.5×: the Page preview is drawn at 40%, so that is its real size.
      let scale = Math.min(2.5, room / width, whole ? maxHeight / height : Infinity);
      if (height * scale < minHeight) scale = minHeight / height;
      const next = { scale, width: whole ? Math.min(room, width * scale) : 0, height: Math.min(maxHeight, height * scale) };
      setFit((current) => (Math.abs(current.scale - next.scale) < 0.001 && Math.abs(current.width - next.width) < 0.5 && Math.abs(current.height - next.height) < 0.5 ? current : next));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(content);
    if (box.parentElement) watch.observe(box.parentElement);
    window.addEventListener("resize", measure);
    return () => { watch.disconnect(); window.removeEventListener("resize", measure); };
  }, [minHeight, whole]);
  return (
    <div ref={outer} className="td-fit" style={{ height: fit.height || undefined, width: fit.width || undefined }}>
      <div ref={inner} className="td-fit-in" style={{ transform: `scale(${fit.scale})` }}>{children}</div>
    </div>
  );
}

/** The preview, big, over the editor; Escape, its button or the backdrop bring it back. */
function BigPreview({ head, onClose, children }: { head: ReactNode; onClose: () => void; children: ReactNode }) {
  useEscapeLayer(onClose);
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 135 }}>
      <div className="tm-mback" onClick={onClose} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label="Preview, maximised" className="tm-mpanel td-big">
        <div className="td-preview-head">{head}</div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

const when = (stamp: string | null) => {
  if (!stamp) return "";
  const date = new Date(`${stamp.replace(" ", "T")}Z`); // the server keeps UTC without a zone
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

export function CustomizeModal({ draft, published, canPublish, ready, updatedBy, updatedAt, preview, taskPage, sample, onDraft, onPublish, onClose, onCompare, subject = "Task Management", crumb = "Task Template", sizeKey = "tdo.task_template.customizeSize.v1", vocab = TASK_VOCAB }: {
  /** Whose design this is (the words in the pop-up); Task Management by default. */
  subject?: string; crumb?: string; sizeKey?: string;
  /** The pop-up blocks, Overview parts, details and glance wording this editor lists (Task Management's by default). */
  vocab?: EditorVocab;
  draft: TaskDesign; published: TaskDesign; canPublish: boolean; ready: boolean; updatedBy: string | null; updatedAt: string | null;
  /** The real Board or Sheet, drawn with the draft. */
  preview: (mode: PreviewMode) => ReactNode;
  /** Task Template only: its page in miniature (the Page preview), which also brings the sections only Task Management has
   *  (main page, work at a glance, pop-up tabs, Overview). Without it (the Audit Template reuses this editor) they are left out. */
  taskPage?: ReactNode;
  /** Task Template only: one of its own tasks, in full, drawn in the pop-up preview. */
  sample?: TaskDetail;
  /** A value, or a function of the newest draft (so quick clicks never undo each other); a state setter fits. */
  onDraft: (next: TaskDesign | ((current: TaskDesign | null) => TaskDesign)) => void;
  /** Resolves once Task Management has it; throws the server's words otherwise. */
  onPublish: (design: TaskDesign) => Promise<void>;
  onClose: () => void;
  /** Held down: the page and preview show what Task Management has now; let go: the draft again. */
  onCompare: (showingPublished: boolean) => void;
}) {
  const [section, setSection] = useState<Section>("looks");
  const audit = vocab !== TASK_VOCAB;
  const defaultTabs = () => defaultTabsOf(vocab.standard);
  const sections = (taskPage ? SECTIONS : SECTIONS.filter((item) => !TASK_ONLY.includes(item.key))).map((item) => ({ ...item, ...vocab.words?.[item.key] }));
  // A ready-made look sets only what this editor shows, so nothing changes that cannot be seen or undone here.
  const offered = new Set(sections.flatMap((item) => item.keys));
  const lookOf = (design: TaskDesign): TaskDesign => (taskPage ? design : Object.fromEntries(Object.entries(design).filter(([key]) => offered.has(key as keyof TaskDesign))));
  const [mode, setMode] = useState<Mode>(taskPage ? "page" : "board");
  const [comparing, setComparing] = useState(false);
  const [big, setBig] = useState(false);
  // The tab the pop-up preview opens on: the one being edited, in the view it is given.
  const [peek, setPeek] = useState("overview");
  const maximise = useRef<HTMLButtonElement>(null);
  // Back from the big preview, focus returns to its Maximise button.
  const shrink = () => { setBig(false); requestAnimationFrame(() => maximise.current?.focus()); };
  const [step, setStep] = useState<"edit" | "review">("edit");
  // Closing with unpublished changes, or Reset, asks first: a banner across the top of the editor with two answers (as in Master Template's Customize).
  const [confirm, setConfirm] = useState<"close" | "reset" | null>(null);
  // Where focus was when it asked; "keep" puts it back there.
  const asked = useRef<HTMLElement | null>(null);
  const ask = (what: "close" | "reset") => { asked.current = document.activeElement as HTMLElement | null; setConfirm(what); };
  const keep = () => { setConfirm(null); requestAnimationFrame(() => { if (asked.current?.isConnected) asked.current.focus(); }); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const compare = (on: boolean) => { setComparing(on); onCompare(on); };
  const changes = describeChanges(published, draft);
  const dirty = !sameDesign(published, draft);
  /** A change to the draft, from a patch or from the newest draft. */
  const set = (patch: Partial<TaskDesign> | ((current: TaskDesign) => Partial<TaskDesign>)) => {
    setError(""); setStep("edit"); setConfirm(null);
    onDraft((current) => { const base = current ?? {}; return { ...base, ...(typeof patch === "function" ? patch(base) : patch) }; });
  };
  /** A whole design at once (a ready-made look, or {} for Task Management's default). */
  const apply = (design: TaskDesign) => { setError(""); setStep("edit"); setConfirm(null); onDraft(design); };
  const reset = () => apply({});
  const open = (next: Section) => {
    const want = SECTIONS.find((item) => item.key === next)!.preview;
    setSection(next); setStep("edit"); setPeek("overview"); setMode(want === "page" && !taskPage ? "board" : want);
  };
  // Every way out (the X, Close, Escape, the backdrop) asks first while there are unpublished changes; asked again, it means "keep editing".
  const close = () => (confirm ? keep() : dirty ? ask("close") : onClose());
  // Reloading or closing the tab gets the browser's own "Leave site?" while there are unpublished changes.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const publish = async () => {
    setBusy(true);
    setError("");
    try { await onPublish(draft); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't publish. Please try again."); setStep("edit"); }
    finally { setBusy(false); }
  };

  // A section's badge: its settings that differ from what Task Management has now.
  const a = normalize(published), b = normalize(draft);
  const changedIn = (keys: (keyof TaskDesign)[]) => keys.reduce((n, key) => {
    if (key === "card") return n + CARD_FIELDS.filter((field) => (a.card?.[field.value] ?? true) !== (b.card?.[field.value] ?? true)).length;
    if (key === "show") return n + vocab.extras.filter((extra) => Boolean(a.show?.[extra.value]) !== Boolean(b.show?.[extra.value])).length;
    if (key === "sections") return n + vocab.parts.filter((part) => (a.sections?.[part.value] ?? true) !== (b.sections?.[part.value] ?? true)).length;
    if (key === "fields") return n + vocab.fields.filter((field) => (a.fields?.[field.value] ?? true) !== (b.fields?.[field.value] ?? true)).length;
    return n + Number(JSON.stringify(a[key]) !== JSON.stringify(b[key]));
  }, 0);
  const current = sections.find((item) => item.key === section)!;
  const choice = (key: keyof typeof CHOICES, fallback: string) => (
    <Segmented label={CHOICES[key].label} value={(draft[key] as string | undefined) ?? fallback} options={CHOICES[key].options} onChange={(value) => set({ [key]: value } as Partial<TaskDesign>)} />
  );
  const accent = ACCENTS.find((item) => item.value === draft.accent) ?? ACCENTS[ACCENTS.length - 1];
  const live = ACCENTS.find((item) => item.value === published.accent) ?? ACCENTS[ACCENTS.length - 1];
  const groups = [...new Set(sections.map((item) => item.group))];

  // Pop-up tabs: the draft's own list, or the standard one.
  const tabs = draft.tabs ?? defaultTabs();
  const tabsOf = (d: TaskDesign) => d.tabs ?? defaultTabs();
  const setTabs = (next: (current: PopupTab[]) => PopupTab[]) => set((d) => ({ tabs: next(tabsOf(d)) }));
  const editTab = (id: string, patch: Partial<PopupTab>) => setTabs((list) => list.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)));
  const moveTab = (index: number, by: number) => setTabs((list) => {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    return next;
  });
  const addable = Object.keys(vocab.blocks).filter((id) => !tabs.some((tab) => tab.id === id));
  const setView = (key: string, value: string) => { setPeek(TAB_VIEWS.find((view) => view.key === key)?.tab ?? "overview"); set((d) => ({ views: { ...d.views, [key]: value } })); };
  const customs = draft.custom ?? [];
  const setCustom = (next: (list: CustomBlock[]) => CustomBlock[]) => set((d) => { const list = next(d.custom ?? []); return { custom: list.length ? list : undefined }; });
  const editCustom = (id: string, patch: Partial<CustomBlock>) => setCustom((list) => list.map((block) => (block.id === id ? { ...block, ...patch } : block)));
  const addCustom = () => setCustom((list) => [...list, { id: `c${Date.now().toString(36)}`, title: "New block", kind: "note", text: "", url: "", place: "top" }]);
  // A block Task Management would refuse: no name, or a link that isn't a web address.
  const badBlock = customs.find((block) => !block.title.trim() || (block.kind === "link" ? !safeUrl(block.url) : block.url.trim() !== "" && !safeUrl(block.url)));

  const footer = (
    <div className="td-foot">
      {step === "review"
        ? <button type="button" className="td-link" onClick={() => setStep("edit")}><ArrowLeft size={14} aria-hidden />Back to editing</button>
        : <button type="button" className="td-link" disabled={sameDesign(draft, {})} onClick={() => (dirty ? ask("reset") : reset())}><RotateCcw size={13} aria-hidden />Reset to {subject}'s default</button>}
      <div className="td-foot-actions">
        {error
          ? <span role="alert" className="tm-fielderr !m-0 font-medium">{error}</span>
          : badBlock ? <span role="alert" className="tm-fielderr !m-0 font-medium">{badBlock.title.trim() ? `“${badBlock.title}” needs a link starting with https://` : "A block of your own needs a name"}</span>
          : <span aria-live="polite" className="td-foot-note">{!canPublish ? `Only ${subject} editors can publish.` : dirty ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} not published yet` : `Same as ${subject}`}</span>}
        <button type="button" className="tm-btn ghost" onClick={close}>Close</button>
        {step === "review"
          ? <button type="button" className="tm-btn" disabled={busy} onClick={() => void publish()}>{busy ? "Publishing…" : "Publish now"}</button>
          : <button type="button" className="tm-btn" disabled={!dirty || !canPublish || !ready || Boolean(badBlock)} onClick={() => setStep("review")}>Publish to {subject}</button>}
      </div>
    </div>
  );

  const modes = <Segmented label="Preview" value={mode} options={[...(taskPage ? [{ value: "page", label: "Page" }] : []), { value: "board", label: "Board" }, { value: "sheet", label: "Sheet" }]} onChange={(value) => setMode(value as Mode)} />;
  const mock = POPUP_SECTIONS.includes(section) && step !== "review";
  const stage = (
    <div inert className={audit ? "td-preview" : "td-preview fit"}>
      {audit ? (mode === "page" ? taskPage : preview(mode)) : <Fit key={`${mode}-${big}`} whole={big} minHeight={mock ? (big ? 600 : 440) : 0}>{mode === "page" ? taskPage : preview(mode)}</Fit>}
      {mock && <PopupMock design={draft} named={Boolean(taskPage)} peek={peek} vocab={vocab} sample={sample} big={big} />}
    </div>
  );
  const banner = confirm && (
    <div role="alertdialog" aria-labelledby="td-alert-title" aria-describedby="td-alert-text" className="td-alert">
      <span className="td-alert-icon" aria-hidden><TriangleAlert size={18} /></span>
      <div className="td-alert-text">
        <div id="td-alert-title" className="td-alert-title">{confirm === "close" ? "Close without publishing?" : `Reset to ${subject}'s default?`}</div>
        <div id="td-alert-text" className="td-alert-sub">{confirm === "close"
          ? `Your ${changes.length} unpublished ${changes.length === 1 ? "change" : "changes"} will be lost. ${subject} stays as it is now.`
          : `Every setting goes back to ${subject}'s own design, and your ${changes.length} unpublished ${changes.length === 1 ? "change is" : "changes are"} cleared.`}</div>
      </div>
      <div className="td-alert-actions">
        <button type="button" className="td-alert-btn" onClick={keep} autoFocus>{confirm === "close" ? "Keep editing" : "Keep my changes"}</button>
        <button type="button" className="td-alert-btn danger" onClick={confirm === "close" ? onClose : () => { setConfirm(null); reset(); }}>{confirm === "close" ? "Discard changes" : "Reset to default"}</button>
      </div>
    </div>
  );

  return (
    <>
    {big && (
      <BigPreview onClose={shrink} head={<>
        <div className="min-w-0"><div className="td-row-label">Preview</div><div className="td-row-hint">Everything, with your changes</div></div>
        <div className="td-preview-tools">{modes}<button type="button" className="td-icon-btn" aria-label="Back to the editor" title="Back to the editor" autoFocus onClick={shrink}><Minimize2 size={15} /></button></div>
      </>}>{stage}</BigPreview>
    )}
    <WorkPopup ariaLabel={`Customize ${subject}`} onClose={close} sizeStorageKey={sizeKey}
      review={{ kind: "customize", label: "Customize" }} tabs={[]} activeTab={section} onTab={(key) => open(key as Section)} tabsHidden
      crumbs={<><span>{crumb}</span><span aria-hidden>›</span><span>Customize</span></>}
      kind={<span className="tm-pillbtn"><Paintbrush size={13} aria-hidden />Design</span>}
      title={<h2 className="tm-ttl">Customize {subject}</h2>}
      footer={footer}>
      <div className="td-frame">
        {banner}
        <div className="td-shell">
          <nav className="td-side" aria-label="Customize sections">
            <div role="tablist" aria-orientation="vertical" className="td-side-list" onKeyDown={(event) => arrowKeys(event, sections.map((item) => item.key), section, open)}>
              {groups.map((group) => (
                <div key={group} className="td-side-group" role="presentation">
                  <div className="td-side-title" role="presentation">{group}</div>
                  {sections.filter((item) => item.group === group).map((item) => {
                    const Icon = item.icon;
                    const on = section === item.key;
                    const count = changedIn(item.keys);
                    return (
                      <button key={item.key} type="button" role="tab" id={`td-tab-${item.key}`} aria-selected={on} aria-controls="td-panel" tabIndex={on ? 0 : -1}
                        className="td-side-item" style={{ "--sc": item.color } as CSSProperties} onClick={() => open(item.key)}>
                        <span className="td-side-icon"><Icon size={15} aria-hidden /></span>
                        <span className="td-side-text"><span className="td-side-label">{item.label}</span><span className="td-side-short">{item.short}</span></span>
                        {count > 0 && <span className="td-side-count" aria-label={`${count} unpublished ${count === 1 ? "change" : "changes"}`}>{count}</span>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="td-side-live">
              <div className="td-side-live-title"><span className="td-dot" aria-hidden />Live on {subject}</div>
              <div className="td-side-live-accent"><span style={{ backgroundColor: live.swatch }} aria-hidden />{live.label}</div>
              <p>{updatedBy ? `Published by ${updatedBy}${when(updatedAt) ? `, ${when(updatedAt)}` : ""}` : "Its own design: nothing published yet."}</p>
            </div>
          </nav>

          <div className="td-main" id="td-panel" role="tabpanel" aria-labelledby={`td-tab-${section}`}>
            <div className="td-layout">
              <div className="td-grid">
                <div className="td-settings">
                  <header className="td-main-head">
                    <span className="td-main-group">{step === "review" ? "Publish" : current.group}</span>
                    <h3>{step === "review" ? "Review and publish" : current.label}</h3>
                    <p>{step === "review" ? `These changes reach ${subject} for everyone. Items and boards stay as they are, and each person keeps their own filters, sort and columns.` : current.hint}</p>
                  </header>
                  {step === "review" ? (
                    <Group title={`${changes.length} ${changes.length === 1 ? "change" : "changes"}`}>
                      <ul>{changes.map((line) => <li key={line} className="td-change"><Check size={14} aria-hidden />{line}</li>)}</ul>
                    </Group>
                  ) : (
                    <>
                      {section === "looks" && (
                        <div className="td-presets">
                          {PRESETS.map((look) => {
                            const design = lookOf(look.design);
                            const on = sameDesign(draft, design);
                            return (
                              <button key={look.key} type="button" className="td-preset" aria-pressed={on} onClick={() => apply(design)}>
                                <Thumb design={design} />
                                <span className="td-preset-name">{look.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                                <span className="td-preset-desc">{audit ? (look.key === "current" ? look.elsewhere ?? look.description : look.description) : taskPage ? look.description : look.elsewhere ?? look.description}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {section === "page" && PAGE_KEYS.map((key) => {
                        const value = (draft[key] as string | undefined) ?? CHOICES[key].options[0].value;
                        return (
                          <Group key={key} title={CHOICES[key].label}>
                            <div role="radiogroup" aria-label={CHOICES[key].label} className="td-cards"
                              onKeyDown={(event) => arrowKeys(event, CHOICES[key].options.map((option) => option.value), value, (next) => set({ [key]: next } as Partial<TaskDesign>))}>
                              {CHOICES[key].options.map((option) => {
                                const on = option.value === value;
                                return (
                                  <button key={option.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="td-preset"
                                    onClick={() => set({ [key]: option.value } as Partial<TaskDesign>)}>
                                    <Thumb design={{ ...draft, [key]: option.value }} />
                                    <span className="td-preset-name">{option.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                                    <span className="td-preset-desc">{PAGE_HINTS[key][option.value]}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </Group>
                        );
                      })}
                      {section === "look" && (
                        <>
                          <Group title="Colour">
                            <Row label="Accent colour" hint="Buttons, the open tab, selected items and focus rings" stacked>
                              <div className="td-swatches">
                                <div role="radiogroup" aria-label="Accent colour" onKeyDown={(event) => arrowKeys(event, ACCENTS.map((item) => item.value), draft.accent, (value) => set({ accent: value }))}>
                                  {ACCENTS.map((item) => {
                                    const on = item.value === draft.accent;
                                    return (
                                      <button key={item.label} type="button" role="radio" aria-checked={on} aria-label={item.label} title={item.label} tabIndex={on ? 0 : -1}
                                        onClick={() => set({ accent: item.value })} style={{ backgroundColor: item.swatch }}>
                                        {on && <Check size={14} strokeWidth={3} aria-hidden />}
                                      </button>
                                    );
                                  })}
                                </div>
                                <span>{accent.label}</span>
                              </div>
                            </Row>
                            <Row label="Group colour" hint="How a list's colour marks its rows and columns">{choice("groups", "bar")}</Row>
                          </Group>
                          <Group title="Status">
                            <Row label="Status pills" hint="To do, In progress, Done and the Board's column names">{choice("pills", "solid")}</Row>
                          </Group>
                          <Group title="What needs attention">
                            <Row label="Late tasks" hint="A red edge on late cards and Sheet rows, not only a red date">{choice("late", "subtle")}</Row>
                            <Row label="Done cards" hint="Finished cards fade on the Board so open work reads first">{choice("done", "normal")}</Row>
                          </Group>
                        </>
                      )}
                      {section === "glance" && (
                        <Group title="On every card and Sheet row" note="Each shows only when the task has it">
                          {vocab.extras.map((extra) => (
                            <Row key={extra.value} label={extra.label} hint={extra.hint}>
                              <Toggle label={extra.label} checked={Boolean(draft.show?.[extra.value])} onChange={(on) => set((d) => ({ show: { ...d.show, [extra.value]: on } }))} />
                            </Row>
                          ))}
                        </Group>
                      )}
                      {section === "sheet" && (
                        <Group title="Rows and columns">
                          <Row label="Row height">{choice("rows", "normal")}</Row>
                          <Row label={SWITCHES.stripes} hint="Every other row slightly shaded"><Toggle label={SWITCHES.stripes} checked={draft.stripes !== false} onChange={(stripes) => set({ stripes })} /></Row>
                          <Row label={SWITCHES.lines} hint="Lines between the columns"><Toggle label={SWITCHES.lines} checked={draft.lines !== false} onChange={(lines) => set({ lines })} /></Row>
                        </Group>
                      )}
                      {section === "board" && (
                        <Group title="Cards and columns">
                          <Row label="Card spacing" hint="Room inside each card">{choice("cards", "normal")}</Row>
                          <Row label="Column width" hint="Wider columns show more of each task name">{choice("columns", "normal")}</Row>
                          <Row label="Card edge" hint="A thin strip in the colour of the card's column">{choice("edge", "none")}</Row>
                        </Group>
                      )}
                      {section === "card" && (
                        <Group title="Shown on every card">
                          {CARD_FIELDS.map((field) => (
                            <Row key={field.value} label={field.label} hint={field.hint}>
                              <Toggle label={field.label} checked={draft.card?.[field.value] !== false} onChange={(on) => set((d) => ({ card: { ...d.card, [field.value]: on } }))} />
                            </Row>
                          ))}
                        </Group>
                      )}
                      {section === "popup" && (
                        <div role="radiogroup" aria-label="Task pop-up layout" className="td-presets"
                          onKeyDown={(event) => arrowKeys(event, POPUP_LAYOUTS.map((layout) => layout.value), draft.popup ?? "center", (popup) => set({ popup }))}>
                          {POPUP_LAYOUTS.map((layout) => {
                            const on = (draft.popup ?? "center") === layout.value;
                            return (
                              <button key={layout.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="td-preset" onClick={() => set({ popup: layout.value })}>
                                <span className="td-screen" aria-hidden><span className="td-screen-board"><i /><i /><i /></span><PopupMock design={{ ...draft, popup: layout.value }} vocab={vocab} /></span>
                                <span className="td-preset-name">{layout.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                                <span className="td-preset-desc">{layout.description}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {section === "tabs" && (
                        <>
                          <Group title="Tabs, in order" note={draft.tabs ? "Custom layout" : "Standard layout"}>
                            <ol className="td-tabs">
                              {tabs.map((tab, index) => {
                                const block = vocab.blocks[tab.id];
                                const locked = index === 0;
                                return (
                                  <li key={tab.id} className={`td-tab${tab.hidden ? " off" : ""}`} onClickCapture={() => setPeek(tab.id)} onFocusCapture={() => setPeek(tab.id)}>
                                    {/* Every tab the same: its name and the show / move / remove buttons, then one line of options under it. */}
                                    <div className="td-tab-head">
                                      <span className="td-tab-icon" aria-hidden>{block.icon}</span>
                                      <span className="td-row-text"><span className="td-row-label">{block.label}</span><span className="td-row-hint">{block.desc}</span></span>
                                      {locked ? <span className="td-tab-lock">Always first</span> : (
                                        <span className="td-tab-acts">
                                          <button type="button" className="td-icon-btn" aria-label={tab.hidden ? `Show ${block.label}` : `Hide ${block.label}`} title={tab.hidden ? "Show" : "Hide"}
                                            onClick={() => editTab(tab.id, { hidden: !tab.hidden })}>{tab.hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                                          <button type="button" className="td-icon-btn" aria-label={`Move ${block.label} up`} title="Move up" disabled={index <= 1} onClick={() => moveTab(index, -1)}><ArrowUp size={15} /></button>
                                          <button type="button" className="td-icon-btn" aria-label={`Move ${block.label} down`} title="Move down" disabled={index === tabs.length - 1} onClick={() => moveTab(index, 1)}><ArrowDown size={15} /></button>
                                          {/* An added block can be removed; a standard tab keeps the slot empty so every row's buttons line up. */}
                                          {vocab.standard.includes(tab.id) ? <span className="td-icon-slot" aria-hidden /> : (
                                            <button type="button" className="td-icon-btn danger" aria-label={`Remove ${block.label}`} title="Remove" onClick={() => setTabs((list) => list.filter((item) => item.id !== tab.id))}><X size={15} /></button>
                                          )}
                                        </span>
                                      )}
                                    </div>
                                    {!locked && (
                                      <div className="td-tab-opts">
                                        <span className="td-tab-opt"><small>Place</small>
                                          <Segmented label={`Where ${block.label} shows`} value={tab.place}
                                            options={[{ value: "tab", label: "Own tab" }, { value: "overview", label: "In Overview" }]} onChange={(place) => editTab(tab.id, { place: place as PopupTab["place"] })} />
                                        </span>
                                        {!audit && TAB_VIEWS.filter((view) => view.tab === tab.id).map((view) => (
                                          <span key={view.key} className="td-tab-opt"><small>{view.short}</small>
                                            <Segmented label={view.label} value={draft.views?.[view.key] ?? view.options[0].value} options={view.options} onChange={(value) => setView(view.key, value)} />
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </li>
                                );
                              })}
                            </ol>
                          </Group>
                          {!audit && <Group title="Your own blocks" note={`${customs.length} of 8 · the same in every task`}>
                            {customs.length > 0 && (
                              <ol className="td-cbs">
                                {customs.map((block, index) => (
                                  <li key={block.id} className={`td-cbedit${block.hidden ? " off" : ""}`} onClickCapture={() => setPeek(`custom:${block.id}`)} onFocusCapture={() => setPeek(`custom:${block.id}`)}>
                                    <div className="td-cbedit-head">
                                      <span className="td-tab-icon" aria-hidden style={{ color: ACCENTS.find((item) => item.value === block.color)?.swatch }}><StickyNote size={15} /></span>
                                      <input className="td-input" aria-label="Block name" maxLength={40} value={block.title} placeholder="Name, e.g. How we shoot" onChange={(event) => editCustom(block.id, { title: event.target.value })} />
                                      <button type="button" className="td-icon-btn" aria-label={block.hidden ? `Show ${block.title}` : `Hide ${block.title}`} title={block.hidden ? "Show" : "Hide"} onClick={() => editCustom(block.id, { hidden: !block.hidden })}>{block.hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                                      <button type="button" className="td-icon-btn" aria-label={`Move ${block.title} up`} title="Move up" disabled={index === 0} onClick={() => setCustom((list) => { const next = [...list]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })}><ArrowUp size={15} /></button>
                                      <button type="button" className="td-icon-btn danger" aria-label={`Delete ${block.title}`} title="Delete" onClick={() => setCustom((list) => list.filter((item) => item.id !== block.id))}><Trash2 size={15} /></button>
                                    </div>
                                    <div className="td-cbedit-row"><small>Kind</small><Segmented label={`${block.title}: kind`} value={block.kind} options={CUSTOM_KINDS} onChange={(kind) => editCustom(block.id, { kind: kind as CustomBlock["kind"] })} /></div>
                                    {block.kind === "link" ? (
                                      <>
                                        <input className="td-input" aria-label="Link" inputMode="url" maxLength={500} value={block.url} placeholder="https://docs.google.com/…" onChange={(event) => editCustom(block.id, { url: event.target.value })} />
                                        <input className="td-input" aria-label="Button words" maxLength={60} value={block.text} placeholder="Button words, e.g. Open the SOP" onChange={(event) => editCustom(block.id, { text: event.target.value })} />
                                      </>
                                    ) : (
                                      <textarea className="td-input" aria-label={block.kind === "steps" ? "Steps, one per line" : "Note"} rows={3} maxLength={2000} value={block.text}
                                        placeholder={block.kind === "steps" ? "One step per line:\nCheck the sample\nShoot front, back, detail\nUpload to Drive" : "What everyone should know, e.g. Shoot on the white wall, natural light."}
                                        onChange={(event) => editCustom(block.id, { text: event.target.value })} />
                                    )}
                                    <div className="td-cbedit-row"><small>Shows</small><Segmented label={`${block.title}: where`} value={block.place} options={[{ value: "top", label: "Top of Overview" }, { value: "bottom", label: "Bottom of Overview" }, { value: "tab", label: "Own tab" }]} onChange={(place) => editCustom(block.id, { place: place as CustomBlock["place"] })} /></div>
                                    <div className="td-cbedit-row"><small>Colour</small>
                                      <span role="radiogroup" aria-label={`${block.title}: colour`} className="td-minis">
                                        {[{ value: undefined, label: "None", swatch: "" }, ...ACCENTS.filter((item) => item.value)].map((item) => {
                                          const on = block.color === item.value;
                                          return <button key={item.label} type="button" role="radio" aria-checked={on} aria-label={item.label} title={item.label} className={item.swatch ? "" : "none"} style={item.swatch ? { backgroundColor: item.swatch } : undefined} onClick={() => editCustom(block.id, { color: item.value })}>{on && <Check size={12} strokeWidth={3} aria-hidden />}</button>;
                                        })}
                                      </span>
                                    </div>
                                  </li>
                                ))}
                              </ol>
                            )}
                            {customs.length < 8 && <div className="td-addblocks"><button type="button" className="td-addblock" onClick={addCustom}><Plus size={13} aria-hidden />Write a block: a note, steps or a link</button></div>}
                          </Group>}
                          {addable.length > 0 && (
                            <Group title="Add a block for everyone" note="It opens inside the Overview; move it to its own tab any time">
                              <div className="td-addblocks">
                                {addable.map((id) => (
                                  <button key={id} type="button" className="td-addblock" title={vocab.blocks[id].desc} onClick={() => setTabs((list) => [...list, { id, place: "overview", hidden: false }])}>
                                    <Plus size={13} aria-hidden /><span aria-hidden>{vocab.blocks[id].icon}</span>{vocab.blocks[id].label}
                                  </button>
                                ))}
                              </div>
                            </Group>
                          )}
                          {(draft.tabs || draft.views) && <button type="button" className="td-link" onClick={() => set({ tabs: undefined, views: undefined })}><RotateCcw size={13} aria-hidden />Back to the standard tabs</button>}
                        </>
                      )}
                      {section === "overview" && (
                        <>
                          <Group title="Parts of the Overview">
                            {vocab.parts.map((part) => (
                              <Row key={part.value} label={part.label} hint={part.hint}>
                                <Toggle label={part.label} checked={draft.sections?.[part.value] !== false} onChange={(on) => set((d) => ({ sections: { ...d.sections, [part.value]: on } }))} />
                              </Row>
                            ))}
                            {vocab.split && <Row label="Subtasks and notes" hint="Next to each other, or one under the other">{choice("split", "side")}</Row>}
                          </Group>
                          <Group title="Details shown" note="A hidden detail keeps its value; it just isn't shown">
                            <div className="td-chips">
                              {vocab.fields.map((field) => {
                                const on = draft.fields?.[field.value] !== false;
                                return (
                                  <button key={field.value} type="button" className="td-chip" aria-pressed={on} onClick={() => set((d) => ({ fields: { ...d.fields, [field.value]: d.fields?.[field.value] === false } }))}>
                                    {on ? <Check size={13} aria-hidden /> : <Plus size={13} aria-hidden />}{field.label}
                                  </button>
                                );
                              })}
                            </div>
                          </Group>
                        </>
                      )}
                    </>
                  )}
                </div>

                <aside className="td-preview-pane" aria-label="Preview">
                  <div className="td-preview-head">
                    <div className="min-w-0">
                      <div className="td-row-label">{comparing ? `${subject} now` : "Preview"}</div>
                      <div className="td-row-hint">{comparing ? "Let go to see your changes again" : "Real tasks from this template, with your changes"}</div>
                    </div>
                    <div className="td-preview-tools">
                      {dirty && (
                        <button type="button" className="td-compare" aria-pressed={comparing} title={`Hold to see ${subject} as it is now`}
                          onPointerDown={() => compare(true)} onPointerUp={() => compare(false)} onPointerLeave={() => comparing && compare(false)} onPointerCancel={() => compare(false)}
                          onKeyDown={(event) => { if ((event.key === " " || event.key === "Enter") && !event.repeat) { event.preventDefault(); compare(true); } }}
                          onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") compare(false); }} onBlur={() => comparing && compare(false)}>
                          <Eye size={14} aria-hidden />Hold to compare
                        </button>
                      )}
                      {modes}
                      {!audit && <button ref={maximise} type="button" className="td-icon-btn" aria-label="Maximise preview" title="Maximise" onClick={() => setBig(true)}><Maximize2 size={15} /></button>}
                    </div>
                  </div>
                  {big ? <div className="td-preview td-preview-away">Preview is open big. <button type="button" className="td-link" onClick={shrink}>Bring it back</button></div> : stage}
                </aside>
              </div>
            </div>
          </div>
        </div>
      </div>
    </WorkPopup>
    </>
  );
}
