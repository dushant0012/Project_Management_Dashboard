import ColorableTable from "../../table/ColorableTable";
/*
 * Steps inside the pop-up, in the same format as the main page (Loom 3:
 * "you should have this same format… keep everything in the same area"):
 * the view switch sits top-left, Grouping / Sheet / Board look like the page's.
 * Clicking a step opens the same big pop-up for it.
 */
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { checklist, MAX_SUBTASKS, type ChecklistItem } from "../../task_template/views/checklist";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Check, ChevronDown, ChevronRight, ExternalLink, GitBranch, LayoutGrid, Pencil, Plus, Route, Rows3, Sheet, Trash2 } from "lucide-react";
import { RowMenu, type MenuItem } from "../RowMenu";
import { DueChip, PriorityChip, TagChip } from "../BoardChips";
import { PRIORITY_CHOICES, priorityChoice, priorityValue, AvatarStack, ChoiceMenu, GroupLabel, PersonMenu, PriorityFlag, STATUS_COLOR, STEP_STATUS_OPTIONS, StatusPill, StepsProgress, TagChips, TimelineChip, ViewSwitch, SubtaskChip, SubtaskIcon } from "../ui";
import { countSteps, findStep, newClientId, peopleOf, shortDate, stepStatus, type Step, type StepStatus } from "../model";
import { InlineRename } from "./parts";
import { appliedDesign } from "../../task_template/design/design";
import { StepsBulkBar, type BulkFields } from "./StepsBulkBar";

type View = "table" | "sheet" | "board";

export function RecordSubtasks({ list, canEdit, viewStorageKey, onChange }: {
  list: ChecklistItem[]; canEdit: boolean; viewStorageKey: string; onChange: (list: ChecklistItem[]) => Promise<string | null>;
}) {
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);
  const change = (next: ChecklistItem[]) => {
    const request = ++revision.current;
    setError(null);
    void onChange(next).then(problem => { if (revision.current === request) setError(problem); });
  };
  return <section className="space-y-3">
    <StepsTab checklist steps={list} canEdit={canEdit} maxItems={MAX_SUBTASKS} viewStorageKey={viewStorageKey}
      onAdd={(text, id, status) => change([...list, { id, text, done: status === "Done" }])}
      onUpdate={(step, { text, status, done }) => change(list.map(item => item.id === step.id
        ? { ...item, text: text ?? item.text, done: status ? status === "Done" : done ?? item.done }
        : item))}
      onMove={(step, index, status) => {
        const reordered = checklist.remove(list, step.id);
        reordered.splice(index, 0, { id: step.id, text: step.text, done: status ? status === "Done" : step.done });
        change(reordered);
      }}
      onDelete={step => change(checklist.remove(list, step.id))} />
    {error && <p className="tm-fielderr" role="alert">{error}</p>}
  </section>;
}

// Fixed widths for every column but Subtask, which takes the rest (so names never squeeze to a letter a line).
const STEP_SHEET_COLS: [string, string | undefined][] = [
  ["#", "72px"], ["Subtask", undefined], ["Status", "124px"], ["Priority", "112px"], ["Assignee", "130px"], ["Start", "92px"],
  ["Due", "92px"], ["Subtasks", "132px"], ["Rules", "68px"], ["Files", "60px"], ["Tags", "110px"], ["Notes", "160px"], ["", "44px"],
];
const CHECKLIST_SHEET_COLS = STEP_SHEET_COLS.filter(([label]) => ["#", "Subtask", "Status", ""].includes(label));
const CHECKLIST_STATUSES: StepStatus[] = ["Open", "Done"];
const VIEW_KEY = "tdo.task_management.steps_view";

function savedView(key: string): View {
  try {
    const value = localStorage.getItem(key);
    // Grouping view hidden (Loom review): a saved "table" falls back to Sheet.
    if (value === "board" || value === "sheet") return value;
    // Nothing saved: the view published in Task Template › Customize (task subtasks only).
    return key === VIEW_KEY && appliedDesign().views?.steps === "board" ? "board" : "sheet";
  } catch {
    return "sheet";
  }
}

type TaskStepActions = {
  groupColor: string; people: string[];
  onOpenStep: (step: Step) => void;
  /** Opens a deeper step by its id path from this level (sub-subtasks). */
  onOpenPath?: (ids: string[]) => void;
  /** Ticks a deeper step, by its id path from this level. */
  onToggleDeep: (ids: string[], done: boolean) => void;
  onTag: (step: Step, tag: string, add: boolean) => void;
  /** One request for the whole selection; paths are id paths from this level. */
  onBulkFields: (paths: string[][], fields: BulkFields) => void;
  onBulkTag: (paths: string[][], tag: string) => void;
  onBulkDelete: (paths: string[][], done: () => void) => void;
  onCopyText: (text: string) => void;
  onAddChild?: (parentPath: string[], text: string, id: string) => void;
};

