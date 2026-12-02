/*
 * The pop-up's "+ Add block" and "Tabs" from the Option E template.
 * Tabs: show/hide each section, show it inside Overview (1st) or as its own
 * tab (2nd), move it, delete an added block, reset. Add block: the standard
 * sections are always there; "Add more" offers only blocks this task's own
 * data can fill (steps, files, approvals, dates), so nothing shows sample data.
 * The layout is a per-person view preference, kept in this browser.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity, ArrowDown, ArrowUp, Camera, Check, CheckSquare, CircleCheck, Clock, FolderOpen, Image as ImageIcon, KanbanSquare, Layers,
  ClipboardList, ListChecks, ListTree, Plus, RefreshCw, Route, Tags, X, Wrench, FileText,
  ExternalLink as LinkOut, StickyNote,
} from "lucide-react";
import { useEscapeLayer } from "../escape";
import { ACCENTS, appliedDesign, safeUrl, type CustomBlock } from "../../task_template/design/design";
import { ProductTabIcon } from "../../products/ProductPopupHeader";
import { PriorityFlag, StatusPill, STEP_STATUS_OPTIONS, STATUS_COLOR } from "../ui";
import { approvalKey, stepStatus, timeAgo, workAssets, type Approval, type Asset, type Assets, type Step , shortDate } from "../model";

export type BlockId = "overview" | "steps" | "checklist" | "files" | "tags" | "activity" | "stepboard" | "tree" | "path" | "pics" | "status" | "proof" | "fresh" | "tools" | "reports" | "report";
export type BlockDef = { label: string; icon: ReactNode; desc: string; standard: boolean; taskOnly?: boolean };
export type LayoutItem<Id extends string = BlockId> = { id: Id; place: "tab" | "overview"; hidden: boolean };
export type LayoutKind = "task" | "step";
/** A pop-up's block library. Task Management's is BLOCKS; Audit brings its own.
 *  The first standard block is the Overview: always first, always shown. */
export type BlockCatalog<Id extends string = BlockId> = {
  blocks: Record<Id, BlockDef>; standard: readonly Id[]; storageKey: string; noun: string; allows?: (id: Id) => boolean;
  /** An audit pop-up starts from the tabs published in Audit Template › Customize; `alias` renames its ids to this pop-up's own ("subtasks" → "steps"). */
  audit?: { alias?: Record<string, Id> };
};
export type LayoutApi<Id extends string = BlockId> = {
  catalog: BlockCatalog<Id>; layout: LayoutItem<Id>[];
  toggle: (id: Id) => void; place: (id: Id, place: LayoutItem["place"]) => void; move: (id: Id, by: number) => void;
  remove: (id: Id) => void; add: (id: Id) => void; reset: () => void;
};

export const BLOCKS: Record<BlockId, BlockDef> = {
  tools: { label: "Tools", icon: <Wrench size={15} />, desc: "The assigned bot's tools and what they do", standard: true, taskOnly: true },
  report: { label: "Report", icon: <ClipboardList size={15} />, desc: "What people did on this task, by day: work done, how many, proof", standard: true, taskOnly: true },
  reports: { label: "Bot runs", icon: <FileText size={15} />, desc: "Bot results and work completion at the end of each run", standard: true, taskOnly: true },
  overview: { label: "Overview", icon: <ProductTabIcon label="Overview" />, desc: "Main details and notes", standard: true },
  steps: { label: "Subtasks", icon: <ListChecks size={15} />, desc: "Subtasks, each with its own subtasks", standard: true },
  checklist: { label: "Rules", icon: <CheckSquare size={15} />, desc: "Simple ticks, separate from subtasks", standard: true },
  files: { label: "Files & Sheets", icon: <FolderOpen size={15} />, desc: "Google Sheets, Docs, Drive and links", standard: true },
  tags: { label: "Tags", icon: <Tags size={15} />, desc: "Tags shared with the sheet", standard: true },
  activity: { label: "Activity", icon: <Activity size={15} />, desc: "Comments and changes", standard: true },
  stepboard: { label: "Subtask board", icon: <KanbanSquare size={15} />, desc: "Subtasks by status: Open → Done", standard: false },
  tree: { label: "Task tree", icon: <ListTree size={15} />, desc: "Every subtask and its subtasks at a glance", standard: false },
  path: { label: "Subtask path", icon: <Route size={15} />, desc: "The subtasks as a 1 → n path", standard: false },
  status: { label: "See status", icon: <CircleCheck size={15} />, desc: "How many subtasks are open, stuck, done", standard: false },
  pics: { label: "Pics", icon: <ImageIcon size={15} />, desc: "The task's work images", standard: false, taskOnly: true },
  proof: { label: "Proof of work", icon: <Camera size={15} />, desc: "Latest work image and its approval", standard: false, taskOnly: true },
  fresh: { label: "Data freshness", icon: <Clock size={15} />, desc: "When this task last changed", standard: false },
};

