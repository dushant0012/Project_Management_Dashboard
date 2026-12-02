import { PopupHeader } from "../ui/PopupHeader";
import ColorableTable from "../table/ColorableTable";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { skipToken } from "@reduxjs/toolkit/query";
import { AlertTriangle, BellOff, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, ExternalLink, Layers, RotateCcw, X } from "lucide-react";
import { RESIZE_HANDLES, useResizableDialog } from "../customer-master/useResizableDialog";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { ProductPopupTabs } from "../products/ProductPopupHeader";
import { expandDefaultTagGroups, SheetTagsPanel, type SheetTagCatalog, type SheetTagCategory } from "../SheetTagsPanel";
import { useEscapeLayer } from "../task_management/escape";
import type { Asset, Assets } from "../task_management/model";
import { BLOCKS, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog } from "../task_management/popup/blocks";
import { TaskFilesTab } from "../task_management/popup/parts";
import { RecordSubtasks } from "../task_management/popup/StepsTab";
import {
  useChangeHealthItemDetailsMutation, useGetHealthItemDetailsQuery,
  useLazyGetHealthItemDetailsQuery, useSaveHealthItemTagCatalogMutation,
  type HealthDetailKind, type HealthItemChange, type HealthItemDetails,
} from "../../store/merchandisingApi";
import type { HealthDetail, HealthStatus } from "../../types/opsHealth";
import type { HubSubtasks } from "./HealthHub";

