/* Grouping view: list › task › subtasks, one table per group. */
import ColorableTable from "../../table/ColorableTable";
import { memo, useCallback, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { RowMenu, type MenuItem } from "../../task_management/RowMenu";
import { SubtaskIcon, AvatarStack, PersonMenu, PriorityFlag, STATUS_COLOR, StatusPill, StepsProgress, TimelineChip, statusLabel, taskStatusLevel } from "../../task_management/ui";
import { groupName, isLinkedStyle, peopleOf, styleLabel, type BoardTask, type Group, type StepSummary } from "../../task_management/model";
import type { TaskViewProps, EditCells } from "./types";
import { stopClick, StatusCell, PriorityCell } from "./cells";

function GroupHeader({ group, closed, onToggle, menu, onAdd, canAdd }: {
  group: Group; closed: boolean; onToggle: () => void; menu: MenuItem[] | null; onAdd: () => void; canAdd: boolean;
}) {
  return (
    <div className="tm-mgh" style={{ ["--g" as string]: group.color }}>
      <button type="button" className={`tm-gtoggle ${closed ? "closed" : ""}`} aria-expanded={!closed} onClick={onToggle}>
        <ChevronDown size={16} aria-hidden /><span className="tm-gname">{groupName(group)}</span>
      </button>
      <span className="tm-n">{group.tasks.length} {group.tasks.length === 1 ? "task" : "tasks"}</span>
      <StatusSummary tasks={group.tasks} />
      <span className="flex-1" />
      {canAdd && group.list && <button type="button" className="tm-btn ghost sm" onClick={onAdd}><Plus size={14} />Add task</button>}
      {menu && <RowMenu items={menu} label={`${groupName(group)} list actions`} alwaysVisible />}
    </div>
  );
}

/** The template's thin bar under a group: how its tasks split by status. */
function StatusSummary({ tasks }: { tasks: BoardTask[] }) {
  if (!tasks.length) return null;
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const level = taskStatusLevel(task);
    counts.set(level, (counts.get(level) || 0) + 1);
  }
  return (
    <span className="tm-msum" aria-hidden>
      {[...counts.entries()].map(([level, count]) => (
        <span key={level} title={`${statusLabel(level)}: ${count}`} style={{ flex: count, background: STATUS_COLOR[level] ?? STATUS_COLOR.Open }} />
      ))}
    </span>
  );
}

function NewTaskInput({ onCreate, onDone }: { onCreate: (label: string) => Promise<boolean>; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const label = value.trim();
    if (!label || busy) return;
    setBusy(true);
    const ok = await onCreate(label);
    setBusy(false);
    if (ok) { setValue(""); onDone(); }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") void submit();
    if (event.key === "Escape") { event.nativeEvent.stopPropagation(); onDone(); }
  };
  return (
    <input data-esc-local autoComplete="off" autoFocus value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown}
      onBlur={() => { if (!value.trim()) onDone(); }} placeholder="Task name, then Enter" aria-label="New task name" />
  );
}

/** A subtask row; its own subtasks open under it, collapsed until asked for. */
function StepRows({ task, step, ids, depth, color, canEdit, onOpen, onStepDone }: {
  task: BoardTask; step: StepSummary; ids: string[]; depth: number; color: string; canEdit: boolean;
  onOpen: (id: number, path?: string[]) => void; onStepDone: TaskViewProps["onStepDone"];
}) {
  const [open, setOpen] = useState(false);
  const kids = step.subtasks ?? [];
  return (
    <>
      <tr className="tm-row-click tm-subrow" onClick={() => onOpen(task.id, ids)}>
        <td className="l">
          <span className="tm-tname sub" style={depth ? { marginLeft: depth * 22 } : undefined}>
            {kids.length > 0 && <button type="button" className={`tm-subx ${open ? "open" : ""}`} aria-expanded={open} aria-label={`Show subtasks of ${step.text}`}
              onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>{open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}</button>}
            <button type="button" className={`tm-circ ${step.done ? "done" : ""}`} disabled={!canEdit}
              aria-label={step.done ? `Mark ${step.text} not done` : `Mark ${step.text} done`}
              onClick={(e) => { e.stopPropagation(); onStepDone(task, step, ids); }}>{step.done && <Check size={10} strokeWidth={3} />}</button>
            <span className={`tm-tt ${step.done ? "tm-struck" : ""}`}>{step.text}</span>
            {step.steps_total > 0 && <span className="tm-subn"><SubtaskIcon size={12} />{step.steps_total}</span>}
          </span>
        </td>
        <td><AvatarStack names={peopleOf(step.assignee)} /></td>
        <td className="fill"><StatusPill level={step.status} /></td>
        <td>{step.priority ? <PriorityFlag value={step.priority} /> : <span className="tm-muted">—</span>}</td>
        <td>{step.due_date ? <TimelineChip due={step.due_date} done={step.done} color={color} /> : <span className="tm-muted">—</span>}</td>
        <td><StepsProgress done={step.steps_done} total={step.steps_total} /></td>
        <td />
      </tr>
      {open && kids.map((kid) => <StepRows key={kid.id} task={task} step={kid} ids={[...ids, kid.id]} depth={depth + 1} color={color} canEdit={canEdit} onOpen={onOpen} onStepDone={onStepDone} />)}
    </>
  );
}