export const STANDARD: BlockId[] = ["overview", "steps", "report", "checklist", "files", "tags", "activity", "tools", "reports"];
const TASK_LAYOUT_KEY = "tdo.task_management.layout.task.v1";
const taskCatalog = (kind: LayoutKind): BlockCatalog<BlockId> => ({
  blocks: BLOCKS, standard: STANDARD.filter((id) => kind !== "step" || !BLOCKS[id].taskOnly), storageKey: `tdo.task_management.layout.${kind}.v1`, noun: kind,
  allows: (id) => !(kind === "step" && BLOCKS[id].taskOnly),
});
const defaultsOf = <Id extends string>(catalog: BlockCatalog<Id>): LayoutItem<Id>[] => {
  // A task pop-up starts from the tabs published in Task Template › Customize, when there are any.
  const published = catalog.storageKey === TASK_LAYOUT_KEY ? appliedDesign().tabs : undefined;
  if (catalog.audit && appliedDesign().tabs?.length) {
    const alias = catalog.audit.alias ?? {};
    const items: LayoutItem<Id>[] = [];
    for (const tab of appliedDesign().tabs ?? []) {
      const id = (alias[tab.id] ?? tab.id) as Id;
      if (id in catalog.blocks && !items.some((item) => item.id === id)) items.push({ id, place: tab.place, hidden: tab.hidden });
    }
    // Blocks the published design doesn't know (this pop-up's own) stay where they are by default.
    for (const id of catalog.standard) if (!items.some((item) => item.id === id)) items.push({ id, place: "tab", hidden: false });
    const first = catalog.standard[0];
    return [{ id: first, place: "tab", hidden: false }, ...items.filter((item) => item.id !== first)];
  }
  if (published?.length) {
    const items = (published as LayoutItem<Id>[]).filter((item) => item.id in catalog.blocks);
    for (const id of catalog.standard) if (!items.some((item) => item.id === id)) items.push({ id, place: "tab", hidden: true });
    const first = catalog.standard[0];
    return [{ id: first, place: "tab", hidden: false }, ...items.filter((item) => item.id !== first)];
  }
  return catalog.standard.map((id) => ({ id, place: "tab", hidden: false }));
};

function load<Id extends string>(catalog: BlockCatalog<Id>): LayoutItem<Id>[] {
  const allows = catalog.allows ?? (() => true);
  try {
    const stored = JSON.parse(localStorage.getItem(catalog.storageKey) || "null");
    if (Array.isArray(stored)) {
      const items = stored.filter((item): item is LayoutItem<Id> => item && item.id in catalog.blocks && allows(item.id as Id));
      // A standard section someone's old layout lost comes back, hidden-able but never gone.
      for (const id of catalog.standard) if (!items.some((item) => item.id === id)) items.push({ id, place: "tab", hidden: false });
      const first = catalog.standard[0];
      const overview = items.find((item) => item.id === first)!;
      overview.place = "tab";
      overview.hidden = false;
      return [overview, ...items.filter((item) => item.id !== first)];
    }
  } catch { /* fall back to the default layout */ }
  return defaultsOf(catalog);
}

