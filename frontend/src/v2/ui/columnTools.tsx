/**
 * Column tools from the old template, shared by every v2 table and overview:
 * rename a column, colour its header or its values, and filter it by a range
 * (numbers) or by text. Also the "overview pins": numbers switched on from the
 * pop-up's Analytics tab to show on the page's Main overview ("first") or the
 * pop-up's Overview ("second"), with the same rename and colour controls.
 */
import { Filter, Palette, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useGetLookQuery, useSaveLookMutation } from "../api/v2Api";
import { useV2Access } from "../access/useV2Access";
import type { ColumnLook, FieldDef, FieldValue, PageLook } from "../types";
import { Delta } from "./Delta";
import { formatValue } from "./format";

export type ColumnFilter = {
  min?: number; max?: number; text?: string;
  /** Dates: a from / to range, written as YYYY-MM-DD. */
  from?: string; to?: string;
  /** Pick-list: only these values (blank is "" in the list). */
  any?: string[];
};

/** Which filter a column gets: a date range, a number range, a tick-list or a search box. */
export type FilterKind = "text" | "number" | "date" | "choice";
export const filterKindOf = (f?: FieldDef): FilterKind =>
  f && NUMERIC.has(f.type) ? "number" : f?.type === "date" ? "date" : f?.type === "status" ? "choice" : "text";
export type OverviewSlot = "first" | "second" | "third";
/** The three overviews: the page's Main overview, the pop-up's Overview, and the pop-up's Subtasks. */
export const OVERVIEW_SLOTS: { slot: OverviewSlot; label: string; title: string }[] = [
  { slot: "first", label: "1st", title: "the page's Main overview" },
  { slot: "second", label: "2nd", title: "this pop-up's Overview" },
  { slot: "third", label: "3rd", title: "this pop-up's Subtasks" },
];
type Pins = NonNullable<PageLook["overviewPins"]>;
// The latest pins per page, changed at once on every click, so quick clicks on
// different switches build on each other instead of the last save winning.
const latestPins: Record<string, { pins: Pins; at: string }> = {};

const NUMERIC = new Set(["number", "percent", "currency"]);
export const isNumberField = (f?: FieldDef) => Boolean(f && NUMERIC.has(f.type));

/** Does a value pass a column filter? Blank values never pass an active filter. */
export function passesFilter(value: FieldValue, filter: ColumnFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.any) return filter.any.includes(String(value ?? ""));
  if (filter.from || filter.to) {
    const on = String(value ?? "").slice(0, 10);
    if (!on) return false;
    return (!filter.from || on >= filter.from) && (!filter.to || on <= filter.to);
  }
  if (filter.text) return String(value ?? "").toLowerCase().includes(filter.text.toLowerCase());
  if (filter.min === undefined && filter.max === undefined) return true;
  if (typeof value !== "number") return false;
  return (filter.min === undefined || value >= filter.min) && (filter.max === undefined || value <= filter.max);
}

export const filterActive = (f?: ColumnFilter) => Boolean(f && (f.text || f.min !== undefined || f.max !== undefined || f.from || f.to || f.any?.length));

/** How a value looks once the team picked a colour for the whole column. */
export function ValueColor({ look, children }: { look?: ColumnLook; children: ReactNode }) {
  if (!look?.valueColor) return <>{children}</>;
  if (look.valueStyle === "pill")
    return (
      <span className="inline-flex whitespace-nowrap rounded-full px-2 py-0.5 font-semibold" style={{ backgroundColor: `${look.valueColor}22`, color: look.valueColor }}>
        {children}
      </span>
    );
  return <span className="font-semibold" style={{ color: look.valueColor }}>{children}</span>;
}

function Overlay({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-[10070] grid place-items-center bg-slate-900/40 p-4" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>,
    document.body,
  );
}

