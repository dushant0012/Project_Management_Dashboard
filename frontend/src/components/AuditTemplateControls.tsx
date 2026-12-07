/*
 * Master Template › Customize: the Master pages' design without code. It is the same pop-up Task Template › Customize
 * uses (WorkPopup's frame and the td-* styles in task_template/design/design.css): a side panel of sections, the
 * settings, a live preview with "Hold to compare", then Review and Publish. While it is open the Master page behind
 * shows the draft live (setMasterDraft); Publish saves it for everyone on the Master-linked pages.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowLeft, ArrowUp, CaseSensitive, Check, ChevronDown, Eye, EyeOff, Layers, LayoutList, LayoutTemplate, Paintbrush, PanelRight, Pin, Plus, RefreshCw, RotateCcw, Rows3, Search, SlidersHorizontal, TriangleAlert, Type, Users, X } from "lucide-react";
import type { FiltersColumnsConfig } from "./custom-pages/Filters";
import type { BuiltInFilter, NativePillColumn } from "./MasterDesignTabs";
import { WorkPopup } from "./task_management/popup/WorkPopup";
import { useEscapeLayer } from "./task_management/escape";
import "./task_template/design/design.css";
import { GOOGLE_FONTS, fontStack, loadGoogleFonts, type FontKind } from "../lib/googleFonts";
import { ProductTabIcon } from "./products/ProductPopupHeader";
import { HEALTH_COLOR, MAX_NUMBERS, resolveBoardLook, type BoardGroupBy, type BoardLook, type HealthKey } from "../v2/templates/audit/board";
import type { BoardDesign } from "../v2/templates/audit/boardDesign";
import { BoardFit } from "../v2/templates/audit/BoardFit";
import { MASTER_LINKED_PAGES, MASTER_POPUP_PARTS, MASTER_POPUP_TABS, masterPopupTabs, saveMasterShared, setMasterDraft, useMasterLayoutReset, useMasterLook, useMasterShared, type MasterLook, type MasterPopupPart, type MasterPopupTab, type Size3 } from "../lib/masterShared";

const ACCENT = "#6366f1";
const COLORS = [
  { label: "Indigo", value: "" },
  { label: "Blue", value: "#2563eb" },
  { label: "Teal", value: "#0d9488" },
  { label: "Green", value: "#16a34a" },
  { label: "Amber", value: "#d97706" },
  { label: "Rose", value: "#e11d48" },
  { label: "Purple", value: "#9333ea" },
  { label: "Slate", value: "#475569" },
];
export const SIZES: { value: Size3; label: string }[] = [{ value: "sm", label: "Small" }, { value: "md", label: "Normal" }, { value: "lg", label: "Large" }];

/** Text sizes go one step further than the filter sizes. */
const TEXT_SIZES: Option[] = [...SIZES, { value: "xl", label: "Extra large" }];

type Option = { value: string; label: string };
type ChoiceKey = "headerStyle" | "headerSize" | "headerCase" | "headerWeight" | "headerSpacing" | "fontSize" | "rowWeight" | "rowHeight" | "stripeStyle" | "filterHeight" | "filterText" | "corners" | "buttonStyle" | "popup";
/** Every pick-one setting: its name, its choices, and the choice the Master pages have with nothing saved. */
const CHOICES: Record<ChoiceKey, { label: string; fallback: string; options: Option[] }> = {
  headerStyle: { label: "Header style", fallback: "soft", options: [{ value: "soft", label: "Tinted" }, { value: "solid", label: "Filled" }, { value: "plain", label: "Text only" }] },
  headerSize: { label: "Header text size", fallback: "md", options: TEXT_SIZES },
  headerCase: { label: "Header letters", fallback: "upper", options: [{ value: "upper", label: "ALL CAPS" }, { value: "normal", label: "As written" }] },
  headerWeight: { label: "Header text weight", fallback: "auto", options: [{ value: "auto", label: "Default" }, { value: "400", label: "Regular" }, { value: "500", label: "Medium" }, { value: "600", label: "Semibold" }, { value: "700", label: "Bold" }] },
  headerSpacing: { label: "Header letter spacing", fallback: "normal", options: [{ value: "tight", label: "Tight" }, { value: "normal", label: "Normal" }, { value: "wide", label: "Wide" }] },
  fontSize: { label: "Row text size", fallback: "md", options: TEXT_SIZES },
  rowWeight: { label: "Row text weight", fallback: "auto", options: [{ value: "auto", label: "Default" }, { value: "400", label: "Regular" }, { value: "500", label: "Medium" }, { value: "600", label: "Semibold" }] },
  rowHeight: { label: "Row height", fallback: "normal", options: [{ value: "compact", label: "Compact" }, { value: "normal", label: "Normal" }, { value: "comfortable", label: "Roomy" }] },
  stripeStyle: { label: "Stripe shade", fallback: "light", options: [{ value: "light", label: "Light" }, { value: "strong", label: "Strong" }, { value: "tint", label: "Header colour" }] },
  filterHeight: { label: "Filter box size", fallback: "md", options: SIZES },
  filterText: { label: "Filter text size", fallback: "md", options: SIZES },
  corners: { label: "Corners", fallback: "rounded", options: [{ value: "square", label: "Square" }, { value: "rounded", label: "Rounded" }, { value: "pill", label: "Pill" }] },
  buttonStyle: { label: "Main button style", fallback: "solid", options: [{ value: "solid", label: "Filled" }, { value: "soft", label: "Tinted" }, { value: "outline", label: "Outline" }] },
  popup: { label: "Master pop-up", fallback: "center", options: [{ value: "center", label: "Centre" }, { value: "side", label: "Side panel" }, { value: "full", label: "Full screen" }] },
};
const SWITCHES = { tabular: "Line up numbers", stripes: "Striped rows", gridLines: "Column lines", hover: "Highlight the row under the mouse" } as const;
/** Colour settings: the name, and what an unset one is called. */
const COLOR_LABELS = { headerColor: ["Header colour", "Indigo"], headerTextColor: ["Header text colour", "Automatic"], rowTextColor: ["Row text colour", "Automatic"], buttonColor: ["Main button colour", "Indigo"] } as const;
const FONT_LABELS = { fontFamily: ["Table font", "The app's own font"], headerFont: ["Header font", "Same as the table"] } as const;
/** The order changes are listed in on the Review step. */
const SETTING_ORDER: (keyof MasterLook)[] = ["fontFamily", "headerFont", "headerColor", "headerStyle", "headerTextColor", "headerSize", "headerWeight", "headerCase", "headerSpacing", "fontSize", "rowWeight", "rowTextColor", "rowHeight", "tabular", "stripes", "stripeStyle", "gridLines", "hover", "filterHeight", "filterText", "corners", "buttonColor", "buttonStyle", "popup"];

/** The Master pop-up's layouts, described for the layout cards. */
const POPUP_LAYOUTS: { value: NonNullable<MasterLook["popup"]>; label: string; description: string }[] = [
  { value: "center", label: "Centre", description: "The big pop-up in the middle, as today" },
  { value: "side", label: "Side panel", description: "Opens on the right; the table stays in view" },
  { value: "full", label: "Full screen", description: "The whole page for one record, no distractions" },
];

/** Ready-made looks: one click sets a whole design, then any setting can be fine-tuned. */
const PRESETS: { key: string; label: string; description: string; look: MasterLook }[] = [
  { key: "today", label: "Classic", description: "The Master pages' own design", look: {} },
  { key: "ledger", label: "Ledger", description: "Dense and lined, numbers lined up, square corners", look: { headerColor: "#475569", headerStyle: "plain", fontSize: "sm", rowHeight: "compact", stripes: true, gridLines: true, tabular: true, corners: "square", filterHeight: "sm", buttonColor: "#475569" } },
  { key: "soft", label: "Soft", description: "Teal, roomy rows, round corners, records open on the side", look: { headerColor: "#0d9488", rowHeight: "comfortable", hover: true, corners: "pill", buttonColor: "#0d9488", buttonStyle: "soft", popup: "side" } },
  { key: "bold", label: "Bold", description: "Filled blue headers, larger text, tinted stripes", look: { headerColor: "#2563eb", headerStyle: "solid", headerSize: "lg", fontSize: "lg", stripes: true, stripeStyle: "tint", hover: true, buttonColor: "#2563eb" } },
  { key: "minimal", label: "Minimal", description: "Text-only headers and quiet outlined buttons", look: { headerColor: "#475569", headerStyle: "plain", headerCase: "normal", hover: true, buttonColor: "#475569", buttonStyle: "outline" } },
  { key: "focus", label: "Focus", description: "Warm amber, striped rows, a record opens full screen", look: { headerColor: "#d97706", stripes: true, stripeStyle: "tint", hover: true, buttonColor: "#d97706", popup: "full" } },
  { key: "modern", label: "Modern", description: "Poppins, filled purple headers, pill-shaped controls", look: { fontFamily: "Poppins", headerColor: "#9333ea", headerStyle: "solid", headerCase: "normal", headerWeight: "600", hover: true, corners: "pill", buttonColor: "#9333ea" } },
  { key: "editorial", label: "Editorial", description: "Serif headers over clean rows, wide lettering, roomy", look: { fontFamily: "Source Sans 3", headerFont: "Playfair Display", headerColor: "#475569", headerStyle: "plain", headerSize: "lg", headerSpacing: "wide", rowHeight: "comfortable", hover: true, buttonColor: "#475569", buttonStyle: "outline" } },
  { key: "data", label: "Data desk", description: "A mono font, lined-up numbers, compact and lined", look: { fontFamily: "JetBrains Mono", headerColor: "#0d9488", headerCase: "normal", headerSpacing: "tight", fontSize: "sm", rowHeight: "compact", tabular: true, gridLines: true, corners: "square", buttonColor: "#0d9488" } },
];

