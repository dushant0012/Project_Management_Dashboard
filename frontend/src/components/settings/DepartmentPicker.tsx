import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Building2, Check, ChevronDown, Search, X } from "lucide-react";

const TONES = ["violet", "blue", "amber", "rose", "emerald", "orange"] as const;

/* Multi-select for departments. The first chosen department is the person's
   main department (saved on the account); every chosen department adds its
   dashboards to the starting access. */
export default function DepartmentPicker({ departments, value, onChange }: {
  departments: { id: number; name: string }[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const toneOf = (id: string) => TONES[Math.max(0, departments.findIndex(d => String(d.id) === id)) % TONES.length];
  const nameOf = (id: string) => departments.find(d => String(d.id) === id)?.name ?? "";

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? departments.filter(d => d.name.toLowerCase().includes(q)) : departments;
  }, [departments, query]);

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter(v => v !== id) : [...value, id]);

  return (
    <div ref={root} className="settings-dept-picker" onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}>
      <button
        type="button"
        aria-label="Departments"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(o => !o)}
        className="settings-dept-trigger"
      >
        <span className="settings-select-icon" aria-hidden="true"><Building2 size={13} /></span>
        {value.length === 0 ? (
          <span className="flex-1 text-left text-dark-text3">No department</span>
        ) : (
          <span className="flex min-w-0 flex-1 flex-wrap gap-1">
            {value.map((id, index) => (
              <span key={id} className="settings-chip settings-chip-filled" data-tone={toneOf(id)}>
                {nameOf(id)}{index === 0 && value.length > 1 && <span className="settings-dept-main">Main</span>}
              </span>
            ))}
          </span>
        )}
        <ChevronDown size={14} className="settings-select-chevron" aria-hidden="true" />
      </button>

      {open && (
        <div className="settings-dept-menu">
          <div className="settings-dept-search">
            <Search size={13} aria-hidden="true" />
            <input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Search departments…" aria-label="Search departments" />
          </div>
          <ul id={listId} role="listbox" aria-multiselectable="true" aria-label="Departments" className="settings-dept-list">
            {visible.map(d => {
              const id = String(d.id);
              const selected = value.includes(id);
              return (
                <li key={id} role="option" aria-selected={selected} onClick={() => toggle(id)}>
                  <span className="settings-dept-check" data-on={selected || undefined}>{selected && <Check size={11} strokeWidth={3} />}</span>
                  <span className="settings-select-dot" data-tone={toneOf(id)} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  {value[0] === id && value.length > 1 && <span className="settings-dept-main">Main</span>}
                </li>
              );
            })}
            {visible.length === 0 && <li className="settings-dept-empty">No department matches</li>}
          </ul>
          <div className="settings-dept-foot">
            <span className="text-[11px] text-dark-text3">{value.length ? `${value.length} selected · first is the main department` : "Pick one or more"}</span>
            {value.length > 0 && <button type="button" onClick={() => onChange([])} className="settings-config-link"><X size={12} /> Clear</button>}
          </div>
        </div>
      )}
    </div>
  );
}
