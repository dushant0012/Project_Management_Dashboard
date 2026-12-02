import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CircleDot, Layers } from "lucide-react";
import { request } from "../../lib/api";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { expandDefaultTagGroups, SheetTagsPanel, type SheetTagCatalog, type SheetTagCategory } from "../SheetTagsPanel";
import { useEscapeLayer } from "../task_management/escape";
import { findStep, type Approval, type Assets, type ChecklistItem, type Op, type Step } from "../task_management/model";
import { BLOCKS, TabsPanel, useBlockLayout, useLayoutTabs, type BlockCatalog } from "../task_management/popup/blocks";
import { StepFilesTab, TagsTab, TaskFilesTab } from "../task_management/popup/parts";
import { RecordSubtasks, StepsTab } from "../task_management/popup/StepsTab";
import { WorkPopup } from "../task_management/popup/WorkPopup";

interface SettingWork {
  steps: Step[];
  files: Assets;
  approvals: Record<string, Approval>;
}

type DetailTab = "overview" | "steps" | "files" | "tags";
const DETAIL_TABS: Omit<BlockCatalog<DetailTab>, "storageKey"> = {
  blocks: { overview: BLOCKS.overview, steps: BLOCKS.steps, files: BLOCKS.files, tags: BLOCKS.tags },
  standard: ["overview", "steps", "files", "tags"],
  noun: "onboarding record",
};

function RecordTagsTab({ path, canEdit, sheetTags }: { path: string; canEdit: boolean; sheetTags: boolean }) {
  const load = useCallback(async () => {
    const data = await request<SheetTagCatalog>(path, { cache: "no-store" });
    return { ...data, categories: expandDefaultTagGroups(data.categories) };
  }, [path]);
  const save = useCallback((categories: SheetTagCategory[], selected: string[], previous: string[], revision?: string) => {
    if (!revision) return Promise.reject(new Error("Reload the tags before saving."));
    return request<SheetTagCatalog>(path, {
      method: "PUT", body: JSON.stringify({ categories, selected_tags: selected, previous_category_names: previous, revision }),
    });
  }, [path]);
  return <SheetTagsPanel value={{}} canEdit={canEdit} onChange={() => {}} storage={sheetTags ? "sheet" : "record"}
    tagMaxLength={sheetTags ? 200 : 40} loadTagCatalog={load} saveTagCatalog={save} />;
}

