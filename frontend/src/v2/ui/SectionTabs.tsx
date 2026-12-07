import type { ReactNode } from "react";

export interface Section<K extends string> {
  key: K;
  label: string;
  icon?: ReactNode;
  count?: number;
}

/** Page sections (Overview, Plan, Tasks, Audits, Skills…), underlined like the Task Template's. */
export function SectionTabs<K extends string>({ sections, value, onChange }: { sections: Section<K>[]; value: K; onChange: (k: K) => void }) {
  return (
    <nav className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-dark-border" role="tablist" aria-label="Page sections">
      {sections.map((s) => {
        const on = s.key === value;
        return (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(s.key)}
            className={`-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-4 pb-2.5 pt-1.5 text-[15px] font-semibold transition-colors ${
              on ? "border-dark-accent text-dark-text" : "border-transparent text-dark-text3 hover:text-dark-text"
            }`}
          >
            {s.icon}
            {s.label}
            {s.count !== undefined && <span className={`rounded-full px-1.5 text-[13px] tabular-nums ${on ? "bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text3"}`}>{s.count}</span>}
          </button>
        );
      })}
    </nav>
  );
}
