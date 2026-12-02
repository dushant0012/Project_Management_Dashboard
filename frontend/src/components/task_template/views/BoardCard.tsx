/* One Board card and the subtasks that open inside it. */
import { memo, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AlignLeft, Check, ChevronDown, ChevronRight, CirclePlus } from "lucide-react";
import { BoardEditButton } from "../../task_management/BoardActionButtons";
import { RowMenu } from "../../task_management/RowMenu";
import { DueChip, TagChip } from "../../task_management/BoardChips";
import { TaskPriorityFlag, TaskPriorityPicker, SubtaskIcon, PersonMenu, StepsProgress, taskStatusLevel } from "../../task_management/ui";
import { isOverdue, isLinkedStyle, styleLabel, type BoardTask, type StepSummary } from "../../task_management/model";
import type { TaskViewProps } from "./types";
import { stopClick, stopOnControl } from "./cells";
import { StepName, StepPriority, StepAdder } from "./steps";
import { ProvidedSignals } from "./signals";
import { TaskExtras } from "./extras";

/** A subtask on a Board card, with the same "N subtasks" line under it for its own. */
function CardStep({ task, step, ids, props }: { task: BoardTask; step: StepSummary; ids: string[]; props: TaskViewProps }) {
  const [open, setOpen] = useState(false);
  const kids = step.subtasks ?? [];
  return (
    <>
      <div className="tm-ksub tm-ksub-edit" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
        <StepName task={task} step={step} ids={ids} canEdit={props.me.can_edit} props={props} />
        <div className="tm-ksub-chips">
          <PersonMenu multiple compact value={step.assignee ?? null} people={props.people} disabled={!props.me.can_edit} onPick={(name) => props.onStepUpdate?.(task, ids, { assignee: name })} />
          <StepPriority task={task} step={step} ids={ids} canEdit={props.me.can_edit} props={props} />
          <DueChip value={step.due_date ?? null} overdue={isOverdue(step.due_date ?? null, step.done)} disabled={!props.me.can_edit} onPick={(date) => props.onStepUpdate?.(task, ids, { due_date: date })} />
        </div>
      </div>
      {kids.length > 0 && (
        <div style={{ marginLeft: 22 }}>
          <button type="button" className="tm-ksubs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
            <SubtaskIcon size={13} />{kids.length} {kids.length === 1 ? "subtask" : "subtasks"}
            <span className="flex-1" />
            <StepsProgress done={kids.filter((x) => x.done).length} total={kids.length} />
          </button>
          {open && <div className="tm-ksublist" style={{ marginTop: 4 }}>
            {kids.map((kid) => <CardStep key={kid.id} task={task} step={kid} ids={[...ids, kid.id]} props={props} />)}
            {props.me.can_edit && props.onAddChildStep && <StepAdder compact onAdd={(text) => props.onAddChildStep?.(task, ids, text)} />}
          </div>}
        </div>
      )}
    </>
  );
}

const todayIso = () => new Date().toISOString().slice(0, 10);

/** One board card, laid out like ClickUp: title, chip row (people · date · priority · tags),
 *  description mark, subtasks, and ✓ ⊕ ✎ ⋯ on hover. */
