import { userColumnKey } from "../../lib/columnPrefs";
import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Layers } from "lucide-react";
import { WorkPopup, type PopupTab } from "../task_management/popup/WorkPopup";
import { BLOCKS, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog } from "../task_management/popup/blocks";
import { StepsTab } from "../task_management/popup/StepsTab";
import { StepFilesTab, TagsTab } from "../task_management/popup/parts";
import { findStep, linkName, type Step, type StepFile } from "../task_management/model";
import { useUserPreferenceState } from "../../hooks/useUserPreferenceState";

type Workspace = { subtasks: Step[]; files: StepFile[]; tags: string[] };
type Node = Workspace | Step;
const empty = (): Workspace => ({ subtasks: [], files: [], tags: [] });

function editNode<T extends Node>(root: T, path: string[], update: (node: Node) => Node): T {
  if (!path.length) return update(root) as T;
  const [id, ...rest] = path;
  return { ...root, subtasks: (root.subtasks || []).map(step => step.id === id ? editNode(step, rest, update) : step) };
}

export default function ProductErrorDetailModal({ issueKey, title, content, canEdit, onClose, extraTabs = [], trailingTabs = [], renderExtraTab, contextLabel = "Product error", badge, navigation, selectedTab, onSelectedTabChange, layoutKey = "productErrors.vendorModal.sections.v1", sizeStorageKey, footerContent, variant = "products" }: {
  issueKey: string; title: string; content: string; canEdit: boolean; onClose: () => void;
  extraTabs?: PopupTab[]; trailingTabs?: PopupTab[]; renderExtraTab?: (tab: string) => ReactNode; contextLabel?: string; badge?: ReactNode; navigation?: ReactNode; selectedTab?: string; onSelectedTabChange?: (tab: string) => void; layoutKey?: string; sizeStorageKey?: string; footerContent?: ReactNode; variant?: "task" | "products";
}) {
  const [saved, setSaved] = useUserPreferenceState<Record<string, Workspace>>("productErrors.issueWorkspaces", {});
  const [localTab, setLocalTab] = useState(extraTabs[0]?.key || "steps");
  const tab = selectedTab ?? localTab;
  const setTab = (key: string) => { setLocalTab(key); onSelectedTabChange?.(key); };
  const [path, setPath] = useState<string[]>([]);
  const [tabsPanelOpen, setTabsPanelOpen] = useState(false);
  const root = saved[issueKey] || empty();
  const selected = path.length ? findStep(root.subtasks, path) : null;
  const record: Node = selected || root;
  const steps = record.subtasks || [];
  const files = record.files || [];
  const tags = record.tags || [];
  const scope = selected ? path : [];
  const change = (update: (node: Node) => Node, relativePath: string[] = []) => {
    if (!canEdit) return;
    setSaved(previous => ({ ...previous, [issueKey]: editNode(previous[issueKey] || empty(), [...scope, ...relativePath], update) }));
  };
  const updateStep = (ids: string[], value: Partial<Step>) => change(node => ({ ...node, ...value, ...(value.status ? { done: value.status === "Done" } : {}), ...(value.done !== undefined && !value.status ? { status: value.done ? "Done" : "Open" } : {}) }), ids);
  const tagStep = (ids: string[], tag: string, add: boolean) => change(node => ({ ...node, tags: add ? [...new Set([...(node.tags || []), tag])] : (node.tags || []).filter(item => item !== tag) }), ids);
  const removeStep = (ids: string[]) => change(node => ({ ...node, subtasks: (node.subtasks || []).filter(step => step.id !== ids[ids.length - 1]) }), ids.slice(0, -1));
  const suggestions = [...new Set(Object.values(saved).flatMap(value => value.tags))];
  const allTabs: PopupTab[] = [...extraTabs, { key: "steps", label: BLOCKS.steps.label, icon: BLOCKS.steps.icon, count: steps.length }, { key: "files", label: BLOCKS.files.label, icon: BLOCKS.files.icon, count: files.length }, { key: "tags", label: BLOCKS.tags.label, icon: BLOCKS.tags.icon, count: tags.length }, ...trailingTabs];
  const catalog = useMemo<BlockCatalog<string>>(() => ({
    blocks: Object.fromEntries(allTabs.map(item => [item.key, { label: item.key === "competitors" ? "Competitor gaps" : item.label, icon: item.icon, desc: item.label, standard: true }])),
    standard: allTabs.map(item => item.key),
    storageKey: userColumnKey(layoutKey), noun: "vendor", audit: { alias: { subtasks: "steps" } },
  }), [extraTabs, trailingTabs, layoutKey]);
  const layoutApi = useBlockLayout(catalog);
  const layout = useLayoutTabs(layoutApi.layout);
  const visibleTabs = selected ? allTabs.filter(item => ["steps", "files", "tags"].includes(item.key)) : layout.tabs.map(item => allTabs.find(candidate => candidate.key === item.id)!).filter(Boolean);
  const activeTab = visibleTabs.some(item => item.key === tab) ? tab : visibleTabs[0]?.key || catalog.standard[0];
  const renderSection = (section: string) => <>
    {!selected && renderExtraTab?.(section)}
    {section === "steps" && <StepsTab steps={steps} canEdit={canEdit} groupColor="#6366f1" people={[]}
      onOpenStep={step => setPath([...scope, step.id])} onOpenPath={ids => setPath([...scope, ...ids])}
      onAdd={(text, id, status = "Open") => change(node => ({ ...node, subtasks: [...(node.subtasks || []), { id, text, status, done: status === "Done" }] }))}
      onAddChild={(ids, text, id) => change(node => ({ ...node, subtasks: [...(node.subtasks || []), { id, text, status: "Open", done: false }] }), ids)}
      onUpdate={(step, value) => updateStep([step.id], value)} onToggleDeep={(ids, done) => updateStep(ids, { done })}
      onTag={(step, tag, add) => tagStep([step.id], tag, add)}
      onBulkFields={(paths, fields) => paths.forEach(ids => updateStep(ids, fields))}
      onBulkTag={(paths, tag) => paths.forEach(ids => tagStep(ids, tag, true))}
      onBulkDelete={(paths, done) => { paths.forEach(removeStep); done(); }}
      onCopyText={text => { void navigator.clipboard.writeText(text).catch(() => {}); }}
      onMove={(step, index) => change(node => { const next = (node.subtasks || []).filter(item => item.id !== step.id); next.splice(Math.max(0, index), 0, step); return { ...node, subtasks: next }; })}
      onDelete={step => removeStep([step.id])} />}
    {section === "files" && <StepFilesTab files={files} canEdit={canEdit}
      onAdd={(url, id) => change(node => ({ ...node, files: [...(node.files || []), { id, url, name: linkName(url), kind: "source" as const }] }))}
      onRemove={file => change(node => ({ ...node, files: (node.files || []).filter(item => item.id !== file.id) }))}
      onRename={(file, name) => change(node => ({ ...node, files: (node.files || []).map(item => item.id === file.id ? { ...item, name } : item) }))} />}
    {section === "tags" && <TagsTab tags={tags} suggestions={suggestions} canEdit={canEdit} onAdd={tag => tagStep([], tag, true)} onRemove={tag => tagStep([], tag, false)} />}
  </>;
  return <WorkPopup review={{ kind: contextLabel, label: contextLabel }} sizeStorageKey={sizeStorageKey} variant={variant} leading={navigation} ariaLabel={`${contextLabel}: ${title}`} onClose={onClose}
    crumbs={<><button type="button" onClick={() => { setPath([]); setTab("steps"); }}>{contextLabel}</button>{path.map((id, index) => <span key={id} className="inline-flex items-center gap-1"><ChevronRight size={12} /><button type="button" onClick={() => setPath(path.slice(0, index + 1))}>{findStep(root.subtasks, path.slice(0, index + 1))?.text || "Subtask"}</button></span>)}</>}
    title={<h2 className="min-w-0 flex-1 text-xl font-bold break-words">{selected?.text || title}</h2>} kind={<span className="tm-pillbtn">{contextLabel}</span>}
    actions={!selected ? <>{badge && <div className="popup-header-badges">{badge}</div>}<button type="button" data-panel-trigger className={`tm-pillbtn ${tabsPanelOpen ? "on" : ""}`} aria-expanded={tabsPanelOpen} aria-label="Show or hide and reorder tabs" onClick={() => setTabsPanelOpen(open => !open)}><Layers size={14} />Tabs</button>{tabsPanelOpen && <TabsPanel api={layoutApi} onClose={() => setTabsPanelOpen(false)} />}</> : undefined}
    tabs={visibleTabs}
    activeTab={activeTab} onTab={setTab} footer={footerContent ?? <span className="text-xs text-dark-text3">Saved for your account in this browser.</span>}>
    {content && <details open className="mb-5 rounded-lg border border-dark-border p-4"><summary className="cursor-pointer text-xs font-semibold">{title}</summary><div className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words text-sm leading-relaxed">{content}</div></details>}
    {renderSection(activeTab)}
    {!selected && activeTab === catalog.standard[0] && layout.inOverview.map(item => <section key={item.id} className="mt-6 border-t border-dark-border pt-5"><h3 className="mb-4 flex items-center gap-2 text-sm font-semibold">{catalog.blocks[item.id].icon}{catalog.blocks[item.id].label}</h3>{renderSection(item.id)}</section>)}

  </WorkPopup>;
}
