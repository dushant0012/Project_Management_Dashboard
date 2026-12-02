/* A subtask edited in place: its name, priority and the "add subtask" box. */
import { useState } from "react";
import { Check, ExternalLink, Plus } from "lucide-react";
import { InlineRename } from "../../task_management/popup/parts";
import { CLEAR_PRIORITY, PRIORITY_CHOICES, priorityChoice, priorityValue, SubtaskChip, SubtaskIcon, ChoiceMenu, PriorityFlag } from "../../task_management/ui";
import { type BoardTask, type StepSummary } from "../../task_management/model";
import type { TaskViewProps } from "./types";

/** Sir's review: change a subtask from the list itself, no pop-up. No status here on purpose. */
export function StepName({ task, step, ids, canEdit, depth = 0, open, onToggle, props }: {
  task: BoardTask; step: StepSummary; ids: string[]; canEdit: boolean; depth?: number; open?: boolean; onToggle?: () => void; props: TaskViewProps;
}) {
  const [renaming, setRenaming] = useState(false);
  const kids = step.subtasks?.length ?? 0;
  return (
    <span className="tm-tname sub tm-stepname" style={depth ? { marginLeft: depth * 22 } : undefined} onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" className={`tm-circ ${step.done ? "done" : ""}`} disabled={!canEdit}
        aria-label={step.done ? `Mark ${step.text} not done` : `Mark ${step.text} done`}
        onClick={(e) => { e.stopPropagation(); props.onStepDone(task, step, ids); }}>{step.done && <Check size={10} strokeWidth={3} />}</button>
      {renaming
        ? <InlineRename value={step.text} max={500} placeholder="Subtask name" onSave={(text) => { setRenaming(false); props.onStepUpdate?.(task, ids, { text }); }} onCancel={() => setRenaming(false)} />
        : <button type="button" className={`tm-tt tm-steptitle ${step.done ? "tm-struck" : ""}`} disabled={!canEdit} title={canEdit ? "Click to rename" : step.text}
            onClick={(e) => { e.stopPropagation(); setRenaming(true); }}>{step.text}</button>}
      {onToggle
        ? <SubtaskChip count={kids} open={Boolean(open)} onToggle={onToggle} name={step.text} canAdd={canEdit} />
        : kids > 0 && <span className="tm-subn"><SubtaskIcon size={12} />{kids}</span>}
      <button type="button" className="tm-ibtn sm tm-stepopen" aria-label={`Open ${step.text} in full`} title="Open in full"
        onClick={(e) => { e.stopPropagation(); props.onOpen(task.id, ids); }}><ExternalLink size={13} /></button>
    </span>
  );
}

const stepPriority = (step: StepSummary) => (step.priority ? priorityChoice(step.priority) : CLEAR_PRIORITY);
export function StepPriority({ task, step, ids, canEdit, props }: { task: BoardTask; step: StepSummary; ids: string[]; canEdit: boolean; props: TaskViewProps }) {
  if (!canEdit) return step.priority ? <PriorityFlag value={step.priority} /> : <span className="tm-muted">—</span>;
  return <ChoiceMenu label="Subtask priority" value={stepPriority(step)} options={PRIORITY_CHOICES}
    onPick={(p) => props.onStepUpdate?.(task, ids, { priority: priorityValue(p) })} render={(p) => <PriorityFlag value={p} />} />;
}

/** "Add subtask" in place: type, Enter, keep going. */
export function StepAdder({ onAdd, depth = 0, compact = false, autoFocus = false, onDismiss }: {
  onAdd: (text: string) => void; depth?: number; compact?: boolean; autoFocus?: boolean;
  /** Clicked away from it empty, or Escape: the page can fold the box away (nothing to add after all). */
  onDismiss?: () => void;
}) {
  const [text, setText] = useState("");
  const tooLong = text.trim().length > 500;
  return (
    <label className={`tm-stepadd ${compact ? "compact" : ""}`} style={depth ? { marginLeft: depth * 22 } : undefined} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <Plus size={13} aria-hidden />
      <input data-esc-local autoComplete="off" autoFocus={autoFocus} value={text} placeholder="Add subtask, then Enter" aria-label="New subtask name" aria-invalid={tooLong}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (!text.trim()) onDismiss?.(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && text.trim() && !tooLong) { onAdd(text.trim()); setText(""); }
          if (e.key === "Escape") { e.nativeEvent.stopPropagation(); setText(""); onDismiss?.(); e.currentTarget.blur(); }
        }} />
      {tooLong && <span role="alert" className="tm-fielderr">Keep it to 500 characters</span>}
    </label>
  );
}