export function OnboardingDetailsDialog({ name, section, id, workPath, tagsPath, trackerPath, sheetTags = false, subtasks, canEdit,
  unavailableMessage = "Refresh the tracker to load this record’s details.", actions, children, onClose }: {
  name: string;
  section: string;
  id?: string;
  workPath?: string;
  tagsPath?: string;
  trackerPath: string;
  sheetTags?: boolean;
  subtasks?: { list: ChecklistItem[]; canEdit: boolean; onChange: (list: ChecklistItem[]) => Promise<string | null> } | null;
  canEdit: boolean;
  unavailableMessage?: string;
  actions?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>("overview");
  const [showTabs, setShowTabs] = useState(false);
  const preferenceKey = `tdo.onboardingTracker.${section}`;
  const layout = useBlockLayout({ ...DETAIL_TABS, storageKey: `${preferenceKey}.detailTabs.v1` });
  const { tabs, inOverview } = useLayoutTabs(layout.layout);
  const activeTab = tabs.some(item => item.id === tab) ? tab : "overview";
  const tabsButton = useRef<HTMLButtonElement>(null);
  const [stepPath, setStepPath] = useState<string[]>([]);
  const [work, setWork] = useState<SettingWork | null>(null);
  const [people, setPeople] = useState<string[]>([]);
  const [loading, setLoading] = useState(Boolean(workPath));
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<{ title: string; run: () => void } | null>(null);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(false);
  useEscapeLayer(() => setConfirm(null), Boolean(confirm));

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!workPath) return;
    setLoading(true);
    setError("");
    try {
      const loaded = await request<SettingWork>(workPath, { signal, cache: "no-store" });
      if (mounted.current && !signal?.aborted) setWork(loaded);
    } catch (reason) {
      if (mounted.current && !signal?.aborted) setError(reason instanceof Error ? reason.message : "Could not load this record’s work.");
    } finally {
      if (mounted.current && !signal?.aborted) setLoading(false);
    }
  }, [workPath]);

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = true;
    void load(controller.signal);
    return () => { mounted.current = false; controller.abort(); };
  }, [load]);

  const showingSteps = activeTab === "steps" || (activeTab === "overview" && inOverview.some(item => item.id === "steps"));
  useEffect(() => {
    if (!showingSteps || !sheetTags || !canEdit) return;
    const controller = new AbortController();
    request<{ people: { name: string }[] }>(trackerPath, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setPeople([...new Set(data.people.map(person => person.name).filter(Boolean))]); })
      .catch(() => {});
    return () => controller.abort();
  }, [showingSteps, sheetTags, canEdit, trackerPath]);

  function run(ops: Op[]) {
    if (!workPath || !canEdit || !ops.length) return;
    pending.current = pending.current.then(async () => {
      try {
        const updated = await request<SettingWork>(workPath, { method: "POST", body: JSON.stringify({ ops }) });
        if (mounted.current) { setWork(updated); setError(""); }
      } catch (reason) {
        if (mounted.current) setError(reason instanceof Error ? reason.message : "Could not save this change.");
      }
    });
  }

  const step = stepPath.length ? findStep(work?.steps ?? [], stepPath) : undefined;
  const scope = step ? stepPath : [];
  const steps = step ? step.subtasks ?? [] : work?.steps ?? [];
  const stepFiles = step?.files ?? [];
  const counts: Partial<Record<DetailTab, number>> = {
    steps: sheetTags ? steps.length : subtasks?.list.length,
    files: step ? stepFiles.length : Object.values(work?.files ?? {}).reduce((count, list) => count + list.length, 0),
  };
  const title = step?.text ?? name;
  const routeTo = (parts: string[]) => { setStepPath(parts); setTab("overview"); };

  function stepsTab() {
    return <StepsTab steps={steps} canEdit={canEdit} groupColor="#6366F1" people={people}
      onOpenStep={child => routeTo([...scope, child.id])} onOpenPath={ids => routeTo([...scope, ...ids])}
      onAdd={(text, id, status) => run([{ target: "steps", op: "add", path: scope, value: { id, text, ...(status && status !== "Open" ? { status } : {}) } }])}
      onAddChild={(ids, text, id) => run([{ target: "steps", op: "add", path: [...scope, ...ids], value: { id, text } }])}
      onUpdate={(child, value) => run([{ target: "steps", op: "update", path: [...scope, child.id], value }])}
      onToggleDeep={(ids, done) => run([{ target: "steps", op: "update", path: [...scope, ...ids], value: { done } }])}
      onTag={(child, tag, add) => run([{ target: "tags", op: add ? "add" : "delete", step_path: [...scope, child.id], value: tag }])}
      onBulkFields={(paths, value) => run(paths.map(ids => ({ target: "steps", op: "update", path: [...scope, ...ids], value })))}
      onBulkTag={(paths, tag) => run(paths.map(ids => ({ target: "tags", op: "add", step_path: [...scope, ...ids], value: tag })))}
      onBulkDelete={(paths, done) => {
        const selected = new Set(paths.map(ids => ids.join("/")));
        const parents = paths.filter(ids => !ids.slice(0, -1).some((_, i) => selected.has(ids.slice(0, i + 1).join("/"))));
        setConfirm({ title: "Delete selected subtasks?", run: () => {
          done(); run(parents.map(ids => ({ target: "steps", op: "delete", path: [...scope, ...ids] })));
        } });
      }}
      onCopyText={text => { void navigator.clipboard.writeText(text).catch(() => setError("Could not copy the subtasks.")); }}
      onMove={(child, index) => run([{ target: "steps", op: "move", path: [...scope, child.id], index: Math.max(0, index) }])}
      onDelete={child => setConfirm({ title: "Delete this subtask?", run: () => run([{ target: "steps", op: "delete", path: [...scope, child.id] }]) })} />;
  }

  function filesTab() {
    if (!work) return null;
    if (step) return <StepFilesTab files={stepFiles} canEdit={canEdit}
      onAdd={(url, id) => run([{ target: "files", op: "add", step_path: scope, value: { url, id } }])}
      onRemove={file => setConfirm({ title: "Remove this file?", run: () => run([{ target: "files", op: "delete", step_path: scope, id: file.id }]) })}
      onRename={(file, label) => run([{ target: "files", op: "update", step_path: scope, id: file.id, value: { name: label } }])} />;
    return <TaskFilesTab files={work.files} approvals={work.approvals} canEdit={canEdit} canReview={canEdit} recordLabel="this record"
      onAdd={(kind, url, id) => run([{ target: "files", op: "add", kind, value: { url, id } }])}
      onRemove={file => setConfirm({ title: "Remove this file?", run: () => run([{ target: "files", op: "delete", id: file.id }]) })}
      onRename={(file, label) => run([{ target: "files", op: "update", id: file.id, value: { name: label } }])}
      onApproval={(key, value) => run([{ target: "approvals", op: "set", key, value }])}
      onApproveAll={status => run([{ target: "approvals", op: "set_all", status }])} />;
  }

  function renderSection(id: Exclude<DetailTab, "overview">) {
    if (id === "steps" && !sheetTags) return subtasks
      ? <RecordSubtasks {...subtasks} viewStorageKey={`${preferenceKey}.subtasksView`} />
      : <p className="tm-muted">{unavailableMessage}</p>;
    if (id === "tags" && !step) return tagsPath
      ? <RecordTagsTab path={tagsPath} canEdit={canEdit} sheetTags={sheetTags} />
      : <p className="tm-muted">{unavailableMessage}</p>;
    if (!workPath) return <p className="tm-muted">{unavailableMessage}</p>;
    if (loading) return <p role="status" className="tm-muted">Loading…</p>;
    if (!work) return <button type="button" className="tm-btn ghost" onClick={() => void load()}>Retry</button>;
    if (id === "steps") return stepsTab();
    if (id === "files") return filesTab();
    return <TagsTab tags={step?.tags ?? []} suggestions={[]} canEdit={canEdit}
      onAdd={value => run([{ target: "tags", op: "add", step_path: scope, value }])}
      onRemove={value => run([{ target: "tags", op: "delete", step_path: scope, value }])} />;
  }

  return (
    <>
      <WorkPopup ariaLabel={title} crumbs={<><span>Onboarding</span><span aria-hidden>/</span><span>{section}</span>
        {id && !step && <><span aria-hidden>/</span><span className="tm-mono">{id}</span></>}
        {step && <><span aria-hidden>/</span><button type="button" onClick={() => routeTo(scope.slice(0, -1))}>Back to {scope.length === 1 ? name : "parent subtask"}</button></>}</>}
        title={<h2 className="tm-ttl">{title}</h2>} kind={<span className="tm-pillbtn"><CircleDot size={13} />{step ? "Subtask" : sheetTags ? "Setting" : section}</span>}
        tabs={tabs.map(({ id }) => ({ key: id, label: BLOCKS[id].label, icon: BLOCKS[id].icon, count: counts[id] }))}
        activeTab={activeTab} onTab={next => setTab(next as DetailTab)} onClose={onClose}
        actions={<>
          <button ref={tabsButton} type="button" data-panel-trigger className={`tm-btn ghost sm ${showTabs ? "on" : ""}`}
            aria-expanded={showTabs} onClick={() => setShowTabs(open => !open)}><Layers size={14} />Tabs</button>
          {showTabs && <TabsPanel api={layout} onClose={() => { setShowTabs(false); tabsButton.current?.focus({ preventScroll: true }); }} />}
          {!step && actions}
        </>}>
        {error && <p role="alert" className="tm-fielderr">{error}</p>}
        {activeTab === "overview" ? <>
          {step ? <p className="whitespace-pre-wrap">{step.notes || step.status || (step.done ? "Done" : "Open")}</p> : children}
          {inOverview.map(({ id }) => id !== "overview" && <section key={id} className="flex flex-col gap-[14px] border-t border-dark-border pt-4">{renderSection(id)}</section>)}
        </> : renderSection(activeTab)}
      </WorkPopup>
      {confirm && <ConfirmDialog open title={confirm.title} confirmLabel="Remove" cancelLabel="Cancel" confirmVariant="solid"
        onCancel={() => setConfirm(null)} onConfirm={() => { confirm.run(); setConfirm(null); }} />}
    </>
  );
}