export function useBlockLayout<Id extends string>(catalog: BlockCatalog<Id>): LayoutApi<Id> {
  const [layout, setLayout] = useState<LayoutItem<Id>[]>(() => load(catalog));
  const first = catalog.standard[0];
  const update = useCallback((next: (items: LayoutItem<Id>[]) => LayoutItem<Id>[]) => setLayout((items) => {
    const result = next(items);
    try { localStorage.setItem(catalog.storageKey, JSON.stringify(result)); } catch { /* not remembered, still works */ }
    return result;
  }), [catalog.storageKey]);
  return {
    catalog,
    layout,
    toggle: (id) => update((items) => items.map((item) => (item.id === id && id !== first ? { ...item, hidden: !item.hidden } : item))),
    place: (id, place) => update((items) => items.map((item) => (item.id === id && id !== first ? { ...item, place, hidden: false } : item))),
    move: (id, by) => update((items) => {
      const index = items.findIndex((item) => item.id === id);
      const target = index + by;
      if (index <= 0 || target <= 0 || target >= items.length) return items;
      const next = [...items];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    }),
    remove: (id) => update((items) => (catalog.blocks[id].standard ? items : items.filter((item) => item.id !== id))),
    add: (id) => update((items) => (items.some((item) => item.id === id) ? items : [...items, { id, place: "tab", hidden: false }])),
    reset: () => update(() => defaultsOf(catalog)),
  };
}

export function usePopupLayout(kind: LayoutKind): LayoutApi<BlockId> {
  const catalog = useMemo(() => taskCatalog(kind), [kind]);
  return useBlockLayout(catalog);
}