export const BoardCard = memo(function BoardCard({ task, props, dragging, onPointerDown, expanded, onToggleSubs, selecting, selected, onSelect }: {
  task: BoardTask; props: TaskViewProps; dragging: boolean; onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  expanded: boolean; onToggleSubs: () => void; selecting: boolean; selected: boolean; onSelect: () => void;
}) {
  const { me } = props;
  const [addingStep, setAddingStep] = useState(false);
  const [stepText, setStepText] = useState("");
  const done = taskStatusLevel(task) === "Done";
  const overdue = !done && Boolean(task.due_date) && task.due_date! < todayIso();
  const tooLong = stepText.trim().length > 500;
  const addStep = () => {
    const text = stepText.trim();
    if (!text || tooLong || !props.onAddStep) return;
    props.onAddStep(task, text);
    setStepText("");
    setAddingStep(false);
  };
  return (
    <article data-task-id={task.id} data-late={overdue || undefined} className={`tm-kcard tm-kc2 ${dragging ? "drag" : ""} ${done ? "is-done" : ""} ${selected ? "is-picked" : ""}`}
      onPointerDown={selecting ? undefined : onPointerDown} onClick={() => (selecting ? onSelect() : props.onOpen(task.id))} onMouseEnter={() => props.onPrefetch(task.id)}
      role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" && e.currentTarget === e.target) props.onOpen(task.id); }} aria-label={`Open ${task.image_label}`}>
      <div className="tm-kc2-top">
        {selecting && (
          <button type="button" className={`tm-ckb ${selected ? "on" : ""}`} aria-pressed={selected} aria-label={selected ? `Unselect ${task.image_label}` : `Select ${task.image_label}`}
            onClick={(e) => { e.stopPropagation(); onSelect(); }}>{selected && <Check size={13} strokeWidth={3} />}</button>
        )}
        <div className="tm-ktitle">{task.image_label}<TaskExtras task={task} /></div>
        <div className="tm-kc2-acts" onClick={stopOnControl} onPointerDown={(e) => { if ((e.target as HTMLElement).closest("button")) e.stopPropagation(); }}>
          {props.onDone && me.can_status && (
            <button type="button" className="tm-kact" title={done ? "Already done" : "Mark done"} aria-label={`Mark ${task.image_label} done`} disabled={done}
              onClick={() => props.onDone!(task)}><Check size={14} /></button>
          )}
          {props.onAddStep && me.can_edit && (
            <button type="button" className="tm-kact" title="Add subtask" aria-label={`Add a subtask to ${task.image_label}`} onClick={() => setAddingStep(true)}><CirclePlus size={14} /></button>
          )}
          {props.onRenameTask && me.can_edit && (
            <BoardEditButton label={`Rename ${task.image_label}`} title="Rename" onClick={() => props.onRenameTask!(task)} />
          )}
          <RowMenu items={props.menuFor(task)} label={`Actions for ${task.image_label}`} alwaysVisible />
        </div>
      </div>

      <div className="tm-kcchips" onClick={stopOnControl}>
        {/* data-field: Task Template › Customize can hide each of these (design.css). */}
        <span className="tm-kchip person" data-field="people"><PersonMenu multiple compact value={task.assigned_user} people={props.people} disabled={!me.can_edit} onPick={(name) => props.onAssignee(task, name)} /></span>
        <span className="contents" data-field="due"><DueChip value={task.due_date} overdue={overdue} disabled={!me.can_edit || !props.onDue} onPick={(date) => props.onDue?.(task, date)} /></span>
        <span className="tm-kchip" data-field="priority">{me.can_priority
          ? <TaskPriorityPicker task={task} canEditBoard={me.can_edit} onPick={(value) => props.onPriority(task, value)} />
          : <TaskPriorityFlag task={task} />}</span>
        <span className="contents" data-field="tags"><TagChip tags={task.tags} allTags={props.allTags ?? []} disabled={!me.can_edit || !props.onTag} onToggle={(tag, add) => props.onTag?.(task, tag, add)} /></span>
        {task.style && <span className="tm-kchip muted" data-field="marks" title={`Style ${task.style}`}>{isLinkedStyle(task.style) ? styleLabel(task.style) : `Style ${task.style}`}</span>}
        {task.note && <span className="tm-kchip icon" data-field="marks" title="Has a description"><AlignLeft size={13} aria-label="Has a description" /></span>}
        <ProvidedSignals itemKey={String(task.id)} name={task.image_label} />
      </div>

      {task.steps.length > 0 && (
        <button type="button" className="tm-ksubs" aria-expanded={expanded} onClick={(e) => { e.stopPropagation(); onToggleSubs(); }}>
          {expanded ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
          <SubtaskIcon size={13} />{task.steps.length} {task.steps.length === 1 ? "subtask" : "subtasks"}
          <span className="flex-1" />
          <StepsProgress done={task.steps.filter((x) => x.done).length} total={task.steps.length} />
        </button>
      )}
      {expanded && task.steps.length > 0 && (
        <div className="tm-ksublist" onClick={stopOnControl}>
          {task.steps.map((step) => <CardStep key={step.id} task={task} step={step} ids={[step.id]} props={props} />)}
        </div>
      )}
      {addingStep && (
        <div className="tm-kstepadd" onClick={stopClick} onPointerDown={stopClick}>
          <input data-esc-local autoFocus value={stepText} placeholder="Subtask name, then Enter" aria-label="New subtask name" aria-invalid={tooLong}
            onChange={(e) => setStepText(e.target.value)}
            onBlur={() => { if (!stepText.trim()) setAddingStep(false); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") addStep();
              if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setStepText(""); setAddingStep(false); }
            }} />
          {tooLong && <span role="alert" className="tm-fielderr">Too long: {stepText.trim().length} characters. Keep it to 500 or fewer.</span>}
        </div>
      )}
    </article>
  );
}, (a, b) =>
  // The card re-renders only when its own data or the shared pickers' data change. The callbacks in
  // `props` are rebuilt every page render but always call the page's latest handlers.
  // ponytail: comparator skips callback identity; if a handler ever captures stale card state, compare it here.
  a.task === b.task && a.dragging === b.dragging && a.expanded === b.expanded && a.selecting === b.selecting && a.selected === b.selected &&
  a.props.me === b.props.me && a.props.people === b.props.people && a.props.allTags === b.props.allTags && a.props.lists === b.props.lists);
