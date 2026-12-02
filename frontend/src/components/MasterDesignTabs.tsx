import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, Palette, Pencil, Plus, Trash2, X } from "lucide-react";
import type { FiltersColumnsConfig } from "./custom-pages/Filters";
import { moveColumn, orderedColumns, usePanelColumnsContext } from "./panelColumns/PanelColumnControls";
import { hasChoices, PANEL_COLUMN_TYPE_HINTS as COLUMN_TYPE_HINTS, PANEL_COLUMN_TYPE_LABELS, type PanelColumnType } from "./panelColumns/usePanelColumns";

const COLUMN_TYPE_ORDER: PanelColumnType[] = ["dropdown", "select", "radio", "checkbox", "toggle", "text", "number", "date"];
import type { ColumnColors } from "../lib/columnColors";
import { saveMasterShared, useMasterShared, type MasterFilters } from "../lib/masterShared";
import { PRODUCT_SHARE_COLUMNS, PRODUCT_SHARE_FILTERS, type MasterProductShare } from "../lib/masterProductFields";

export const designField = "h-9 w-full rounded-lg border border-dark-border bg-dark-bg px-3 text-[12px] text-dark-text placeholder:text-dark-text3 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20";
const iconButton = "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text disabled:opacity-30 disabled:hover:bg-transparent";
const primary = "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 text-[12px] font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:opacity-50";