/** Rename a column and colour its header or values, like the old template's "Stock colors". */
export function ColumnLookDialog({ title, defaultLabel, look, onSave, onClose }: { title: string; defaultLabel: string; look?: ColumnLook; onSave: (patch: ColumnLook) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(look?.label ?? defaultLabel);
  const [target, setTarget] = useState<"values" | "header">("values");
  const [style, setStyle] = useState<"pill" | "text">(look?.valueStyle ?? "text");
  const [color, setColor] = useState((target === "header" ? look?.color : look?.valueColor) ?? "#059668");
  const [error, setError] = useState("");
  useEffect(() => {
    setColor((target === "header" ? look?.color : look?.valueColor) ?? "#059668");
  }, [target, look?.color, look?.valueColor]);
  const save = async (patch: ColumnLook) => {
    setError("");
    try {
      await onSave(patch);
    } catch {
      setError("Could not save. You may not have edit rights on this page.");
    }
  };
  const hex = /^#[0-9a-fA-F]{6}$/.test(color);
  return (
    <Overlay onClose={onClose}>
      <div role="dialog" aria-label={`${title} colors`} className="w-[340px] rounded-2xl border border-dark-border bg-dark-bg2 p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[17px] font-semibold text-dark-text">{title} colors</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-dark-text3 hover:text-dark-text"><X size={16} /></button>
        </div>
        <label className="block text-[15px] text-dark-text2">Header name</label>
        <input value={name} onChange={(e) => setName(e.target.value)} className="input-field mt-1 h-9 w-full text-[15px]" />
        <div className="mt-2 flex items-center justify-between">
          <button type="button" onClick={() => { setName(defaultLabel); void save({ label: undefined }); }} className="text-[15px] text-dark-text3 hover:text-dark-text">Reset name</button>
          <button type="button" disabled={!name.trim() || name === (look?.label ?? defaultLabel)} onClick={() => void save({ label: name.trim() === defaultLabel ? undefined : name.trim() })} className="btn-primary h-8 disabled:opacity-40">Save name</button>
        </div>
        <hr className="my-4 border-dark-border" />
        <label className="block text-[15px] text-dark-text2">Apply to</label>
        <select value={target} onChange={(e) => setTarget(e.target.value as "values" | "header")} className="input-field mt-1 h-9 w-full text-[15px]">
          <option value="values">All values in this column</option>
          <option value="header">The header</option>
        </select>
        {target === "values" && (
          <div className="mt-2 flex gap-2">
            {(["pill", "text"] as const).map((s) => (
              <button key={s} type="button" onClick={() => setStyle(s)} className={`h-8 rounded-lg border px-3 text-[15px] ${style === s ? "border-dark-accent text-dark-text" : "border-dark-border text-dark-text2"}`}>
                {s === "pill" ? "Pill background" : "Text / digits"}
              </button>
            ))}
          </div>
        )}
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-dark-border p-2">
          <input type="color" value={hex ? color : "#059668"} onChange={(e) => setColor(e.target.value)} aria-label="Pick a colour" className="h-9 w-12 cursor-pointer rounded border-0 bg-transparent" />
          <span className="text-[13px] font-semibold text-dark-text3">HEX</span>
          <input value={color} onChange={(e) => setColor(e.target.value)} className="input-field h-8 flex-1 font-mono text-[15px]" />
        </div>
        {error && <p role="alert" className="mt-2 text-[15px] text-red-500">{error}</p>}
        <div className="mt-4 flex justify-between">
          <button type="button" onClick={() => void save(target === "header" ? { color: undefined } : { valueColor: undefined, valueStyle: undefined })} className="btn-secondary h-9">Clear colour</button>
          <button
            type="button"
            disabled={!hex}
            onClick={() => void save(target === "header" ? { color } : { valueColor: color, valueStyle: style }).then(onClose)}
            className="btn-primary h-9 disabled:opacity-40"
          >
            Done
          </button>
        </div>
      </div>
    </Overlay>
  );
}

/** Range filter for a number column, or a "contains" filter for text. */
export function FilterPopover({ title, kind, choices = [], value, onApply, onClose, anchor }: {
  title: string;
  /** Date columns get a date range, number columns a number range, status-like columns a tick-list. */
  kind: FilterKind;
  /** The values actually in the column, for a tick-list. */
  choices?: string[];
  value?: ColumnFilter; onApply: (f: ColumnFilter | undefined) => void; onClose: () => void; anchor: DOMRect | null;
}) {
  const [min, setMin] = useState(value?.min?.toString() ?? "");
  const [max, setMax] = useState(value?.max?.toString() ?? "");
  const [from, setFrom] = useState(value?.from ?? "");
  const [to, setTo] = useState(value?.to ?? "");
  const [text, setText] = useState(value?.text ?? "");
  const [picked, setPicked] = useState<string[]>(value?.any ?? []);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);
  const build = (): ColumnFilter =>
    kind === "number" ? { min: min.trim() === "" ? undefined : Number(min), max: max.trim() === "" ? undefined : Number(max) }
    : kind === "date" ? { from: from || undefined, to: to || undefined }
    : kind === "choice" ? { any: picked.length ? picked : undefined }
    : { text: text.trim() || undefined };
  const apply = (f: ColumnFilter = build()) => {
    onApply(filterActive(f) ? f : undefined);
    onClose();
  };
  // Dates people ask for by name, so nobody has to work out the numbers.
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const plus = (days: number) => new Date(Date.now() + days * 86_400_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const quick: { label: string; f: ColumnFilter }[] = [
    { label: "Today", f: { from: today, to: today } },
    { label: "Next 7 days", f: { from: today, to: plus(7) } },
    { label: "Overdue", f: { to: plus(-1) } },
    { label: "Last 30 days", f: { from: plus(-30), to: today } },
  ];
  const head = kind === "number" ? "range" : kind === "date" ? "dates" : kind === "choice" ? "– pick" : "filter";
  const top = anchor ? Math.min(anchor.bottom + 6, window.innerHeight - 300) : 120;
  const left = anchor ? Math.min(anchor.left, window.innerWidth - 290) : 120;
  const note = kind === "number" ? "Includes both limits. Leave either blank for no limit."
    : kind === "date" ? "Includes both days. Leave either blank for no limit."
    : kind === "choice" ? "Nothing ticked shows everything."
    : "Shows rows whose value contains this text.";
  return createPortal(
    <div ref={ref} role="dialog" aria-label={`${title} filter`} className="fixed z-[10070] w-[280px] rounded-xl border border-dark-border bg-dark-bg2 p-4 text-left normal-case shadow-2xl" style={{ top, left }} onClick={(e) => e.stopPropagation()}>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[15px] font-semibold tracking-normal text-dark-text">{title} {head}</h4>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-dark-text3 hover:text-dark-text"><X size={14} /></button>
      </div>

      {kind === "number" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[15px] font-normal tracking-normal text-dark-text2">From<input autoFocus type="number" value={min} onChange={(e) => setMin(e.target.value)} placeholder="No minimum" className="input-field mt-1 h-9 w-full text-[15px]" /></label>
          <label className="text-[15px] font-normal tracking-normal text-dark-text2">To<input type="number" value={max} onChange={(e) => setMax(e.target.value)} placeholder="No maximum" className="input-field mt-1 h-9 w-full text-[15px]" /></label>
        </div>
      )}

      {kind === "date" && (
        <>
          <div className="mb-2 flex flex-wrap gap-1">
            {quick.map((q) => (
              <button key={q.label} type="button" onClick={() => apply(q.f)} className="rounded-full border border-dark-border px-2 py-0.5 text-[13px] font-semibold tracking-normal text-dark-text2 hover:border-dark-accent hover:text-dark-accent">{q.label}</button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[15px] font-normal tracking-normal text-dark-text2">From<input autoFocus type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-field mt-1 h-9 w-full text-[15px]" /></label>
            <label className="text-[15px] font-normal tracking-normal text-dark-text2">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-field mt-1 h-9 w-full text-[15px]" /></label>
          </div>
        </>
      )}

      {kind === "choice" && (
        <div className="max-h-56 space-y-1 overflow-y-auto">
          {choices.length === 0 && <p className="text-[15px] font-normal tracking-normal text-dark-text3">Nothing to pick yet.</p>}
          {choices.map((c) => (
            <label key={c} className="flex items-center gap-2 text-[15px] font-normal tracking-normal text-dark-text2">
              <input type="checkbox" checked={picked.includes(c)} onChange={(e) => setPicked(e.target.checked ? [...picked, c] : picked.filter((x) => x !== c))} />
              {c === "" ? <span className="text-dark-text3">(blank)</span> : c}
            </label>
          ))}
        </div>
      )}

      {kind === "text" && (
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && apply()} placeholder="Contains…" className="input-field h-9 w-full text-[15px]" />
      )}

      <p className="mt-2 text-[13px] font-normal tracking-normal text-dark-text3">{note}</p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={() => { onApply(undefined); onClose(); }} className="btn-secondary h-8">Clear</button>
        <button type="button" onClick={() => apply()} className="btn-primary h-8">Apply</button>
      </div>
    </div>,
    document.body,
  );
}

/** Small header buttons: colours/rename and filter. */
export function HeaderTools({ field, label, look, filter, kind, choices, onLook, onFilter }: {
  field?: FieldDef; label: string; look?: ColumnLook; filter?: ColumnFilter;
  /** Overrides what the field type would give (e.g. a text column of set answers). */
  kind?: FilterKind; choices?: string[];
  onLook?: (patch: ColumnLook) => Promise<unknown>; onFilter?: (f: ColumnFilter | undefined) => void;
}) {
  const [dialog, setDialog] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const btn = "rounded p-0.5 text-dark-text3/70 hover:bg-dark-bg3 hover:text-dark-text";
  return (
    <span className="inline-flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
      {onLook && (
        <button type="button" onClick={() => setDialog(true)} className={btn} title="Rename or colour this column" aria-label={`Colours for ${label}`}>
          <Palette size={12} />
        </button>
      )}
      {onFilter && field && field.type !== "image" && (
        <button type="button" onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())} className={`${btn} ${filterActive(filter) ? "bg-dark-accent/15 text-dark-accent" : ""}`} title="Filter this column" aria-label={`Filter ${label}`}>
          <Filter size={12} />
        </button>
      )}
      {dialog && onLook && <ColumnLookDialog title={label} defaultLabel={field?.label ?? label} look={look} onSave={onLook} onClose={() => setDialog(false)} />}
      {anchor && onFilter && <FilterPopover title={label} kind={kind ?? filterKindOf(field)} choices={choices} value={filter} onApply={onFilter} onClose={() => setAnchor(null)} anchor={anchor} />}
    </span>
  );
}