const STATUS: Record<HealthStatus, { label: string; icon: typeof CircleAlert; tone: string }> = {
  RED: { label: "Needs fixing", icon: CircleAlert, tone: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300" },
  YELLOW: { label: "Keep an eye on it", icon: AlertTriangle, tone: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300" },
  OK: { label: "All good", icon: CheckCircle2, tone: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300" },
  SNOOZED: { label: "Snoozed", icon: BellOff, tone: "border-slate-200 bg-slate-50 text-slate-600 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2" },
};
// The Products table header pill, so the small tables read like the rest of the app.
const HEADER_PILL = "inline-flex items-center justify-center whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-100/85";
const ICON_BUTTON = "grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-950 disabled:pointer-events-none disabled:opacity-30 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text";

type DetailTab = "overview" | "steps" | "files" | "tags";
const DETAIL_TABS: Omit<BlockCatalog<DetailTab>, "storageKey"> = {
  blocks: { overview: BLOCKS.overview, steps: BLOCKS.steps, files: BLOCKS.files, tags: BLOCKS.tags },
  standard: ["overview", "steps", "files", "tags"],
  noun: "health record",
  audit: { alias: { subtasks: "steps" } },
};
const DETAIL_PAGE_SETTINGS: Record<HealthDetailKind, { preferenceKey: string; sectionLabel: string }> = {
  inventory: { preferenceKey: "tdo.inventoryHealth", sectionLabel: "Inventory record sections" },
  listings: { preferenceKey: "tdo.listingsHealth", sectionLabel: "Listing record sections" },
  "customer-service": { preferenceKey: "tdo.customerServiceHealth", sectionLabel: "Customer service record sections" },
};

export type HealthDetailRecord = { detail: HealthDetail; context: string; itemKey?: string; audit?: boolean };

export default function HealthDetailModal({ records, index, kind: pageKind, subtasks, onIndex, onClose, taskBox = false }: {
  records: HealthDetailRecord[];
  index: number;
  kind?: HealthDetailKind;
  subtasks?: HubSubtasks;
  onIndex: (index: number) => void;
  onClose: () => void;
  /** Open in the Task Template's box (Product Errors › Listing). */
  taskBox?: boolean;
}) {
  const record = records[index];
  const kind = record?.audit ? undefined : pageKind;
  const itemKey = kind || record?.audit ? record?.itemKey : undefined;
  const { preferenceKey, sectionLabel } = DETAIL_PAGE_SETTINGS[kind ?? "inventory"];
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const tabsButton = useRef<HTMLButtonElement>(null);
  // Same box and drag handles as the Products record modal; the size is remembered per person.
  // Product Errors › Listing opens in the Task Template's box: wide, full height, light scrim, the short pop-in.
  const box = useResizableDialog(true, taskBox ? "tdo.ops-health.listingDialogSize.task.v1" : "tdo.ops-health.dialogSize.v1");
  const previous = index > 0 ? () => onIndex(index - 1) : undefined;
  const next = index < records.length - 1 ? () => onIndex(index + 1) : undefined;
  const [tab, setTab] = useState<DetailTab>("overview");
  const [showTabs, setShowTabs] = useState(false);
  const [fileToRemove, setFileToRemove] = useState<Asset | null>(null);
  const layout = useBlockLayout({ ...DETAIL_TABS, storageKey: `${preferenceKey}.detailTabs.v1` });
  const { tabs, inOverview } = useLayoutTabs(layout.layout);
  const activeTab = kind && tabs.some(section => section.id === tab) ? tab : "overview";
  const { currentData, isError, isFetching, refetch } = useGetHealthItemDetailsQuery(kind && itemKey ? { page: kind, key: itemKey } : skipToken, { refetchOnMountOrArgChange: true });
  const [saveDetails, update] = useChangeHealthItemDetailsMutation();
  const canEdit = Boolean(itemKey && subtasks?.canEdit);
  const updatingItem = update.originalArgs?.page === kind && update.originalArgs?.key === itemKey;
  const saving = updatingItem && update.isLoading;
  const steps = (itemKey && subtasks?.lists[itemKey]) || [];
  const counts: Partial<Record<DetailTab, number | string>> = {
    steps: steps.length ? `${steps.filter(step => step.done).length}/${steps.length}` : undefined,
    files: currentData?.files.length || undefined,
    tags: currentData?.tags.length || undefined,
  };

  const changeDetails = (change: HealthItemChange) => {
    if (kind && itemKey && canEdit && !saving && !isFetching) void saveDetails({ page: kind, key: itemKey, ...change });
  };
  const closeTabs = () => {
    setShowTabs(false);
    tabsButton.current?.focus({ preventScroll: true });
  };

  useEscapeLayer(onClose);
  useEscapeLayer(() => setFileToRemove(null), Boolean(fileToRemove));

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => opener?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || showTabs || fileToRemove || (event.target as Element | null)?.closest?.("input, textarea, [contenteditable], [role=tablist], [role=menu], [role=listbox]")) return;
      if (event.key === "ArrowLeft") previous?.();
      else if (event.key === "ArrowRight") next?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!record) return null;
  const { context, detail } = record;
  const status = detail.status ? STATUS[detail.status] : null;
  const StatusIcon = status?.icon;
  const renderSection = (id: Exclude<DetailTab, "overview">) => {
    if (!kind || !itemKey) return <div className="tm-empty">Refresh the dashboard to load this record.</div>;
    if (id === "steps") return subtasks
      ? <RecordSubtasks list={steps} canEdit={canEdit} viewStorageKey={`${preferenceKey}.subtasksView`} onChange={nextSteps => subtasks.onChange(itemKey, nextSteps)} />
      : <div className="tm-empty">Subtasks are unavailable.</div>;
    if (id === "tags") return <RecordTags kind={kind} itemKey={itemKey} canEdit={canEdit} />;
    if (!currentData) {
      return isError ? <div className="tm-empty">Couldn’t load this section. <button type="button" className="tm-link" onClick={() => void refetch()}>Try again</button></div>
        : <div className="tm-empty" role="status">Loading…</div>;
    }
    const files: Assets = { source: [], images: [], videos: [] };
    for (const file of currentData.files) {
      files[file.kind].push({ ...file, isVideo: file.isVideo ?? file.kind === "videos", addedAt: file.addedAt ?? file.added_at });
    }
    const error = updatingItem ? (update.error as { data?: { detail?: unknown } } | undefined)?.data?.detail : undefined;
    return <fieldset disabled={saving || isFetching} aria-busy={saving} className="flex min-w-0 flex-col gap-[14px]">
      <TaskFilesTab files={files} approvals={currentData.approvals ?? {}} canEdit={canEdit} canReview={canEdit} recordLabel="this record"
        onAdd={(kind, url, id) => changeDetails({ target: "files", op: "add", kind, value: { url, id } })}
        onRename={(file, name) => changeDetails({ target: "files", op: "update", id: file.id, value: { name } })}
        onRemove={setFileToRemove}
        onApproval={(_, value, file) => changeDetails({ target: "approvals", op: "set", id: file.id, value })}
        onApproveAll={status => changeDetails({ target: "approvals", op: "set_all", status })} />
      {updatingItem && update.isError && <p className="tm-fielderr" role="alert">{typeof error === "string" ? error : "Couldn’t save the change. Try again."}</p>}
    </fieldset>;
  };
  return createPortal(
    <div className={`oh-dm-overlay theme-overlay fixed inset-y-0 z-[10040] flex items-center justify-center ${taskBox ? "bg-black/40 p-4 backdrop-blur-[2px]" : "bg-slate-900/45 p-3 backdrop-blur-lg backdrop-saturate-150 sm:p-6 dark:bg-slate-950/65"}`}
      style={{ left: "var(--tdo-sidebar-w, 0px)", right: "var(--tdo-right-panel-w, 0px)" }} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={node => { dialog.current = node; box.ref.current = node; }} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        style={taskBox && !box.customized ? { width: "min(1480px, 100%)", height: "100%", maxWidth: "100%", maxHeight: "100%", animation: "tm-pop 0.16s ease-out" } : { width: box.size.w, height: box.size.h, maxWidth: "100%", maxHeight: "100%" }}
        className="oh-dm-panel relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none dark:border-dark-border dark:bg-dark-bg2">
        <PopupHeader review={{ kind: "health_detail", label: "Health details" }} crumbs={context} navigation={<>{records.length > 1 && <div className="flex shrink-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-dark-border dark:bg-dark-bg">
              <button type="button" onClick={previous} disabled={!previous} title="Previous" aria-label="Previous" className={`${ICON_BUTTON} rounded-none`}><ChevronLeft size={16} /></button>
              <span className="border-x border-slate-200 px-2.5 text-[11px] font-semibold tabular-nums text-slate-500 dark:border-dark-border dark:text-dark-text3">{index + 1} / {records.length}</span>
              <button type="button" onClick={next} disabled={!next} title="Next" aria-label="Next" className={`${ICON_BUTTON} rounded-none`}><ChevronRight size={16} /></button>
            </div>}</>}
          title={<h2 id={titleId} title={detail.title} className="tm-ttl">{detail.title}</h2>} subtitle={detail.subtitle}
          status={status && StatusIcon ? <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${status.tone}`}><StatusIcon size={11} aria-hidden />{status.label}</span> : undefined}
          actions={<>{kind && <button ref={tabsButton} type="button" data-panel-trigger className={`tm-btn ghost sm ${showTabs ? "on" : ""}`}
            aria-expanded={showTabs} onClick={() => setShowTabs(open => !open)}><Layers size={14} />Tabs</button>}
            {showTabs && <TabsPanel api={layout} onClose={closeTabs} />}
            {box.customized && <button type="button" onClick={box.reset} title="Reset modal size" aria-label="Reset modal size" className={ICON_BUTTON}><RotateCcw size={16} /></button>}
            <button type="button" onClick={onClose} aria-label="Close" className={ICON_BUTTON}><X size={17} /></button>
          </>} />

        {kind && <ProductPopupTabs ariaLabel={sectionLabel} idPrefix={titleId} panelId={`${titleId}-panel`}
          tabs={tabs.map(({ id }) => ({ id, label: BLOCKS[id].label, icon: BLOCKS[id].icon, badge: counts[id] }))}
          active={activeTab} onChange={id => setTab(id as DetailTab)} />}
        <div key={`${index}:${activeTab}`} className={activeTab === "files" || activeTab === "tags" ? "tm-e tm-ptbody" : "min-h-0 flex-1 overflow-y-auto px-5 py-4"}
          role={kind ? "tabpanel" : undefined} id={kind ? `${titleId}-panel` : undefined} aria-labelledby={kind ? `${titleId}-${activeTab}` : undefined}>
          {activeTab === "overview" ? <>
          <HealthOverview detail={detail} />
          {record.audit && itemKey && subtasks && <section className="tm-e mt-4 border-t border-dark-border pt-4">
            <RecordSubtasks list={steps} canEdit={canEdit} viewStorageKey="tdo.ops-health.auditSubtasksView" onChange={nextSteps => subtasks.onChange(itemKey, nextSteps)} />
          </section>}
          {kind && inOverview.map(({ id }) => id !== "overview" && <section key={id} className="tm-e mt-4 border-t border-dark-border pt-4">{renderSection(id)}</section>)}
          </> : <div className="tm-e">{renderSection(activeTab)}</div>}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-dark-border">
          {detail.link && <a href={detail.link.url} target="_blank" rel="noopener noreferrer" className="btn-primary inline-flex items-center gap-1.5">{detail.link.label}<ExternalLink size={13} aria-hidden /></a>}
          <button type="button" onClick={onClose} className="btn-secondary">Close</button>
        </footer>
        {fileToRemove && <ConfirmDialog open title="Remove this file?" detail={fileToRemove.name}
          confirmLabel="Remove" cancelLabel="Cancel" confirmVariant="solid" size="md" canConfirm={!saving && !isFetching}
          onCancel={() => setFileToRemove(null)} onConfirm={() => {
            changeDetails({ target: "files", op: "delete", id: fileToRemove.id });
            setFileToRemove(null);
          }} />}
        {RESIZE_HANDLES.map(handle => <div key={handle.dir} aria-hidden onPointerDown={event => box.start(event, handle.dir)} className={`absolute z-10 touch-none ${handle.className}`} />)}
      </div>
    </div>,
    document.body,
  );
}

function tagCatalogOf(details: HealthItemDetails): SheetTagCatalog {
  return {
    exists: true, record_exists: true, tab_name: "Tags", source_id: "ops-health",
    categories: expandDefaultTagGroups(details.tag_categories), selected_tags: details.tags, revision: details.tag_revision,
  };
}

function RecordTags({ kind, itemKey, canEdit }: { kind: HealthDetailKind; itemKey: string; canEdit: boolean }) {
  const [load] = useLazyGetHealthItemDetailsQuery();
  const [save] = useSaveHealthItemTagCatalogMutation();
  const loadCatalog = useCallback(() => load({ page: kind, key: itemKey }).unwrap().then(tagCatalogOf, error => {
    throw new Error(typeof error.data?.detail === "string" ? error.data.detail : "Couldn’t load the tags for this record.");
  }), [kind, itemKey, load]);
  const saveCatalog = useCallback((categories: SheetTagCategory[], selectedTags: string[], _previousNames: string[], revision?: string) => {
    if (!revision) return Promise.reject(new Error("Reload the tags before saving."));
    return save({ page: kind, key: itemKey, categories, selected_tags: selectedTags, revision }).unwrap().then(tagCatalogOf, error => {
      throw new Error(typeof error.data?.detail === "string" ? error.data.detail : "Couldn’t save the tags for this record.");
    });
  }, [kind, itemKey, save]);
  return <SheetTagsPanel value={{}} onChange={() => undefined} canEdit={canEdit} storage="record" tagMaxLength={40}
    loadTagCatalog={loadCatalog} saveTagCatalog={saveCatalog} />;
}

function HealthOverview({ detail }: { detail: HealthDetail }) {
  return <>
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {detail.fields.map((field, position) => (
        <article key={`${field.label}:${position}`} className={`min-w-0 rounded-xl border border-slate-200 bg-white p-2.5 dark:border-dark-border dark:bg-dark-bg2 ${field.value.length > 60 || field.note ? "sm:col-span-2" : ""}`}>
          <span className="inline-flex max-w-full items-center rounded-md border border-indigo-200/90 bg-indigo-50/80 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
            {field.url ? <a href={field.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 truncate hover:underline">{field.label}<ExternalLink size={9} aria-hidden /></a> : <span className="truncate">{field.label}</span>}
          </span>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-900 dark:text-dark-text">{field.value}</p>
          {field.note && <p className="mt-1 text-[11px] italic leading-relaxed text-slate-500 dark:text-dark-text3">{field.note}</p>}
        </article>
      ))}
    </div>
    {detail.more > 0 && <p className="mt-3 text-xs text-slate-500 dark:text-dark-text3">+{detail.more} more in the sheet</p>}
    {detail.note && <p className="mt-3 rounded-xl border border-indigo-200/80 bg-indigo-50/60 px-3 py-2.5 text-xs leading-relaxed text-indigo-900 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-200">{detail.note}</p>}
    {detail.table && <section className="mt-4">
      <h3 className="mb-2 text-xs font-semibold text-slate-700 dark:text-dark-text2">{detail.table.title}</h3>
      {detail.table.rows.length ? <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-dark-border">
        <ColorableTable id="ops_health-HealthDetailModal-1"><table className="w-full border-collapse text-xs">
          <thead><tr>{detail.table.columns.map(column => <th key={column} className="whitespace-nowrap border-b border-slate-200 px-2.5 py-2 text-center dark:border-dark-border"><span className={HEADER_PILL}>{column}</span></th>)}</tr></thead>
          <tbody>{detail.table.rows.map((row, rowIndex) => <tr key={rowIndex} className="border-b border-slate-100 last:border-0 dark:border-dark-border/60">
            {row.map((cell, cellIndex) => <td key={cellIndex} className="max-w-[260px] px-2.5 py-2 text-center text-slate-800 dark:text-dark-text">{cell}</td>)}
          </tr>)}</tbody>
        </table></ColorableTable>
      </div> : <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500 dark:border-dark-border dark:text-dark-text3">Nothing logged yet.</p>}
    </section>}
  </>;
}