/** The settings that differ from the default, so two looks that render alike compare equal. */
function customSettings(look: MasterLook | undefined) {
  const { excludedPages: _pages, ...rest } = look || {};
  if (!rest.stripes) delete rest.stripeStyle;
  return Object.entries(rest).filter(([key, value]) => value !== undefined && value !== false && value !== "" && value !== CHOICES[key as ChoiceKey]?.fallback).sort(([a], [b]) => a.localeCompare(b));
}
const designKey = (look: MasterLook | undefined) => JSON.stringify(customSettings(look));
/** Equal by content: the pop-up's tabs and parts are lists and objects, not plain values. */
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const popupTabLabel = (id: string) => MASTER_POPUP_TABS.find(item => item.id === id)?.label ?? id;
/** A colour by name; an unset one is `unset` (the default Indigo, or "Automatic" for a text colour). */
const colorName = (value: unknown, unset = "Indigo") => !value ? unset : COLORS.find(color => color.value === value)?.label ?? String(value).toUpperCase();

/** A colour mixed with white (amount > 0) or black (amount < 0). */
const mix = (hex: string, amount: number) => `#${[1, 3, 5].map(index => {
  const channel = parseInt(hex.slice(index, index + 2), 16);
  return Math.round(amount < 0 ? channel * (1 + amount) : channel + (255 - channel) * amount).toString(16).padStart(2, "0");
}).join("")}`;
/** Lighter to darker steps of one colour, the colour itself in the middle. */
const SHADE_STEPS = [0.5, 0.3, 0.15, 0, -0.15, -0.3, -0.45];
const shadesOf = (hex: string) => SHADE_STEPS.map(step => mix(hex, step));

/** One plain line per setting that differs between what is live and the draft. */
function describeChanges(live: MasterLook | undefined, draft: MasterLook) {
  const a = Object.fromEntries(customSettings(live)), b = Object.fromEntries(customSettings(draft));
  const lines = SETTING_ORDER.filter(key => a[key] !== b[key]).map(key => {
    if (key in CHOICES) { const choice = CHOICES[key as ChoiceKey]; return `${choice.label}: ${choice.options.find(option => option.value === (b[key] ?? choice.fallback))?.label}`; }
    if (key in SWITCHES) return `${SWITCHES[key as keyof typeof SWITCHES]}: ${b[key] ? "On" : "Off"}`;
    if (key in FONT_LABELS) { const [label, unset] = FONT_LABELS[key as keyof typeof FONT_LABELS]; return `${label}: ${b[key] || unset}`; }
    const [label, unset] = COLOR_LABELS[key as keyof typeof COLOR_LABELS];
    return `${label}: ${colorName(b[key], unset)}`;
  });
  if (!same(live?.popupTabs, draft.popupTabs)) lines.push(draft.popupTabs ? "Pop-up tabs: new layout for everyone" : "Pop-up tabs: back to the standard layout");
  for (const part of MASTER_POPUP_PARTS) {
    const now = draft.popupParts?.[part.key] !== false;
    if ((live?.popupParts?.[part.key] !== false) !== now) lines.push(`Overview, ${part.label}: ${now ? "Shown" : "Hidden"}`);
  }
  return lines;
}

/** Arrow keys move the choice, as in any radio group or tab list; the picked one is the only Tab stop. */
function arrowKeys<T>(event: KeyboardEvent<HTMLElement>, values: T[], value: T, pick: (next: T) => void) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const index = (Math.max(0, values.indexOf(value)) + step + values.length) % values.length;
  pick(values[index]);
  event.currentTarget.querySelectorAll<HTMLElement>("[role=radio], [role=tab]")[index]?.focus();
}

function Segmented({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }) {
  return <div role="radiogroup" aria-label={label} className="td-seg" onKeyDown={event => arrowKeys(event, options.map(option => option.value), value, onChange)}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="td-switch" onClick={() => onChange(!checked)}><span aria-hidden /></button>;
}

/** A setting: its name and hint, then the control (beside them, or under them when narrow or `stacked`). */
function Row({ label, hint, stacked, children }: { label: string; hint?: string; stacked?: boolean; children: ReactNode }) {
  return <div className={`td-row${stacked ? " stacked" : ""}`}>
    <div className="td-row-text"><div className="td-row-label">{label}</div>{hint && <div className="td-row-hint">{hint}</div>}</div>
    <div className="td-row-control">{children}</div>
  </div>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="td-group"><h4>{title}</h4>{children}</section>;
}

/** The eight colours, any colour from the picker, or a typed colour code. */
/**
 * The eight colours, any colour from the picker, or a typed colour code; then a strip of lighter and darker
 * shades of the picked colour. With `auto`, the first choice is "no colour of its own" (named by `auto`)
 * instead of the default Indigo.
 */
