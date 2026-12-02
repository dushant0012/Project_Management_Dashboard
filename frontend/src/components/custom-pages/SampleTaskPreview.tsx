import { useState } from "react";
import { StepsTab } from "../task_management/popup/StepsTab";
import { ActivityTab, ChecklistTab, CommentBox } from "../task_management/popup/parts";
import { findStep, type ActivityEntry, type ChecklistItem, type Step } from "../task_management/model";
import "../task_management/template.css";

function sampleSteps(): Step[] {
  return [
    { id: "sample-review", text: "Review product details", done: false, status: "Working on it", assignee: "Sample manager", priority: "High", subtasks: [
      { id: "sample-title", text: "Check title and description", done: true, status: "Done" },
      { id: "sample-images", text: "Review product images", done: false, subtasks: [{ id: "sample-cover", text: "Choose the cover image", done: false }] },
    ] },
    { id: "sample-pricing", text: "Confirm pricing and stock", done: false, status: "Open", assignee: "Sample teammate", priority: "Normal" },
    { id: "sample-publish", text: "Prepare publishing checklist", done: true, status: "Done", assignee: "Sample manager" },
  ];
}
const sampleChecklist = (): ChecklistItem[] => [
  { id: "sample-c1", text: "Product photos checked", done: true },
  { id: "sample-c2", text: "Price and inventory confirmed", done: false },
  { id: "sample-c3", text: "Manager approval received", done: false },
];
const sampleActivity = (): ActivityEntry[] => [
  { id: "sample-a1", kind: "comment", body: "Sample comment: please review the product images before publishing.", actor: "Sample manager", step_id: "", created_at: new Date().toISOString(), edited_at: null, can_edit: true },
  { id: "sample-a2", kind: "event", body: "marked Product photos checked as done (sample).", actor: "Sample teammate", step_id: "", created_at: new Date(Date.now() - 60000).toISOString(), edited_at: null, can_edit: false },
];

/** An interactive empty-state demonstration. No mutations or account data leave this component. */
export default function SampleTaskPreview({ section, recordName }: { section: "steps" | "checklist" | "activity"; recordName?: string }) {
  const [steps, setSteps] = useState(sampleSteps);
  const [checklist, setChecklist] = useState(sampleChecklist);
  const [activity, setActivity] = useState(sampleActivity);
  const [path, setPath] = useState<string[]>([]);
  const currentSteps = path.length ? findStep(steps, path)?.subtasks ?? [] : steps;
  const changeSteps = (change: (list: Step[]) => Step[], target = path) => setSteps(previous => {
    const next = structuredClone(previous);
    if (!target.length) return change(next);
    const parent = findStep(next, target);
    if (parent) parent.subtasks = change(parent.subtasks ?? []);
    return next;
  });
  const updateAt = (ids: string[], value: Partial<Step>) => changeSteps(list => list.map(item => item.id === ids.at(-1) ? { ...item, ...value } : item), [...path, ...ids.slice(0, -1)]);
  const log = (body: string) => setActivity(previous => [{ id: `sample-${crypto.randomUUID()}`, kind: "event", body, actor: "Sample viewer", step_id: "", created_at: new Date().toISOString(), edited_at: null, can_edit: false }, ...previous]);
  return <section className="tm-e space-y-4" aria-label="Sample task preview">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-500/5 p-4">
      <div><b className="text-xs text-dark-text">Sample task{recordName ? `: ${recordName}` : ""} <span className="ml-2 rounded-full bg-indigo-500/10 px-2 py-1 text-[10px] text-indigo-600">Preview only</span></b>
        <p className="mt-1 text-xs text-dark-text2">Try the views and controls with example data. Changes stay in this preview; real tasks are unchanged.</p></div>
      <button type="button" className="btn-secondary text-xs" onClick={() => { setSteps(sampleSteps()); setChecklist(sampleChecklist()); setActivity(sampleActivity()); setPath([]); }}>Reset sample</button>
    </div>
    {section === "steps" && <>
      {path.length > 0 && <div className="flex items-center gap-3"><button type="button" className="btn-secondary text-xs" onClick={() => setPath(previous => previous.slice(0, -1))}>Back to {path.length === 1 ? "sample task" : "parent subtask"}</button><b className="text-xs">{findStep(steps, path)?.text}</b></div>}
      <StepsTab steps={currentSteps} canEdit groupColor="#6366f1" people={["Sample manager", "Sample teammate"]}
        onOpenStep={step => setPath([...path, step.id])} onOpenPath={ids => setPath([...path, ...ids])}
        onAdd={(text, id, status) => { changeSteps(list => [...list, { id, text, done: status === "Done", status: status ?? "Open" }]); log(`added sample subtask “${text}”.`); }}
        onAddChild={(ids, text, id) => { changeSteps(list => [...list, { id, text, done: false }], [...path, ...ids]); log(`added nested sample subtask “${text}”.`); }}
        onUpdate={(step, value) => updateAt([step.id], value)} onToggleDeep={(ids, done) => updateAt(ids, { done, status: done ? "Done" : "Open" })}
        onTag={(step, tag, add) => updateAt([step.id], { tags: add ? [...(step.tags ?? []), tag] : (step.tags ?? []).filter(value => value !== tag) })}
        onMove={(step, index) => changeSteps(list => { const rest = list.filter(item => item.id !== step.id); rest.splice(Math.max(0, index), 0, step); return rest; })}
        onDelete={step => changeSteps(list => list.filter(item => item.id !== step.id))}
        onBulkFields={(paths, fields) => paths.forEach(ids => updateAt(ids, fields))}
        onBulkTag={(paths, tag) => paths.forEach(ids => { const item = findStep(currentSteps, ids); if (item) updateAt(ids, { tags: [...(item.tags ?? []), tag] }); })}
        onBulkDelete={(paths, done) => { paths.forEach(ids => changeSteps(list => list.filter(item => item.id !== ids.at(-1)), [...path, ...ids.slice(0, -1)])); done(); }}
        onCopyText={text => { void navigator.clipboard?.writeText(text); }} />
    </>}
    {section === "checklist" && <ChecklistTab items={checklist} canEdit
      onToggle={item => { setChecklist(previous => previous.map(value => value.id === item.id ? { ...value, done: !value.done } : value)); log(`updated sample checklist item “${item.text}”.`); }}
      onAdd={(text, id) => setChecklist(previous => [...previous, { id, text, done: false }])}
      onRename={(item, text) => setChecklist(previous => previous.map(value => value.id === item.id ? { ...value, text } : value))}
      onMove={(item, index) => setChecklist(previous => { const next = previous.filter(value => value.id !== item.id); next.splice(Math.max(0, index), 0, item); return next; })}
      onDelete={item => setChecklist(previous => previous.filter(value => value.id !== item.id))} />}
    {section === "activity" && <><ActivityTab entries={activity}
      onEdit={(item, body) => setActivity(previous => previous.map(value => value.id === item.id ? { ...value, body, edited_at: new Date().toISOString() } : value))}
      onDelete={item => setActivity(previous => previous.filter(value => value.id !== item.id))} />
      <CommentBox onPost={async body => { setActivity(previous => [{ id: `sample-${crypto.randomUUID()}`, kind: "comment", body, actor: "Sample viewer", step_id: "", created_at: new Date().toISOString(), edited_at: null, can_edit: true }, ...previous]); return true; }} />
    </>}
  </section>;
}