const TaskRow = memo(function TaskRow({ task, color, open, onToggle, onOpen, onPrefetch, menu, onStepDone, canEdit, me, people, onStatus, onPriority, onAssignee }: {
  task: BoardTask; color: string; open: boolean; onToggle: (id: number) => void; onOpen: (id: number, path?: string[]) => void;
  onPrefetch: (id: number) => void; menu: MenuItem[]; onStepDone: (task: BoardTask, step: StepSummary) => void; canEdit: boolean;
} & EditCells) {
  const level = taskStatusLevel(task);
  return (
    <>
      <tr className="tm-row-click" onClick={() => onOpen(task.id)} onMouseEnter={() => onPrefetch(task.id)}>
        <td className="l">
          <span className="tm-tname">
            {task.steps.length
              ? <button type="button" className={`tm-caret ${open ? "open" : ""}`} aria-label={open ? "Hide subtasks" : "Show subtasks"} aria-expanded={open}
                  onClick={(e) => { e.stopPropagation(); onToggle(task.id); }}><ChevronRight size={14} /></button>
              : <span className="tm-caret ph" aria-hidden />}
            <span className="tm-tt" title={task.image_label}>{task.image_label}</span>
            {task.steps_total > 0 && <span className="tm-subn" title={`${task.steps_total} subtasks`}><SubtaskIcon size={12} />{task.steps_total}</span>}
            {task.style && <span className="tm-tag" title={`Style ${task.style}`}>{isLinkedStyle(task.style) ? styleLabel(task.style) : `Style ${task.style}`}</span>}
          </span>
        </td>
        <td onClick={stopClick}><PersonMenu multiple value={task.assigned_user} people={people} disabled={!me.can_edit} onPick={(name) => onAssignee(task, name)} /></td>
        <td className="fill" onClick={stopClick}><StatusCell task={task} level={level} me={me} onStatus={onStatus} /></td>
        <td onClick={stopClick}><PriorityCell task={task} me={me} onPriority={onPriority} /></td>
        <td><TimelineChip start={task.start_date} end={task.end_date} due={task.due_date} done={level === "Done"} color={color} /></td>
        <td><StepsProgress done={task.steps_done} total={task.steps_total} /></td>
        <td className="w-10" onClick={(e) => e.stopPropagation()}><RowMenu items={menu} label={`Actions for ${task.image_label}`} /></td>
      </tr>
      {open && task.steps.map((step) => <StepRows key={step.id} task={task} step={step} ids={[step.id]} depth={0} color={color} canEdit={canEdit} onOpen={onOpen} onStepDone={onStepDone} />)}
    </>
  );
});

export function GroupingView(props: TaskViewProps) {
  const { groups, collapsed, onToggleGroup, me } = props;
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const toggle = useCallback((id: number) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  if (!groups.length) return <div className="tm-empty">No tasks match.</div>;
  return (
    <div className="flex flex-col gap-5">
      {groups.map((group) => {
        const closed = collapsed.has(group.title);
        return (
          <section key={group.title} className="tm-mgrp" style={{ ["--g" as string]: group.color }}>
            <GroupHeader group={group} closed={closed} onToggle={() => onToggleGroup(group.title)} menu={props.groupMenuFor(group)}
              canAdd={me.can_create && Boolean(group.list)} onAdd={() => { if (closed) onToggleGroup(group.title); setAdding(group.title); }} />
            {!closed && (
              <div className="overflow-x-auto">
                <ColorableTable id="TaskViews-1"><table className="tm-mtable">
                  <thead>
                    <tr><th className="l">Task</th><th>People</th><th>Status</th><th>Priority</th><th>Timeline</th><th>Subtasks</th><th className="w-10"><span className="sr-only">Actions</span></th></tr>
                  </thead>
                  <tbody>
                    {group.tasks.map((task) => (
                      <TaskRow key={task.id} task={task} color={group.color} open={open.has(task.id)} onToggle={toggle} onOpen={props.onOpen}
                        onPrefetch={props.onPrefetch} menu={props.menuFor(task)} onStepDone={props.onStepDone} canEdit={me.can_edit}
                        me={me} people={props.people} onStatus={props.onStatus} onPriority={props.onPriority} onAssignee={props.onAssignee} />
                    ))}
                    {!group.tasks.length && <tr><td colSpan={7} className="tm-muted !text-center">No tasks here yet.</td></tr>}
                    {me.can_create && (group.list || (group.status && props.onCreateInStatus)) && (
                      <tr className="tm-addrow"><td colSpan={7}>
                        {adding === group.title
                          ? <NewTaskInput onCreate={(label) => (group.list ? props.onCreate(group.title, label) : props.onCreateInStatus!(group.status!, label))} onDone={() => setAdding(null)} />
                          : <button type="button" onClick={() => setAdding(group.title)}><Plus size={14} />Add task</button>}
                      </td></tr>
                    )}
                  </tbody>
                </table></ColorableTable>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
