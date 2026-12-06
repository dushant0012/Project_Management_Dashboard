/**
 * Customize: the team changes how a page looks without code — page name,
 * main colour, header style, row height, every column's name, colour, order
 * and visibility, colours per value (e.g. Flow = teal), and the names of
 * tabs, groups and statuses. Saved for everyone who opens the page.
 */
import { ArrowDown, ArrowUp, Eye, EyeOff, Palette, Plus, RotateCcw, Trash2, Users, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { AddedColumn, ColumnLook, PageLook } from "../types";
import { ADDED } from "./addedColumns";
import { colorPill, SWATCHES } from "./look";

export interface CustomColumn {
  key: string;
  label: string;
  /** Values to colour one by one (status-like columns). */
  values?: string[];
}

export interface CustomName {
  key: string;
  label: string;
  /** Status names can also get a colour. */
  color?: boolean;
}

interface Props {
  sharedTemplate?: boolean;
  look: PageLook;
  columns: CustomColumn[];
  sections: CustomName[];
  groups: CustomName[];
  statuses: CustomName[];
  defaultTitle: string;
  defaultDescription: string;
  /** Everyone who may work on the page, for "Who sees which tab". */
  people?: string[];
  onSave: (look: PageLook) => Promise<unknown>;
  onClose: () => void;
}

type Tab = "page" | "columns" | "names" | "access";

export function CustomizePanel({ look, columns: baseColumns, sections, groups, statuses, defaultTitle, defaultDescription, people = [], onSave, onClose, sharedTemplate = false }: Props) {
  const [draft, setDraft] = useState<PageLook>(() => ({ ...look }));
  const [tab, setTab] = useState<Tab>("page");
  const [openValues, setOpenValues] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Columns added in this draft show up at once, before saving.
  const columns: CustomColumn[] = [
    ...baseColumns.filter((c) => !c.key.startsWith(ADDED)),
    ...(draft.addedColumns ?? []).map((c) => ({ key: ADDED + c.key, label: c.label, values: c.type === "choice" ? c.options : undefined })),
  ];
  const [newCol, setNewCol] = useState<{ label: string; type: AddedColumn["type"]; options: string }>({ label: "", type: "text", options: "" });
  const addColumn = () => {
    const label = newCol.label.trim();
    if (!label) return;
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || `col_${Date.now()}`;
    const taken = new Set((draft.addedColumns ?? []).map((c) => c.key));
    const baseKey = sharedTemplate ? `master_${key}` : key;
    let unique = baseKey;
    for (let suffix = 2; taken.has(unique); suffix++) unique = `${baseKey}_${suffix}`;
    const col: AddedColumn = { key: unique, label, type: newCol.type, ...(newCol.type === "choice" ? { options: newCol.options.split(",").map((o) => o.trim()).filter(Boolean) } : {}) };
    setDraft({ ...draft, addedColumns: [...(draft.addedColumns ?? []), col], order: [...ordered, ADDED + unique] });
    setNewCol({ label: "", type: "text", options: "" });
  };
  const removeColumn = (key: string) => {
    if (!window.confirm("Remove this column for everyone? Values typed into it stay saved and come back if you add it again with the same name.")) return;
    setDraft({ ...draft, addedColumns: (draft.addedColumns ?? []).filter((c) => c.key !== key), order: (draft.order ?? []).filter((k) => k !== ADDED + key) });
  };
  const toggleAccess = (tab: string, person: string) => {
    const cur = draft.tabAccess?.[tab] ?? [];
    const next = cur.includes(person) ? cur.filter((p) => p !== person) : [...cur, person];
    setDraft({ ...draft, tabAccess: { ...draft.tabAccess, [tab]: next } });
  };

  const ordered = (() => {
    const keys = columns.map((c) => c.key).filter((k) => k !== "name");
    const chosen = (draft.order ?? []).filter((k) => keys.includes(k));
    return [...chosen, ...keys.filter((k) => !chosen.includes(k))];
  })();
  const colOf = (key: string) => columns.find((c) => c.key === key)!;
  const setCol = (key: string, patch: Partial<ColumnLook>) => {
    const next = { ...(draft.columns?.[key] ?? {}), ...patch };
    for (const k of Object.keys(next) as (keyof ColumnLook)[]) if (next[k] === "" || next[k] === undefined) delete next[k];
    setDraft({ ...draft, columns: { ...draft.columns, [key]: next } });
  };
  const move = (key: string, by: -1 | 1) => {
    const list = [...ordered];
    const i = list.indexOf(key);
    const j = i + by;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setDraft({ ...draft, order: list });
  };
  const setName = (bucket: "sections" | "groups", key: string, label: string) => setDraft({ ...draft, [bucket]: { ...draft[bucket], [key]: label } });
  const setStatus = (key: string, patch: { label?: string; color?: string }) => setDraft({ ...draft, statuses: { ...draft.statuses, [key]: { ...draft.statuses?.[key], ...patch } } });

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await onSave(draft);
      onClose();
    } catch {
      setError("Couldn't save. You may not have edit rights on this page.");
      setSaving(false);
    }
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: "page", label: "Page" },
    { key: "columns", label: "Columns" },
    { key: "names", label: "Names & statuses" },
    { key: "access", label: "Who sees what" },
  ].filter((t) => t.key !== "access" && (t.key !== "columns" || baseColumns.length > 0)) as { key: Tab; label: string }[];
  const label = "mb-1 block text-[13px] font-bold uppercase tracking-wide text-dark-text3";

  return createPortal(
    <div className="fixed inset-0 z-[10050] flex justify-end bg-black/30" onMouseDown={onClose}>
      <aside className="flex h-full w-[min(560px,96vw)] flex-col border-l border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={sharedTemplate ? "Customize the AI master template" : "Customize this page"}>
        <header className="flex items-center gap-2 border-b border-dark-border px-5 py-4">
          <Palette size={18} className="text-indigo-500" />
          <div className="flex-1">
            <h2 className="text-[17px] font-semibold text-dark-text">{sharedTemplate ? "Customize the AI master template" : "Customize this page"}</h2>
            <p className="text-[15px] text-dark-text3">{sharedTemplate ? "Changes apply to all five linked New Dashboard panels." : "Changes are saved for everyone who opens it."}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1.5 text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text" aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <nav className="flex gap-1 border-b border-dark-border px-4" role="tablist">
          {tabs.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={`-mb-px border-b-2 px-3 py-2.5 text-[15px] font-semibold ${tab === t.key ? "border-indigo-500 text-dark-text" : "border-transparent text-dark-text3 hover:text-dark-text"}`}>
              {t.label}
            </button>
          ))}
        </nav>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {tab === "page" && (
            <>
              {!sharedTemplate && <><label className="block">
                <span className={label}>Page name</span>
                <input value={draft.title ?? ""} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder={defaultTitle} className="input-field h-9 w-full text-[15px]" />
              </label>
              <label className="block">
                <span className={label}>Description under the name</span>
                <textarea value={draft.description ?? ""} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={defaultDescription} rows={2} className="input-field w-full text-[15px]" />
              </label></>}
              <div>
                <span className={label}>Main colour · buttons, tabs, highlights</span>
                <ColorPicker value={draft.accent} onChange={(v) => setDraft({ ...draft, accent: v })} />
              </div>
              <Choice label="Column header style" value={draft.headerStyle ?? "soft"} onChange={(v) => setDraft({ ...draft, headerStyle: v as PageLook["headerStyle"] })} options={[["soft", "Tinted"], ["solid", "Filled"], ["plain", "Text only"]]} />
              <Choice label="Header letters" value={draft.headerCase ?? "upper"} onChange={(v) => setDraft({ ...draft, headerCase: v as PageLook["headerCase"] })} options={[["upper", "ALL CAPS"], ["normal", "As written"]]} />
              <Choice label="Row height" value={draft.rowHeight ?? "normal"} onChange={(v) => setDraft({ ...draft, rowHeight: v as PageLook["rowHeight"] })} options={[["compact", "Compact"], ["normal", "Normal"], ["roomy", "Roomy"]]} />
            </>
          )}

          {tab === "columns" && (
            <>
              <label className="block">
                <span className={label}>First column name</span>
                <input value={draft.columns?.name?.label ?? ""} onChange={(e) => setCol("name", { label: e.target.value })} placeholder={colOf("name")?.label ?? "Name"} className="input-field h-9 w-full text-[15px]" />
              </label>
              <div className="rounded-xl border border-dashed border-dark-border p-3">
                <span className={label}>Add a column</span>
                <div className="flex flex-wrap gap-2">
                  <input value={newCol.label} onChange={(e) => setNewCol({ ...newCol, label: e.target.value })} onKeyDown={(e) => e.key === "Enter" && addColumn()} placeholder="Column name, e.g. Tier" className="input-field h-8 min-w-[140px] flex-1 text-[15px]" />
                  <select value={newCol.type} onChange={(e) => setNewCol({ ...newCol, type: e.target.value as AddedColumn["type"] })} className="input-field h-8 text-[15px]">
                    <option value="text">Text</option>
                    <option value="number">Number</option>
                    <option value="choice">Pick from a list</option>
                    <option value="date">Date</option>
                    <option value="person">Person</option>
                  </select>
                  <button type="button" onClick={addColumn} disabled={!newCol.label.trim()} className="btn-primary inline-flex h-8 items-center gap-1 disabled:opacity-40"><Plus size={13} /> Add</button>
                </div>
                {newCol.type === "choice" && <input value={newCol.options} onChange={(e) => setNewCol({ ...newCol, options: e.target.value })} placeholder="Options, separated by commas: A, B, C" className="input-field mt-2 h-8 w-full text-[15px]" />}
                <p className="mt-1.5 text-[13px] text-dark-text3">Anyone who can edit types values straight into the table; they're saved for everyone.</p>
              </div>
              <div>
                <span className={label}>Columns · order, name, colour, shown</span>
                <ul className="divide-y divide-dark-border rounded-xl border border-dark-border">
                  {ordered.map((key, i) => {
                    const col = colOf(key);
                    const cl = draft.columns?.[key] ?? {};
                    return (
                      <li key={key} className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <span className="flex flex-col">
                            <button type="button" disabled={i === 0} onClick={() => move(key, -1)} className="text-dark-text3 hover:text-dark-text disabled:opacity-20" aria-label="Move up">
                              <ArrowUp size={13} />
                            </button>
                            <button type="button" disabled={i === ordered.length - 1} onClick={() => move(key, 1)} className="text-dark-text3 hover:text-dark-text disabled:opacity-20" aria-label="Move down">
                              <ArrowDown size={13} />
                            </button>
                          </span>
                          <input value={cl.label ?? ""} onChange={(e) => setCol(key, { label: e.target.value })} placeholder={col.label} className="input-field h-8 min-w-0 flex-1 text-[15px]" />
                          <ColorDot value={cl.color} onChange={(v) => setCol(key, { color: v })} />
                          {key.startsWith(ADDED) && (
                            <button type="button" onClick={() => removeColumn(key.slice(ADDED.length))} className="rounded p-1 text-dark-text3 hover:text-red-600" title="Remove this column">
                              <Trash2 size={14} />
                            </button>
                          )}
                          <button type="button" onClick={() => setCol(key, { hidden: !cl.hidden })} className={`rounded p-1 ${cl.hidden ? "text-dark-text3" : "text-dark-text"}`} title={cl.hidden ? "Hidden for everyone (people can still show it for themselves)" : "Shown"}>
                            {cl.hidden ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        </div>
                        {col.values && col.values.length > 0 && (
                          <div className="mt-1 pl-6">
                            <button type="button" onClick={() => setOpenValues(openValues === key ? null : key)} className="text-[15px] font-semibold text-indigo-600 hover:underline dark:text-indigo-300">
                              {openValues === key ? "Hide value colours" : `Colour each value (${col.values.length})`}
                            </button>
                            {openValues === key && (
                              <ul className="mt-2 space-y-1.5">
                                {col.values.map((v) => {
                                  const k = v.trim().toLowerCase();
                                  const c = cl.values?.[k];
                                  return (
                                    <li key={k} className="flex items-center gap-2">
                                      <span className="inline-flex min-w-[90px] rounded-md px-1.5 py-0.5 text-[13px] font-semibold" style={c ? colorPill(c) : undefined}>
                                        {v}
                                      </span>
                                      <ColorPicker value={c} compact onChange={(nc) => setCol(key, { values: { ...cl.values, [k]: nc ?? "" } })} />
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          )}

          {tab === "names" && (
            <>
              <NameList title="Page tabs" items={sections} values={draft.sections} onChange={(k, v) => setName("sections", k, v)} />
              {groups.length > 0 && <NameList title="Groups" items={groups} values={draft.groups} onChange={(k, v) => setName("groups", k, v)} />}
              {statuses.length > 0 && <div>
                <span className={label}>Audit statuses</span>
                <ul className="space-y-2">
                  {statuses.map((s) => {
                    const cur = draft.statuses?.[s.key] ?? {};
                    return (
                      <li key={s.key} className="flex items-center gap-2">
                        <input value={cur.label ?? ""} onChange={(e) => setStatus(s.key, { label: e.target.value })} placeholder={s.label} className="input-field h-8 min-w-0 flex-1 text-[15px]" />
                        <ColorDot value={cur.color} onChange={(v) => setStatus(s.key, { color: v ?? "" })} />
                      </li>
                    );
                  })}
                </ul>
              </div>}
            </>
          )}
          {tab === "access" && (
            <>
              <p className="flex items-start gap-2 rounded-lg bg-dark-bg px-3 py-2 text-[15px] text-dark-text2">
                <Users size={14} className="mt-0.5 shrink-0" /> Tick who may see each tab. A tab with nobody ticked is for everyone. Admins always see every tab.
              </p>
              {people.length === 0 && <p className="text-[15px] text-dark-text3">No people found on the task board yet.</p>}
              {sections.map((sec) => {
                const chosen = draft.tabAccess?.[sec.key] ?? [];
                return (
                  <div key={sec.key}>
                    <span className={label}>
                      {draft.sections?.[sec.key] || sec.label} · {chosen.length ? `${chosen.length} ${chosen.length === 1 ? "person" : "people"}` : "everyone"}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {people.map((p) => (
                        <button key={p} type="button" onClick={() => toggleAccess(sec.key, p)} className={`rounded-full border px-2.5 py-1 text-[15px] ${chosen.includes(p) ? "border-indigo-500 bg-indigo-500/10 font-semibold text-indigo-700 dark:text-indigo-300" : "border-dark-border text-dark-text2"}`}>
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-dark-border px-5 py-3">
          <button
            type="button"
            onClick={() => {
              if (window.confirm("Put every name, colour and column back to the default for everyone?")) setDraft({});
            }}
            className="btn-secondary h-9"
          >
            <RotateCcw size={13} /> Reset to default
          </button>
          {error && <span className="text-[15px] text-red-600">{error}</span>}
          <span className="ml-auto flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary h-9">
              Cancel
            </button>
            <button type="button" disabled={saving} onClick={() => void save()} className="btn-primary h-9">
              {saving ? "Saving…" : "Save for everyone"}
            </button>
          </span>
        </footer>
      </aside>
    </div>,
    document.body,
  );
}

function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div>
      <span className="mb-1 block text-[13px] font-bold uppercase tracking-wide text-dark-text3">{label}</span>
      <div className="inline-flex rounded-lg border border-dark-border bg-dark-bg p-0.5">
        {options.map(([k, l]) => (
          <button key={k} type="button" onClick={() => onChange(k)} className={`h-8 rounded-md px-3 text-[15px] font-medium ${value === k ? "bg-indigo-600 text-white" : "text-dark-text2 hover:text-dark-text"}`}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function NameList({ title, items, values, onChange }: { title: string; items: CustomName[]; values?: Record<string, string>; onChange: (key: string, label: string) => void }) {
  return (
    <div>
      <span className="mb-1 block text-[13px] font-bold uppercase tracking-wide text-dark-text3">{title}</span>
      <ul className="grid gap-2 sm:grid-cols-2">
        {items.map((it) => (
          <li key={it.key}>
            <input value={values?.[it.key] ?? ""} onChange={(e) => onChange(it.key, e.target.value)} placeholder={it.label} className="input-field h-8 w-full text-[15px]" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A row of colour swatches, "none", and any colour. */
function ColorPicker({ value, onChange, compact = false }: { value?: string; onChange: (v: string | undefined) => void; compact?: boolean }) {
  const size = compact ? "h-5 w-5" : "h-7 w-7";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" onClick={() => onChange(undefined)} className={`${size} rounded-full border border-dashed border-dark-border text-[13px] text-dark-text3 ${!value ? "ring-2 ring-indigo-500 ring-offset-1" : ""}`} title="No colour">
        ∅
      </button>
      {SWATCHES.map((s) => (
        <button key={s.value} type="button" onClick={() => onChange(s.value)} className={`${size} rounded-full ${value === s.value ? "ring-2 ring-offset-1 ring-dark-text" : ""}`} style={{ background: s.value }} title={s.label} aria-label={s.label} />
      ))}
      <label className={`${size} relative cursor-pointer overflow-hidden rounded-full border border-dark-border`} title="Any colour" style={{ background: "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}>
        <input type="color" value={value || "#4f46e5"} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" />
      </label>
    </div>
  );
}

/** One swatch that opens the colour picker below it. */
function ColorDot({ value, onChange }: { value?: string; onChange: (v: string | undefined) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} className="grid h-7 w-7 place-items-center rounded-full border border-dark-border" style={value ? { background: value } : undefined} title="Colour">
        {!value && <Palette size={13} className="text-dark-text3" />}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-10 mt-1 w-[260px] rounded-xl border border-dark-border bg-dark-bg2 p-2 shadow-xl">
          <ColorPicker
            value={value}
            compact
            onChange={(v) => {
              onChange(v);
              setOpen(false);
            }}
          />
        </div>
      )}
    </span>
  );
}
