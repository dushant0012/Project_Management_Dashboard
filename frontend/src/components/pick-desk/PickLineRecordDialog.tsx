import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FileText, FolderOpen, Layers, ListTodo, Tags } from "lucide-react";
import type { RowModalContentCustomization } from "../../features/dashboardCustomization";
import { pickDeskApi, type PickLine, type PickLineContent } from "../../lib/pickDeskApi";
import { channelLabel, PICK_STORE_LABELS, SECTION_META } from "../../lib/pickDeskModel";
import { taskApi, type DirectoryUser } from "../../store/taskTrackerApi";
import { Modal } from "../panel/Modal";
import { ProductPopupTabs } from "../products/ProductPopupHeader";
import { ContentEditor } from "../shipping-cost-control/ShippingRowModal";
import { BLOCKS, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog } from "../task_management/popup/blocks";
import { BUTTON, BUTTON_PRIMARY } from "./ui";

type Tab = "overview" | keyof PickLineContent;
const TAB_CATALOG: BlockCatalog<Tab> = {
  blocks: {
    overview: { ...BLOCKS.overview, icon: <FileText size={14} /> },
    subtasks: { ...BLOCKS.steps, icon: <ListTodo size={14} /> },
    files: { ...BLOCKS.files, icon: <FolderOpen size={14} /> },
    tags: { ...BLOCKS.tags, icon: <Tags size={14} /> },
  },
  standard: ["overview", "subtasks", "files", "tags"],
  storageKey: "tdo.pickDesk.detailTabs.v1",
  noun: "pick line",
};
const tools: Record<keyof PickLineContent, RowModalContentCustomization> = {
  subtasks: { id: "subtasks", label: "Subtasks", kind: "task", order: 0, source_column: "" },
  files: { id: "files", label: "Files & Sheets", kind: "attachment", order: 0, source_column: "" },
  tags: { id: "tags", label: "Tags", kind: "tags", order: 0, source_column: "" },
};