export function Card({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-sm">
    <div className="mb-3 flex items-start justify-between gap-3">
      <div><h3 className="text-[13px] font-semibold text-dark-text">{title}</h3>{description && <p className="mt-0.5 text-[11px] leading-relaxed text-dark-text3">{description}</p>}</div>
      {action}
    </div>
    {children}
  </section>;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-40 ${checked ? "bg-indigo-600" : "bg-dark-border"}`}>
    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} />
  </button>;
}

function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-dark-border px-4 py-6 text-center">
    <p className="max-w-sm text-[12px] text-dark-text3">{children}</p>{action}
  </div>;
}

/** Chip editor for dropdown choices ("pills"). */
function PillEditor({ options, onChange, disabled }: { options: string[]; onChange: (options: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = draft.split(",").map(item => item.trim()).filter(Boolean).filter(item => !options.some(option => option.toLowerCase() === item.toLowerCase()));
    if (next.length) onChange([...options, ...next]);
    setDraft("");
  };
  return <div className="space-y-2.5">
    <div className="flex min-h-[28px] flex-wrap gap-1.5">
      {options.length === 0 && <span className="text-[11px] text-dark-text3">No pills yet — add the first one below.</span>}
      {options.map(option => <span key={option} className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/10 py-1 pl-3 pr-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-200">
        {option}
        {!disabled && <button type="button" aria-label={`Remove ${option}`} onClick={() => onChange(options.filter(item => item !== option))} className="rounded-full p-0.5 hover:bg-indigo-500/20"><X size={11} /></button>}
      </span>)}
    </div>
    {!disabled && <div className="flex gap-2">
      <input value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }}
        placeholder="Type a pill, Enter to add (commas for several)" aria-label="New pill" className={designField} />
      <button type="button" disabled={!draft.trim()} onClick={add} className={primary}><Plus size={13} />Add</button>
    </div>}
  </div>;
}

/** Which of Master Template's own product columns / filters also show on the linked pages whose rows are product styles. */
function ProductShareCard({ kind }: { kind: "columns" | "filters" }) {
  const shared = useMasterShared();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const share = (shared.values["master.productColumns"]?.value as MasterProductShare | undefined) || {};
  const on = new Set(share[kind] || []);
  const items = kind === "columns" ? PRODUCT_SHARE_COLUMNS : PRODUCT_SHARE_FILTERS;
  const toggle = async (key: string, value: boolean) => {
    setBusy(true); setError("");
    // Keep the catalog's order, so columns show in the same order as on Master Template.
    const next = items.map(item => item.key).filter(item => item === key ? value : on.has(item));
    try { await saveMasterShared("master.productColumns", { ...share, [kind]: next }); }
    catch (e: any) { setError(e?.message || "Could not save"); }
    finally { setBusy(false); }
  };
  return <Card title={kind === "columns" ? "Product columns on linked pages" : "Product filters on linked pages"}
    description={kind === "columns"
      ? "Show Master Template's product data on other linked pages. It appears on pages whose rows are product styles (Listing, Returns, Preorder, Out of Stock), matched by style number."
      : "Show these Master Template filters above the table on linked pages whose rows are product styles."}>
    {error && <div role="alert" className="mb-2 text-[12px] text-red-500">{error}</div>}
    <ul className="grid gap-2 sm:grid-cols-2">
      {items.map(item => <li key={item.key} className="flex items-center justify-between gap-3 rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
        <span className="text-[12px] font-medium text-dark-text">{item.label}</span>
        <Switch checked={on.has(item.key)} disabled={busy || !shared.canEdit} label={`Show ${item.label} on linked pages`} onChange={value => void toggle(item.key, value)} />
      </li>)}
    </ul>
  </Card>;
}

/* ───────────── Columns ───────────── */

export function ColumnsTab({ native, onRenameNative }: { native?: FiltersColumnsConfig; onRenameNative?: (label: string, next: string) => void }) {
  const context = usePanelColumnsContext();
  const [name, setName] = useState("");
  const [type, setType] = useState<PanelColumnType>("dropdown");
  const [pills, setPills] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  if (!context && !native) return <Empty>This view has no editable columns. Switch to the main Master Products view.</Empty>;

  const custom = context ? orderedColumns(context).filter(column => column.custom) : [];
  const labelFor = (id: string, fallback: string) => context?.columnStyles?.[id]?.label || fallback;
  const nativeLabels = native?.columns || [];
  const nativeVisible = (label: string) => Array.isArray(native?.visibleColumns) ? native!.visibleColumns.includes(label) : (native?.visibleColumns as Record<string, boolean> | undefined)?.[label] !== false;
  const allNames = [...nativeLabels, ...custom.map(column => labelFor(column.id, column.label))].map(item => item.toLowerCase());
  const canAdd = Boolean(context?.allowCustom && context.canEdit);

  const add = async () => {
    const label = name.trim();
    if (!context || !label) return;
    if (allNames.includes(label.toLowerCase())) { setError("A column with this name already exists"); return; }
    setBusy(true); setError("");
    try {
      const created = await context.addColumn({ label, type, options: hasChoices(type) ? pills : undefined });
      if (!created) throw new Error(context.persistenceError || "Could not add the column");
      setName(""); setPills([]);
    } catch (e: any) { setError(e?.message || "Could not add the column"); }
    finally { setBusy(false); }
  };
  const rename = async (key: string, isNative: boolean) => {
    const value = renaming?.value.trim();
    if (!value) return;
    setBusy(true); setError("");
    try { if (isNative) onRenameNative?.(key, value); else await context?.renameColumn(key, value); setRenaming(null); }
    catch (e: any) { setError(e?.message || "Could not rename"); }
    finally { setBusy(false); }
  };
  const renameRow = (key: string, isNative: boolean, label: string) => <>
    <input autoFocus value={renaming!.value} onChange={event => setRenaming({ key, value: event.target.value })}
      onKeyDown={event => { if (event.key === "Enter") void rename(key, isNative); if (event.key === "Escape") setRenaming(null); }} aria-label={`New name for ${label}`} className={`${designField} h-8`} />
    <button type="button" className={iconButton} aria-label="Save name" onClick={() => void rename(key, isNative)}><Check size={14} /></button>
    <button type="button" className={iconButton} aria-label="Cancel rename" onClick={() => setRenaming(null)}><X size={14} /></button>
  </>;

  return <div className="space-y-4">
    {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-300">{error}</div>}
    {canAdd && <Card title="Add a column" description="New columns appear at the end of the table for everyone. People fill them in right in the table.">
      <input value={name} onChange={event => setName(event.target.value)} placeholder="Column name, e.g. Status" aria-label="Column name" maxLength={120} className={designField} />
      <div className="mt-3">
        <div className="mb-1.5 text-[11px] font-semibold text-dark-text2">Type</div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Column type">
          {COLUMN_TYPE_ORDER.map(value => <button key={value} type="button" aria-pressed={type === value} onClick={() => setType(value)}
            className={`rounded-lg border px-3 py-1.5 text-[12px] font-semibold transition-colors ${type === value ? "border-indigo-500 bg-indigo-500/10 text-indigo-700 dark:text-indigo-200" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:border-indigo-400 hover:text-dark-text"}`}>{PANEL_COLUMN_TYPE_LABELS[value]}</button>)}
        </div>
        <p className="mt-1.5 text-[11px] text-dark-text3">{COLUMN_TYPE_HINTS[type]}</p>
      </div>
      {hasChoices(type) && <div className="mt-3 rounded-lg bg-dark-bg p-3"><div className="mb-2 text-[11px] font-semibold text-dark-text2">Choices people can pick</div><PillEditor options={pills} onChange={setPills} /></div>}
      <div className="mt-3 flex justify-end"><button type="button" disabled={busy || !name.trim()} onClick={() => void add()} className={primary}><Plus size={13} />{busy ? "Adding…" : "Add column"}</button></div>
    </Card>}

    <ProductShareCard kind="columns" />

    {nativeLabels.length > 0 && <Card title="Table columns" description="Show, hide, rename or reorder. This follows the Master for everyone.">
      <ul className="divide-y divide-dark-border overflow-hidden rounded-lg border border-dark-border">
        {nativeLabels.map((label, index) => {
          const locked = native?.lockedColumns?.includes(label);
          const canRename = Boolean(onRenameNative) && native?.canConfigureColumn?.(label) !== false;
          const canDelete = Boolean(native?.onDeleteColumn) && native?.canDeleteColumn?.(label) !== false && !locked;
          return <li key={label} className="flex items-center gap-2 bg-dark-bg2 px-3 py-1.5 hover:bg-dark-bg3/40">
            <Switch checked={nativeVisible(label)} disabled={locked} onChange={() => native?.onToggleColumn(label)} label={`Show ${label}`} />
            {renaming?.key === label ? renameRow(label, true, label) : <>
              <span className={`min-w-0 flex-1 truncate text-[12px] ${nativeVisible(label) ? "text-dark-text" : "text-dark-text3"}`}>{label}{locked && <span className="ml-1.5 text-[10px] text-dark-text3">locked</span>}</span>
              {canRename && <button type="button" className={iconButton} aria-label={`Rename ${label}`} title="Rename" onClick={() => setRenaming({ key: label, value: label })}><Pencil size={13} /></button>}
              <button type="button" className={iconButton} disabled={locked || index === 0 || !native?.onReorder} aria-label={`Move ${label} up`} onClick={() => native?.onReorder?.(label, nativeLabels[index - 1])}><ArrowUp size={13} /></button>
              <button type="button" className={iconButton} disabled={locked || index === nativeLabels.length - 1 || !native?.onReorder} aria-label={`Move ${label} down`} onClick={() => native?.onReorder?.(label, nativeLabels[index + 1])}><ArrowDown size={13} /></button>
              {canDelete && <button type="button" className={`${iconButton} hover:text-red-500`} aria-label={`Delete ${label}`} title="Delete (restore from the Columns menu)" onClick={() => native?.onDeleteColumn?.(label)}><Trash2 size={13} /></button>}
            </>}
          </li>;
        })}
      </ul>
    </Card>}

    {context && <Card title="Added columns" description="Columns your team created. Their values are shared with everyone.">
      {custom.length === 0 ? <Empty>No added columns yet.</Empty> : <ul className="divide-y divide-dark-border overflow-hidden rounded-lg border border-dark-border">
        {custom.map((column, index) => {
          const label = labelFor(column.id, column.label);
          const definition = context.state.columns.find(item => item.id === column.id);
          const editable = context.canEdit && !definition?.inherited;
          const visible = !context.state.hidden.includes(column.id);
          return <li key={column.id} className="flex items-center gap-2 bg-dark-bg2 px-3 py-1.5 hover:bg-dark-bg3/40">
            <Switch checked={visible} onChange={() => context.setHidden(visible ? [...context.state.hidden, column.id] : context.state.hidden.filter(item => item !== column.id))} label={`Show ${label}`} />
            {renaming?.key === column.id ? renameRow(column.id, false, label) : <>
              <span className={`min-w-0 flex-1 truncate text-[12px] ${visible ? "text-dark-text" : "text-dark-text3"}`}>{label}
                <span className="ml-2 rounded bg-dark-bg3 px-1.5 py-0.5 text-[10px] font-semibold text-dark-text3">{PANEL_COLUMN_TYPE_LABELS[definition?.type || "text"]}</span></span>
              {editable && <button type="button" className={iconButton} aria-label={`Rename ${label}`} onClick={() => setRenaming({ key: column.id, value: label })}><Pencil size={13} /></button>}
              <button type="button" className={iconButton} disabled={index === 0} aria-label={`Move ${label} up`} onClick={() => moveColumn(context, column.id, custom[index - 1].id)}><ArrowUp size={13} /></button>
              <button type="button" className={iconButton} disabled={index === custom.length - 1} aria-label={`Move ${label} down`} onClick={() => moveColumn(context, column.id, custom[index + 1].id)}><ArrowDown size={13} /></button>
              {editable && (confirmDelete === column.id
                ? <button type="button" className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white" onClick={() => { setConfirmDelete(null); void context.removeColumn(column.id); }}>Confirm delete</button>
                : <button type="button" className={`${iconButton} hover:text-red-500`} aria-label={`Delete ${label}`} onClick={() => setConfirmDelete(column.id)}><Trash2 size={13} /></button>)}
            </>}
          </li>;
        })}
      </ul>}
    </Card>}
  </div>;
}

/* ───────────── Pills ───────────── */

export type NativePillColumn = { key: string; label: string; colors?: ColumnColors };

export function PillsTab({ nativePills = [], onEditNativePills, onAddPillColumn }: { nativePills?: NativePillColumn[]; onEditNativePills?: (key: string, label: string) => void; onAddPillColumn: () => void }) {
  const context = usePanelColumnsContext();
  const [error, setError] = useState("");
  const dropdowns = context?.state.columns.filter(column => hasChoices(column.type)) || [];
  return <div className="space-y-4">
    {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-300">{error}</div>}
    <Card title="Pill columns" description="Choices people pick from in the table. Add, remove or rename the pills here."
      action={context?.canEdit ? <button type="button" onClick={onAddPillColumn} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dark-border px-3 text-[12px] font-semibold text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"><Plus size={13} />New pill column</button> : undefined}>
      {dropdowns.length === 0 ? <Empty action={context?.canEdit ? <button type="button" onClick={onAddPillColumn} className={primary}><Plus size={13} />Create a pill column</button> : undefined}>
        No pill columns yet. Create one (for example "Status" with Ready, On hold, Done) and it shows here.
      </Empty> : <div className="space-y-3">
        {dropdowns.map(column => <div key={column.id} className="rounded-lg border border-dark-border bg-dark-bg p-3">
          <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[12px] font-semibold text-dark-text">{context?.columnStyles?.[column.id]?.label || column.label}</span><span className="text-[10px] text-dark-text3">{column.options.length} pills</span></div>
          <PillEditor options={column.options} disabled={!context?.canEdit || column.inherited}
            onChange={async options => { setError(""); if (!await context?.setOptions(column.id, options)) setError(context?.persistenceError || "Could not save pills"); }} />
        </div>)}
      </div>}
    </Card>
    {nativePills.length > 0 && <Card title="Pill colours on table columns" description="Give each value of a built-in column its own pill colour, e.g. Approved = green, Disapproved = red.">
      <ul className="grid gap-2 sm:grid-cols-2">
        {nativePills.map(column => {
          const rules = Object.entries(column.colors?.valueColors || {}).filter(([, value]) => value.pillColor || value.textColor);
          return <li key={column.key} className="flex items-center justify-between gap-2 rounded-lg border border-dark-border bg-dark-bg px-3 py-2">
            <div className="min-w-0">
              <div className="truncate text-[12px] font-medium text-dark-text">{column.label}</div>
              <div className="mt-1 flex items-center gap-1">
                {rules.length === 0 && !column.colors?.pillColor ? <span className="text-[10px] text-dark-text3">No colours yet</span>
                  : <>{column.colors?.pillColor && <span className="h-3 w-3 rounded-full ring-1 ring-black/10" style={{ backgroundColor: column.colors.pillColor }} />}
                    {rules.slice(0, 6).map(([value, colors]) => <span key={value} title={value} className="h-3 w-3 rounded-full ring-1 ring-black/10" style={{ backgroundColor: colors.pillColor || colors.textColor }} />)}
                    <span className="ml-1 text-[10px] text-dark-text3">{rules.length} value{rules.length === 1 ? "" : "s"}</span></>}
              </div>
            </div>
            {onEditNativePills && <button type="button" onClick={() => onEditNativePills(column.key, column.label)} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-dark-border px-2.5 text-[11px] font-semibold text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"><Palette size={12} />Edit</button>}
          </li>;
        })}
      </ul>
    </Card>}
  </div>;
}

/* ───────────── Filters ───────────── */

export type BuiltInFilter = { key: string; label: string; description: string };
type FilterStyle = "dropdown" | "pills";

export function FiltersTab({ panelKey, builtIn = [] }: { panelKey?: string; builtIn?: BuiltInFilter[]; onAddPillColumn?: () => void }) {
  const context = usePanelColumnsContext();
  const shared = useMasterShared();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const [style, setStyle] = useState<FilterStyle>("dropdown");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const filters = (shared.values["master.filters"]?.value as MasterFilters | undefined) || {};
  const hidden = new Set(filters.hidden || []);
  const asDropdown = new Set(filters.products || []);
  const asPills = new Set(filters.pills || []);
  const supported = panelKey === "products" && Boolean(context);
  const dropdowns = supported ? context!.state.columns.filter(column => hasChoices(column.type)) : [];
  const locked = busy || !shared.canEdit;
  const save = async (next: MasterFilters) => {
    setBusy(true); setError("");
    try { await saveMasterShared("master.filters", next); }
    catch (e: any) { setError(e?.message || "Could not save"); }
    finally { setBusy(false); }
  };
  const toggle = (set: Set<string>, id: string, on: boolean) => on ? [...set, id] : [...set].filter(item => item !== id);
  /** Remove the filter and pills from above the table. With deleteColumn, also delete its column and the values in it. */
  const remove = async (id: string, deleteColumn: boolean) => {
    setConfirmDelete(null); setBusy(true); setError("");
    try {
      await saveMasterShared("master.filters", { ...filters, products: toggle(asDropdown, id, false), pills: toggle(asPills, id, false) });
      if (deleteColumn && context && !await context.removeColumn(id)) throw new Error(context.persistenceError || "The filter was removed, but its column could not be deleted");
    } catch (e: any) { setError(e?.message || "Could not remove the filter"); }
    finally { setBusy(false); }
  };
  const add = async () => {
    const label = name.trim();
    if (!context || !label) return;
    if (options.length === 0) { setError("Add at least one choice to filter by"); return; }
    if (context.state.columns.some(column => column.label.toLowerCase() === label.toLowerCase())) { setError("A column with this name already exists. Switch it on in the list below."); return; }
    setBusy(true); setError("");
    try {
      const created = await context.addColumn({ label, type: "dropdown", options });
      if (!created) throw new Error(context.persistenceError || "Could not add the filter");
      await saveMasterShared("master.filters", style === "pills" ? { ...filters, pills: [...asPills, created.id] } : { ...filters, products: [...asDropdown, created.id] });
      setName(""); setOptions([]);
    } catch (e: any) { setError(e?.message || "Could not add the filter"); }
    finally { setBusy(false); }
  };

  return <div className="space-y-4">
    {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-300">{error}</div>}

    {supported && context!.canEdit && shared.canEdit && <Card title="Add a filter or pills" description="It appears above the table for everyone, next to the other filters. People set its value on each row in the new column.">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <input value={name} onChange={event => setName(event.target.value)} placeholder="Name, e.g. Status" aria-label="Filter name" maxLength={120} className={designField} />
        <div className="inline-flex rounded-lg bg-dark-bg3 p-1" role="group" aria-label="Show as">
          {([["dropdown", "Dropdown filter"], ["pills", "Pills"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={style === value} onClick={() => setStyle(value)}
            className={`rounded-md px-3 py-1 text-[12px] font-semibold transition-colors ${style === value ? "bg-dark-bg2 text-dark-text shadow-sm" : "text-dark-text3 hover:text-dark-text"}`}>{label}</button>)}
        </div>
      </div>
      <div className="mt-3 rounded-lg bg-dark-bg p-3"><div className="mb-2 text-[11px] font-semibold text-dark-text2">Choices to filter by</div><PillEditor options={options} onChange={setOptions} /></div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-[11px] text-dark-text3">{style === "pills" ? "Shows as one-click pill buttons above the table." : "Shows as a dropdown in the filter row."}</span>
        <button type="button" disabled={busy || !name.trim()} onClick={() => void add()} className={primary}><Plus size={13} />{busy ? "Adding…" : style === "pills" ? "Add pills" : "Add filter"}</button>
      </div>
    </Card>}

    {supported ? <Card title="Your filters and pills" description="Every pill column can show as a dropdown filter, as pill buttons, or both.">
      {dropdowns.length === 0 ? <Empty>Nothing added yet. Use the form above to add your first filter.</Empty>
        : <ul className="divide-y divide-dark-border overflow-hidden rounded-lg border border-dark-border">
          {dropdowns.map(column => <li key={column.id} className="flex flex-wrap items-center justify-between gap-3 bg-dark-bg2 px-3 py-2.5">
            <div className="min-w-0"><div className="text-[12px] font-medium text-dark-text">{context?.columnStyles?.[column.id]?.label || column.label}</div>
              <div className="mt-1 flex flex-wrap gap-1">{column.options.length === 0 && <span className="text-[10px] text-dark-text3">No choices yet — add them on the Pills page</span>}{column.options.slice(0, 5).map(option => <span key={option} className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-200">{option}</span>)}{column.options.length > 5 && <span className="text-[10px] text-dark-text3">+{column.options.length - 5}</span>}</div></div>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-[11px] font-medium text-dark-text2">Dropdown<Switch checked={asDropdown.has(column.id)} disabled={locked} label={`Show ${column.label} as a dropdown filter`} onChange={on => void save({ ...filters, products: toggle(asDropdown, column.id, on) })} /></label>
              <label className="flex items-center gap-2 text-[11px] font-medium text-dark-text2">Pills<Switch checked={asPills.has(column.id)} disabled={locked} label={`Show ${column.label} as pills`} onChange={on => void save({ ...filters, pills: toggle(asPills, column.id, on) })} /></label>
              {shared.canEdit && <button type="button" disabled={busy} className={`${iconButton} hover:text-red-500`} aria-label={`Delete ${column.label} filter`} title="Delete this filter" onClick={() => setConfirmDelete(confirmDelete === column.id ? null : column.id)}><Trash2 size={13} /></button>}
            </div>
            {confirmDelete === column.id && <div className="flex w-full flex-wrap items-center justify-end gap-2 rounded-lg bg-red-500/5 px-3 py-2">
              <span className="mr-auto text-[11px] text-dark-text2">Delete "{column.label}"?</span>
              <button type="button" onClick={() => setConfirmDelete(null)} className="rounded-md border border-dark-border px-2.5 py-1 text-[11px] font-semibold text-dark-text2 hover:bg-dark-bg3">Cancel</button>
              <button type="button" onClick={() => void remove(column.id, false)} className="rounded-md border border-red-500/40 px-2.5 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-500/10 dark:text-red-300">Remove filter only</button>
              {context?.canEdit && !column.inherited && <button type="button" onClick={() => void remove(column.id, true)} className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700">Delete filter and column</button>}
            </div>}
          </li>)}
        </ul>}
    </Card> : <Card title="Add a filter or pills"><Empty>Custom filters and pills work on the main Master Products view. Switch to it and open Customize again.</Empty></Card>}

    <ProductShareCard kind="filters" />

    {builtIn.length > 0 && <Card title="Built-in filters" description="Choose which of the standard filters show above the table, for everyone.">
      <ul className="divide-y divide-dark-border overflow-hidden rounded-lg border border-dark-border">
        {builtIn.map(filter => <li key={filter.key} className="flex items-center justify-between gap-3 bg-dark-bg2 px-3 py-2.5">
          <div className="min-w-0"><div className="text-[12px] font-medium text-dark-text">{filter.label}</div><div className="text-[11px] text-dark-text3">{filter.description}</div></div>
          <Switch checked={!hidden.has(filter.key)} disabled={locked} label={`Show ${filter.label}`}
            onChange={on => void save({ ...filters, hidden: on ? [...hidden].filter(key => key !== filter.key) : [...hidden, filter.key] })} />
        </li>)}
      </ul>
    </Card>}
  </div>;
}
