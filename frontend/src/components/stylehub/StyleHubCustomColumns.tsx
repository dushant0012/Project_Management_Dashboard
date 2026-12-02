import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp, MoreHorizontal, Plus } from "lucide-react";
import { ColumnPill } from "../ColumnPill";
import { AddableCombo } from "../customer-master/AddableCombo";
import { DeleteColumnDialog } from "../DeleteColumnDialog";
import { DateField } from "../customer-master/DateTimePickers";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { Modal } from "../panel/Modal";
import { CustomDropdown } from "../ui/CustomDropdown";
import { styleHubMetadataApi, type StyleHubColumnOption, type StyleHubCustomColumn } from "../../lib/stylehubMetadataApi";
import { InlineAssetText } from "./InlineAssetText";
import { ASSET_FIELD_CONTROL } from "./StyleHubOptionCombo";

const action = "h-9 cursor-pointer rounded-md border border-dark-border bg-dark-bg3 px-3 text-xs font-semibold text-dark-text transition-colors duration-150 hover:border-dark-border2 disabled:cursor-not-allowed disabled:opacity-50";
const message = (reason: unknown) => reason instanceof Error ? reason.message : "Could not save column";

export const STYLEHUB_COLUMNS_CHANGED = "stylehub:columns-changed";

export function StyleHubAddColumn({ canEdit, onCreated, noun = "column", open: controlledOpen, onOpenChange, hideTrigger = false }: { canEdit: boolean; onCreated: (column: StyleHubCustomColumn) => void; noun?: "column" | "field"; open?: boolean; onOpenChange?: (open: boolean) => void; hideTrigger?: boolean }) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (value: boolean) => { setLocalOpen(value); onOpenChange?.(value); };
  const [label, setLabel] = useState("");
  const [type, setType] = useState<StyleHubCustomColumn["col_type"]>("dropdown");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const create = async () => {
    if (!canEdit || busy || !label.trim()) return;
    setBusy(true); setError("");
    try { const column = await styleHubMetadataApi.addColumn(label.trim(), type); onCreated(column); window.dispatchEvent(new Event(STYLEHUB_COLUMNS_CHANGED)); setOpen(false); setLabel(""); }
    catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  };
  const form = <form aria-label={`Add ${noun}`} onSubmit={event => { event.preventDefault(); void create(); }} className="space-y-3">
    <label className="block text-xs font-semibold text-dark-text2">{noun === "field" ? "Field title" : "Column name"}<input autoFocus required maxLength={120} value={label} disabled={busy} onChange={event => setLabel(event.target.value)} className={`${ASSET_FIELD_CONTROL} mt-1`} /></label>
    <div className="text-xs font-semibold text-dark-text2">Type<CustomDropdown ariaLabel="Column type" value={type} disabled={busy} onChange={value => setType(value as StyleHubCustomColumn["col_type"])} options={[{ value: "dropdown", label: "Dropdown" }, { value: "text", label: "Text" }, { value: "date", label: "Date" }]} portal matchTriggerWidth className="mt-1 w-full" /></div>
    {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
    <button type="submit" disabled={busy || !label.trim() || !canEdit} className={`${action} w-full`}>{busy ? "Creating..." : `Create ${noun}`}</button>
  </form>;
  return <>
    {!hideTrigger && <button ref={anchor} type="button" disabled={!canEdit} onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open}
      className="cursor-pointer rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50"><ColumnPill label={`Add ${noun}`} tone="emerald" icon={<Plus size={12} />} /></button>}
    {open && hideTrigger && <Modal title={`Add ${noun}`} width={380} busy={busy} onClose={() => { if (!busy) setOpen(false); }}><div className="p-4">{form}</div></Modal>}
    {open && !hideTrigger && <AnchoredPopover anchorRef={anchor} width={288} onClose={() => { if (!busy) setOpen(false); }} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl">
      {form}
    </AnchoredPopover>}
  </>;
}