/** Saves one column's look into the page's own settings. */
export function useColumnLookSaver(page: string) {
  const { data } = useGetLookQuery(page);
  const [save] = useSaveLookMutation();
  return (key: string, patch: ColumnLook) => {
    const current: PageLook = data ?? {};
    const { _updated_at, _updated_by, ...rest } = current;
    const col = { ...(rest.columns?.[key] ?? {}), ...patch };
    for (const k of Object.keys(col) as (keyof ColumnLook)[]) if (col[k] === undefined) delete col[k];
    return save({ page, data: { ...rest, columns: { ...(rest.columns ?? {}), [key]: col } } }).unwrap();
  };
}

/** The numbers switched on for the first / second overview of a page. */
export function useOverviewPins(page: string, skip = false) {
  const { data } = useGetLookQuery(page, { skip });
  const [save, { isLoading }] = useSaveLookMutation();
  const access = useV2Access();
  const [, rerender] = useState(0);
  const serverAt = String(data?._updated_at ?? "");
  const cached = latestPins[page];
  // Take the server's pins when they are new; keep our own clicks while a save is on its way.
  if (data && (!cached || (cached.at !== serverAt && !cached.at.startsWith("local:")))) latestPins[page] = { pins: data.overviewPins ?? {}, at: serverAt };
  const pins: Pins = latestPins[page]?.pins ?? data?.overviewPins ?? {};
  const canEdit = access.ready ? access.canEdit(page) : false;
  const change = (key: keyof Pins, id: string) => {
    const current = latestPins[page]?.pins ?? pins;
    const list = current[key] ?? [];
    const next: Pins = { ...current, [key]: list.includes(id) ? list.filter((k) => k !== id) : [...list, id] };
    latestPins[page] = { pins: next, at: `local:${Date.now()}` };
    rerender((n) => n + 1);
    const { _updated_at, _updated_by, ...rest } = data ?? {};
    return save({ page, data: { ...rest, overviewPins: next } })
      .unwrap()
      .then((r) => {
        if (latestPins[page]?.pins === next) latestPins[page] = { pins: next, at: String((r as { _updated_at?: string } | undefined)?._updated_at ?? "") };
      });
  };
  const toggle = (slot: OverviewSlot, key: string) => change(slot, key);
  // A whole pop-up tab can be brought to an overview too.
  const toggleTab = (slot: OverviewSlot, tabId: string) => change(`${slot}Tabs` as keyof Pins, tabId);
  return {
    first: pins.first ?? [], second: pins.second ?? [], third: pins.third ?? [],
    firstTabs: pins.firstTabs ?? [], secondTabs: pins.secondTabs ?? [], thirdTabs: pins.thirdTabs ?? [],
    toggle, toggleTab, canEdit, saving: isLoading,
  };
}