function ColorPicker({ value, onChange, label, extra, auto }: { value?: string; onChange: (value: string | undefined) => void; label: string; extra?: ReactNode; auto?: string }) {
  const custom = Boolean(value) && !COLORS.some(color => color.value === value);
  const [text, setText] = useState(value || "");
  // The colour the shade strip is drawn from: it stays put while a shade of it is picked, so the strip does not drift.
  const [base, setBase] = useState(value);
  useEffect(() => {
    setText(value || "");
    setBase(current => value && shadesOf(current || ACCENT).includes(value) ? current : value);
  }, [value]);
  const type = (next: string) => {
    setText(next);
    if (!next.trim()) onChange(undefined);
    else if (/^#[0-9a-f]{6}$/i.test(next.trim())) onChange(next.trim().toLowerCase());
  };
  const showShades = Boolean(value) || !auto;
  const shades = shadesOf(base || ACCENT);
  return <div className="td-color">
    <div className="td-swatches">
      <div role="radiogroup" aria-label={label} onKeyDown={event => arrowKeys(event, COLORS.map(color => color.value), value || "", next => onChange(next || undefined))}>
        {COLORS.map(color => {
          const on = (value || "") === color.value;
          const isAuto = Boolean(auto) && !color.value;
          const name = isAuto ? auto! : color.label;
          return <button key={color.label} type="button" role="radio" aria-checked={on} aria-label={name} title={name} tabIndex={on || (custom && !color.value) ? 0 : -1}
            className={isAuto ? "td-swatch-auto" : undefined} onClick={() => onChange(color.value || undefined)} style={isAuto ? undefined : { backgroundColor: color.value || ACCENT }}>
            {on ? <Check size={14} strokeWidth={3} aria-hidden /> : isAuto ? <span aria-hidden>A</span> : null}
          </button>;
        })}
        <label title="Pick any colour" className="relative grid h-7 w-7 cursor-pointer place-items-center text-white"
          style={{ borderRadius: "var(--r-sm)", background: custom ? value : "conic-gradient(#ef4444, #f59e0b, #22c55e, #06b6d4, #6366f1, #d946ef, #ef4444)", boxShadow: custom ? "0 0 0 2px rgb(var(--bg2)), 0 0 0 4px rgb(var(--text))" : undefined }}>
          {custom ? <Check size={14} strokeWidth={3} aria-hidden /> : <Plus size={14} strokeWidth={3} aria-hidden />}
          <input type="color" aria-label={`${label}: any colour`} value={value || ACCENT} onChange={event => onChange(event.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
        </label>
      </div>
      <input type="text" aria-label={`${label}: colour code`} value={text} onChange={event => type(event.target.value)} placeholder={auto ? "#" : "#6366F1"} maxLength={7} spellCheck={false}
        className="h-7 w-[84px] border border-dark-border bg-dark-bg px-2 font-mono text-[11px] uppercase text-dark-text outline-none placeholder:text-dark-text3" style={{ borderRadius: "var(--r-sm)" }} />
      <span>{colorName(value, auto)}</span>
      {extra}
    </div>
    {showShades && <div className="td-shades">
      <span>Shade</span>
      <div role="group" aria-label={`${label}: lighter or darker`}>
        {shades.map((shade, index) => {
          const on = (value || ACCENT) === shade;
          return <button key={index} type="button" aria-pressed={on} title={SHADE_STEPS[index] > 0 ? "Lighter" : SHADE_STEPS[index] < 0 ? "Darker" : "The colour itself"}
            aria-label={`${SHADE_STEPS[index] > 0 ? "Lighter" : SHADE_STEPS[index] < 0 ? "Darker" : "Base"} shade ${shade.toUpperCase()}`}
            onClick={() => onChange(shade)} style={{ backgroundColor: shade, color: SHADE_STEPS[index] > 0.2 ? "#1f2937" : "#fff" }}>{on && <Check size={12} strokeWidth={3} aria-hidden />}</button>;
        })}
      </div>
    </div>}
  </div>;
}

const FONT_KINDS: ("All" | FontKind)[] = ["All", "Sans", "Serif", "Display", "Mono", "Handwriting"];

/**
 * The font library as cards, each name in its own typeface, with a search box and a filter by kind.
 * The first card is "no font of its own" (named by `unset`). The library's stylesheets load when this opens.
 */
function FontPicker({ value, onChange, label, unset }: { value?: string; onChange: (value: string | undefined) => void; label: string; unset: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"All" | FontKind>("All");
  const [place, setPlace] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // The names are shown in their own typefaces, so the library loads when the list first opens.
  useEffect(() => { if (open) loadGoogleFonts(GOOGLE_FONTS.map(font => font.name)); }, [open]);
  useEscapeLayer(() => { setOpen(false); button.current?.focus(); }, open);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { const target = event.target as Node; if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false); };
    // The list hangs from the button; when the page behind scrolls or resizes it closes instead of drifting.
    const moved = (event: Event) => { if (!panel.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    return () => { document.removeEventListener("pointerdown", outside); window.removeEventListener("scroll", moved, true); window.removeEventListener("resize", moved); };
  }, [open]);
  const toggle = () => {
    if (open) { setOpen(false); return; }
    const box = button.current!.getBoundingClientRect();
    const width = Math.min(Math.max(box.width, 320), window.innerWidth - 16);
    const below = window.innerHeight - box.bottom - 12, above = box.top - 12;
    const up = below < 280 && above > below;
    setPlace({ left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)), width, maxHeight: Math.min(400, Math.max(200, up ? above : below)), ...(up ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }) });
    setQuery(""); setKind("All"); setOpen(true);
  };
  const pick = (next: string | undefined) => { onChange(next); setOpen(false); button.current?.focus(); };
  const needle = query.trim().toLowerCase();
  const fonts = GOOGLE_FONTS.filter(font => (kind === "All" || font.kind === kind) && font.name.toLowerCase().includes(needle));
  const showUnset = kind === "All" && !needle;
  const current = GOOGLE_FONTS.find(font => font.name === value);
  /** Arrow keys walk the options from the search box or from an option; Enter in the search box takes the first match. */
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const options = [...(panel.current?.querySelectorAll<HTMLElement>("[role=option]") || [])];
    const at = options.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? Math.min(options.length - 1, at + 1) : at - 1;
      if (next < 0) panel.current?.querySelector<HTMLElement>("input")?.focus(); else options[next]?.focus();
    } else if (event.key === "Enter" && at < 0 && (event.target as HTMLElement).tagName === "INPUT" && options[0]) { event.preventDefault(); options[0].click(); }
  };
  const list = open && <div ref={panel} className="tm-e td-fontdd-panel" style={place} onKeyDown={keys}>
    <label className="td-fonts-search"><Search size={13} aria-hidden />
      <input type="text" autoFocus aria-label={`${label}: search fonts`} value={query} onChange={event => setQuery(event.target.value)} placeholder={`Search ${GOOGLE_FONTS.length} fonts`} spellCheck={false} />
    </label>
    <div className="td-chips" role="group" aria-label="Kind of font">
      {FONT_KINDS.map(item => <button key={item} type="button" aria-pressed={kind === item} onClick={() => setKind(item)}>{item}</button>)}
    </div>
    <div className="td-fontdd-list" role="listbox" aria-label={label}>
      {showUnset && <button type="button" role="option" aria-selected={!value} className="td-fontdd-option" onClick={() => pick(undefined)}>
        <span className="td-fontdd-name">{unset}</span><span className="td-font-kind">Default</span>{!value && <Check size={14} aria-hidden />}
      </button>}
      {fonts.map(font => <button key={font.name} type="button" role="option" aria-selected={value === font.name} className="td-fontdd-option" onClick={() => pick(font.name)}>
        <span className="td-fontdd-name" style={{ fontFamily: fontStack(font.name) }}>{font.name}</span><span className="td-font-kind">{font.kind}</span>{value === font.name && <Check size={14} aria-hidden />}
      </button>)}
      {!showUnset && !fonts.length && <p className="td-fonts-empty">No font matches “{query.trim()}”. Try another name or kind.</p>}
    </div>
  </div>;
  return <div className="td-fontdd">
    <button ref={button} type="button" className="td-fontdd-button" aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${value || unset}`} onClick={toggle}>
      <span className="td-font-sample" style={{ fontFamily: value ? fontStack(value) : undefined }} aria-hidden>Ag</span>
      <span className="td-fontdd-name" style={{ fontFamily: value ? fontStack(value) : undefined }}>{value || unset}</span>
      <span className="td-font-kind">{current?.kind || (value ? "" : "Default")}</span>
      <ChevronDown size={15} aria-hidden className={open ? "rotate-180" : ""} />
    </button>
    {/* Hung from the pop-up's own frame, not from the settings card, which would clip it. */}
    {list && createPortal(list, button.current?.closest(".tm-modal") || document.body)}
  </div>;
}

/** Inline styles for a header pill and the main button, shared by the preview and the look cards. */
function headerPillStyle(look: MasterLook): CSSProperties {
  const color = look.headerColor || ACCENT;
  const text = look.headerTextColor;
  if (look.headerStyle === "solid") return { color: text || "#fff", borderColor: color, backgroundColor: color };
  if (look.headerStyle === "plain") return { color: text || color, borderColor: "transparent", backgroundColor: "transparent" };
  return { color: text || color, borderColor: `${color}66`, backgroundColor: `${color}1f` };
}
/** The header words: size, case, weight, spacing and font. */
function headerTextStyle(look: MasterLook): CSSProperties {
  const upper = look.headerCase !== "normal";
  return {
    fontSize: { sm: 9, md: 10, lg: 12, xl: 14 }[look.headerSize || "md"],
    textTransform: upper ? "uppercase" : "none",
    letterSpacing: look.headerSpacing === "tight" ? 0 : look.headerSpacing === "wide" ? "0.1em" : upper ? "0.04em" : undefined,
    fontWeight: look.headerWeight && look.headerWeight !== "auto" ? Number(look.headerWeight) : 600,
    fontFamily: look.headerFont ? fontStack(look.headerFont) : undefined,
  };
}
function buttonStyle(look: MasterLook): CSSProperties {
  const color = look.buttonColor || "#4f46e5";
  if (look.buttonStyle === "soft") return { color, backgroundColor: `${color}24`, border: `1px solid ${color}4d` };
  if (look.buttonStyle === "outline") return { color, backgroundColor: "transparent", border: `1px solid ${color}` };
  return { color: "#fff", backgroundColor: color, border: `1px solid ${color}` };
}
const cornerRadius = (look: MasterLook) => look.corners === "square" ? 3 : look.corners === "pill" ? 999 : 6;
function stripeColor(look: MasterLook) {
  if (look.stripeStyle === "strong") return "rgb(var(--text-primary) / 0.09)";
  if (look.stripeStyle === "tint") return `${look.headerColor || ACCENT}14`;
  return "rgb(var(--text-primary) / 0.04)";
}

const STATUS = { ok: ["In stock", "#16a34a"], low: ["Low", "#d97706"], out: ["Sold out", "#e11d48"] } as const;
const PREVIEW_ROWS: [string, string, string, keyof typeof STATUS][] = [["1349", "535", "142", "ok"], ["1357", "505", "124", "ok"], ["1319", "22", "177", "low"], ["1386", "285", "27", "ok"], ["1411", "0", "1,208", "out"], ["1480", "124", "21", "ok"], ["1505", "119", "46", "ok"]];

/** A sample Master table drawn with the given look. */
function SampleTable({ look }: { look: MasterLook }) {
  const [hovered, setHovered] = useState(-1);
  const cellSize = { sm: 11, md: 12, lg: 14, xl: 16 }[look.fontSize || "md"];
  const rowWeight = look.rowWeight && look.rowWeight !== "auto" ? Number(look.rowWeight) : undefined;
  const rowHeight = look.rowHeight === "compact" ? 32 : look.rowHeight === "comfortable" ? 54 : 42;
  const filterHeight = look.filterHeight === "sm" ? 28 : look.filterHeight === "lg" ? 42 : 34;
  const filterText = look.filterText === "sm" ? 10 : look.filterText === "lg" ? 14 : 12;
  const radius = cornerRadius(look);
  const line = "1px solid rgb(var(--border) / 0.7)";
  const rowColor = (index: number) => look.hover && hovered === index ? `${look.headerColor || ACCENT}1f` : look.stripes && index % 2 ? stripeColor(look) : undefined;
  const cell = (index: number, last = false): CSSProperties => ({ height: rowHeight, fontSize: cellSize, fontWeight: rowWeight, color: look.rowTextColor, borderTop: line, borderRight: look.gridLines && !last ? line : undefined, backgroundColor: rowColor(index), fontVariantNumeric: look.tabular ? "tabular-nums" : undefined });
  return <div className="overflow-hidden rounded-lg border border-dark-border bg-dark-bg2" style={{ fontFamily: look.fontFamily ? fontStack(look.fontFamily) : undefined }}>
    <div className="flex gap-1.5 border-b border-dark-border p-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 border border-dark-border bg-dark-bg px-2.5 text-dark-text3" style={{ height: filterHeight, fontSize: filterText, borderRadius: radius }}><Search size={12} aria-hidden />Search…</div>
      <div className="flex items-center border border-dark-border bg-dark-bg px-2.5 text-dark-text2" style={{ height: filterHeight, fontSize: filterText, borderRadius: radius }}>All Tags ▾</div>
      <div className="flex items-center gap-1.5 px-3 font-semibold" style={{ height: filterHeight, fontSize: filterText, borderRadius: radius, ...buttonStyle(look) }}><RefreshCw size={11} aria-hidden />Refresh</div>
    </div>
    {/* Divs, not a <table>: the page's own Master rules style every real table, and this sample draws the draft itself. */}
    <div role="table" aria-label="Sample Master table" className="text-center" onMouseLeave={() => setHovered(-1)}>
      <div role="row" className="grid grid-cols-4">{["Style #", "Stock", "Sold", "Status"].map((label, column) => <div role="columnheader" key={label} className="px-1 py-2" style={{ borderRight: look.gridLines && column < 3 ? line : undefined }}>
        <span className="inline-flex rounded-md border px-2 py-0.5" style={{ ...headerTextStyle(look), ...headerPillStyle(look) }}>{label}</span>
      </div>)}</div>
      {PREVIEW_ROWS.map((row, index) => <div role="row" key={row[0]} className="grid grid-cols-4" onMouseEnter={() => setHovered(index)}>
        {row.slice(0, 3).map((value, column) => <div role="cell" key={column} className={`flex items-center justify-center transition-colors ${column ? "text-dark-text2" : "text-dark-text"}`} style={{ ...cell(index), fontWeight: column ? rowWeight : 600 }}>{value}</div>)}
        <div role="cell" className="flex items-center justify-center transition-colors" style={cell(index, true)}><span className="inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ color: STATUS[row[3]][1], backgroundColor: `${STATUS[row[3]][1]}1f` }}>{STATUS[row[3]][0]}</span></div>
      </div>)}
    </div>
  </div>;
}

/** What the Customize pop-up needs to show and change the table's pinned columns (they live on the page, not in the look). */
export type MasterPins = {
  /** The table's visible columns, in their order. */
  columns: { key: string; label: string }[];
  pinned: string[];
  max: number;
  onToggle: (key: string) => void;
  onClear: () => void;
  /** True when the pins are the Master's own (everyone gets them); false when they are this person's for the open tab. */
  shared: boolean;
};

const PIN_WIDTH = 124;
/** The real table's first columns with the pins applied: pinned ones first, and they stay put while the rest scroll sideways. */
function PinPreview({ look, pins }: { look: MasterLook; pins: MasterPins }) {
  const pinned = pins.pinned.map(key => pins.columns.find(column => column.key === key)).filter((column): column is MasterPins["columns"][number] => Boolean(column));
  const rest = pins.columns.filter(column => !pins.pinned.includes(column.key)).slice(0, 8);
  const columns = [...pinned, ...rest];
  const line = "1px solid rgb(var(--border) / 0.7)";
  const rowHeight = look.rowHeight === "compact" ? 32 : look.rowHeight === "comfortable" ? 54 : 42;
  const stuck = (index: number, header: boolean): CSSProperties => index < pinned.length ? {
    position: "sticky", left: index * PIN_WIDTH, zIndex: header ? 3 : 2, backgroundColor: "rgb(var(--bg2))",
    borderRight: line, boxShadow: index === pinned.length - 1 ? "6px 0 8px -6px rgb(0 0 0 / 0.3)" : undefined,
  } : {};
  const template = { gridTemplateColumns: `repeat(${columns.length}, ${PIN_WIDTH}px)`, width: columns.length * PIN_WIDTH };
  return <div className="overflow-hidden rounded-lg border border-dark-border bg-dark-bg2" style={{ fontFamily: look.fontFamily ? fontStack(look.fontFamily) : undefined }}>
    <div className="flex items-center gap-1.5 border-b border-dark-border px-3 py-2 text-[11px] text-dark-text2">
      <Pin size={12} aria-hidden />{pinned.length ? `${pinned.length} of ${pins.max} pinned. Scroll sideways: ${pinned.length === 1 ? "it stays" : "they stay"} in place.` : `Nothing pinned yet. Pick up to ${pins.max} columns.`}
    </div>
    <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Preview of the table with its pinned columns; scrolls sideways">
      <div role="table" aria-label="Sample Master table with pinned columns" className="text-center">
        <div role="row" className="grid" style={template}>{columns.map((column, index) => <div role="columnheader" key={column.key} className="px-1 py-2" style={stuck(index, true)}>
          <span className="inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5" style={{ ...headerTextStyle(look), ...headerPillStyle(look) }}>
            {index < pinned.length && <Pin size={9} aria-hidden className="shrink-0" />}<span className="truncate">{column.label}</span>
          </span>
        </div>)}</div>
        {[0, 1, 2, 3, 4, 5].map(row => <div role="row" key={row} className="grid" style={template}>
          {columns.map((column, index) => <div role="cell" key={column.key} className="flex items-center justify-center" style={{ height: rowHeight, borderTop: line, backgroundColor: look.stripes && row % 2 ? stripeColor(look) : undefined, ...stuck(index, false) }}>
            <span aria-hidden className="block h-[5px] rounded-full" style={{ width: `${34 + ((row * 7 + index * 13) % 30)}%`, backgroundColor: index < pinned.length ? `${look.headerColor || ACCENT}66` : "rgb(var(--text-primary) / 0.16)" }} />
          </div>)}
        </div>)}
      </div>
    </div>
  </div>;
}

/** A ready-made look in miniature: filter bar, header pills and rows, drawn from the look's own settings. */
function Thumb({ look }: { look: MasterLook }) {
  const line = "1px solid rgb(var(--border) / 0.7)";
  const gap = look.rowHeight === "compact" ? 6 : look.rowHeight === "comfortable" ? 12 : 9;
  return <span aria-hidden className="block overflow-hidden rounded-[5px] border border-dark-border bg-dark-bg p-2" style={{ height: 96 }}>
    <span className="mb-1.5 flex items-center gap-1">
      <span className="h-2.5 flex-1 border border-dark-border bg-dark-bg2" style={{ borderRadius: cornerRadius(look) }} />
      <span className="h-2.5 w-6" style={{ borderRadius: cornerRadius(look), ...buttonStyle(look) }} />
    </span>
    <span className="flex gap-1">{[0, 1, 2].map(column => <span key={column} className="h-2.5 flex-1 rounded border" style={headerPillStyle(look)}>
      {look.headerStyle === "plain" && <span className="mx-auto mt-[3px] block h-[3px] w-3/5 rounded-full" style={{ backgroundColor: look.headerColor || ACCENT }} />}
    </span>)}</span>
    {[0, 1, 2, 3].map(row => <span key={row} className="mt-1 flex gap-1" style={{ borderTop: line, paddingTop: gap / 2, paddingBottom: gap / 2 - 2, backgroundColor: look.stripes && row % 2 ? stripeColor(look) : undefined }}>
      {[0, 1, 2].map(column => <span key={column} className="flex flex-1 justify-center" style={{ borderRight: look.gridLines && column < 2 ? line : undefined }}><span className="block h-[3px] w-1/2 rounded-full" style={{ backgroundColor: "rgb(var(--text-primary) / 0.3)" }} /></span>)}
    </span>)}
  </span>;
}

/** A record's pop-up in miniature: the layout's own place and size (the td-pop-* drawings Task Template uses). */
function PopupMock({ layout, tabs, blocks }: { layout: string; tabs?: string[]; blocks?: string[] }) {
  return <>
    <span className={`td-pop-scrim ${layout}`} aria-hidden />
    <span className={`td-pop-mock ${layout}`} aria-hidden>
      <span className="td-pop-top"><i className="crumb" /><X size={12} /></span>
      <i className="title" />
      <span className="td-pop-tabs">{tabs ? tabs.map((name, index) => <b key={name} className={index ? undefined : "on"}>{name}</b>) : <><b className="on" /><b /><b /><b /></>}</span>
      <span className="td-pop-body"><i /><i className="short" />{blocks ? blocks.map(name => <span key={name} className="td-pop-block">{name}</span>) : <><i /><span className="td-pop-fields"><i /><i /><i /><i /></span></>}</span>
    </span>
  </>;
}
/** The table behind the pop-up in a layout card. */
const ScreenTable = () => <span className="absolute inset-2 flex flex-col gap-1.5">{[0, 1, 2, 3, 4, 5, 6].map(row => <span key={row} className="block h-2 rounded-sm" style={{ backgroundColor: row ? "rgb(var(--text-primary) / 0.08)" : "rgb(99 102 241 / 0.3)" }} />)}</span>;

type Section = "looks" | "fonts" | "headers" | "rows" | "pins" | "controls" | "popup" | "tabs" | "overview" | "board" | "card" | "status" | "sheet";
// Each section wears one of Task Management's list colours, as in Task Template › Customize.
const SECTIONS: { key: Section; group: string; label: string; short: string; hint: string; icon: typeof Paintbrush; color: string; keys: (keyof MasterLook)[] }[] = [
  { key: "looks", group: "Start", label: "Ready-made looks", short: "One click, then fine-tune", hint: "Pick a whole look in one click; every setting can still be changed after.", icon: LayoutTemplate, color: "#FF7575", keys: [] },
  { key: "fonts", group: "Tables", label: "Fonts", short: "Typeface for tables and headers", hint: "The typeface of the tables and the filters above them. Headers can have a font of their own. Pop-ups keep the app's font.", icon: CaseSensitive, color: "#A25DDC", keys: ["fontFamily", "headerFont"] },
  { key: "headers", group: "Tables", label: "Column headers", short: "Colour, style and text", hint: "The pills at the top of every column: their colour, style, and how the words are set.", icon: Type, color: "#FDAB3D", keys: ["headerColor", "headerStyle", "headerTextColor", "headerSize", "headerWeight", "headerCase", "headerSpacing"] },
  { key: "rows", group: "Tables", label: "Rows", short: "Text, spacing and lines", hint: "How rows read: text size, weight and colour, height, stripes, lines and the highlight under the mouse.", icon: Rows3, color: "#0AA5A0", keys: ["fontSize", "rowWeight", "rowTextColor", "rowHeight", "tabular", "stripes", "stripeStyle", "gridLines", "hover"] },
  { key: "pins", group: "Tables", label: "Pinned columns", short: "Keep up to two in view", hint: "Pinned columns stay at the left while the rest of the table scrolls sideways.", icon: Pin, color: "#4466FF", keys: [] },
  { key: "controls", group: "Tables", label: "Filters & buttons", short: "Size, corners and colour", hint: "The search box, dropdowns and buttons above the tables.", icon: SlidersHorizontal, color: "#00C875", keys: ["filterHeight", "filterText", "corners", "buttonColor", "buttonStyle"] },
  { key: "popup", group: "Product pop-up", label: "Pop-up layout", short: "Centre, side or full screen", hint: "Where a record opens when it is clicked. Every tab and field is there in each layout.", icon: PanelRight, color: "#64748B", keys: ["popup"] },
  { key: "tabs", group: "Product pop-up", label: "Pop-up tabs", short: "Order, show, own tab or Overview", hint: "The product pop-up's tabs for everyone on Master Template: their order, which show, and which sit inside the Overview. A person still only sees the tabs they have access to.", icon: Layers, color: "#0AA5A0", keys: ["popupTabs"] },
  { key: "overview", group: "Product pop-up", label: "Overview parts", short: "Chart, variants, notes", hint: "What the product pop-up's Overview shows for everyone. A hidden part keeps its data; it just isn't shown.", icon: LayoutList, color: "#00C875", keys: ["popupParts"] },
];

const when = (stamp: string | undefined) => {
  if (!stamp) return "";
  const date = new Date(`${stamp.replace(" ", "T")}Z`); // the server keeps UTC without a zone
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

export type MasterDesignProps = {
  native?: FiltersColumnsConfig;
  onRenameNative?: (label: string, next: string) => void;
  panelKey?: string;
  nativePills?: NativePillColumn[];
  onEditNativePills?: (key: string, label: string) => void;
  builtInFilters?: BuiltInFilter[];
  /** The open table's pinned columns; without it Customize has no Pinned columns section. */
  pins?: MasterPins;
};

const SUBJECT = "Master pages";

export type AuditCustomizeAdapter = {
  title: string;
  subject: string;
  linkedCount: number;
  onPublish: (look: MasterLook) => Promise<unknown>;
  onDraft: (look: MasterLook | null) => void;
  popupTabs: { id: string; label: string; desc: string }[];
  /** The audit template's own addition: how the Board view looks on SEO, Customer Service and Ads, with its preview on the page's real rows. */
  board: { saved: BoardDesign; numbers: { key: string; label: string }[]; groups: { key: string; label: string }[]; canPublish: boolean; preview: (draft: BoardDesign) => ReactNode; onPublish: (board: BoardDesign) => Promise<unknown> };
};

const BOARD_SECTIONS = [
  { key: "sheet" as Section, group: "Board & Sheet", label: "Sheet", short: "Rows and lines", hint: "How rows and lines look in the Sheet view. Reaches the Sheet on SEO, Customer Service and Ads.", icon: Rows3, color: "#64748B", keys: ["rowHeight", "stripes", "stripeStyle", "gridLines", "hover"] as (keyof MasterLook)[] },
  { key: "board" as Section, group: "Board & Sheet", label: "Board", short: "Cards and columns", hint: "What the columns are, the room inside each card and its edge. Reaches the Board view on SEO, Customer Service and Ads.", icon: LayoutList, color: "#00C875", keys: [] as (keyof MasterLook)[] },
  { key: "card" as Section, group: "Board & Sheet", label: "Card fields", short: "What a card shows", hint: "What every Board card shows. The record's pop-up always has everything.", icon: Rows3, color: "#E8697D", keys: [] as (keyof MasterLook)[] },
  { key: "status" as Section, group: "Board & Sheet", label: "Colour & status", short: "Column names, colours", hint: "The names and colours of the audit-status columns.", icon: Paintbrush, color: "#FDAB3D", keys: [] as (keyof MasterLook)[] },
];
const CARD_FIELDS: [keyof BoardLook, string, string][] = [
  ["showImage", "Picture", "The record's picture, when it has one"], ["showFindings", "What's wrong", "The first findings, with their colour"],
  ["showVerdict", "Our take", "The written verdict"], ["showFix", "Fix status", "Whose turn the fix is"], ["showOwner", "Owner", "Who owns the record"],
  ["showChildren", "Sub-rows", "Open the ads or items inside a card"], ["showChange", "Change vs previous period", "Under each number"],
];
const STATUS_NAMES: Record<HealthKey, string> = { problem: "Problem", attention: "Needs attention", good: "Good", idle: "Nothing to judge" };
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

export function AuditCustomize({ live, updatedAt, pins, onClose, adapter }: { live: MasterLook; updatedAt?: string; pins?: MasterPins; onClose: () => void; adapter: AuditCustomizeAdapter }) {
  const SUBJECT = adapter?.subject ?? "Master pages";
  const templateTitle = adapter?.title ?? "Master Template";
  const onDraft = adapter?.onDraft ?? setMasterDraft;
  const popupDefinitions = adapter?.popupTabs ?? MASTER_POPUP_TABS;
  const popupTabLabel = (id: string) => popupDefinitions.find(item => item.id === id)?.label ?? id;
  const masterPopupTabs = (saved: MasterPopupTab[] = []): MasterPopupTab[] => {
    const known = saved.filter(tab => popupDefinitions.some(item => item.id === tab.id));
    return [...known, ...popupDefinitions.filter(item => !known.some(tab => tab.id === item.id)).map(item => ({ id: item.id, place: "tab" as const, hidden: false }))];
  };
  // Pinned columns belong to the open table; the section shows only where the table can pin.
  // Board & Sheet sits between the table settings and the pop-up settings, as in the old Audit Template's Customize.
  const baseSections = SECTIONS.filter(item => item.key !== "pins" || pins);
  const popupAt = baseSections.findIndex(item => item.group === "Product pop-up");
  const sections = [...baseSections.slice(0, popupAt < 0 ? baseSections.length : popupAt), ...BOARD_SECTIONS, ...(popupAt < 0 ? [] : baseSections.slice(popupAt))];
  const [draft, setDraft] = useState<MasterLook>(live);
  const [boardDraft, setBoardDraft] = useState<BoardDesign>(adapter.board.saved);
  const [previewKind, setPreviewKind] = useState<"table" | "board" | null>(null);
  const [section, setSection] = useState<Section>("looks");
  const [comparing, setComparing] = useState(false);
  const [step, setStep] = useState<"edit" | "review" | "discard">("edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The header font picker shows once switched on; a look that sets a header font switches it on.
  const [headerFontOpen, setHeaderFontOpen] = useState(Boolean(live.headerFont));
  useEffect(() => { if (draft.headerFont) setHeaderFontOpen(true); }, [draft.headerFont]);
  // The preview draws the draft's fonts even on a page the look is switched off for.
  useEffect(() => loadGoogleFonts([draft.fontFamily, draft.headerFont, live.fontFamily, live.headerFont].filter((name): name is string => Boolean(name))), [draft.fontFamily, draft.headerFont, live.fontFamily, live.headerFont]);
  // The Master page behind shows the draft as it changes (the saved look while Compare is held).
  useEffect(() => { onDraft(comparing ? live : draft); }, [draft, comparing, live, onDraft]);
  useEffect(() => () => onDraft(null), [onDraft]);

  const designDirty = designKey(live) !== designKey(draft);
  const boardDirty = !sameJson(adapter.board.saved, boardDraft);
  const pb = resolveBoardLook(adapter.board.saved.board), bl = resolveBoardLook(boardDraft.board);
  const boardChanges = [
    ...(pb.groupBy !== bl.groupBy ? ["Board columns changed"] : []), ...(pb.density !== bl.density ? ["Card spacing changed"] : []),
    ...(pb.edge !== bl.edge ? [bl.edge ? "Card edge on" : "Card edge off"] : []), ...(pb.hideEmpty !== bl.hideEmpty ? [bl.hideEmpty ? "Empty columns hidden" : "Empty columns shown"] : []),
    ...CARD_FIELDS.filter(([k]) => pb[k as keyof typeof pb] !== bl[k as keyof typeof bl]).map(([k, l]) => `${l} ${bl[k as keyof typeof bl] ? "shown" : "hidden"} on cards`),
    ...(sameJson(pb.numbers, bl.numbers) ? [] : ["Numbers on each card changed"]), ...(sameJson(adapter.board.saved.statuses, boardDraft.statuses) ? [] : ["Board status names or colours changed"]),
  ];
  const changes = [...(designDirty ? describeChanges(live, draft) : []), ...boardChanges];
  const dirty = designDirty || boardDirty;
  const setB = (patch: BoardLook) => { setError(""); setStep("edit"); setBoardDraft({ ...boardDraft, board: { ...(boardDraft.board ?? {}), ...patch } }); };
  const setBoardStatus = (k: HealthKey, patch: { label?: string; color?: string }) => {
    const cur: { label?: string; color?: string } = { ...(boardDraft.statuses?.[k] ?? {}), ...patch };
    for (const key of ["label", "color"] as const) if (!cur[key]) delete cur[key];
    const statuses = { ...(boardDraft.statuses ?? {}) };
    if (Object.keys(cur).length) statuses[k] = cur; else delete statuses[k];
    setError(""); setStep("edit"); setBoardDraft({ ...boardDraft, statuses });
  };
  const toggleBoardNumber = (key: string) => setB({ numbers: bl.numbers.includes(key) ? bl.numbers.filter(k => k !== key) : bl.numbers.length < MAX_NUMBERS ? [...bl.numbers, key] : bl.numbers });
  const edit = (next: MasterLook) => { setError(""); setStep("edit"); setDraft(next); };
  const set = (patch: Partial<MasterLook>) => edit({ ...draft, ...patch });
  /** A whole design at once (a ready-made look, or {} for the default); the linked-page list is not part of a look. */
  const apply = (look: MasterLook) => edit({ ...look, excludedPages: draft.excludedPages, popupTabs: draft.popupTabs, popupParts: draft.popupParts });
  const open = (next: Section) => { setSection(next); setStep("edit"); setPreviewKind(null); };
  // Unpublished changes ask first; Escape or the backdrop on that question means "keep editing".
  const close = () => (step === "discard" ? setStep("edit") : dirty ? setStep("discard") : onClose());
  const publish = async () => {
    setBusy(true); setError("");
    try {
      if (designDirty) await adapter.onPublish(draft);
      if (boardDirty) await adapter.board.onPublish(boardDraft);
      onClose();
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't publish. Please try again."); setStep("edit"); }
    finally { setBusy(false); }
  };

  // A section's badge: its settings that differ from what the Master pages have now.
  const a = Object.fromEntries(customSettings(live)), b = Object.fromEntries(customSettings(draft));
  const changedIn = (keys: (keyof MasterLook)[], section?: Section) => section === "board" ? Number(pb.groupBy !== bl.groupBy) + Number(pb.density !== bl.density) + Number(pb.edge !== bl.edge) + Number(pb.hideEmpty !== bl.hideEmpty)
    : section === "card" ? CARD_FIELDS.filter(([k]) => pb[k as keyof typeof pb] !== bl[k as keyof typeof bl]).length + Number(!sameJson(pb.numbers, bl.numbers))
    : section === "status" ? Number(!sameJson(adapter.board.saved.statuses, boardDraft.statuses))
    : keys.filter(k => !same(a[k], b[k])).length;
  const groups = [...new Set(sections.map(item => item.group))];

  // Pop-up tabs: the draft's own list, or the standard one. A list equal to the standard one is saved as "no layout".
  const tabs = masterPopupTabs(draft.popupTabs);
  const setTabs = (next: MasterPopupTab[]) => set({ popupTabs: same(next, masterPopupTabs()) ? undefined : next });
  const editTab = (id: string, patch: Partial<MasterPopupTab>) => setTabs(tabs.map(tab => tab.id === id ? { ...tab, ...patch } : tab));
  const moveTab = (index: number, by: number) => { const next = [...tabs]; const [item] = next.splice(index, 1); next.splice(index + by, 0, item); setTabs(next); };
  const setPart = (key: MasterPopupPart, on: boolean) => {
    const next = { ...draft.popupParts, [key]: false };
    if (on) delete next[key];
    set({ popupParts: Object.keys(next).length ? next : undefined });
  };
  const popupSection = section === "popup" || section === "tabs" || section === "overview";
  const current = sections.find(item => item.key === section) || sections[0];
  const choice = (key: ChoiceKey) => <Segmented label={CHOICES[key].label} value={(draft[key] as string | undefined) ?? CHOICES[key].fallback} options={CHOICES[key].options} onChange={value => set({ [key]: value } as Partial<MasterLook>)} />;
  const toggle = (key: keyof typeof SWITCHES) => <Toggle label={SWITCHES[key]} checked={Boolean(draft[key])} onChange={value => set({ [key]: value })} />;
  const linkedCount = (adapter?.linkedCount ?? MASTER_LINKED_PAGES.length) - (draft.excludedPages?.length || 0);
  const shown = comparing ? live : draft;
  const boardSection = section === "board" || section === "card" || section === "status";
  const shownPreview: "table" | "board" = step === "edit" ? previewKind ?? (boardSection ? "board" : "table") : "table";

  // Closing with unpublished changes asks first, in a banner across the top of the pop-up (not in the footer, where it was easy to miss).
  const discardBanner = step === "discard" && <div role="alertdialog" aria-labelledby="ml-discard-title" aria-describedby="ml-discard-text" className="td-alert">
    <span className="td-alert-icon" aria-hidden><TriangleAlert size={18} /></span>
    <div className="td-alert-text">
      <div id="ml-discard-title" className="td-alert-title">Close without publishing?</div>
      <div id="ml-discard-text" className="td-alert-sub">Your {changes.length} unpublished {changes.length === 1 ? "change" : "changes"} will be lost. The {SUBJECT} stay as they are now.</div>
    </div>
    <div className="td-alert-actions">
      <button type="button" className="td-alert-btn" onClick={() => setStep("edit")} autoFocus>Keep editing</button>
      <button type="button" className="td-alert-btn danger" onClick={onClose}>Discard changes</button>
    </div>
  </div>;

  const footer = <div className="td-foot">
    {<>
      {step === "review"
        ? <button type="button" className="td-link" onClick={() => setStep("edit")}><ArrowLeft size={14} aria-hidden />Back to editing</button>
        : <button type="button" className="td-link" disabled={designKey(draft) === designKey({})} onClick={() => edit({ excludedPages: draft.excludedPages })}><RotateCcw size={13} aria-hidden />Reset to the default</button>}
      <div className="td-foot-actions">
        {error
          ? <span role="alert" className="tm-fielderr !m-0 font-medium">{error}</span>
          : <span aria-live="polite" className="td-foot-note">{dirty ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} not published yet` : `Same as the ${SUBJECT}`}</span>}
        <button type="button" className="tm-btn ghost" onClick={close}>Close</button>
        {step === "review"
          ? <button type="button" className="tm-btn" disabled={busy} onClick={() => void publish()}>{busy ? "Publishing…" : "Publish now"}</button>
          : <button type="button" className="tm-btn" disabled={!dirty || !adapter.board.canPublish} onClick={() => setStep("review")}>Publish to {SUBJECT}</button>}
      </div>
    </>}
  </div>;

  return <WorkPopup ariaLabel={`Customize ${templateTitle}`} onClose={close} sizeStorageKey={adapter ? "tdo.master_template_v2.customizeSize.v1" : "tdo.master_template.customizeSize.v1"}
    review={{ kind: adapter ? "customize-v2" : "customize", label: "Customize" }} tabs={[]} activeTab={section} onTab={key => open(key as Section)} tabsHidden
    crumbs={<><span>{templateTitle}</span><span aria-hidden>›</span><span>Customize</span></>}
    kind={<span className="tm-pillbtn"><Paintbrush size={13} aria-hidden />Design</span>}
    title={<h2 className="tm-ttl">Customize {templateTitle}</h2>}
    footer={footer}>
    <div className="td-frame">
      {discardBanner}
      <div className="td-shell">
        <nav className="td-side" aria-label="Customize sections">
          <div role="tablist" aria-orientation="vertical" className="td-side-list" onKeyDown={event => arrowKeys(event, sections.map(item => item.key), section, open)}>
            {groups.map(group => <div key={group} className="td-side-group" role="presentation">
              <div className="td-side-title" role="presentation">{group}</div>
              {sections.filter(item => item.group === group).map(item => {
              const Icon = item.icon;
              const on = section === item.key;
              const count = changedIn(item.keys, item.key);
              return <button key={item.key} type="button" role="tab" id={`ml-tab-${item.key}`} aria-selected={on} aria-controls="ml-panel" tabIndex={on ? 0 : -1}
                className="td-side-item" style={{ "--sc": item.color } as CSSProperties} onClick={() => open(item.key)}>
                <span className="td-side-icon"><Icon size={15} aria-hidden /></span>
                <span className="td-side-text"><span className="td-side-label">{item.label}</span><span className="td-side-short">{item.short}</span></span>
                {count > 0 && <span className="td-side-count" aria-label={`${count} unpublished ${count === 1 ? "change" : "changes"}`}>{count}</span>}
              </button>;
              })}
            </div>)}
          </div>
          <div className="td-side-live">
            <div className="td-side-live-title"><span className="td-dot" aria-hidden />Live on the {SUBJECT}</div>
            <div className="td-side-live-accent"><span style={{ backgroundColor: live.headerColor || ACCENT }} aria-hidden />{colorName(live.headerColor)} headers</div>
            <p>{when(updatedAt) ? `Published ${when(updatedAt)}.` : "Its own design: nothing published yet."} Reaches {linkedCount} linked pages for everyone.</p>
          </div>
        </nav>

        <div className="td-main" id="ml-panel" role="tabpanel" aria-labelledby={`ml-tab-${section}`}>
          <div className="td-layout">
            <div className="td-grid">
              <div className="td-settings">
                <header className="td-main-head">
                  <h3>{step === "review" ? "Review and publish" : current.label}</h3>
                  <p>{step === "review" ? `These changes reach the ${linkedCount} pages linked to the Master, for everyone. The data, columns and each person's own filters stay as they are.` : current.hint}</p>
                </header>
                {step === "review" ? <Group title={`${changes.length} ${changes.length === 1 ? "change" : "changes"}`}>
                  <ul>{changes.map(line => <li key={line} className="td-change"><Check size={14} aria-hidden />{line}</li>)}</ul>
                </Group> : <>
                  {section === "looks" && <div className="td-presets">
                    {PRESETS.map(preset => {
                      const on = designKey(preset.look) === designKey({ ...draft, popupTabs: undefined, popupParts: undefined });
                      return <button key={preset.key} type="button" className="td-preset" aria-pressed={on} onClick={() => apply(preset.look)}>
                        <Thumb look={preset.look} />
                        <span className="td-preset-name">{preset.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                        <span className="td-preset-desc">{preset.description}</span>
                      </button>;
                    })}
                  </div>}
                  {section === "fonts" && <>
                    <Group title="Table font">
                      <Row label="Font" hint={`Rows, headers and filters. Now: ${draft.fontFamily || FONT_LABELS.fontFamily[1]}`} stacked>
                        <FontPicker label="Table font" unset={FONT_LABELS.fontFamily[1]} value={draft.fontFamily} onChange={fontFamily => set({ fontFamily })} />
                      </Row>
                    </Group>
                    <Group title="Header font">
                      <Row label="A different font for the headers" hint={headerFontOpen ? `Now: ${draft.headerFont || FONT_LABELS.headerFont[1]}` : "Off: the headers use the table font"}>
                        <Toggle label="A different font for the headers" checked={headerFontOpen} onChange={on => { setHeaderFontOpen(on); if (!on && draft.headerFont) set({ headerFont: undefined }); }} />
                      </Row>
                      {headerFontOpen && <Row label="Header font" hint="A serif or display font over plain rows reads well" stacked>
                        <FontPicker label="Header font" unset={FONT_LABELS.headerFont[1]} value={draft.headerFont} onChange={headerFont => set({ headerFont })} />
                      </Row>}
                    </Group>
                  </>}
                  {section === "headers" && <>
                    <Group title="Colour">
                      <Row label="Header colour" hint="The column name pills on every Master table" stacked><ColorPicker label="Header colour" value={draft.headerColor} onChange={headerColor => set({ headerColor })} /></Row>
                      <Row label="Header style" hint="A tinted pill, a filled pill, or the words alone">{choice("headerStyle")}</Row>
                      <Row label="Text colour" hint="Automatic follows the header colour (white on a filled pill)" stacked>
                        <ColorPicker label="Header text colour" auto={COLOR_LABELS.headerTextColor[1]} value={draft.headerTextColor} onChange={headerTextColor => set({ headerTextColor })} />
                      </Row>
                    </Group>
                    <Group title="Text">
                      <Row label="Text size">{choice("headerSize")}</Row>
                      <Row label="Weight" hint="How heavy the letters are; Default keeps each page's own">{choice("headerWeight")}</Row>
                      <Row label="Letters" hint="Column names in capitals, or as they are written">{choice("headerCase")}</Row>
                      <Row label="Letter spacing" hint="The space between the letters">{choice("headerSpacing")}</Row>
                    </Group>
                  </>}
                  {section === "rows" && <>
                    <Group title="Text and spacing">
                      <Row label="Text size" hint="The words and numbers in every row">{choice("fontSize")}</Row>
                      <Row label="Weight" hint="Text a page made bold on purpose stays bold">{choice("rowWeight")}</Row>
                      <Row label="Text colour" hint="The plain words and numbers; status tags keep their own colours" stacked>
                        <ColorPicker label="Row text colour" auto={COLOR_LABELS.rowTextColor[1]} value={draft.rowTextColor} onChange={rowTextColor => set({ rowTextColor })} />
                      </Row>
                      <Row label="Row height">{choice("rowHeight")}</Row>
                      <Row label={SWITCHES.tabular} hint="Equal-width digits, easier to compare down a column">{toggle("tabular")}</Row>
                    </Group>
                    <Group title="Lines and shading">
                      <Row label={SWITCHES.stripes} hint="Every other row slightly shaded">{toggle("stripes")}</Row>
                      {draft.stripes && <Row label="Stripe shade" hint="Header colour tints the stripes">{choice("stripeStyle")}</Row>}
                      <Row label={SWITCHES.gridLines} hint="Lines between the columns and rows">{toggle("gridLines")}</Row>
                      <Row label={SWITCHES.hover} hint="Tints the row in the header colour; try it on the preview">{toggle("hover")}</Row>
                    </Group>
                  </>}
                  {section === "sheet" && <>
                    <Group title="Rows">
                      <Row label="Row height">{choice("rowHeight")}</Row>
                      <Row label="Text size" hint="The words and numbers in every row">{choice("fontSize")}</Row>
                    </Group>
                    <Group title="Lines and shading">
                      <Row label={SWITCHES.stripes} hint="Every other row slightly shaded">{toggle("stripes")}</Row>
                      {draft.stripes && <Row label="Stripe shade" hint="Header colour tints the stripes">{choice("stripeStyle")}</Row>}
                      <Row label={SWITCHES.gridLines} hint="Lines between the columns and rows">{toggle("gridLines")}</Row>
                      <Row label={SWITCHES.hover} hint="Tints the row in the header colour; try it on the preview">{toggle("hover")}</Row>
                    </Group>
                  </>}
                  {section === "pins" && pins && <Group title={`Columns (${pins.pinned.length} of ${pins.max} pinned)`}>
                    <div className="td-pins-note">
                      <span>{pins.shared ? "Pins apply right away, for everyone on the Master pages. They are not part of Publish." : "Pins apply right away. On this tab they are your own."}</span>
                      <button type="button" className="td-link" disabled={!pins.pinned.length} onClick={pins.onClear}><RotateCcw size={13} aria-hidden />Unpin all</button>
                    </div>
                    <div className="td-pins" role="group" aria-label="Columns to pin">
                      {pins.columns.map(column => {
                        const order = pins.pinned.indexOf(column.key);
                        const on = order >= 0;
                        const full = !on && pins.pinned.length >= pins.max;
                        return <button key={column.key} type="button" className="td-pin" aria-pressed={on} disabled={full} title={full ? `Unpin one first: at most ${pins.max} columns can be pinned` : on ? "Unpin" : "Pin"} onClick={() => pins.onToggle(column.key)}>
                          <span className="td-pin-mark" aria-hidden>{on ? order + 1 : <Pin size={11} />}</span><span className="td-pin-label">{column.label}</span>
                        </button>;
                      })}
                    </div>
                  </Group>}
                  {section === "controls" && <>
                    <Group title="Filters">
                      <Row label="Filter box size" hint="Search boxes and dropdowns above the tables">{choice("filterHeight")}</Row>
                      <Row label="Filter text size">{choice("filterText")}</Row>
                      <Row label="Corners" hint="Filters and buttons">{choice("corners")}</Row>
                    </Group>
                    <Group title="Main button">
                      <Row label="Button colour" hint="Refresh and the page's main action" stacked>
                        <ColorPicker label="Main button colour" value={draft.buttonColor} onChange={buttonColor => set({ buttonColor })}
                          extra={(draft.buttonColor || "") !== (draft.headerColor || "") && <button type="button" className="td-link" onClick={() => set({ buttonColor: draft.headerColor })}>Match the headers</button>} />
                      </Row>
                      <Row label="Button style">{choice("buttonStyle")}</Row>
                    </Group>
                  </>}
                  {section === "popup" && <div role="radiogroup" aria-label="Master pop-up layout" className="td-presets"
                    onKeyDown={event => arrowKeys(event, POPUP_LAYOUTS.map(layout => layout.value), draft.popup ?? "center", popup => set({ popup }))}>
                    {POPUP_LAYOUTS.map(layout => {
                      const on = (draft.popup ?? "center") === layout.value;
                      return <button key={layout.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="td-preset" onClick={() => set({ popup: layout.value })}>
                        <span className="td-screen" aria-hidden><ScreenTable /><PopupMock layout={layout.value} /></span>
                        <span className="td-preset-name">{layout.label}{on && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
                        <span className="td-preset-desc">{layout.description}</span>
                      </button>;
                    })}
                  </div>}
                  {section === "tabs" && <>
                    <Group title={`Tabs, in order (${draft.popupTabs ? "custom layout" : "standard layout"})`}>
                      <ol className="td-tabs">
                        <li className="td-tab">
                          <div className="td-tab-head">
                            <span className="td-tab-icon" aria-hidden><ProductTabIcon label="Overview" /></span>
                            <span className="td-row-text"><span className="td-row-label">Overview</span><span className="td-row-hint">Main product details</span></span>
                            <span className="td-tab-lock">Always first</span>
                          </div>
                        </li>
                        {tabs.map((tab, index) => {
                          const info = popupDefinitions.find(item => item.id === tab.id);
                          if (!info) return null;
                          return <li key={tab.id} className={`td-tab${tab.hidden ? " off" : ""}`}>
                            {/* The same row as Task Template's: name and buttons on one line, the Place choice under it. */}
                            <div className="td-tab-head">
                            <span className="td-tab-icon" aria-hidden><ProductTabIcon label={info.label} /></span>
                            <span className="td-row-text"><span className="td-row-label">{info.label}</span><span className="td-row-hint">{info.desc}</span></span>
                            <span className="td-tab-acts" style={{ gridTemplateColumns: "repeat(3, 30px)" }}>
                              <button type="button" className="td-icon-btn" aria-label={tab.hidden ? `Show ${info.label}` : `Hide ${info.label}`} title={tab.hidden ? "Show" : "Hide"}
                                onClick={() => editTab(tab.id, { hidden: !tab.hidden })}>{tab.hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                              <button type="button" className="td-icon-btn" aria-label={`Move ${info.label} up`} title="Move up" disabled={index === 0} onClick={() => moveTab(index, -1)}><ArrowUp size={15} /></button>
                              <button type="button" className="td-icon-btn" aria-label={`Move ${info.label} down`} title="Move down" disabled={index === tabs.length - 1} onClick={() => moveTab(index, 1)}><ArrowDown size={15} /></button>
                            </span>
                            </div>
                            <div className="td-tab-opts">
                              <span className="td-tab-opt"><small>Place</small>
                                <Segmented label={`Where ${info.label} shows`} value={tab.place}
                                  options={[{ value: "tab", label: "Own tab" }, { value: "overview", label: "In Overview" }]} onChange={place => editTab(tab.id, { place: place as MasterPopupTab["place"] })} />
                              </span>
                              <span className="td-tab-opt"><small>Name</small>
                                <input type="text" aria-label={`New name for ${info.label}`} value={tab.label ?? ""} placeholder={info.label} maxLength={60}
                                  onChange={event => editTab(tab.id, { label: event.target.value.trim() ? event.target.value : undefined })}
                                  className="h-7 w-[150px] rounded border border-dark-border bg-dark-bg px-2 text-[12px] text-dark-text outline-none" />
                              </span>
                            </div>
                          </li>;
                        })}
                      </ol>
                    </Group>
                    <div className="td-pins-note">
                      <span>Tabs a person added for themselves come after these and stay their own.</span>
                      {draft.popupTabs && <button type="button" className="td-link" onClick={() => set({ popupTabs: undefined })}><RotateCcw size={13} aria-hidden />Back to the standard tabs</button>}
                    </div>
                  </>}
                  {section === "board" && <Group title="Cards and columns">
                    <Row label="Columns are" hint="One column for each of these">
                      <Segmented label="Columns are" value={bl.groupBy} options={[{ value: "health", label: "Audit status" }, { value: "fix", label: "Fix status" }, ...(adapter.board.groups.length ? [{ value: "group", label: "Group" }] : []), { value: "owner", label: "Owner" }]} onChange={value => setB({ groupBy: value as BoardGroupBy })} />
                    </Row>
                    <Row label="Card spacing" hint="Room inside each card">
                      <Segmented label="Card spacing" value={bl.density} options={[{ value: "compact", label: "Compact" }, { value: "normal", label: "Normal" }, { value: "roomy", label: "Roomy" }]} onChange={value => setB({ density: value as BoardLook["density"] })} />
                    </Row>
                    <Row label="Card edge" hint="A strip in the colour of the record's audit status"><Toggle label="Card edge" checked={bl.edge} onChange={edge => setB({ edge })} /></Row>
                    <Row label="Hide empty columns" hint="Leave out columns with no cards"><Toggle label="Hide empty columns" checked={bl.hideEmpty} onChange={hideEmpty => setB({ hideEmpty })} /></Row>
                  </Group>}
                  {section === "card" && <>
                    <Group title="Shown on every card">
                      {CARD_FIELDS.map(([key, label, hint]) => <Row key={key} label={label} hint={hint}><Toggle label={label} checked={Boolean(bl[key as keyof typeof bl])} onChange={on => setB({ [key]: on } as BoardLook)} /></Row>)}
                    </Group>
                    <Group title={`Numbers on each card · up to ${MAX_NUMBERS}`}>
                      <Row label={bl.numbers.length ? `${bl.numbers.length} picked` : "The first few"} hint="None picked shows the page's first few numbers" stacked>
                        <div className="flex flex-wrap gap-1.5">
                          {adapter.board.numbers.map(n => {
                            const on = bl.numbers.includes(n.key);
                            return <button key={n.key} type="button" aria-pressed={on} disabled={!on && bl.numbers.length >= MAX_NUMBERS} onClick={() => toggleBoardNumber(n.key)}
                              className={`rounded-full border px-2.5 py-1 text-[14px] disabled:opacity-40 ${on ? "border-indigo-500 bg-indigo-500/10 font-semibold" : "border-dark-border"}`}>{n.label}</button>;
                          })}
                        </div>
                      </Row>
                      {bl.numbers.length > 0 && <button type="button" className="td-link" onClick={() => setB({ numbers: [] })}><RotateCcw size={13} aria-hidden />Use the first few automatically</button>}
                    </Group>
                  </>}
                  {section === "status" && <Group title="Audit-status columns">
                    {(["problem", "attention", "good", "idle"] as HealthKey[]).map(k => {
                      const cur = boardDraft.statuses?.[k] ?? {};
                      return <Row key={k} label={STATUS_NAMES[k]} hint="Column name and colour" stacked>
                        <div className="flex items-center gap-2">
                          <input value={cur.label ?? ""} onChange={e => setBoardStatus(k, { label: e.target.value })} placeholder={STATUS_NAMES[k]} aria-label={`${STATUS_NAMES[k]} name`} className="input-field h-8 min-w-0 flex-1 text-[15px]" />
                          <input type="color" value={cur.color || HEALTH_COLOR[k]} onChange={e => setBoardStatus(k, { color: e.target.value })} aria-label={`${STATUS_NAMES[k]} colour`} className="h-8 w-10 cursor-pointer rounded border border-dark-border bg-transparent" />
                          {cur.color && <button type="button" className="td-link" onClick={() => setBoardStatus(k, { color: "" })}>Default colour</button>}
                        </div>
                      </Row>;
                    })}
                  </Group>}
                  {section === "overview" && <Group title="Parts of the Overview">
                    {MASTER_POPUP_PARTS.map(part => <Row key={part.key} label={part.label} hint={part.hint}>
                      <Toggle label={part.label} checked={draft.popupParts?.[part.key] !== false} onChange={on => setPart(part.key, on)} />
                    </Row>)}
                  </Group>}
                </>}
              </div>

              <aside className="td-preview-pane" aria-label="Preview">
                <div className="td-preview-head">
                  <div className="min-w-0">
                    <div className="td-row-label">{comparing ? `The ${SUBJECT} now` : "Preview"}</div>
                    <div className="td-row-hint">{comparing ? "Let go to see your changes again" : section === "pins" && pins && step === "edit" ? "The table's first columns, with your pins" : popupSection && step === "edit" ? "The product pop-up, with your changes" : shownPreview === "board" ? "This page's real rows, with your changes" : "A sample sheet, with your changes"}</div>
                  </div>
                  <div className="td-preview-tools">
                    {step === "edit" && <Segmented label="Preview" value={shownPreview} options={[{ value: "table", label: "Sheet" }, { value: "board", label: "Board" }]} onChange={value => setPreviewKind(value as "table" | "board")} />}
                    {dirty && <button type="button" className="td-compare" aria-pressed={comparing} title={`Hold to see the ${SUBJECT} as they are now`}
                      onPointerDown={() => setComparing(true)} onPointerUp={() => setComparing(false)} onPointerLeave={() => comparing && setComparing(false)} onPointerCancel={() => setComparing(false)}
                      onKeyDown={event => { if ((event.key === " " || event.key === "Enter") && !event.repeat) { event.preventDefault(); setComparing(true); } }}
                      onKeyUp={event => { if (event.key === " " || event.key === "Enter") setComparing(false); }} onBlur={() => comparing && setComparing(false)}>
                      <Eye size={14} aria-hidden />Hold to compare
                    </button>}
                  </div>
                </div>
                <div className="td-preview">{shownPreview === "board" ? <BoardFit>{adapter.board.preview(comparing ? adapter.board.saved : boardDraft)}</BoardFit> : section === "pins" && pins && step === "edit" ? <PinPreview look={shown} pins={pins} /> : <SampleTable look={shown} />}{popupSection && step === "edit" && <PopupMock layout={shown.popup ?? "center"}
                  tabs={["Overview", ...masterPopupTabs(shown.popupTabs).filter(tab => !tab.hidden && tab.place === "tab").map(tab => popupTabLabel(tab.id))]}
                  blocks={[...MASTER_POPUP_PARTS.filter(part => shown.popupParts?.[part.key] !== false).map(part => part.label), ...masterPopupTabs(shown.popupTabs).filter(tab => !tab.hidden && tab.place === "overview").map(tab => popupTabLabel(tab.id))]} />}</div>
              </aside>
            </div>
          </div>
        </div>
      </div>
    </div>
  </WorkPopup>;
}
