import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export type ProductRange = { min: string; max: string };
export type ProductRangeKey = "stock" | "retail" | "wholesale";
export const PRODUCT_RANGE_LABELS = { stock: "Stock", retail: "Retail", wholesale: "Wholesale" };

export default function ProductRangeFilter({ column, anchor, value, onApply, onClose }: {
  column: ProductRangeKey;
  anchor: { left: number; bottom: number };
  value?: ProductRange;
  onApply: (value: ProductRange) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ProductRange>(value ?? { min: "", max: "" });
  const [error, setError] = useState("");
  const panel = useRef<HTMLFormElement>(null);
  const label = PRODUCT_RANGE_LABELS[column];
  useEffect(() => {
    const click = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node)) onClose(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("pointerdown", click);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", click);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);
  return createPortal(
    <form ref={panel} role="dialog" aria-label={`${label} range`} className="fixed z-[10000] w-64 rounded-lg border border-dark-border bg-dark-bg2 p-3 text-dark-text shadow-xl"
      style={{ left: Math.max(8, Math.min(anchor.left, window.innerWidth - 264)), top: Math.max(8, Math.min(anchor.bottom + 6, window.innerHeight - 240)) }}
      onSubmit={event => {
        event.preventDefault();
        const min = draft.min === "" ? null : Number(draft.min);
        const max = draft.max === "" ? null : Number(draft.max);
        if ([min, max].some(n => n !== null && (!Number.isFinite(n) || (column === "stock" && !Number.isInteger(n))))) {
          setError(column === "stock" ? "Enter whole numbers." : "Enter valid numbers."); return;
        }
        if (min !== null && max !== null && min > max) { setError("From must be less than or equal to To."); return; }
        onApply(draft);
      }}>
      <div className="mb-3 flex items-center justify-between text-xs font-semibold">
        <span>{label} range</span>
        <button type="button" aria-label="Close range filter" onClick={onClose}><X size={14} /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(["min", "max"] as const).map((bound, index) => (
          <label key={bound} className="text-[11px] text-dark-text3">{bound === "min" ? "From" : "To"}
            <input autoFocus={index === 0} type="number" step={column === "stock" ? "1" : "any"} min={column === "stock" ? undefined : 0}
              aria-label={`${label} ${bound === "min" ? "from" : "to"}`} value={draft[bound]} placeholder={bound === "min" ? "No minimum" : "No maximum"}
              onChange={event => { setDraft(prev => ({ ...prev, [bound]: event.target.value })); setError(""); }}
              className="mt-1 w-full rounded-md border border-dark-border bg-dark-bg px-2 py-2 text-xs text-dark-text focus:outline-none focus:ring-1 focus:ring-indigo-500" />
          </label>
        ))}
      </div>
      {error && <p role="alert" className="mt-2 text-[11px] text-red-500">{error}</p>}
      <p className="mt-2 text-[10px] text-dark-text3">Includes both limits. Leave either blank for no limit.</p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={() => onApply({ min: "", max: "" })}>Clear</button>
        <button type="submit" className="btn-primary">Apply</button>
      </div>
    </form>, document.body,
  );
}
