import { useCallback, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { AnchoredPopover } from "../../ui/AnchoredPopover";
import { useEscapeLayer } from "../escape";

/** A field you can pick from or type into (Content type, Style). The list always opens on click,
 *  even after something is chosen, and shows every option the board already uses. */
export function ComboField({ value, options, label, placeholder, disabled, max = 120, onSave }: {
  value: string; options: string[]; label: string; placeholder: string; disabled?: boolean; max?: number; onSave: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); setQ(""); }, []);
  useEscapeLayer(close, open);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return options.filter((o) => o.toLowerCase().includes(needle));
  }, [options, q]);
  const fresh = q.trim().slice(0, max);
  const canAdd = Boolean(fresh) && !options.some((o) => o.toLowerCase() === fresh.toLowerCase());
  const pick = (next: string) => { close(); if (next !== value) onSave(next); };

  if (disabled) return <span className={value ? "" : "tm-muted"}>{value || "—"}</span>;
  return (
    <>
      <button ref={anchor} type="button" className="tm-pick tm-combo" aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => setOpen((v) => !v)}>
        <span className={`truncate ${value ? "" : "tm-muted"}`}>{value || placeholder}</span>
        <ChevronDown size={13} className="tm-muted shrink-0" aria-hidden />
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={240} onClose={close} className="tm-e tm-menu">
          <div onClick={(e) => e.stopPropagation()}>
            <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder={`Search or type a new ${label.toLowerCase()}…`}
              aria-label={`Search ${label}`} value={q} maxLength={max} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (shown[0] && !canAdd) pick(shown[0]); else if (fresh) pick(fresh); } }} />
            <div role="listbox" aria-label={label} className="tm-menu-list" style={{ maxHeight: 240 }}>
              {shown.map((o) => (
                <button key={o} type="button" role="option" aria-selected={o === value} onClick={() => pick(o)}>
                  <span className="flex-1 truncate">{o}</span>{o === value && <Check size={14} aria-hidden />}
                </button>
              ))}
              {canAdd && <button type="button" onClick={() => pick(fresh)}><Plus size={14} aria-hidden />Use “{fresh}”</button>}
              {!shown.length && !canAdd && <p className="tm-muted px-2.5 py-2 text-xs">Nothing yet. Type one to add it.</p>}
              {value && <button type="button" className="tm-muted" onClick={() => pick("")}><X size={14} aria-hidden />Clear</button>}
            </div>
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}
