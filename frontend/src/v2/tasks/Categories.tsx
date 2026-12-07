/**
 * The page's categories. The tasks board shows one column per category (not
 * To do / In progress), and the Plan map draws one branch per category, so
 * the whole page speaks the same language. The team writes its own category
 * names and colours in "Edit categories".
 *
 * A task's category is kept as a tag, "cat: <name>", so it travels with the
 * task everywhere tags already go.
 */
import { Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { BoardTask, Group, Op } from "../../components/task_management/model";
import type { PageLook } from "../types";

export interface Category { label: string; color: string }

export const CAT_PREFIX = "cat:";
/** Category columns ride the board's status lane under this marker. */
export const CAT_STATUS = "__cat__:";

export const DEFAULT_CATEGORIES: Category[] = [
  { label: "Campaigns", color: "#7B68EE" },
  { label: "Flows", color: "#00C875" },
  { label: "Fixes", color: "#E2445C" },
  { label: "Big moves", color: "#FDAB3D" },
];

export const categoriesOf = (look: PageLook | undefined): Category[] =>
  look?.categories?.length ? look.categories : DEFAULT_CATEGORIES;

/** The category on a task, or "" when it has none. */
export const taskCategory = (t: BoardTask): string => {
  const tag = (t.tags ?? []).find((x) => x.toLowerCase().startsWith(CAT_PREFIX));
  return tag ? tag.slice(CAT_PREFIX.length).trim() : "";
};

/** Ops that take off whatever category a task has and put the new one on (empty clears it). */
export const setCategoryOps = (t: BoardTask, value: string): Op[] => [
  ...(t.tags ?? []).filter((x) => x.toLowerCase().startsWith(CAT_PREFIX)).map((x) => ({ target: "tags" as const, op: "delete" as const, value: x })),
  ...(value ? [{ target: "tags" as const, op: "add" as const, value: `${CAT_PREFIX} ${value}` }] : []),
];

/** The board's columns when it shows categories: one per category, plus whatever is uncategorised. */
export function categoryGroups(tasks: BoardTask[], categories: Category[]): Group[] {
  const known = categories.map((c) => c.label);
  const extra = [...new Set(tasks.map(taskCategory).filter((x) => x && !known.includes(x)))];
  const columns: Category[] = [...categories, ...extra.map((label) => ({ label, color: "#64748B" }))];
  return [
    ...columns.map((c) => ({ title: c.label, color: c.color, list: null, status: `${CAT_STATUS}${c.label}`, tasks: tasks.filter((t) => taskCategory(t) === c.label) })),
    { title: "No category", color: "#87909E", list: null, status: `${CAT_STATUS}`, tasks: tasks.filter((t) => !taskCategory(t)) },
  ];
}

/** Name the page's categories, with their colours. They become the board's columns and the Plan map's branches. */
export function CategoriesEditor({ value, onClose, onSave }: {
  value: Category[]; onClose: () => void; onSave: (next: Category[]) => void;
}) {
  const [items, setItems] = useState<Category[]>(value.length ? value : DEFAULT_CATEGORIES);
  const set = (i: number, p: Partial<Category>) => setItems(items.map((o, n) => (n === i ? { ...o, ...p } : o)));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Edit categories">
      <div className="w-full max-w-lg rounded-xl border border-dark-border bg-dark-bg2 p-4 shadow-xl">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="text-[17px] font-semibold text-dark-text">Categories</h2>
          <button type="button" onClick={onClose} className="ml-auto text-dark-text3 hover:text-dark-text" aria-label="Close"><X size={16} /></button>
        </div>
        <p className="mb-3 text-[15px] text-dark-text3">These are the board's columns and the Plan map's branches. Write your own; emojis welcome.</p>
        <div className="space-y-2">
          {items.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <input type="color" value={o.color} onChange={(e) => set(i, { color: e.target.value })} className="h-8 w-9 cursor-pointer rounded border border-dark-border bg-transparent p-0.5" aria-label="Colour" />
              <input value={o.label} onChange={(e) => set(i, { label: e.target.value })} className="input-field h-8 flex-1 text-[15px]" placeholder="e.g. Campaigns" />
              <button type="button" onClick={() => setItems(items.filter((_, n) => n !== i))} className="btn-secondary inline-flex h-8 items-center px-2 text-red-600" aria-label="Remove"><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setItems([...items, { label: "", color: "#579bfc" }])} className="btn-secondary mt-2 inline-flex h-8 items-center gap-1 text-[15px]"><Plus size={13} /> Add a category</button>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary h-9">Cancel</button>
          <button type="button" className="btn-primary h-9" onClick={() => { onSave(items.filter((o) => o.label.trim()).map((o) => ({ label: o.label.trim(), color: o.color }))); onClose(); }}>Save</button>
        </div>
      </div>
    </div>
  );
}
