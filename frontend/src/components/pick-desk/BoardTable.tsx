import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Printer, Trash2 } from "lucide-react";
import type { PickLine, Section, Status } from "../../lib/pickDeskApi";
import { PickDeskError } from "../../lib/pickDeskApi";
import { channelLabel, PICK_STORE_LABELS, SECTION_META, splitSku, statusLabel, statusOptions, STATUS_TONE, type Group } from "../../lib/pickDeskModel";
import { PRODUCT_TABLE_HEADER_CELL, PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { AdjustableCol, AdjustableColumnsProvider, useAdjustableColumnCells, useAdjustableTableWidth } from "../table/AdjustableColumns";
import { CustomDropdown } from "../ui/CustomDropdown";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";
import { BUTTON, CELL_INPUT, MONO, PILL } from "./ui";
import type { PatchResult } from "./usePickDesk";

type Patch = (line: PickLine, changes: { status?: Status; notes?: string; rack?: string }) => Promise<PatchResult>;
type Shared = {
  canWork: boolean; canLead: boolean; patch: Patch; notify: (text: string, tone?: "info" | "error") => void;
  openOrder: (orderRef: string) => void; removeLine: (line: PickLine) => void; toggle: (id: string) => void;
  openLine: (line: PickLine) => void;
  printSection: (section: Section) => void;
};

const errorText = (r: PatchResult) => r.ok ? "" : r.error.message;

// ── Rack ─────────────────────────────────────────────────────────────────────
function RackCell({ line, canWork, patch }: { line: PickLine; canWork: boolean; patch: Patch }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(line.rack);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { if (!editing) setDraft(line.rack); }, [line.rack, editing]);

  if (line.section === "pickup") {
    return <span className={`${PILL} border-violet-400/40 bg-violet-500/10 ${MONO} text-violet-700 dark:text-violet-300`} title="Vendor code">{line.vendor_code || "—"}</span>;
  }

  async function save() {
    const value = draft.trim();
    if (value === line.rack) { setEditing(false); setErr(""); return; }
    setBusy(true);
    const result = await patch(line, { rack: value });
    setBusy(false);
    if (result.ok) { setEditing(false); setErr(""); } else setErr(errorText(result));
  }
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); void save(); }
    if (e.key === "Escape") { e.stopPropagation(); setDraft(line.rack); setEditing(false); setErr(""); }
  };

  if (!line.rack || editing) {
    if (!canWork) return <span className="text-dark-text3">—</span>;
    return <span className="inline-flex flex-col items-center">
      <input value={draft} disabled={busy} onChange={e => setDraft(e.target.value)} onKeyDown={keys}
        onBlur={() => { if (editing) { setEditing(false); setErr(""); setDraft(line.rack); } }}
        autoFocus={editing} placeholder="set" aria-label={`Rack for ${line.sku}`} aria-invalid={err ? true : undefined}
        inputMode={line.section === "sale" ? "text" : "numeric"} title={err || "Type a rack and press Enter"}
        className={`h-7 w-16 rounded-md border bg-transparent px-2 text-center text-xs ${MONO} placeholder:text-dark-text3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${err ? "border-red-500" : "border-dashed border-dark-border2"}`} />
      {err && <span role="alert" className="mt-0.5 max-w-[10rem] text-[10px] leading-tight text-red-600 dark:text-red-300">{err}</span>}
    </span>;
  }
  return <span className="inline-flex items-center gap-1.5">
    {canWork
      ? <button type="button" onClick={() => setEditing(true)} title="Change rack" className={`cursor-pointer rounded px-1 text-sm font-bold ${MONO} hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent`}>{line.rack}</button>
      : <span className={`px-1 text-sm font-bold ${MONO}`}>{line.rack}</span>}
    {line.rack_source === "memory" && <span title="Filled from the last rack set for this style" className="rounded border border-dark-border px-1 text-[9px] font-semibold uppercase tracking-wide text-dark-text3">mem</span>}
  </span>;
}