/** 1st / 2nd / 3rd switches; any number of them can be on at once. */
export function SlotChips({ isOn, onToggle, canEdit, what }: { isOn: (slot: OverviewSlot) => boolean; onToggle: (slot: OverviewSlot) => Promise<unknown>; canEdit: boolean; what: string }) {
  const [error, setError] = useState("");
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {OVERVIEW_SLOTS.map(({ slot, label, title }) => {
        const on = isOn(slot);
        return (
          <button
            key={slot}
            type="button"
            disabled={!canEdit}
            onClick={() => void onToggle(slot).then(() => setError("")).catch(() => setError("Could not save"))}
            aria-pressed={on}
            title={canEdit ? `${on ? "Remove" : "Show"} ${what} ${on ? "from" : "on"} ${title}` : "You need edit rights on this page"}
            className={`h-6 min-w-[34px] rounded-full border px-2 text-[13px] font-bold disabled:cursor-not-allowed disabled:opacity-50 ${on ? "border-indigo-500 bg-indigo-500 text-white" : "border-dark-border bg-transparent text-dark-text3 hover:border-indigo-400 hover:text-dark-text"}`}
          >
            {label}
          </button>
        );
      })}
      {error && <span className="text-[13px] text-red-500">{error}</span>}
    </span>
  );
}

