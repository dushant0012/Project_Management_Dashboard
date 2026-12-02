/* Sheet view: every task as a row, grouped, with subtasks opening under their task. */
import ColorableTable from "../../table/ColorableTable";
import { Fragment, memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { PanelColumnControls as PC } from "../../panelColumns/PanelColumnControls";
import { RowMenu } from "../../task_management/RowMenu";
import { DueChip } from "../../task_management/BoardChips";
import { SubtaskChip, PersonMenu, StepsProgress, TagChips, taskStatusLevel } from "../../task_management/ui";
import { isOverdue, groupName, shortDate, styleLabel, type BoardList, type BoardTask, type Group, type StepSummary } from "../../task_management/model";
import type { TaskViewProps, EditCells } from "./types";
import { StatusCell, ListCell, PriorityCell } from "./cells";
import { StepName, StepPriority, StepAdder } from "./steps";
import { ProvidedSignals } from "./signals";
import { TaskExtras } from "./extras";

/** A subtask as a Sheet row: the same columns as its task, the ones that apply editable. */
function SheetStepRows({ task, step, ids, depth, props }: { task: BoardTask; step: StepSummary; ids: string[]; depth: number; props: TaskViewProps }) {
  const [open, setOpen] = useState(false);
  const canEdit = props.me.can_edit;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <>
      <tr className="tm-subrow tm-steprow">
        <PC.Cells rowId={`${task.id}:${ids.join("/")}`}>
          <td />
          <td className="tw"><StepName task={task} step={step} ids={ids} canEdit={canEdit} depth={depth} open={open} onToggle={() => setOpen((v) => !v)} props={props} /></td>
          <td />
          <td />
          <td onClick={stop}><StepPriority task={task} step={step} ids={ids} canEdit={canEdit} props={props} /></td>
          <td onClick={stop}><PersonMenu multiple compact value={step.assignee ?? null} people={props.people} disabled={!canEdit} onPick={(name) => props.onStepUpdate?.(task, ids, { assignee: name })} /></td>
          <td /><td />
          <td onClick={stop}><DueChip value={step.due_date ?? null} overdue={isOverdue(step.due_date ?? null, step.done)} disabled={!canEdit} onPick={(date) => props.onStepUpdate?.(task, ids, { due_date: date })} /></td>
          <td /><td />
          <td><StepsProgress done={step.steps_done} total={step.steps_total} /></td>
          <td /><td /><td /><td />
        </PC.Cells>
        <td className="tm-sheetact" />
      </tr>
      {open && (step.subtasks ?? []).map((kid) => <SheetStepRows key={kid.id} task={task} step={kid} ids={[...ids, kid.id]} depth={depth + 1} props={props} />)}
      {open && canEdit && props.onAddChildStep && <SheetAddRow depth={depth + 1} onAdd={(text) => props.onAddChildStep?.(task, ids, text)} />}
    </>
  );
}

function SheetAddRow({ depth, onAdd }: { depth: number; onAdd: (text: string) => void }) {
  return (
    <tr className="tm-subrow tm-steprow">
      <PC.Span><td colSpan={SHEET_COLUMNS.length + 1}><StepAdder depth={depth + 2} onAdd={onAdd} /></td></PC.Span>
    </tr>
  );
}

// Starting widths: a narrow # column, a wide Task column; anyone can still drag to resize.
const SHEET_WIDTHS: Record<string, number> = {
  "#": 84, Task: 320, List: 150, Status: 150, Priority: 140, Assignee: 160, Style: 120, "Content type": 180,
  Due: 120, Start: 140, End: 120, Subtasks: 150, Tags: 150, Notes: 240, Created: 150, Updated: 150,
};
const SHEET_COLUMNS = ["#", "Task", "List", "Status", "Priority", "Assignee", "Style", "Content type", "Due", "Start", "End", "Subtasks", "Tags", "Notes", "Created", "Updated"];