// ── Notes ────────────────────────────────────────────────────────────────────
function NotesCell({ line, canWork, patch }: { line: PickLine; canWork: boolean; patch: Patch }) {
  const [draft, setDraft] = useState(line.notes);
  const [err, setErr] = useState("");
  const [theirs, setTheirs] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  useEffect(() => { if (!dirty.current) setDraft(line.notes); }, [line.notes]);

  async function save() {
    if (!dirty.current || busy) return;
    if (draft.trim() === line.notes) { dirty.current = false; setErr(""); setTheirs(null); return; }
    setBusy(true);
    const result = await patch(line, { notes: draft });
    setBusy(false);
    if (result.ok) { dirty.current = false; setErr(""); setTheirs(null); setDraft(result.line.notes); return; }
    // Keep what the person typed; show why and, for a stale save, the other version.
    setErr(errorText(result));
    setTheirs(result.error instanceof PickDeskError && result.error.code === "stale" ? (result.error.current?.notes ?? "") : null);
  }
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); void save(); }
    if (e.key === "Escape") { e.stopPropagation(); dirty.current = false; setDraft(line.notes); setErr(""); setTheirs(null); (e.target as HTMLInputElement).blur(); }
  };
  return <div className="min-w-0">
    <input value={draft} maxLength={500} disabled={!canWork || busy} onChange={e => { dirty.current = true; setDraft(e.target.value); }}
      onBlur={() => void save()} onKeyDown={keys} aria-label={`Notes for ${line.sku}`} aria-invalid={err ? true : undefined}
      placeholder={line.section === "pickup" ? "Conf. #" : "Note"}
      className={`${CELL_INPUT} ${err ? "!border-red-500" : ""}`} />
    {err && <p role="alert" className="mt-0.5 text-[11px] leading-tight text-red-600 dark:text-red-300">{err}{theirs !== null && <> Their note: “{theirs || "empty"}”.</>}</p>}
  </div>;
}

// ── Status ───────────────────────────────────────────────────────────────────
function StatusPill({ line, canWork, patch, notify }: { line: PickLine; canWork: boolean; patch: Patch; notify: Shared["notify"] }) {
  const [busy, setBusy] = useState(false);
  async function change(value: string) {
    setBusy(true);
    const result = await patch(line, { status: value as Status });
    setBusy(false);
    if (!result.ok) notify(errorText(result), "error");
  }
  return <CustomDropdown value={line.status} disabled={!canWork || busy} ariaLabel={`Status for ${line.sku}: ${line.status_label}`} portal menuMinWidth={120}
    onChange={value => { if (value !== line.status) void change(value); }}
    options={statusOptions(line.section).map(value => ({ value, label: statusLabel(line.section, value) }))}
    className={`inline-block max-w-full rounded-full border ${STATUS_TONE[line.status]} [&_[data-dropdown-trigger]]:!h-7 [&_[data-dropdown-trigger]]:!gap-1 [&_[data-dropdown-trigger]]:!rounded-full [&_[data-dropdown-trigger]]:!border-transparent [&_[data-dropdown-trigger]]:!bg-transparent [&_[data-dropdown-trigger]]:!text-[11px] [&_[data-dropdown-trigger]]:!text-current [&_[data-dropdown-trigger]]:!shadow-none`} />;
}

