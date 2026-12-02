/* Closing a task that still has open subtasks asks first, after ClickUp's warning. */
import { createPortal } from "react-dom";
import { useState } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEscapeLayer } from "./escape";
import type { BoardTask, StepSummary } from "./model";

export type OpenStep = { path: string[]; text: string };

/** Every subtask still open, at any depth, with its id path. */
export function openSteps(steps: StepSummary[], ids: string[] = []): OpenStep[] {
  return steps.flatMap((step) => {
    const path = [...ids, step.id];
    return [...(step.done ? [] : [{ path, text: step.text }]), ...openSteps(step.subtasks ?? [], path)];
  });
}

export function UnresolvedDialog({ task, items, onCancel, onContinue, onResolve }: {
  task: BoardTask; items: OpenStep[]; onCancel: () => void; onContinue: () => void; onResolve: () => void;
}) {
  const [open, setOpen] = useState(true);
  useEscapeLayer(onCancel);
  const noun = items.length === 1 ? "item" : "items";
  // Portalled like the task pop-up, so it never opens behind it.
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 140 }}>
      <div className="tm-mback" onClick={onCancel} aria-hidden />
      <div role="alertdialog" aria-modal="true" aria-label={`${task.image_label} has unresolved items`} className="tm-mpanel tm-unres">
        <header className="tm-unres-head">
          <h2>This task has {items.length} unresolved {noun}</h2>
          <button type="button" className="tm-ibtn" aria-label="Close" onClick={onCancel}><X size={16} /></button>
        </header>
        <div className="tm-unres-box">
          <button type="button" className="tm-unres-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span>{items.length} {items.length === 1 ? "Subtask" : "Subtasks"}</span>
            {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
          </button>
          {open && (
            <ul>
              {items.map((item) => (
                <li key={item.path.join("/")}><span className="tm-circ" aria-hidden /><span className="min-w-0 flex-1 truncate" title={item.text}>{item.text}</span></li>
              ))}
            </ul>
          )}
        </div>
        <footer className="tm-unres-foot">
          <button type="button" className="tm-btn ghost" onClick={onContinue}>Continue without resolving</button>
          <button type="button" autoFocus className="tm-btn" onClick={onResolve}>Resolve all {items.length} {noun}</button>
        </footer>
      </div>
    </div>
  , document.body);
}