export function SheetView(props: TaskViewProps) {
  const { groups, collapsed, onToggleGroup, me } = props;
  // Which tasks show their subtasks under them, for this visit.
  const [openSteps, setOpenSteps] = useState<Set<number>>(() => new Set());
  const toggleSteps = useCallback((id: number) => setOpenSteps((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  // The first two columns stay put when the sheet scrolls sideways; the second one sits
  // right after the first, whose width the person can drag, so measure it.
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sheet.current;
    if (!el) return;
    let first: HTMLTableCellElement | null = null;
    const set = () => {
      const current = el.querySelector<HTMLTableCellElement>("thead th");
      if (first !== current) {
        if (first) watch.unobserve(first);
        first = current;
        if (first) watch.observe(first);
      }
      if (first?.offsetWidth) el.style.setProperty("--c1w", `${first.offsetWidth}px`);
    };
    const watch = new ResizeObserver(set);
    watch.observe(el);
    set();
    return () => watch.disconnect();
  });
  return (
    <div className="tm-sheet tm-mainsheet" ref={sheet}>
        <ColorableTable id="TaskViews-2"><table>
          <thead><tr><PC.Headers>{SHEET_COLUMNS.map((label) => <th key={label} scope="col">{label}</th>)}</PC.Headers><th className="tm-sheetact"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {groups.map((group) => {
              const closed = collapsed.has(group.title);
              return [
                <tr key={`g:${group.title}`} className="tm-sgroup" style={{ ["--g" as string]: group.color }}>
                  <PC.Span><td colSpan={SHEET_COLUMNS.length + 1}>
                    <button type="button" className="inline-flex cursor-pointer items-center gap-2" aria-expanded={!closed} onClick={() => onToggleGroup(group.title)}>
                      {closed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                      <span className="tm-head-font" style={{ color: group.color }}>{groupName(group)}</span>
                      <span className="tm-n">{group.tasks.length}</span>
                    </button>
                  </td></PC.Span>
                </tr>,
                ...(closed ? [] : group.tasks.map((task) => (
                  <Fragment key={task.id}>
                    <SheetRow task={task} group={group} me={me} onOpen={props.onOpen} onPrefetch={props.onPrefetch} open={openSteps.has(task.id)} onToggleSteps={toggleSteps} menuFor={props.menuFor}
                      people={props.people} lists={props.lists} onMove={props.onMove} onStatus={props.onStatus} onPriority={props.onPriority} onAssignee={props.onAssignee} />
                    {openSteps.has(task.id) && task.steps.map((step) => <SheetStepRows key={step.id} task={task} step={step} ids={[step.id]} depth={0} props={props} />)}
                    {openSteps.has(task.id) && me.can_edit && <SheetAddRow depth={0} onAdd={(text) => (props.onAddChildStep ? props.onAddChildStep(task, [], text) : props.onAddStep?.(task, text))} />}
                  </Fragment>
                ))),
              ];
            })}
          </tbody>
        </table></ColorableTable>
    </div>
  );
}

/** Column hide / move / resize for the Sheet view; the page puts the
 *  Columns button beside search, so the provider wraps both. */
export function SheetColumns({ active, user, panelKey = "task_template.sheet", children }: { active: boolean; user?: unknown; panelKey?: string; children: ReactNode }) {
  if (!active) return <>{children}</>;
  return <PC.Provider panelKey={panelKey} user={user} baseVisibility allowCustom={false} resizable defaultWidths={SHEET_WIDTHS}>{children}</PC.Provider>;
}

export const SheetColumnsButton = PC.Toolbar;

const SheetRow = memo(function SheetRow({ task, me, onOpen, onPrefetch, onStatus, onPriority, onAssignee, onMove, people, lists, open, onToggleSteps, menuFor }: {
  task: BoardTask; group: Group; onOpen: (id: number) => void; onPrefetch: (id: number) => void; open: boolean; onToggleSteps: (id: number) => void;
  /** Open, Rename, Mark done, Move, Duplicate, Copy link / ID, Delete: the same menu as a Board card. */
  menuFor?: TaskViewProps["menuFor"];
  onMove: (task: BoardTask, list: string) => void; lists: BoardList[];
} & EditCells) {
  const level = taskStatusLevel(task);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <tr className="tm-row-click" data-late={isOverdue(task.due_date, level === "Done") || undefined} onClick={() => onOpen(task.id)} onMouseEnter={() => onPrefetch(task.id)}>
      <PC.Cells rowId={task.id}>
        <td><span className="tm-mono">#{task.id}</span></td>
        <td className="tw">
          <span className="inline-flex items-center gap-1.5">
            <b>{task.image_label}</b>
            <SubtaskChip count={task.steps.length} open={open} onToggle={() => onToggleSteps(task.id)} name={task.image_label} canAdd={me.can_edit} />
            <ProvidedSignals itemKey={String(task.id)} name={task.image_label} />
            <TaskExtras task={task} row />
          </span>
        </td>
        <td onClick={stop}><ListCell task={task} lists={lists} me={me} onMove={onMove} /></td>
        <td onClick={stop}>
          <StatusCell task={task} level={level} me={me} onStatus={onStatus} />
        </td>
        <td onClick={stop}>
          <PriorityCell task={task} me={me} onPriority={onPriority} />
        </td>
        <td onClick={stop}><PersonMenu multiple value={task.assigned_user} people={people} disabled={!me.can_edit} onPick={(name) => onAssignee(task, name)} /></td>
        <td>{task.style ? <span className="tm-cell" title={task.style}>{styleLabel(task.style)}</span> : <span className="tm-muted">—</span>}</td>
        <td>{task.content_type || <span className="tm-muted">—</span>}</td>
        <td>{task.due_date ? shortDate(task.due_date) : <span className="tm-muted">—</span>}</td>
        <td>{task.start_date ? shortDate(task.start_date) : <span className="tm-muted">—</span>}</td>
        <td>{task.end_date ? shortDate(task.end_date) : <span className="tm-muted">—</span>}</td>
        <td><StepsProgress done={task.steps_done} total={task.steps_total} /></td>
        <td><TagChips tags={task.tags} /></td>
        <td className="note"><span className="line-clamp-2">{task.note || <span className="tm-muted">—</span>}</span></td>
        <td className="tm-muted">{task.created_at ? shortDate(task.created_at) : "—"}</td>
        <td className="tm-muted">{task.updated_at ? shortDate(task.updated_at) : "—"}</td>
      </PC.Cells>
      <td className="tm-sheetact" onClick={(e) => e.stopPropagation()}>{menuFor && <RowMenu items={menuFor(task)} label={`Actions for ${task.image_label}`} />}</td>
    </tr>
  );
});