// ---------------------------------------------------------------- panels
function Panel({ title, sub, wide, onClose, children }: { title: string; sub: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEscapeLayer(onClose);
  useEffect(() => {
    // A click anywhere outside the panel closes it (the trigger toggles it itself).
    const away = (event: MouseEvent) => {
      const target = event.target as Element;
      if (!ref.current?.contains(target) && !target.closest?.("[data-panel-trigger]")) onClose();
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [onClose]);
  return (
    <div ref={ref} className={`tm-panel ${wide ? "wide" : ""}`} role="dialog" aria-label={title}>
      <div className="tm-panel-h"><div><b>{title}</b><small>{sub}</small></div><button type="button" className="tm-ibtn sm" aria-label="Close" onClick={onClose}><X size={15} /></button></div>
      <div className="tm-panel-b">{children}</div>
    </div>
  );
}

export function TabsPanel<Id extends string>({ api, onClose }: { api: LayoutApi<Id>; onClose: () => void }) {
  const first = api.catalog.standard[0];
  return (
    <Panel title="Show / hide sections" sub="1st = inside Overview · 2nd = its own tab" onClose={onClose}>
      {api.layout.map((item, index) => {
        const block = api.catalog.blocks[item.id];
        const fixed = item.id === first;
        return (
          <div key={item.id} className={`tm-tmr ${item.hidden ? "off" : ""}`}>
            <button type="button" className={`tm-ckb ${item.hidden ? "" : "on"}`} disabled={fixed} aria-pressed={!item.hidden}
              aria-label={item.hidden ? `Show ${block.label}` : `Hide ${block.label}`} onClick={() => api.toggle(item.id)}>
              {!item.hidden && <Check size={13} strokeWidth={3} />}
            </button>
            <span className="tm-tmr-name">{block.icon}{block.label}</span>
            {!fixed && (
              <>
                <span className="tm-seg mini" role="group" aria-label={`${block.label} placement`}>
                  <button type="button" className={item.place === "overview" ? "on" : ""} title="Show inside the Overview tab" onClick={() => api.place(item.id, "overview")}>1st</button>
                  <button type="button" className={item.place === "tab" ? "on" : ""} title="Give it its own tab" onClick={() => api.place(item.id, "tab")}>2nd</button>
                </span>
                <button type="button" className="tm-ibtn sm" aria-label={`Move ${block.label} up`} disabled={index <= 1} onClick={() => api.move(item.id, -1)}><ArrowUp size={14} /></button>
                <button type="button" className="tm-ibtn sm" aria-label={`Move ${block.label} down`} disabled={index === api.layout.length - 1} onClick={() => api.move(item.id, 1)}><ArrowDown size={14} /></button>
                {!block.standard && <button type="button" className="tm-delb" onClick={() => api.remove(item.id)}>Delete</button>}
              </>
            )}
          </div>
        );
      })}
      <button type="button" className="tm-btn ghost sm mt-2 self-start" onClick={api.reset}><RefreshCw size={13} />Reset to default</button>
    </Panel>
  );
}

export function AddBlockPanel<Id extends string>({ api, onAdded, onClose }: { api: LayoutApi<Id>; onAdded: (id: Id) => void; onClose: () => void }) {
  const { blocks, standard, noun, allows = () => true } = api.catalog;
  const available = (Object.keys(blocks) as Id[]).filter((id) => !blocks[id].standard && allows(id) && !api.layout.some((item) => item.id === id));
  return (
    <Panel title="Add a block" sub="Pick one. It opens as a new tab." wide onClose={onClose}>
      <div className="tm-panel-l">Standard · already in every {noun}</div>
      <div className="tm-tstd">{standard.map((id) => <span key={id}>{blocks[id].icon}{blocks[id].label}</span>)}</div>
      <div className="tm-panel-l">Add more</div>
      {available.length ? (
        <div className="tm-tpg">
          {available.map((id) => (
            <button key={id} type="button" onClick={() => { api.add(id); onAdded(id); onClose(); }}>
              {blocks[id].icon}<span><b>{blocks[id].label}</b><small>{blocks[id].desc}</small></span>
            </button>
          ))}
        </div>
      ) : <p className="tm-muted text-xs">Every block is already added.</p>}
    </Panel>
  );
}

export function PanelButtons({ open, setOpen }: { open: "tabs" | "add" | null; setOpen: (next: "tabs" | "add" | null) => void }) {
  return (
    <>
      <button type="button" data-panel-trigger className={`tm-btn ghost sm ${open === "add" ? "on" : ""}`} aria-expanded={open === "add"} onClick={() => setOpen(open === "add" ? null : "add")}><Plus size={14} />Add block</button>
      <button type="button" data-panel-trigger className={`tm-btn ghost sm ${open === "tabs" ? "on" : ""}`} aria-expanded={open === "tabs"} onClick={() => setOpen(open === "tabs" ? null : "tabs")}><Layers size={14} />Tabs</button>
    </>
  );
}

// ---------------------------------------------------------------- data blocks
export function StepBoardBlock({ steps, onOpen }: { steps: Step[]; onOpen: (step: Step) => void }) {
  if (!steps.length) return <p className="tm-muted text-xs">No subtasks yet.</p>;
  return (
    <div className="tm-sboard">
      {STEP_STATUS_OPTIONS.map((status) => (
        <div key={status} className="tm-sbc" style={{ ["--c" as string]: STATUS_COLOR[status] }}>
          <div className="tm-sbhead"><span className="tm-glabel" style={{ ["--c" as string]: STATUS_COLOR[status] }}>{status}</span><span className="tm-n">{steps.filter((s) => stepStatus(s) === status).length}</span></div>
          {steps.filter((s) => stepStatus(s) === status).map((step) => (
            <button key={step.id} type="button" className="tm-sbitem" onClick={() => onOpen(step)}>
              <span className="tm-sbtitle">{step.text}</span>
              {(step.assignee || step.priority || step.due_date || (step.subtasks ?? []).length > 0) && (
                <span className="tm-sbmeta">
                  {step.assignee && <span className="truncate">{step.assignee}</span>}
                  {step.priority && <PriorityFlag value={step.priority} />}
                  {step.due_date && <span>{shortDate(step.due_date)}</span>}
                  {(step.subtasks ?? []).length > 0 && <span>{step.subtasks!.length} {step.subtasks!.length === 1 ? "subtask" : "subtasks"}</span>}
                </span>
              )}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function TreeBlock({ steps, onOpen }: { steps: Step[]; onOpen: (path: string[]) => void }) {
  if (!steps.length) return <p className="tm-muted text-xs">No subtasks yet.</p>;
  const rows: ReactNode[] = [];
  const walk = (list: Step[], path: string[], depth: number) => list.forEach((step) => {
    const here = [...path, step.id];
    rows.push(
      <button key={here.join("/")} type="button" className="tm-tri" style={{ paddingLeft: 12 + depth * 22 }} onClick={() => onOpen(here)}>
        <span className={`tm-circ ${stepStatus(step) === "Done" ? "done" : ""}`} aria-hidden />
        <span className={`flex-1 ${stepStatus(step) === "Done" ? "tm-struck" : ""}`}>{step.text}</span>
        {step.assignee && <span className="tm-muted text-[12px]">{step.assignee}</span>}
        <StatusPill level={stepStatus(step)} />
      </button>,
    );
    walk(step.subtasks || [], here, depth + 1);
  });
  walk(steps, [], 0);
  return <div className="tm-tree">{rows}</div>;
}

export function PathBlock({ steps }: { steps: Step[] }) {
  if (!steps.length) return <p className="tm-muted text-xs">No subtasks yet.</p>;
  const current = steps.findIndex((s) => stepStatus(s) !== "Done");
  return (
    <div className="tm-spath">
      {steps.map((step, index) => {
        const done = stepStatus(step) === "Done";
        const state = done ? "done" : index === current ? "now" : "";
        return (
          <div key={step.id} className="contents">
            {index > 0 && <i className={`tm-spl ${stepStatus(steps[index - 1]) === "Done" ? "done" : ""}`} aria-hidden />}
            <div className={`tm-spn ${state}`}><span>{done ? <Check size={14} strokeWidth={3} /> : index + 1}</span><small title={step.text}>{step.text}</small><small>{done ? "Done" : index === current ? "Now" : "Next"}</small></div>
          </div>
        );
      })}
    </div>
  );
}

export function StatusBlock({ steps }: { steps: Step[] }) {
  const all: Step[] = [];
  const walk = (list: Step[]) => list.forEach((s) => { all.push(s); walk(s.subtasks || []); });
  walk(steps);
  return (
    <div className="tm-sicons">
      {(["Done", "Stuck", "Working on it", "Open"] as const).map((status) => (
        <div key={status} style={{ ["--c" as string]: STATUS_COLOR[status] }}>
          <CircleCheck size={18} aria-hidden /><span>{status}</span><b>{all.filter((s) => stepStatus(s) === status).length}</b>
        </div>
      ))}
    </div>
  );
}

export function FreshBlock({ updatedAt }: { updatedAt: string | null }) {
  const ageDays = updatedAt ? (Date.now() - Date.parse(updatedAt)) / 86_400_000 : Infinity;
  return (
    <div className="tm-fresh">
      <span className="tm-fr" style={{ ["--c" as string]: "#00B884" }}><RefreshCw size={13} />{updatedAt ? `Updated ${timeAgo(updatedAt)}` : "Never updated"}</span>
      {ageDays >= 2 && Number.isFinite(ageDays) && <span className="tm-fr" style={{ ["--c" as string]: "#E5484D" }}><Clock size={13} />Data is {Math.floor(ageDays)} days old</span>}
    </div>
  );
}

export function PicsBlock({ images, preview }: { images: Asset[]; preview: (asset: Asset) => ReactNode }) {
  if (!images.length) return <p className="tm-muted text-xs">No work images yet. Add one in Files & Sheets.</p>;
  return (
    <div className="tm-pics">
      {images.map((asset) => <figure key={asset.id}><div className="tm-pic">{preview(asset)}</div><figcaption title={asset.name}>{asset.name}</figcaption></figure>)}
    </div>
  );
}

export function ProofBlock({ files, approvals, canReview, preview, onApproval }: {
  files: Assets; approvals: Record<string, Approval>; canReview: boolean; preview: (asset: Asset) => ReactNode;
  onApproval: (key: string, value: Partial<Approval>) => void;
}) {
  const work = workAssets(files);
  if (!work.length) return <p className="tm-muted text-xs">No proof yet. Work images and videos added in Files & Sheets show here.</p>;
  const position = work.length - 1;
  const asset = work[position];
  const key = approvalKey(asset, position);
  const record = approvals[key] ?? { m1: false, m2: false, status: "Pending" };
  return (
    <div className="tm-proof">
      <figure><div className="tm-pic">{preview(asset)}</div><figcaption className="tm-muted text-xs">{asset.name}</figcaption></figure>
      <div className="tm-review">
        <b className="tm-head-font">Review</b>
        <span className="tm-row"><span className="tm-muted text-xs">Status</span><span className="tm-spill" style={{ ["--c" as string]: record.status === "Approved" ? "#00B884" : record.status === "Rejected" ? "#E5484D" : record.status === "Changes Requested" ? "#F7A41D" : "#87909E" }}>{record.status}</span></span>
        <span className="tm-muted text-xs">Manager 1 {record.m1 ? "approved" : "not yet"} · Manager 2 {record.m2 ? "approved" : "not yet"}</span>
        {canReview && (
          <span className="tm-row">
            <button type="button" className="tm-btn sm ok" onClick={() => onApproval(key, { status: "Approved", m1: true, m2: true })}>Approve</button>
            <button type="button" className="tm-btn sm warn" onClick={() => onApproval(key, { status: "Changes Requested" })}>Send back</button>
          </span>
        )}
      </div>
    </div>
  );
}

export function useLayoutTabs<Id extends string>(layout: LayoutItem<Id>[]) {
  return useMemo(() => ({
    tabs: layout.filter((item) => item.place === "tab" && !item.hidden),
    inOverview: layout.filter((item) => item.place === "overview" && !item.hidden),
  }), [layout]);
}

/** A block written in Task Template › Customize, the same in every task: a note, numbered steps, or a link. */
export const customIcon = <StickyNote size={15} />;
export function CustomBlockView({ block, framed = true }: { block: CustomBlock; framed?: boolean }) {
  const url = safeUrl(block.url);
  const lines = block.text.split("\n").map((line) => line.trim()).filter(Boolean);
  const swatch = ACCENTS.find((item) => item.value === block.color)?.swatch;
  return (
    <section className={`td-cb${framed ? " framed" : ""}`} style={swatch ? { ["--cb" as string]: swatch } : undefined}>
      {framed && <b className="td-cb-title">{customIcon}{block.title}</b>}
      {block.kind === "steps" ? <ol className="td-cb-steps">{lines.map((line, index) => <li key={index}>{line}</li>)}</ol>
        : block.kind === "link" ? (url ? <a className="tm-btn sm td-cb-link" href={url} target="_blank" rel="noopener noreferrer"><LinkOut size={13} aria-hidden />{block.text.trim() || "Open"}</a> : <p className="td-cb-text">No link yet.</p>)
        : <p className="td-cb-text">{block.text}</p>}
    </section>
  );
}
