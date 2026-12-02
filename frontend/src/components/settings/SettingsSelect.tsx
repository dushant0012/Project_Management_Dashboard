import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export type SettingsSelectOption = { value: string; label: string; tone?: string; count?: number };

/* Compact dropdown used by Settings filters: a small button with an icon and the
   current label, and a floating list with coloured dots and a check on the
   selected option. Native <select> menus cannot be styled this way. */
export default function SettingsSelect({ value, options, onChange, icon: Icon, label, fullWidth = false }: {
  value: string;
  options: SettingsSelectOption[];
  onChange: (value: string) => void;
  icon?: React.ElementType;
  /** Accessible name of the control. */
  label: string;
  /** Stretch to the container, e.g. inside a form. */
  fullWidth?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = options.find(option => option.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const show = () => { setActive(Math.max(0, options.findIndex(option => option.value === value))); setOpen(true); };
  const pick = (next: string) => { onChange(next); setOpen(false); };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") { setOpen(false); return; }
    if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); show(); return; }
    if (!open) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(index => (index + 1) % options.length); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(index => (index - 1 + options.length) % options.length); }
    else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(options[active].value); }
  };

  return (
    <div ref={root} className="settings-select-menu" data-full={fullWidth || undefined} onKeyDown={onKeyDown}>
      <button
        type="button"
        aria-label={`${label}: ${selected?.label ?? ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => (open ? setOpen(false) : show())}
        className="settings-select-trigger"
      >
        {Icon && <span className="settings-select-icon" aria-hidden="true"><Icon size={13} /></span>}
        <span className="truncate">{selected?.label}</span>
        <ChevronDown size={13} className="settings-select-chevron" aria-hidden="true" />
      </button>
      {open && (
        <ul id={listId} role="listbox" aria-label={label} className="settings-select-list">
          {options.map((option, index) => (
            <li
              key={option.value}
              role="option"
              aria-selected={option.value === value}
              data-active={index === active || undefined}
              onPointerEnter={() => setActive(index)}
              onClick={() => pick(option.value)}
            >
              <span className="settings-select-dot" data-tone={option.tone ?? "neutral"} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {option.count !== undefined && <span className="settings-select-count">{option.count}</span>}
              <Check size={13} className="settings-select-check" aria-hidden="true" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