export default function PickLineRecordDialog({ line, canEdit, onClose }: { line: PickLine; canEdit: boolean; onClose: () => void }) {
  const [selectedTab, setSelectedTab] = useState<Tab>("overview");
  const [showTabs, setShowTabs] = useState(false);
  const layout = useBlockLayout(TAB_CATALOG);
  const { tabs, inOverview } = useLayoutTabs(layout.layout);
  const active = tabs.some(tab => tab.id === selectedTab) ? selectedTab : "overview";
  const tabPrefix = useId();
  const tabsButton = useRef<HTMLButtonElement>(null);
  const closeTabs = useCallback(() => {
    setShowTabs(false);
    tabsButton.current?.focus({ preventScroll: true });
  }, []);
  const [stored, setStored] = useState<PickLineContent | null>(null);
  const [draft, setDraft] = useState<PickLineContent>({});
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    pickDeskApi.lineContent(line.id).then(result => { if (current) setStored(result.items); })
      .catch(error => { if (current) setLoadError((error as Error).message); });
    return () => { current = false; };
  }, [line.id, retry]);

  useEffect(() => {
    if (!canEdit) return;
    let current = true;
    taskApi.meta().then(meta => { if (current) setUsers(meta.assignees || []); }).catch(() => undefined);
    return () => { current = false; };
  }, [canEdit]);

  async function save() {
    if (!canEdit || !stored || saving || Object.keys(draft).length === 0) return;
    const changes = draft;
    setSaving(true);
    setSaveError("");
    try {
      await pickDeskApi.saveLineContent(line.id, changes);
      setStored({ ...stored, ...changes });
      setDraft(current => Object.fromEntries(Object.entries(current).filter(([key, value]) => value !== changes[key as keyof PickLineContent])));
      setSaved(true);
    } catch (error) {
      setSaveError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const record: Record<string, string> = {
    SKU: line.sku, "Order #": line.order_ref, Qty: String(line.qty), Rack: line.rack,
    Channel: channelLabel(line.channel), Store: PICK_STORE_LABELS[line.store as keyof typeof PICK_STORE_LABELS] || line.store,
    Status: line.status_label, Section: SECTION_META[line.section].label, "Pick date": line.pick_date,
    "Vendor confirmation": line.vendor_conf, Notes: line.notes,
  };
  const dirty = Object.keys(draft).length > 0;
  const sections = active === "overview"
    ? inOverview.flatMap(({ id }) => id === "overview" ? [] : [id])
    : [active];

  // Large record window like the task dialog: fills the space between the rails (width capped by the rails, height by the screen).
  return <Modal workspace formDialog busy={saving} width={1760} height="100%" onClose={onClose}
    title={line.sku} subtitle={`Order #${line.order_ref} · ${SECTION_META[line.section].label}`} ariaLabel="Pick line details"
    headerActions={<>
      <button ref={tabsButton} type="button" data-panel-trigger className={`tm-btn ghost sm ${showTabs ? "on" : ""}`}
        aria-expanded={showTabs} onClick={() => setShowTabs(open => !open)}><Layers size={14} />Tabs</button>
      {showTabs && <TabsPanel api={layout} onClose={closeTabs} />}
    </>}
    toolbar={<ProductPopupTabs ariaLabel="Pick line sections" idPrefix={tabPrefix} panelId={`${tabPrefix}-panel`}
      tabs={tabs.map(({ id }) => ({ id, label: TAB_CATALOG.blocks[id].label, icon: TAB_CATALOG.blocks[id].icon }))}
      active={active} onChange={id => setSelectedTab(id as Tab)} />}
    footer={<><span role="status" className="mr-auto text-xs text-dark-text2">{dirty ? "Unsaved changes" : saved ? "Saved" : ""}</span>
      <button type="button" disabled={saving} onClick={onClose} className={BUTTON}>Close</button>
      {canEdit && dirty && <button type="button" disabled={saving} onClick={() => void save()} className={BUTTON_PRIMARY}>{saving ? "Saving…" : "Save changes"}</button>}
    </>}>
    <div className="space-y-3 p-5" role="tabpanel" id={`${tabPrefix}-panel`} aria-labelledby={`${tabPrefix}-${active}`}>
      {saveError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{saveError}</p>}
      {active === "overview" && <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(record).map(([label, value]) => <div key={label} className={`min-w-0 rounded-lg border border-dark-border bg-dark-bg px-3 py-2 ${label === "Notes" ? "sm:col-span-2 lg:col-span-3" : ""}`}>
          <dt className="text-[11px] font-medium text-dark-text2">{label}</dt>
          <dd className="mt-1 whitespace-pre-wrap break-words text-xs font-semibold text-dark-text">{value || "—"}</dd>
        </div>)}
      </dl>}
      {sections.length > 0 && (loadError ? <div className="flex flex-wrap items-center gap-2 text-xs">
        <p role="alert">{loadError}</p><button type="button" onClick={() => { setLoadError(""); setRetry(n => n + 1); }} className={BUTTON}>Retry</button>
      </div> : !stored ? <p role="status" className="text-xs text-dark-text2">Loading pick line content…</p> :
        sections.map(section => <section key={section} className={active === "overview" ? "space-y-3 border-t border-dark-border pt-4" : undefined}>
          {active === "overview" && <h3 className="text-sm font-semibold text-dark-text">{TAB_CATALOG.blocks[section].label}</h3>}
          <ContentEditor content={tools[section]} row={record} rows={[record]} value={draft[section] ?? stored[section] ?? {}}
            accountUsers={users} canEdit={canEdit && !saving} showTagSheetNote={false} attachmentKind="link" deleteUploadsOnRemove={false} contextLabel="Pick Desk"
            onChange={value => { setSaved(false); setDraft(current => ({ ...current, [section]: value })); }} />
        </section>))}
    </div>
  </Modal>;
}