export function StyleHubCustomColumnHeader({ column, canEdit, onUpdated, onArchived, sort = null, onSort }: {
  column: StyleHubCustomColumn; canEdit: boolean; onUpdated: (column: StyleHubCustomColumn) => void; onArchived: (column: StyleHubCustomColumn) => void;
  sort?: "asc" | "desc" | null; onSort?: (dir: "asc" | "desc" | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [label, setLabel] = useState(column.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  useEffect(() => { setLabel(column.label); }, [column.label]);
  const rename = async () => {
    if (!canEdit || busy || !label.trim()) return;
    setBusy(true); setError("");
    try { onUpdated(await styleHubMetadataApi.renameColumn(column.id, label.trim())); setOpen(false); }
    catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  };
  const archive = async () => {
    if (!canEdit || busy) return;
    setBusy(true); setError("");
    try { await styleHubMetadataApi.archiveColumn(column.id); setConfirm(false); setOpen(false); onArchived(column); }
    catch (reason) { setError(message(reason)); setConfirm(false); }
    finally { setBusy(false); }
  };
  const sortIcon = sort === "asc" ? <ArrowUp size={12} /> : sort === "desc" ? <ArrowDown size={12} /> : null;
  const sortButtons = onSort && <div className="grid grid-cols-3 gap-1">
    {([["asc", "A → Z"], ["desc", "Z → A"], [null, "Clear"]] as const).map(([dir, text]) => <button key={text} type="button" disabled={busy || (dir === null && !sort)}
      onClick={() => { onSort(dir); setOpen(false); }} aria-pressed={sort === dir}
      className={`${action} !px-1 ${sort === dir && dir ? "!border-dark-accent !text-dark-accent" : ""}`}>{text}</button>)}
  </div>;
  if (!canEdit && !onSort) return <ColumnPill label={column.label} tone="violet" maxWidthClass="max-w-[220px]" />;
  return <>
    <button ref={anchor} type="button" onClick={() => setOpen(value => !value)} aria-label={`Manage ${column.label} column`} aria-haspopup="dialog" aria-expanded={open}
      className="cursor-pointer rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-dark-accent"><ColumnPill label={column.label} tone="violet" maxWidthClass="max-w-[220px]" iconEnd icon={<>{sortIcon}<MoreHorizontal size={12} /></>} /></button>
    {open && <AnchoredPopover anchorRef={anchor} width={280} onClose={() => { if (!busy) setOpen(false); }} className="rounded-md border border-dark-border2 bg-dark-bg2 p-3 shadow-xl">
      <form aria-label={`Manage ${column.label}`} className="space-y-2" onSubmit={event => { event.preventDefault(); void rename(); }}>
        {sortButtons && <><span className="block text-xs font-semibold text-dark-text2">Sort</span>{sortButtons}</>}
        {canEdit && <>
        <label className="block text-xs font-semibold text-dark-text2">Column name<input autoFocus value={label} maxLength={120} required disabled={busy} onChange={event => setLabel(event.target.value)} className={`${ASSET_FIELD_CONTROL} mt-1`} /></label>
        <button className={`${action} w-full`} type="submit" disabled={busy || !label.trim()}>Rename column</button>
        <button className={`${action} w-full !text-rose-600 dark:!text-rose-400`} type="button" disabled={busy} onClick={() => setConfirm(true)}>Delete column</button>
        </>}
        {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      </form>
    </AnchoredPopover>}
    <DeleteColumnDialog open={confirm} label={column.label} surface="the Pic Bank sheet" restorable busy={busy} canConfirm={canEdit}
      onConfirm={() => { void archive(); }} onCancel={() => { if (!busy) setConfirm(false); }} />
  </>;
}

const emptyOptions: StyleHubColumnOption[] = [];
const optionCache = new Map<number, StyleHubColumnOption[]>();
const listeners = new Set<() => void>();
let optionSession = "";
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const notify = () => listeners.forEach(listener => listener());

export function StyleHubCustomColumnCell({ column, value, canEdit, onSave }: {
  column: StyleHubCustomColumn; value: string; canEdit: boolean; onSave: (value: string) => Promise<void>;
}) {
  const options = useSyncExternalStore(subscribe, () => optionCache.get(column.id) ?? emptyOptions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const session = localStorage.getItem("tdo_token") ?? "";
    if (session !== optionSession) { optionCache.clear(); optionSession = session; }
    const existing = optionCache.get(column.id) ?? [];
    const merged = new Map(existing.map(option => [option.id, option]));
    for (const option of column.options ?? []) merged.set(option.id, option);
    if (!optionCache.has(column.id) || merged.size !== existing.length || (column.options ?? []).some(option => existing.find(item => item.id === option.id)?.value !== option.value)) {
      optionCache.set(column.id, [...merged.values()]); notify();
    }
  }, [column.id, column.options]);
  const editRef = useRef(canEdit);
  editRef.current = canEdit;
  useEffect(() => { editRef.current = canEdit; return () => { editRef.current = false; }; }, [canEdit]);
  const save = async (next: string) => {
    if (!editRef.current || busy) return;
    setBusy(true); setError("");
    try { await onSave(next); } catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  };
  // A value whose option was deleted (by anyone, from any row) reads as empty here too.
  const shown = column.col_type === "dropdown" && value && !options.some(option => option.value.toLowerCase() === value.toLowerCase()) ? "" : value;
  if (column.col_type === "text") return <InlineAssetText value={value} label={column.label} canEdit={canEdit} onSave={onSave} align="center" />;
  if (!canEdit) return <span className="block truncate text-center text-xs text-dark-text" title={shown}>{shown || "—"}</span>;
  const choices = options.map(option => ({ value: option.value, label: option.value, removable: Boolean(canEdit) }));
  return <div className="min-w-0" onClick={event => event.stopPropagation()}>
    {column.col_type === "date" ? <DateField portal value={value} disabled={busy} onChange={next => { void save(next); }} /> :
      <AddableCombo portal preferCreateOnEnter value={shown} options={[{ value: "", label: "Clear value" }, ...choices]} triggerClass={`${ASSET_FIELD_CONTROL} !h-8 !text-[11px]`} disabled={busy}
        placeholder="Select or add…" searchPlaceholder={`Search or add ${column.label.toLowerCase()}…`} onChange={next => { void save(next); }}
        onDelete={async choice => {
          const option = (optionCache.get(column.id) ?? []).find(item => item.value === choice.value);
          if (!editRef.current || !option) return false;
          try {
            setError("");
            await styleHubMetadataApi.deleteColumnOption(column.id, option.id);
            optionCache.set(column.id, (optionCache.get(column.id) ?? []).filter(item => item.id !== option.id)); notify();
            return true; // the server already cleared every row holding it
          } catch (reason) { setError(message(reason)); return false; }
        }}
        onCreate={async next => {
          if (!editRef.current) return null;
          const token = localStorage.getItem("tdo_token") ?? "";
          try { setError(""); const option = await styleHubMetadataApi.addColumnOption(column.id, next);
            if (token !== (localStorage.getItem("tdo_token") ?? "") || !editRef.current) return null;
            optionCache.set(column.id, [...(optionCache.get(column.id) ?? []).filter(item => item.id !== option.id), option]); notify(); return option.value;
          } catch (reason) { setError(message(reason)); return null; }
        }} />}
    {error && <p role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{error}</p>}
  </div>;
}
