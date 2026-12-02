import type { VisibilityState } from "@tanstack/react-table";
import { Columns3 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FieldDef } from "../types";

/** Show/hide columns. The choice is remembered per page on this browser. */
export function ColumnsMenu({ fields, value, onChange }: { fields: FieldDef[]; value: VisibilityState; onChange: (v: VisibilityState) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const choosable = fields.filter((f) => f.key !== "name");
  return (
    <div className="relative" ref={box}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-sm text-dark-text hover:border-dark-border2">
        <Columns3 size={15} className="text-dark-text3" />
        Columns
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 max-h-[60vh] w-60 overflow-auto rounded-xl border border-dark-border bg-dark-bg2 p-1.5 shadow-xl">
          {choosable.map((f) => (
            <label key={f.key} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-dark-text2 hover:bg-dark-bg3">
              <input type="checkbox" checked={value[f.key] !== false} onChange={(e) => onChange({ ...value, [f.key]: e.target.checked })} className="accent-indigo-500" />
              {f.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function useStoredVisibility(storageKey: string, defaults: VisibilityState): [VisibilityState, (v: VisibilityState) => void] {
  const [value, setValue] = useState<VisibilityState>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    } catch {
      return defaults;
    }
  });
  const save = (v: VisibilityState) => {
    setValue(v);
    try {
      localStorage.setItem(storageKey, JSON.stringify(v));
    } catch {
      /* private mode: keep it for this visit only */
    }
  };
  return [value, save];
}