/** The 1st / 2nd / 3rd switches on each Analytics number. */
export function OverviewSwitches({ page, fieldKey }: { page: string; fieldKey: string }) {
  const pins = useOverviewPins(page);
  return <SlotChips isOn={(slot) => pins[slot].includes(fieldKey)} onToggle={(slot) => pins.toggle(slot, fieldKey)} canEdit={pins.canEdit} what="this number" />;
}

/** Cards for the pinned numbers, with rename / colour on each card. */
export function PinnedCards({ keys, fields, valueOf, prevOf, look, onLook, onUnpin, hint, periodLabel, layout = "board" }: {
  keys: string[];
  fields: FieldDef[];
  valueOf: (f: FieldDef) => FieldValue;
  prevOf?: (f: FieldDef) => FieldValue;
  look?: PageLook;
  onLook?: (key: string, patch: ColumnLook) => Promise<unknown>;
  onUnpin?: (key: string) => void;
  hint?: (f: FieldDef) => string | undefined;
  periodLabel?: string;
  /** Sheet = one row per number, Board = cards, Audit = rows that open to show the details. */
  layout?: "sheet" | "board" | "audit";
}) {
  const [editing, setEditing] = useState<FieldDef | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const list = keys.map((k) => fields.find((f) => f.key === k)).filter((f): f is FieldDef => Boolean(f));
  if (!list.length) return null;
  const dialog = editing && onLook && <ColumnLookDialog title={look?.columns?.[editing.key]?.label || editing.label} defaultLabel={editing.label} look={look?.columns?.[editing.key]} onSave={(p) => onLook(editing.key, p)} onClose={() => setEditing(null)} />;
  const tools = (f: FieldDef) => (
    <span className="flex gap-0.5">
      {onLook && <button type="button" onClick={(e) => { e.stopPropagation(); setEditing(f); }} className="rounded p-0.5 text-dark-text3 hover:text-dark-text" aria-label={`Colours for ${f.label}`}><Palette size={12} /></button>}
      {onUnpin && <button type="button" onClick={(e) => { e.stopPropagation(); onUnpin(f.key); }} className="rounded p-0.5 text-dark-text3 hover:text-red-500" aria-label={`Remove ${f.label}`}><X size={12} /></button>}
    </span>
  );
  if (layout !== "board")
    return (
      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        {list.map((f) => {
          const col = look?.columns?.[f.key];
          const isOpen = layout === "audit" && opened === f.key;
          return (
            <div key={f.key} className="border-t border-dark-border/70 first:border-t-0">
              <div onClick={() => layout === "audit" && setOpened(isOpen ? null : f.key)} className={`flex items-center gap-3 px-4 py-2 ${layout === "audit" ? "cursor-pointer hover:bg-dark-bg3/60" : ""}`}>
                <span className="flex-1 truncate text-[15px] text-dark-text2" style={col?.color ? { color: col.color } : undefined}>{col?.label || f.label}</span>
                <span className="text-[15px] font-semibold tabular-nums text-dark-text"><ValueColor look={col}>{formatValue(f.type, valueOf(f))}</ValueColor></span>
                {prevOf && <span className="w-28 text-right"><Delta fieldKey={f.key} type={f.type} now={valueOf(f)} prev={prevOf(f)} periodLabel={periodLabel} compact /></span>}
                {tools(f)}
              </div>
              {isOpen && (
                <div className="bg-dark-bg/60 px-6 py-2 text-[15px] text-dark-text2">
                  <div>Now: <b>{formatValue(f.type, valueOf(f))}</b>{prevOf ? <> · Before: <b>{formatValue(f.type, prevOf(f))}</b></> : null}</div>
                  <div className="text-dark-text3">{hint?.(f) ?? f.description ?? ""}</div>
                </div>
              )}
            </div>
          );
        })}
        {dialog}
      </div>
    );
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
      {list.map((f) => {
        const col = look?.columns?.[f.key];
        const v = valueOf(f);
        return (
          <article key={f.key} className="group relative min-w-0 rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3" title={hint?.(f) ?? f.description ?? undefined} style={col?.color ? { borderTopColor: col.color, borderTopWidth: 3 } : undefined}>
            <div className="flex items-center gap-1">
              <div className="truncate text-[13px] font-bold uppercase tracking-wide text-dark-text3" style={col?.color ? { color: col.color } : undefined}>{col?.label || f.label}</div>
              <span className="ml-auto flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                {onLook && <button type="button" onClick={() => setEditing(f)} className="rounded p-0.5 text-dark-text3 hover:text-dark-text" aria-label={`Colours for ${f.label}`}><Palette size={12} /></button>}
                {onUnpin && <button type="button" onClick={() => onUnpin(f.key)} className="rounded p-0.5 text-dark-text3 hover:text-red-500" aria-label={`Remove ${f.label}`}><X size={12} /></button>}
              </span>
            </div>
            <div className="mt-2 truncate text-xl font-bold tabular-nums text-dark-text">
              <ValueColor look={col}>{formatValue(f.type, v, { compact: true })}</ValueColor>
            </div>
            {prevOf && (
              <div className="mt-1 h-4">
                <Delta fieldKey={f.key} type={f.type} now={v} prev={prevOf(f)} periodLabel={periodLabel} />
              </div>
            )}
          </article>
        );
      })}
      {dialog}
    </div>
  );
}