// ── Row ──────────────────────────────────────────────────────────────────────
const Row = memo(function Row({ line, selected, flashing, shared, columns }: { line: PickLine; selected: boolean; flashing: boolean; shared: Shared; columns: Column[] }) {
  const { canWork, canLead, patch, notify, openOrder, openLine, removeLine, toggle } = shared;
  const decorate = useAdjustableColumnCells();
  const [pre, style, rest] = splitSku(line);
  const store = line.store !== "manual" ? PICK_STORE_LABELS[line.store as keyof typeof PICK_STORE_LABELS] : undefined;
  const cells: Record<Column["key"], ReactNode> = {
    rack: <td className="px-2 py-1.5 text-center align-middle"><RackCell line={line} canWork={canWork} patch={patch} /></td>,
    sku: <td className="px-2 py-1.5 text-left align-middle">
      <button type="button" onClick={() => openLine(line)} title="Open pick line details" aria-label={`Open ${line.sku}, order ${line.order_ref}`}
        className={`${MONO} max-w-full cursor-pointer break-words text-left text-xs hover:text-dark-accent hover:underline focus-visible:outline-dark-accent`}>
        {pre}<span className={`font-bold ${line.finished ? "line-through" : ""}`}>{style}</span>{rest}
      </button>
      {line.is_closeout && <span className={`${PILL} ml-1.5 border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300`}>Closeout</span>}
    </td>,
    qty: <td className="px-2 py-1.5 text-center align-middle">
      <span className={`text-xs tabular-nums ${line.qty > 1 ? "font-bold text-dark-accent" : "text-dark-text3"}`}>×{line.qty}</span>
    </td>,
    channel: <td className="px-2 py-1.5 text-center align-middle">
      <div className="inline-flex flex-wrap items-center justify-center gap-1">
        <span className="rounded border border-dark-border2 px-1.5 py-0.5 text-[10px] font-semibold text-dark-text2">{channelLabel(line.channel)}</span>
        {store && <span className="text-[10px] text-dark-text3">{store}</span>}
      </div>
    </td>,
    order: <td className="px-2 py-1.5 text-left align-middle">
      <button type="button" onClick={() => openOrder(line.order_ref)} title="Open every line of this order"
        className={`cursor-pointer rounded px-1 text-xs ${MONO} hover:bg-dark-bg3 hover:text-dark-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent`}>{line.order_ref}</button>
      {line.is_exchange && <span className={`${PILL} ml-1 border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300`}>EXC</span>}
      {(line.age_days ?? 0) > 0 && !line.finished && <span title={`From ${line.pick_date}`} className={`${PILL} ml-1 border-dark-border2 text-dark-text2`}>{line.age_days}d</span>}
      {line.removed_after_pick && <span title="Removed in Shopify after it was picked. Put it back on the rack." className={`${PILL} ml-1 border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-300`}>Removed after pick</span>}
    </td>,
    status: <td className="px-2 py-1.5 text-center align-middle"><StatusPill line={line} canWork={canWork} patch={patch} notify={notify} /></td>,
    notes: <td className="px-2 py-1.5 text-left align-middle"><NotesCell line={line} canWork={canWork} patch={patch} /></td>,
  };
  return <tr data-line-id={line.id} onClick={event => {
    const target = event.target;
    if (target instanceof Element && event.currentTarget.contains(target) && !target.closest('button, input, textarea, label, a, [role="button"]')) openLine(line);
  }} className={`cursor-pointer transition-colors duration-150 hover:bg-dark-bg3/50 [&>td]:border-b [&>td]:border-dark-border/50 ${selected ? "bg-dark-accent/5" : ""} ${flashing ? "pd-flash" : ""} ${line.finished ? "opacity-60" : ""}`}>
    <td className="w-9 px-2 py-1.5 text-center align-middle">
      {canLead && <input type="checkbox" checked={selected} onChange={() => toggle(line.id)} aria-label={`Select ${line.sku}, order ${line.order_ref}`} className="h-4 w-4 cursor-pointer accent-dark-accent" />}
    </td>
    {columns.map(column => <Fragment key={column.key}>{decorate(cells[column.key], column.key)}</Fragment>)}
    <td className="w-24 px-2 py-1.5 text-center align-middle">
      {canLead && <button type="button" onClick={() => removeLine(line)} aria-label={`Remove ${line.sku}, order ${line.order_ref}`} title="Remove line"
        className="cursor-pointer rounded p-1 text-dark-text3 hover:bg-dark-bg3 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><Trash2 size={14} aria-hidden /></button>}
    </td>
  </tr>;
});

// ── Table ────────────────────────────────────────────────────────────────────
type Props = {
  /** Memoize this in the page so rows (React.memo) skip re-rendering when nothing changed. */
  shared: Shared;
  groups: Group[]; grouped: boolean; selected: Set<string>; flash: Set<string>;
  allSelected: boolean; partlySelected: boolean; onSelectAll: (on: boolean) => void;
};

export type { Shared as BoardShared };

const COLUMNS = [
  { key: "rack", label: "Rack", width: 100, left: false },
  { key: "sku", label: "SKU", width: 224, left: true },
  { key: "qty", label: "Qty", width: 92, left: false },
  { key: "channel", label: "Channel", width: 130, left: false },
  { key: "order", label: "Order #", width: 176, left: true },
  { key: "status", label: "Status", width: 130, left: false },
  { key: "notes", label: "Notes / OOS / Conf.", width: 210, left: true },
] as const;
type Column = typeof COLUMNS[number];
const DEFAULT_ORDER = COLUMNS.map(column => column.key);

export default function BoardTable(props: Props) {
  const [savedOrder, setOrder] = useUserPreferenceState<string[]>("pickDesk.columnOrder", DEFAULT_ORDER);
  const columns = useMemo(() => [...new Set([...savedOrder, ...DEFAULT_ORDER])].flatMap(key => COLUMNS.filter(column => column.key === key)), [savedOrder]);
  return <AdjustableColumnsProvider scope="pickDesk" columns={columns} order={columns.map(column => column.key)} onOrderChange={setOrder}>
    <TableContents {...props} columns={columns} />
  </AdjustableColumnsProvider>;
}

function TableContents({ shared, groups, grouped, selected, flash, allSelected, partlySelected, onSelectAll, columns }: Props & { columns: Column[] }) {
  const decorate = useAdjustableColumnCells();
  const width = useAdjustableTableWidth(columns) + 36 + 96;
  return <div className="overflow-x-auto rounded-xl border border-dark-border bg-dark-bg2 shadow-sm">
    <table className="min-w-full table-fixed border-separate border-spacing-0 text-xs" style={{ width }}>
      <caption className="sr-only">Pick Desk lines in pick-walk order. Rack numbers ascend within a section; vendor pickups sort by vendor code.</caption>
      <colgroup>
        <col className="w-9" />
        {columns.map(column => <AdjustableCol key={column.key} columnKey={column.key} defaultWidth={column.width} />)}
        <col className="w-24" />
      </colgroup>
      <thead className="sticky top-0 z-20 bg-dark-bg2">
        <tr>
          <th scope="col" className={`${PRODUCT_TABLE_HEADER_CELL} w-9`}>
            {shared.canLead && <input type="checkbox" aria-label="Select every line shown" checked={allSelected} disabled={!groups.length}
              ref={node => { if (node) node.indeterminate = partlySelected && !allSelected; }} onChange={e => onSelectAll(e.target.checked)} className="h-4 w-4 cursor-pointer accent-dark-accent" />}
          </th>
          {columns.map(column => <Fragment key={column.key}>{decorate(
            <th scope="col" className={`${PRODUCT_TABLE_HEADER_CELL} ${column.left ? "!text-left [&>[data-column-header-content]]:justify-start" : ""}`}>{column.label}</th>,
            column.key, true,
          )}</Fragment>)}
          <th scope="col" className={`${PRODUCT_TABLE_HEADER_CELL} w-24`}><span className={PRODUCT_TABLE_HEADER_PILL}>Action</span></th>
        </tr>
      </thead>
      {groups.map(group => {
        const meta = SECTION_META[group.section];
        return <tbody key={group.section}>
          {grouped && <tr>
            <td colSpan={columns.length + 2} className={`border-y border-dark-border/60 px-3 py-1.5 ${meta.groupRow}`}>
              <span className="flex flex-wrap items-center gap-2 text-xs">
                <strong className="font-bold">{meta.label}</strong>
                <span className="opacity-80">{group.open} of {group.total} still {group.section === "pickup" ? "to collect" : "to pick"} · sorted by {meta.sorted}</span>
                <button type="button" onClick={() => shared.printSection(group.section)} title={`Print the ${meta.label} pick sheet`} className={`${BUTTON} !h-7 !px-2 !text-[11px]`}><Printer size={12} aria-hidden />Pick sheet</button>
              </span>
            </td>
          </tr>}
          {group.lines.map(line => <Row key={line.id} line={line} selected={selected.has(line.id)} flashing={flash.has(line.id)} shared={shared} columns={columns} />)}
        </tbody>;
      })}
    </table>
  </div>;
}
