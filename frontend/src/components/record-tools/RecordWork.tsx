import { useState } from "react";
import { StepsTab } from "../task_management/popup/StepsTab";
import { ChecklistTab } from "../task_management/popup/parts";
import { findStep, type ChecklistItem, type Step, type Op } from "../task_management/model";
import "../task_management/template.css";

export default function RecordWork({ kind, state, canEdit, people, run }: {
  kind: "checklist" | "subtasks"; state: { steps: Step[]; checklist: ChecklistItem[] }; canEdit: boolean; people: string[];
  run: (ops: Op[]) => Promise<boolean>;
}) {
  const [path, setPath] = useState<string[]>([]);
  const [section, setSection] = useState<"subtasks" | "checklist">(kind);
  const step = path.length ? findStep(state.steps, path) : undefined;
  const steps = path.length ? step?.subtasks ?? [] : state.steps;
  const checklist = path.length ? step?.checklist ?? [] : state.checklist;
  const scoped = (op: Op): Op => path.length ? { ...op, step_path: path } : op;
  return <div className="tm-e space-y-4">
    {path.length > 0 && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dark-border p-3">
      <button type="button" className="btn-secondary" onClick={() => { setPath(path.slice(0, -1)); setSection("subtasks"); }}>Back to parent</button>
      <strong className="text-sm">{step?.text || "Subtask no longer available"}</strong>
      <label className="flex items-center gap-2 text-xs">Due date<input key={`${path.join("/")}:${step?.due_date}`} type="date" className="input-field" aria-label="Subtask due date" disabled={!canEdit || !step} defaultValue={step?.due_date || ""} onChange={event => void run([{ target: "steps", op: "update", path, value: { due_date: event.target.value } }])} /></label>
      {(["subtasks", "checklist"] as const).map(value => <button key={value} type="button" className={`btn-secondary capitalize ${section === value ? "!text-indigo-600" : ""}`} onClick={() => setSection(value)}>{value}</button>)}
    </div>}
    {section === "checklist" ? <ChecklistTab items={checklist} canEdit={canEdit} hint="Checklist saved with this record" onToggle={item => void run([scoped({ target: "checklist", op: "update", id: item.id, value: { done: !item.done } })])}
      onAdd={(text, id) => void run([scoped({ target: "checklist", op: "add", value: { id, text } })])}
      onRename={(item, text) => void run([scoped({ target: "checklist", op: "update", id: item.id, value: { text } })])}
      onMove={(item, index) => void run([scoped({ target: "checklist", op: "move", id: item.id, index })])}
      onDelete={item => void run([scoped({ target: "checklist", op: "delete", id: item.id })])} />
      : <StepsTab steps={steps} canEdit={canEdit} people={people} groupColor="#7864ff"
        onOpenStep={child => { setPath([...path, child.id]); setSection("subtasks"); }} onOpenPath={ids => setPath([...path, ...ids])}
        onAdd={(text, id, status) => void run([{ target: "steps", op: "add", path, value: { id, text, status: status || "Open" } }])}
        onAddChild={(ids, text, id) => void run([{ target: "steps", op: "add", path: [...path, ...ids], value: { id, text } }])}
        onUpdate={(child, value) => void run([{ target: "steps", op: "update", path: [...path, child.id], value }])}
        onToggleDeep={(ids, done) => void run([{ target: "steps", op: "update", path: [...path, ...ids], value: { done } }])}
        onMove={(child, index) => void run([{ target: "steps", op: "move", path: [...path, child.id], index }])}
        onDelete={child => { if (window.confirm(`Delete “${child.text}” and its nested subtasks?`)) void run([{ target: "steps", op: "delete", path: [...path, child.id] }]); }}
        onTag={(child, tag, add) => void run([{ target: "tags", op: add ? "add" : "delete", step_path: [...path, child.id], value: tag }])}
        onBulkFields={(paths, fields) => void run(paths.map(ids => ({ target: "steps", op: "update", path: [...path, ...ids], value: fields })))}
        onBulkTag={(paths, tag) => void run(paths.map(ids => ({ target: "tags", op: "add", step_path: [...path, ...ids], value: tag })))}
        onBulkDelete={(paths, done) => {
          if (!window.confirm(`Delete ${paths.length} selected subtasks?`)) return;
          const tops = paths.filter(ids => !paths.some(other => other.length < ids.length && other.every((id, index) => id === ids[index])));
          void run(tops.map(ids => ({ target: "steps", op: "delete", path: [...path, ...ids] }))).then(saved => { if (saved) done(); });
        }} onCopyText={text => { void navigator.clipboard?.writeText(text); }} />}
  </div>;
}