type StepsTabProps = {
  steps: Step[]; canEdit: boolean; maxItems?: number; viewStorageKey?: string;
  onAdd: (text: string, id: string, status?: StepStatus) => void;
  onUpdate: (step: Step, value: Partial<Pick<Step, "text" | "status" | "done" | "priority" | "assignee">>) => void;
  onMove?: (step: Step, index: number, status?: StepStatus) => void;
  onDelete: (step: Step) => void;
} & (({ checklist?: false } & TaskStepActions) | ({ checklist: true } & Partial<Record<keyof TaskStepActions, never>>));

export function StepsTab({ steps, canEdit, maxItems, viewStorageKey = VIEW_KEY, checklist = false,
  groupColor = STATUS_COLOR.Open, people = [], onOpenStep, onOpenPath, onToggleDeep, onTag, onBulkFields, onBulkTag, onBulkDelete, onCopyText,
  onAdd, onAddChild, onUpdate, onMove, onDelete }: StepsTabProps) {
  const [view, setView] = useState<View>(() => savedView(viewStorageKey));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingUnder, setAddingUnder] = useState<string[] | null>(null);
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  // Nested subtasks stay collapsed until opened, like the main board.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggleExpand = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const counts = countSteps(steps);
  const canAdd = canEdit && (maxItems === undefined || steps.length < maxItems);
  const sheetColumns = checklist ? CHECKLIST_SHEET_COLS : STEP_SHEET_COLS;

  // Ticked subtasks, as "id/id" paths from this level. Deleted ones drop out by themselves.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const pickedPaths = [...picked].map((key) => key.split("/")).filter((ids) => findStep(steps, ids));
  const togglePick = (key: string) => setPicked((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const pickBox = (key: string, text: string) => canEdit && !checklist && (
    <input type="checkbox" className={`tm-spick ${pickedPaths.length ? "show" : ""}`} checked={picked.has(key)} aria-label={`Select ${text}`}
      onClick={(e) => e.stopPropagation()} onChange={() => togglePick(key)} />
  );
  // The rows you can see: a subtask, and its own while it is open.
  const shownKeys = (list: Step[], ids: string[] = []): string[] => list.flatMap((step) => {
    const path = [...ids, step.id];
    return [path.join("/"), ...(expanded.has(path.join("/")) ? shownKeys(step.subtasks ?? [], path) : [])];
  });
  const everyKey = (list: Step[], ids: string[] = []): string[] => list.flatMap((step) => {
    const path = [...ids, step.id];
    return [path.join("/"), ...everyKey(step.subtasks ?? [], path)];
  });
  const allKeys = everyKey(steps);
  const pickAllNested = () => {
    setPicked(new Set(allKeys));
    // Open the parents, so everything selected can be seen.
    setExpanded((prev) => new Set([...prev, ...allKeys.filter((key) => (findStep(steps, key.split("/"))?.subtasks ?? []).length > 0)]));
  };
  const stepTags = (list: Step[]): string[] => list.flatMap((s) => [...(s.tags ?? []), ...stepTags(s.subtasks ?? [])]);
  const headBox = (list: Step[]) => {
    const keys = shownKeys(list);
    const all = keys.length > 0 && keys.every((key) => picked.has(key));
    return canEdit && keys.length > 0 && (
      <input type="checkbox" className={`tm-spick ${pickedPaths.length ? "show" : ""}`} checked={all} aria-label={all ? "Unselect all" : "Select all"}
        ref={(el) => { if (el) el.indeterminate = !all && keys.some((key) => picked.has(key)); }}
        onChange={() => setPicked((prev) => { const next = new Set(prev); keys.forEach((key) => { if (all) next.delete(key); else next.add(key); }); return next; })} />
    );
  };

  const changeView = (next: View) => {
    if (next !== view) setAdding(false);
    setView(next);
    try { localStorage.setItem(viewStorageKey, next); } catch { /* the choice just is not remembered */ }
  };

  const menuFor = (step: Step, index: number): MenuItem[] => [
    ...(onOpenStep ? [{ label: "Open", icon: <ExternalLink size={14} />, onSelect: () => onOpenStep(step) }] : []),
    ...(canEdit ? [
      ...(onAddChild ? [{ label: "Add nested subtask", icon: <Plus size={14} />, onSelect: () => setAddingUnder([step.id]) }] : []),
      { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(step.id) },
      { label: stepStatus(step) === "Done" ? "Mark not done" : "Mark done", icon: <Check size={14} />, onSelect: () => onUpdate(step, { done: stepStatus(step) !== "Done" }) },
      ...(onMove ? [
        { separator: true as const },
        { heading: "Move" },
        { label: "Move up", icon: <ArrowUp size={14} />, onSelect: () => onMove(step, index - 1), disabled: index === 0 },
        { label: "Move down", icon: <ArrowDown size={14} />, onSelect: () => onMove(step, index + 1), disabled: index === steps.length - 1 },
        { label: "Move to top", icon: <ArrowUpToLine size={14} />, onSelect: () => onMove(step, 0), disabled: index === 0 },
        { label: "Move to bottom", icon: <ArrowDownToLine size={14} />, onSelect: () => onMove(step, steps.length - 1), disabled: index === steps.length - 1 },
      ] : []),
      { separator: true as const },
      { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => onDelete(step) },
    ] : []),
  ];

  const title = (step: Step) => renaming === step.id
    ? <InlineRename value={step.text} max={500} onSave={(text) => { setRenaming(null); onUpdate(step, { text }); }} onCancel={() => setRenaming(null)} />
    : <span className={`tm-tt ${stepStatus(step) === "Done" ? "tm-struck" : ""}`}>{step.text}</span>;

  // Sheet: a click on the name renames it in place (Sir's review); the rest of the row opens the subtask.
  const sheetTitle = (step: Step) => renaming === step.id || !canEdit ? title(step)
    : <button type="button" className={`tm-tt tm-steptitle ${stepStatus(step) === "Done" ? "tm-struck" : ""}`} title="Click to rename"
        onClick={(e) => { e.stopPropagation(); setRenaming(step.id); }}>{step.text}</button>;

  const circle = (step: Step) => (
    <button type="button" className={`tm-circ ${stepStatus(step) === "Done" ? "done" : ""}`} disabled={!canEdit}
      aria-label={stepStatus(step) === "Done" ? `Mark ${step.text} not done` : `Mark ${step.text} done`}
      onClick={(e) => { e.stopPropagation(); onUpdate(step, { done: stepStatus(step) !== "Done" }); }}>
      {stepStatus(step) === "Done" && <Check size={10} strokeWidth={3} />}
    </button>
  );

  const deepCircle = (ids: string[], step: Step) => {
    const done = stepStatus(step) === "Done";
    return (
      <button type="button" className={`tm-circ sm ${done ? "done" : ""}`} disabled={!canEdit} aria-label={done ? `Mark ${step.text} not done` : `Mark ${step.text} done`}
        onClick={(e) => { e.stopPropagation(); onToggleDeep?.(ids, !done); }}>{done && <Check size={9} strokeWidth={3} />}</button>
    );
  };

  const addRow = (status?: StepStatus) => adding
    ? <AddStepInput onAdd={(text) => onAdd(text, newClientId("s"), status)} onDone={() => setAdding(false)} />
    : <button type="button" onClick={() => setAdding(true)}><Plus size={14} />Add subtask</button>;

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const childProgress = (step: Step, ids: string[]) => {
    const inner = countSteps(step.subtasks);
    // Progress on the left, a tidy "+" on the right edge of the cell.
    return <span className="tm-subcell"><span className="min-w-0"><StepsProgress done={inner.done} total={inner.total} /></span>
      {canEdit && onAddChild && <button type="button" className="tm-subadd" aria-label={`Add subtask under ${step.text}`} title="Add nested subtask" onClick={event => { event.stopPropagation(); setAddingUnder(ids); }}><Plus size={13} aria-hidden /></button>}
    </span>;
  };
  const peopleCell = (step: Step) => (
    <PersonMenu multiple value={step.assignee ?? null} people={people} disabled={!canEdit} onPick={(name) => onUpdate(step, { assignee: name })} />
  );
  const statusCell = (step: Step) => (canEdit
    ? <ChoiceMenu label="Status" value={stepStatus(step)} options={checklist ? CHECKLIST_STATUSES : STEP_STATUS_OPTIONS} onPick={(status) => onUpdate(step, { status })} render={(v) => <StatusPill level={v} />} />
    : <StatusPill level={stepStatus(step)} />);
  const priorityCell = (step: Step) => (canEdit
    ? <ChoiceMenu label="Priority" value={priorityChoice(step.priority ?? "")} options={PRIORITY_CHOICES} onPick={(p) => onUpdate(step, { priority: priorityValue(p) })} render={(v) => <PriorityFlag value={v} />} />
    : step.priority ? <PriorityFlag value={step.priority} /> : <span className="tm-muted">—</span>);

  // Sub-subtasks open under their subtask like a dropdown; deeper levels nest the same way.
  const nested = (parent: Step, ids: string[], depth: number): ReactNode[] => (parent.subtasks ?? []).flatMap((child) => {
    const childIds = [...ids, child.id];
    const key = childIds.join("/");
    const inner = countSteps(child.subtasks);
    const open = expanded.has(key);
    return [
      <tr key={key} className={`tm-row-click tm-subrow ${picked.has(key) ? "tm-picked" : ""}`} onClick={() => (onOpenPath ? onOpenPath(childIds) : onOpenStep?.(parent))}>
        <td className="l"><span className="tm-tname" style={{ paddingLeft: depth * 22 }}>
          {pickBox(key, child.text)}
          {inner.total > 0
            ? <button type="button" className={`tm-subx ${open ? "open" : ""}`} aria-expanded={open} aria-label={`Show subtasks of ${child.text}`} onClick={(e) => { e.stopPropagation(); toggleExpand(key); }}><ChevronDown size={13} aria-hidden /></button>
            : <span className="tm-subx" aria-hidden />}
          {deepCircle(childIds, child)}
          <span className={`tm-tt ${stepStatus(child) === "Done" ? "tm-struck" : ""}`}>{child.text}</span>
          {inner.total > 0 && <span className="tm-subn"><SubtaskIcon size={12} />{inner.total}</span>}
        </span></td>
        <td><AvatarStack names={peopleOf(child.assignee)} /></td>
        <td className="fill"><StatusPill level={stepStatus(child)} /></td>
        <td>{child.priority ? <PriorityFlag value={child.priority} /> : <span className="tm-muted">—</span>}</td>
        <td><TimelineChip start={child.start_date} due={child.due_date} done={stepStatus(child) === "Done"} color={groupColor} /></td>
        <td>{childProgress(child, childIds)}</td>
        <td className="w-10" />
      </tr>,
      ...(open ? nested(child, childIds, depth + 1) : []),
    ];
  });

  const rows = (list: Step[]) => list.flatMap((step) => {
    const index = steps.indexOf(step);
    const inner = countSteps(step.subtasks);
    const open = expanded.has(step.id);
    return [
      <tr key={step.id} className={`tm-row-click ${picked.has(step.id) ? "tm-picked" : ""}`} onClick={() => onOpenStep?.(step)}>
        <td className="l"><span className="tm-tname">
          {pickBox(step.id, step.text)}
          {inner.total > 0 && <button type="button" className={`tm-subx ${open ? "open" : ""}`} aria-expanded={open} aria-label={`Show subtasks of ${step.text}`} onClick={(e) => { e.stopPropagation(); toggleExpand(step.id); }}><ChevronDown size={13} aria-hidden /></button>}
          {circle(step)}{title(step)}{inner.total > 0 && <span className="tm-subn"><SubtaskIcon size={12} />{inner.total}</span>}</span></td>
        <td onClick={stop}>{peopleCell(step)}</td>
        <td className="fill" onClick={stop}>{statusCell(step)}</td>
        <td onClick={stop}>{priorityCell(step)}</td>
        <td><TimelineChip start={step.start_date} due={step.due_date} done={stepStatus(step) === "Done"} color={groupColor} /></td>
        <td>{childProgress(step, [step.id])}</td>
        <td className="w-10" onClick={(e) => e.stopPropagation()}><RowMenu items={menuFor(step, index)} label={`Actions for ${step.text}`} /></td>
      </tr>,
      ...(open ? nested(step, [step.id], 1) : []),
    ];
  });

  // The sheet shows the same tree, numbered 1.1, 1.1.1.
  const nestedSheet = (parent: Step, ids: string[], number: string, depth: number): ReactNode[] => (parent.subtasks ?? []).flatMap((child, i) => {
    const childIds = [...ids, child.id];
    const key = childIds.join("/");
    const inner = countSteps(child.subtasks);
    const ticks = child.checklist || [];
    const done = stepStatus(child) === "Done";
    const label = `${number}.${i + 1}`;
    return [
      <tr key={key} className={`tm-row-click tm-subrow ${picked.has(key) ? "tm-picked" : ""}`} onClick={() => (onOpenPath ? onOpenPath(childIds) : onOpenStep?.(parent))}>
        <td><span className="tm-mono">{label}</span></td>
        <td className="tw"><span className="tm-tname !min-w-0" style={{ paddingLeft: depth * 22 }}>
          {pickBox(key, child.text)}
          {deepCircle(childIds, child)}
          <span className={`tm-tt ${done ? "tm-struck" : ""}`}>{child.text}</span>
          {subChip(key, child)}
        </span></td>
        <td><StatusPill level={stepStatus(child)} /></td>
        <td>{child.priority ? <PriorityFlag value={child.priority} /> : <span className="tm-muted">—</span>}</td>
        <td><AvatarStack names={peopleOf(child.assignee)} /></td>
        <td>{child.start_date ? shortDate(child.start_date) : <span className="tm-muted">—</span>}</td>
        <td>{child.due_date ? shortDate(child.due_date) : <span className="tm-muted">—</span>}</td>
        <td>{childProgress(child, childIds)}</td>
        <td>{ticks.length ? `${ticks.filter((t) => t.done).length}/${ticks.length}` : <span className="tm-muted">—</span>}</td>
        <td>{child.files?.length || <span className="tm-muted">—</span>}</td>
        <td><TagChips tags={child.tags || []} /></td>
        <td className="note"><span className="line-clamp-2">{child.notes || <span className="tm-muted">—</span>}</span></td>
        <td className="tm-sheetact" />
      </tr>,
      ...(expanded.has(key) ? nestedSheet(child, childIds, label, depth + 1) : []),
    ];
  });
  // Like ClickUp: after the name, "⑂ 2" (its own subtasks); a click opens or closes them in place.
  const subChip = (key: string, step: Step) => {
    return <SubtaskChip count={step.subtasks?.length ?? 0} open={expanded.has(key)} onToggle={() => toggleExpand(key)} name={step.text} />;
  };
  const subArrow = (key: string, step: Step, total: number) => (total > 0
    ? <button type="button" className={`tm-subx ${expanded.has(key) ? "open" : ""}`} aria-expanded={expanded.has(key)} aria-label={`Show subtasks of ${step.text}`} onClick={(e) => { e.stopPropagation(); toggleExpand(key); }}><ChevronDown size={13} aria-hidden /></button>
    : <span className="tm-subx" aria-hidden />);

  if (!steps.length) return (
    <div className="min-w-0 rounded-xl border border-dark-border bg-dark-bg2 p-5">
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-dark-bg3 text-dark-text3"><GitBranch size={18} aria-hidden /></span>
        <p className="text-sm font-medium text-dark-text2">No subtasks yet.</p>
      </div>
      {canAdd && <div className="tm-addrow mt-4">{addRow()}</div>}
    </div>
  );

  return (
    <div className="min-w-0 space-y-3">
      <div className="tm-vbar">
        <div className="tm-row">
          <ViewSwitch label="Subtasks view" value={view} onChange={changeView} options={[
            { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
            // Hidden for now, kept for later: { key: "table", label: "Grouping", icon: <Rows3 size={15} /> },
            { key: "board", label: "Board", icon: <LayoutGrid size={15} /> },
          ]} />
          {counts.total > 0 && <span className="tm-muted text-xs">{counts.done} of {counts.total} done{!checklist && " · change people, status or priority right here · click a subtask to open it"}</span>}
        </div>
        {counts.total > 0 && <StepsProgress done={counts.done} total={counts.total} />}
      </div>

      {canEdit && addingUnder && onAddChild && <div className="mb-4 rounded-lg border border-dark-border bg-dark-bg3 p-3">
        <div className="mb-2 flex items-center justify-between text-xs"><b>Add subtask under {findStep(steps, addingUnder)?.text}</b><button type="button" className="tm-link" onClick={() => setAddingUnder(null)}>Cancel</button></div>
        <AddStepInput key={addingUnder.join("/")} onAdd={text => {
          onAddChild(addingUnder, text, newClientId("s"));
          setExpanded(previous => new Set([...previous, ...addingUnder.map((_, index) => addingUnder.slice(0, index + 1).join("/"))]));
        }} onDone={() => setAddingUnder(null)} />
      </div>}
      {canEdit && pickedPaths.length > 0 && view !== "board" && (
        <div className="tm-spickall" role="group" aria-label="Select more subtasks">
          {allKeys.length > steps.length && <button type="button" disabled={allKeys.every((key) => picked.has(key))} onClick={pickAllNested}>Select all, including nested ({allKeys.length})</button>}
        </div>
      )}

      {view === "table" && (
        <div className="flex flex-col gap-4">
          {[{ key: "Open", color: "#7B68EE", list: steps.filter((s) => stepStatus(s) !== "Done") },
            { key: "Done", color: STATUS_COLOR.Done, list: steps.filter((s) => stepStatus(s) === "Done") }].map((group) => {
            const isClosed = closed.has(group.key);
            if (group.key === "Done" && !group.list.length) return null;
            return (
              <section key={group.key} className="tm-mgrp" style={{ ["--g" as string]: group.color }}>
                <div className="tm-mgh">
                  <button type="button" className={`tm-gtoggle ${isClosed ? "closed" : ""}`} aria-expanded={!isClosed}
                    onClick={() => setClosed((prev) => { const next = new Set(prev); if (next.has(group.key)) next.delete(group.key); else next.add(group.key); return next; })}>
                    <ChevronDown size={16} aria-hidden /><span className="tm-gname">{group.key}</span>
                  </button>
                  <span className="tm-n">{group.list.length}</span>
                </div>
                {!isClosed && (
                  <div className="overflow-x-auto">
                    <ColorableTable id="popup-StepsTab-1"><table className="tm-mtable tm-subtasks-table">
                      <colgroup><col /><col style={{ width: 125 }} /><col style={{ width: 125 }} /><col style={{ width: 110 }} /><col style={{ width: 125 }} /><col style={{ width: 150 }} /><col style={{ width: 42 }} /></colgroup>
                      <thead><tr><th className="l"><span className="inline-flex items-center gap-2">{headBox(group.list)}Subtask</span></th><th>People</th><th>Status</th><th>Priority</th><th>Due</th><th>Subtasks</th><th className="w-10"><span className="sr-only">Actions</span></th></tr></thead>
                      <tbody>
                        {rows(group.list)}
                        {!group.list.length && <tr><td colSpan={7} className="tm-muted !text-center">No open subtasks.</td></tr>}
                        {canAdd && group.key === "Open" && <tr className="tm-addrow"><td colSpan={7}>{addRow()}</td></tr>}
                      </tbody>
                    </table></ColorableTable>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {view === "sheet" && (
        <div className="tm-sheet tm-stepsheet">
          <ColorableTable id={checklist ? "popup-StepsTab-checklist" : "popup-StepsTab-2"}><table>
            {/* Set widths, so the free space is shared out instead of all going to Notes. */}
            <colgroup>{sheetColumns.map(([h, w]) => <col key={h} style={{ width: w }} />)}</colgroup>
            <thead><tr>{sheetColumns.map(([h]) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {steps.flatMap((step, index) => {
                const ticks = step.checklist || [];
                return [
                  <tr key={step.id} className={`${onOpenStep ? "tm-row-click" : ""} ${picked.has(step.id) ? "tm-picked" : ""}`} onClick={onOpenStep ? () => onOpenStep(step) : undefined}>
                    <td><span className="tm-mono">{index + 1}</span></td>
                    <td className="tw"><span className="tm-tname !min-w-0">{pickBox(step.id, step.text)}{circle(step)}{sheetTitle(step)}{!checklist && subChip(step.id, step)}</span></td>
                    <td onClick={stop}>{statusCell(step)}</td>
                    {!checklist && <>
                    <td onClick={stop}>{priorityCell(step)}</td>
                    <td onClick={stop}>{peopleCell(step)}</td>
                    <td>{step.start_date ? shortDate(step.start_date) : <span className="tm-muted">—</span>}</td>
                    <td>{step.due_date ? shortDate(step.due_date) : <span className="tm-muted">—</span>}</td>
                    <td>{childProgress(step, [step.id])}</td>
                    <td>{ticks.length ? `${ticks.filter((t) => t.done).length}/${ticks.length}` : <span className="tm-muted">—</span>}</td>
                    <td>{step.files?.length || <span className="tm-muted">—</span>}</td>
                    <td><TagChips tags={step.tags || []} /></td>
                    <td className="note"><span className="line-clamp-2">{step.notes || <span className="tm-muted">—</span>}</span></td>
                    </>}
                    <td className="tm-sheetact" onClick={stop}>{(canEdit || onOpenStep) && <RowMenu items={menuFor(step, index)} label={`Actions for ${step.text}`} />}</td>
                  </tr>,
                  ...(expanded.has(step.id) ? nestedSheet(step, [step.id], String(index + 1), 1) : []),
                ];
              })}
              {canAdd && <tr className="tm-addrow"><td colSpan={sheetColumns.length}>{addRow()}</td></tr>}
            </tbody>
          </table></ColorableTable>
        </div>
      )}

      {view === "board" && <StepsBoard steps={steps} canEdit={canEdit} canAdd={canAdd} checklist={checklist} onMove={onMove} onOpenStep={onOpenStep} onOpenPath={onOpenPath} onToggleDeep={onToggleDeep} onTag={onTag} people={people} onUpdate={onUpdate} onAdd={onAdd} menuFor={menuFor}
        renamingId={renaming} renderTitle={checklist ? sheetTitle : title} />}
      {canEdit && !canAdd && <p className="tm-muted text-xs">This record can hold up to {maxItems} subtasks.</p>}

      {canEdit && pickedPaths.length > 0 && view !== "board" && (
        <StepsBulkBar count={pickedPaths.length} people={people} tags={[...new Set(stepTags(steps))].sort()}
          onFields={(fields) => onBulkFields?.(pickedPaths, fields)} onTag={(tag) => onBulkTag?.(pickedPaths, tag)}
          onCopy={() => onCopyText?.(pickedPaths.map((ids) => findStep(steps, ids)?.text ?? "").join(String.fromCharCode(10)))}
          onDelete={() => onBulkDelete?.(pickedPaths, () => setPicked(new Set()))} onClear={() => setPicked(new Set())} />
      )}
    </div>
  );
}

function StepsBoard({ steps, canEdit, canAdd, checklist, onMove, onOpenStep, onOpenPath, onToggleDeep, onTag, people, onUpdate, onAdd, menuFor, renamingId, renderTitle }: {
  /** Rename from a card's menu opens the box on that card (the same rename as Sheet). */
  renamingId?: string | null; renderTitle?: (step: Step) => ReactNode;
  steps: Step[]; canEdit: boolean; canAdd: boolean; checklist: boolean;
  onMove?: (step: Step, index: number, status?: StepStatus) => void; onOpenStep?: (step: Step) => void; onOpenPath?: (ids: string[]) => void;
  onToggleDeep?: (ids: string[], done: boolean) => void; onTag?: (step: Step, tag: string, add: boolean) => void; people: string[];
  onUpdate: (step: Step, value: Partial<Pick<Step, "status" | "done" | "assignee" | "priority" | "due_date">>) => void;
  onAdd: (text: string, id: string, status?: StepStatus) => void; menuFor: (step: Step, index: number) => MenuItem[];
}) {
  const [over, setOver] = useState<StepStatus | null>(null);
  const allTags = [...new Set(steps.flatMap((s) => s.tags ?? []))];
  const [adding, setAdding] = useState<StepStatus | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggle = (key: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  // Where a dragged card will land: before or after the card under the pointer (same column or another).
  const [mark, setMark] = useState<{ id: string; before: boolean } | null>(null);
  const drop = (event: DragEvent, status: StepStatus) => {
    event.preventDefault();
    setOver(null);
    const at = mark;
    setMark(null);
    const step = steps.find((s) => s.id === event.dataTransfer.getData("text/x-step-id"));
    if (!step) return;
    const target = at && at.id !== step.id ? steps.find((s) => s.id === at.id) : undefined;
    const fromIndex = steps.indexOf(step);
    const statusChanged = stepStatus(step) !== status;
    if (checklist && onMove) {
      const toIndex = target && at && stepStatus(target) === status ? steps.filter((s) => s.id !== step.id).indexOf(target) + (at.before ? 0 : 1) : fromIndex;
      if (statusChanged || toIndex !== fromIndex) onMove(step, toIndex, status);
      return;
    }
    if (statusChanged) onUpdate(step, { status });
    if (!onMove || !target || stepStatus(target) !== status) return;
    // The server takes the card out, then puts it back at this index of the remaining cards.
    const rest = steps.filter((s) => s.id !== step.id);
    const index = rest.indexOf(target) + (at!.before ? 0 : 1);
    if (index !== fromIndex) onMove(step, index);
  };
  return (
    <div className="tm-kan">
      {(checklist ? CHECKLIST_STATUSES : STEP_STATUS_OPTIONS).map((status) => {
        const list = steps.filter((s) => stepStatus(s) === status);
        return (
          <div key={status} className={`tm-kcol ${over === status ? "over" : ""}`} style={{ ["--c" as string]: STATUS_COLOR[status] }}
            onDragOver={(e) => { if (canEdit) { e.preventDefault(); setOver(status); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setOver((v) => (v === status ? null : v)); setMark(null); } }}
            onDrop={(e) => drop(e, status)}>
            <div className="tm-kh"><GroupLabel text={status} color={STATUS_COLOR[status]} /><span className="tm-n">{list.length}</span></div>
            <div className="tm-kbody">
              {list.map((step) => (
                <article key={step.id} className={`tm-kcard tm-kc2 ${mark?.id === step.id ? (mark.before ? "tm-drop-before" : "tm-drop-after") : ""}`} draggable={canEdit && renamingId !== step.id}
                  role={onOpenStep ? "button" : undefined} tabIndex={onOpenStep ? 0 : undefined}
                  onDragStart={(e) => { e.dataTransfer.setData("text/x-step-id", step.id); e.dataTransfer.effectAllowed = "move"; }}
                  onDragEnd={() => { setMark(null); setOver(null); }}
                  onDragOver={(e) => {
                    if (!canEdit || !onMove) return;
                    const box = e.currentTarget.getBoundingClientRect();
                    const before = e.clientY < box.top + box.height / 2;
                    if (mark?.id !== step.id || mark.before !== before) setMark({ id: step.id, before });
                  }}
                  onClick={onOpenStep ? () => onOpenStep(step) : undefined}
                  onKeyDown={onOpenStep ? (e) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpenStep(step); } : undefined}
                  aria-label={onOpenStep ? `Open ${step.text}` : undefined}>
                  <div className="flex items-start gap-2">
                    <div className="tm-ktitle flex min-w-0 flex-1">{(checklist || renamingId === step.id) && renderTitle ? renderTitle(step) : step.text}</div>
                    {(canEdit || onOpenStep) && <span onClick={(e) => e.stopPropagation()}><RowMenu items={menuFor(step, steps.indexOf(step))} label={`Actions for ${step.text}`} /></span>}
                  </div>
                  {!checklist && <><div className="tm-kcchips" onClick={(e) => e.stopPropagation()}>
                    <span className="tm-kchip person"><PersonMenu multiple compact value={step.assignee ?? null} people={people} disabled={!canEdit} onPick={(assignee) => onUpdate(step, { assignee })} /></span>
                    <DueChip value={step.due_date ?? null} overdue={Boolean(step.due_date) && stepStatus(step) !== "Done" && step.due_date! < new Date().toISOString().slice(0, 10)} disabled={!canEdit} onPick={(due_date) => onUpdate(step, { due_date })} />
                    <PriorityChip value={step.priority ?? ""} disabled={!canEdit} onPick={(priority) => onUpdate(step, { priority })} />
                    <TagChip tags={step.tags ?? []} allTags={allTags} disabled={!canEdit} onToggle={(tag, add) => onTag?.(step, tag, add)} />
                  </div>
                  <SubList parent={step} ids={[step.id]} expanded={expanded} toggle={toggle} open={(ids) => (onOpenPath ? onOpenPath(ids) : onOpenStep?.(step))} tick={canEdit ? onToggleDeep : undefined} /></>}
                </article>
              ))}
              {canAdd && (adding === status
                ? <div className="tm-kcard tm-addrow"><AddStepInput onAdd={(text) => onAdd(text, newClientId("s"), status)} onDone={() => setAdding(null)} /></div>
                : <button type="button" className="tm-kadd" onClick={() => setAdding(status)}><Plus size={14} />Add subtask</button>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Same look as a card's subtasks on the main board, repeated for every level below. */
function SubList({ parent, ids, expanded, toggle, open, tick }: { parent: Step; ids: string[]; expanded: Set<string>; toggle: (key: string) => void; open: (ids: string[]) => void; tick?: (ids: string[], done: boolean) => void }) {
  const list = parent.subtasks ?? [];
  if (!list.length) return null;
  const key = ids.join("/");
  const shown = expanded.has(key);
  return (
    <div onClick={(e) => e.stopPropagation()} style={ids.length > 1 ? { marginLeft: 22 } : undefined}>
      <button type="button" className="tm-ksubs" aria-expanded={shown} onClick={() => toggle(key)}>
        {shown ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
        <SubtaskIcon size={13} />{list.length} {list.length === 1 ? "subtask" : "subtasks"}
        <span className="flex-1" />
        <StepsProgress done={list.filter((x) => stepStatus(x) === "Done").length} total={list.length} />
      </button>
      {shown && (
        <div className="tm-ksublist" style={{ marginTop: 4 }}>
          {list.map((child) => {
            const done = stepStatus(child) === "Done";
            return (
              <div key={child.id}>
                <div className="tm-ksub" role="button" tabIndex={0} onClick={() => open([...ids, child.id])} onKeyDown={(e) => { if (e.key === "Enter") open([...ids, child.id]); }}>
                  <button type="button" className={`tm-circ ${done ? "done" : ""}`} disabled={!tick} aria-label={done ? `Mark ${child.text} not done` : `Mark ${child.text} done`}
                    onClick={(e) => { e.stopPropagation(); tick?.([...ids, child.id], !done); }}>{done && <Check size={11} strokeWidth={3} />}</button>
                  <span className={`flex-1 ${done ? "tm-struck" : ""}`}>{child.text}</span>
                  {child.assignee && <AvatarStack names={peopleOf(child.assignee)} max={2} />}
                </div>
                <SubList parent={child} ids={[...ids, child.id]} expanded={expanded} toggle={toggle} open={open} tick={tick} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AddStepInput({ onAdd, onDone }: { onAdd: (text: string) => void; onDone: () => void }) {
  const [value, setValue] = useState("");
  const tooLong = value.trim().length > 500;  // the server's limit for a subtask name
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <input data-esc-local autoComplete="off" autoFocus value={value} placeholder="Subtask name, then Enter" aria-label="New subtask name" aria-invalid={tooLong}
        onChange={(e) => setValue(e.target.value)} onBlur={() => { if (!value.trim()) onDone(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && value.trim() && !tooLong) { onAdd(value.trim()); setValue(""); }
          if (e.key === "Escape") { e.nativeEvent.stopPropagation(); onDone(); }
        }} />
      {tooLong && <span role="alert" className="tm-fielderr">Too long: {value.trim().length.toLocaleString()} characters. Keep it to 500 or fewer.</span>}
    </span>
  );
}