/** Sheet / Board / Audit for an overview's pinned numbers, remembered in this browser. */
export function useOverviewLayout(key: string): ["sheet" | "board" | "audit", (v: "sheet" | "board" | "audit") => void] {
  const [v, setV] = useState<"sheet" | "board" | "audit">(() => {
    try {
      const s = localStorage.getItem(key);
      return s === "sheet" || s === "audit" ? s : "board";
    } catch {
      return "board";
    }
  });
  return [v, (next) => { setV(next); try { localStorage.setItem(key, next); } catch { /* private mode */ } }];
}

/** A page-level value for a field: the server's total when there is one, else the sum or average of the rows shown. */
export function pageValue(f: FieldDef, totals: Record<string, unknown>, rows: { fields: Record<string, FieldValue> }[]): { value: FieldValue; how: string } {
  const t = totals[f.key];
  if (typeof t === "number") return { value: t, how: "All rows matching the filters" };
  const nums = rows.map((r) => r.fields[f.key]).filter((x): x is number => typeof x === "number");
  if (!nums.length) return { value: null, how: "No values on this page" };
  const sum = nums.reduce((a, b) => a + b, 0);
  if (f.summary === "sum") return { value: sum, how: `Total of the ${nums.length} rows shown` };
  return { value: Math.round((sum / nums.length) * 100) / 100, how: `Average of the ${nums.length} rows shown` };
}
