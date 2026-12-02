import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { Check, Flag, User, Calendar, Search, AlertTriangle } from "lucide-react";

// ── Option: subtle tokens (kanban page) + vivid tokens (modal only) ─
type Opt = {
  id: string;
  label: string;
  dot: string;
  // subtle (default — kanban page, muted like the original)
  subtleText: string;
  subtleBg: string;
  subtleBorder: string;
  // vivid (modal — deep gradient with glow)
  vividText: string;
  vividRing: string;
  vividGlow: string;
  vividGrad: string;
  vividGradHover: string;
};

export const WO_STATUSES: readonly Opt[] = [
  {
    id: "pending_approval", label: "Pending Approval",
    dot: "bg-amber-500 dark:bg-amber-400",
    subtleText: "text-amber-700 dark:text-amber-400", subtleBg: "bg-amber-100 dark:bg-amber-500/10", subtleBorder: "border-amber-300 dark:border-amber-500/30",
    vividText: "text-amber-900 dark:text-amber-200", vividRing: "ring-amber-400/40", vividGlow: "shadow-[0_0_14px_rgba(251,191,36,0.3)]", vividGrad: "bg-amber-100/80 dark:bg-amber-500/[0.08]", vividGradHover: "hover:bg-amber-200/80 dark:hover:bg-amber-500/[0.14]"
  },
  {
    id: "open", label: "Open",
    dot: "bg-slate-400 dark:bg-slate-300",
    subtleText: "text-slate-700 dark:text-gray-400", subtleBg: "bg-slate-200/80 dark:bg-gray-500/10", subtleBorder: "border-slate-300 dark:border-gray-500/30",
    vividText: "text-slate-800 dark:text-slate-200", vividRing: "ring-slate-400/40", vividGlow: "shadow-[0_0_12px_rgba(148,163,184,0.25)]", vividGrad: "bg-slate-200/70 dark:bg-slate-500/10 dark:border-slate-400/20", vividGradHover: "hover:bg-slate-200 dark:hover:bg-slate-500/15"
  },
  {
    id: "in_progress", label: "In Progress",
    dot: "bg-sky-500 dark:bg-sky-400",
    subtleText: "text-sky-700 dark:text-blue-400", subtleBg: "bg-sky-100 dark:bg-blue-500/10", subtleBorder: "border-sky-300 dark:border-blue-500/30",
    vividText: "text-sky-900 dark:text-sky-200", vividRing: "ring-sky-400/40", vividGlow: "shadow-[0_0_14px_rgba(56,189,248,0.3)]", vividGrad: "bg-sky-100/80 dark:bg-sky-500/[0.08]", vividGradHover: "hover:bg-sky-200/80 dark:hover:bg-sky-500/[0.14]"
  },
  {
    id: "on_hold", label: "On Hold",
    dot: "bg-amber-500 dark:bg-amber-400",
    subtleText: "text-amber-700 dark:text-amber-400", subtleBg: "bg-amber-100 dark:bg-amber-500/10", subtleBorder: "border-amber-300 dark:border-amber-500/30",
    vividText: "text-amber-900 dark:text-amber-200", vividRing: "ring-amber-400/40", vividGlow: "shadow-[0_0_14px_rgba(251,191,36,0.3)]", vividGrad: "bg-amber-100/80 dark:bg-amber-500/[0.08]", vividGradHover: "hover:bg-amber-200/80 dark:hover:bg-amber-500/[0.14]"
  },
  {
    id: "completed", label: "Completed",
    dot: "bg-emerald-500 dark:bg-emerald-400",
    subtleText: "text-emerald-700 dark:text-emerald-400", subtleBg: "bg-emerald-100 dark:bg-emerald-500/10", subtleBorder: "border-emerald-300 dark:border-emerald-500/30",
    vividText: "text-emerald-900 dark:text-emerald-200", vividRing: "ring-emerald-400/40", vividGlow: "shadow-[0_0_14px_rgba(16,185,129,0.3)]", vividGrad: "bg-emerald-100/80 dark:bg-emerald-500/[0.08]", vividGradHover: "hover:bg-emerald-200/80 dark:hover:bg-emerald-500/[0.14]"
  },
] as const;

export const WO_PRIORITIES: readonly Opt[] = [
  {
    id: "urgent", label: "Urgent",
    dot: "bg-red-500 dark:bg-red-400",
    subtleText: "text-red-700 dark:text-red-400", subtleBg: "bg-red-100 dark:bg-red-500/10", subtleBorder: "border-red-300 dark:border-red-500/30",
    vividText: "text-red-900 dark:text-red-200", vividRing: "ring-red-400/40", vividGlow: "shadow-[0_0_14px_rgba(239,68,68,0.35)]", vividGrad: "bg-red-100/80 dark:bg-red-500/[0.08]", vividGradHover: "hover:bg-red-200/80 dark:hover:bg-red-500/[0.14]"
  },
  {
    id: "high", label: "High",
    dot: "bg-orange-500 dark:bg-orange-400",
    subtleText: "text-orange-700 dark:text-orange-400", subtleBg: "bg-orange-100 dark:bg-orange-500/10", subtleBorder: "border-orange-300 dark:border-orange-500/30",
    vividText: "text-orange-900 dark:text-orange-200", vividRing: "ring-orange-400/40", vividGlow: "shadow-[0_0_14px_rgba(249,115,22,0.3)]", vividGrad: "bg-orange-100/80 dark:bg-orange-500/[0.08]", vividGradHover: "hover:bg-orange-200/80 dark:hover:bg-orange-500/[0.14]"
  },
  {
    id: "normal", label: "Normal",
    dot: "bg-blue-500 dark:bg-blue-400",
    subtleText: "text-blue-700 dark:text-blue-400", subtleBg: "bg-blue-100 dark:bg-blue-500/10", subtleBorder: "border-blue-300 dark:border-blue-500/30",
    vividText: "text-blue-900 dark:text-blue-200", vividRing: "ring-blue-400/40", vividGlow: "shadow-[0_0_14px_rgba(59,130,246,0.3)]", vividGrad: "bg-blue-100/80 dark:bg-blue-500/15 dark:border-blue-400/25", vividGradHover: "hover:bg-blue-200/80 dark:hover:bg-blue-500/20"
  },
  {
    id: "low", label: "Low",
    dot: "bg-slate-400 dark:bg-slate-300",
    subtleText: "text-slate-700 dark:text-slate-400", subtleBg: "bg-slate-100 dark:bg-slate-500/10", subtleBorder: "border-slate-300 dark:border-slate-500/30",
    vividText: "text-slate-900 dark:text-slate-200", vividRing: "ring-slate-400/40", vividGlow: "shadow-[0_0_12px_rgba(148,163,184,0.25)]", vividGrad: "bg-slate-100/80 dark:bg-slate-500/[0.08]", vividGradHover: "hover:bg-slate-200/80 dark:hover:bg-slate-500/[0.14]"
  },
  {
    id: "", label: "Clear",
    dot: "bg-slate-300 dark:bg-slate-500",
    subtleText: "text-slate-600 dark:text-slate-500", subtleBg: "bg-slate-100/70 dark:bg-slate-500/5", subtleBorder: "border-slate-300 dark:border-slate-600/30",
    vividText: "text-slate-700 dark:text-slate-400", vividRing: "ring-slate-400/30", vividGlow: "shadow-none", vividGrad: "bg-slate-100/60 dark:bg-white/[0.03]", vividGradHover: "hover:bg-slate-200/70 dark:hover:bg-white/[0.08]"
  },
] as const;

export const statusMeta = (id: string) => WO_STATUSES.find((s) => s.id === id) ?? WO_STATUSES[0];
export const priorityMeta = (id: string) => {
  if (id === "medium") return WO_PRIORITIES.find((p) => p.id === "normal") ?? WO_PRIORITIES[2];
  return WO_PRIORITIES.find((p) => p.id === id) ?? WO_PRIORITIES[2];
};

type Variant = "subtle" | "vivid";

// ── Portal menu with fixed positioning — escapes ALL stacking contexts
function Pill({
  value, options, onChange, size = "sm", disabled, ariaLabel, leadingIcon, optionIcon, iconOnly = false, variant = "subtle",
}: {
  value: string;
  options: readonly Opt[];
  onChange: (id: string) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
  ariaLabel: string;
  leadingIcon?: React.ReactNode;
  optionIcon?: (option: Opt) => React.ReactNode;
  iconOnly?: boolean;
  variant?: Variant;
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const scroll = () => setOpen(false);
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", scroll);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", scroll);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    setCoords({
      top: r.bottom + 8,
      left: r.left,
      up: false,
    });
  }, [open]);

  const cur = options.find((o) => o.id === value) ?? (value === "medium" ? options.find((o) => o.id === "normal") : undefined) ?? options[0];
  const px = iconOnly
    ? size === "xs" ? "h-6 w-6 justify-center p-0" : "h-8 w-8 justify-center p-0"
    : size === "xs" ? "px-1.5 py-0.5 text-[10px]" : "px-3 py-1.5 text-[11px]";
  const isVivid = variant === "vivid";

  // Button classes — subtle for kanban (original), vivid for modal (professional Linear-style)
  const btnClass = isVivid
    ? `inline-flex items-center gap-1.5 rounded-md border border-dark-border font-semibold backdrop-blur-sm
       ${cur.vividGrad} ${cur.vividGradHover} ${cur.vividText} ${px}
       ${open ? `ring-1 ${cur.vividRing} ${cur.vividGlow}` : ""}
       hover:border-dark-border2 hover:ring-1 hover:${cur.vividRing}
       disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-all duration-150 select-none`
    : `inline-flex items-center gap-1 rounded border font-semibold uppercase
       ${cur.subtleBg} ${cur.subtleBorder} ${cur.subtleText} ${px}
       hover:brightness-125 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition select-none`;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); if (!disabled) setOpen((o) => !o); }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={btnClass}
        title={ariaLabel}
      >
        {leadingIcon ?? <span className={`h-1.5 w-1.5 rounded-full ${cur.dot} ${isVivid ? "shadow-[0_0_5px_currentColor]" : ""}`} />}
        {!iconOnly && cur.label}
      </button>

      {open && coords && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          aria-label={ariaLabel}
          style={{ position: "fixed", top: coords.top, left: coords.left, zIndex: 9999 }}
          className="min-w-[160px] rounded-lg border border-dark-border bg-dark-bg2 backdrop-blur-xl p-1 shadow-[0_10px_40px_rgba(0,0,0,0.35)] ring-1 ring-dark-border
            animate-in fade-in zoom-in-95 slide-in-from-top-1 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-col gap-0.5">
            {options.map((o) => {
              const selected = value === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={(e) => { e.stopPropagation(); onChange(o.id); setOpen(false); }}
                  className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-medium
                    ${selected ? `${o.vividGrad} ${o.vividText}` : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}
                    transition-colors duration-100`}
                >
                  {optionIcon ? optionIcon(o) : <span className={`h-1.5 w-1.5 rounded-full ${o.dot} shadow-[0_0_5px_currentColor]`} />}
                  <span className="flex-1">{o.label}</span>
                  {selected && <Check size={11} className="opacity-80" />}
                </button>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// ── Public: Status ─────────────────────────────────────────────────
export function WOStatusPicker({
  value, onChange, size = "sm", disabled, variant,
}: {
  value: string;
  onChange: (id: string) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
  variant?: Variant;
}) {
  return (
    <Pill
      value={value}
      options={WO_STATUSES}
      onChange={onChange}
      size={size}
      disabled={disabled}
      variant={variant}
      ariaLabel={`Change status. Current: ${statusMeta(value).label}`}
    />
  );
}

// ── Public: Priority ───────────────────────────────────────────────
/* Premium priority selector — compact uppercase pill button + a rounded
   floating panel with four large priority pills. Single config object so the
   labels, icons, ordering and styling live in one place. */
export interface PriorityOption {
  value: string;
  label: string;
  icon?: typeof AlertTriangle;
  btnDot: string;
  option: string;
  optionSel: string;
  optionHl: string;
}

export const PRIORITY_OPTIONS: readonly PriorityOption[] = [
  {
    value: "urgent", label: "Urgent", icon: AlertTriangle,
    btnDot: "bg-red-600 dark:bg-red-400",
    option: "bg-red-600 text-white hover:bg-red-500 shadow-sm shadow-red-600/25",
    optionSel: "ring-2 ring-red-300 dark:ring-red-400/60",
    optionHl: "ring-white/60",
  },
  {
    value: "high", label: "High",
    btnDot: "bg-violet-600 dark:bg-violet-400",
    option: "bg-violet-600 text-white hover:bg-violet-500 shadow-sm shadow-violet-600/25",
    optionSel: "ring-2 ring-violet-300 dark:ring-violet-400/60",
    optionHl: "ring-white/60",
  },
  {
    value: "medium", label: "Medium",
    btnDot: "bg-blue-600 dark:bg-blue-400",
    option: "bg-blue-600 text-white hover:bg-blue-500 shadow-sm shadow-blue-600/25",
    optionSel: "ring-2 ring-blue-300 dark:ring-blue-400/60",
    optionHl: "ring-white/60",
  },
  {
    value: "low", label: "Low",
    btnDot: "bg-slate-400 dark:bg-slate-300",
    option: "bg-sky-100 text-slate-700 hover:bg-sky-200 dark:bg-slate-700/60 dark:text-slate-100 dark:hover:bg-slate-600/70",
    optionSel: "ring-2 ring-slate-400/80 dark:ring-slate-300/70",
    optionHl: "ring-slate-500/40 dark:ring-white/30",
  },
];

export const priorityOptionBy = (raw?: string | null): PriorityOption => {
  const v = (raw || "").trim().toLowerCase();
  if (v === "medium" || v === "normal") return PRIORITY_OPTIONS[2];
  return PRIORITY_OPTIONS.find((o) => o.value === v || o.label.toLowerCase() === v) ?? PRIORITY_OPTIONS[2];
};

export function WOPriorityPicker({
  value, onChange, size = "sm", disabled, variant, iconOnly,
}: {
  value: string;
  onChange: (id: string) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
  variant?: Variant;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const [hl, setHl] = useState(0);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const cur = priorityOptionBy(value);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const scroll = () => setOpen(false);
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", scroll);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", scroll);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    setCoords({ top: r.bottom + 8, left: Math.max(8, Math.min(r.left, window.innerWidth - 136)) });
  }, [open]);

  useEffect(() => {
    if (open) setHl(Math.max(0, PRIORITY_OPTIONS.findIndex((o) => o.value === cur.value)));
  }, [open]);

  useEffect(() => {
    if (open) optRefs.current[hl]?.scrollIntoView({ block: "nearest" });
  }, [hl, open]);

  const toggle = () => { if (!disabled) setOpen((o) => !o); };
  const pick = (o: PriorityOption) => { onChange(o.value); setOpen(false); };

  const onBtnKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
  };

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setHl((i) => (i + 1) % PRIORITY_OPTIONS.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHl((i) => (i - 1 + PRIORITY_OPTIONS.length) % PRIORITY_OPTIONS.length); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); const o = PRIORITY_OPTIONS[hl]; if (o) pick(o); }
    else if (e.key === "Tab" || e.key === "Escape") setOpen(false);
  };

  const px = iconOnly
    ? size === "xs" ? "h-6 w-6 justify-center p-0" : "h-8 w-8 justify-center p-0"
    : size === "xs" ? "px-2 py-1 text-[9px]" : "px-3 py-1.5 text-[10px]";

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); toggle(); }}
        onKeyDown={onBtnKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Change priority. Current: ${cur.label}`}
        title={`Priority: ${cur.label}`}
        className={`inline-flex items-center gap-1.5 rounded-[11px] border font-bold uppercase tracking-[0.07em] cursor-pointer select-none transition-all duration-150
          ${px}
          ${open ? "ring-2 ring-blue-400/40 border-blue-300 dark:border-blue-400/50" : "border-slate-300/80 dark:border-white/15"}
          bg-slate-100/80 text-slate-600 hover:bg-slate-200/70 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10
          disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cur.btnDot}`} />
        {!iconOnly && cur.label}
      </button>

      {open && coords && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          aria-label="Change priority"
          onKeyDown={onMenuKeyDown}
          style={{ position: "fixed", top: coords.top, left: coords.left, zIndex: 9999 }}
          className="w-32 rounded-lg border border-dark-border bg-dark-bg2 p-1 shadow-[0_10px_40px_rgba(0,0,0,0.35)] ring-1 ring-dark-border
            animate-in fade-in zoom-in-95 slide-in-from-top-1 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-col gap-0.5">
            {PRIORITY_OPTIONS.map((o, i) => {
              const selected = o.value === cur.value;
              const Icon = o.icon;
              return (
                <button
                  key={o.value}
                  ref={(el) => { optRefs.current[i] = el; }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setHl(i)}
                  onClick={(e) => { e.stopPropagation(); pick(o); }}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11px] font-medium text-left transition-colors duration-100 cursor-pointer
                    ${selected ? "bg-dark-bg3 text-dark-text" : hl === i ? "bg-dark-bg3 text-dark-text" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"}`}
                >
                  {Icon ? <Icon size={12} className="shrink-0 text-red-500" /> : <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${o.btnDot}`} />}
                  <span className="flex-1 text-left">{o.label}</span>
                  {selected && <Check size={11} className="shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// ── Public: Assignee Picker ───────────────────────────────────────
export function WOAssigneePicker({
  value, users, onChange, size = "sm", disabled, displayName,
}: {
  value: number | string | null;
  users: { id: number | string; username?: string; name?: string; email?: string }[];
  onChange: (userId: number | null, user?: { id: number | string; username?: string; name?: string; email?: string } | null) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
  displayName?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    const h = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const closeOnResize = () => setOpen(false);
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    window.addEventListener("resize", closeOnResize);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
      window.removeEventListener("resize", closeOnResize);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    setCoords({
      top: r.bottom + 8,
      left: r.left,
    });
  }, [open]);

  const userLabel = (user?: { username?: string; name?: string; email?: string } | null) =>
    user?.username || user?.name || user?.email || "";
  const assignedUser = users.find((u) => String(u.id) === String(value));
  const resolvedName = userLabel(assignedUser) || displayName || "";
  const nameLabel = resolvedName ? resolvedName.split(" ")[0] : "Unassigned";
  const userInitial = resolvedName ? resolvedName.charAt(0).toUpperCase() : "?";
  const hasAssignedValue = Boolean(resolvedName || value);
  const px = size === "xs" ? "px-2 py-1 text-[11px]" : "px-3 py-1.5 text-[11px]";

  const filteredUsers = users.filter((u) => {
    const needle = search.toLowerCase();
    const label = userLabel(u).toLowerCase();
    return label.includes(needle) || (u.email || "").toLowerCase().includes(needle);
  });

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); if (!disabled) setOpen((o) => !o); }}
        className={`inline-flex min-w-[76px] items-center gap-1.5 rounded-full border font-bold backdrop-blur-md transition-all duration-150 cursor-pointer select-none ${px} ${hasAssignedValue
            ? "border-violet-300/70 dark:border-violet-400/50 bg-violet-200/90 dark:bg-violet-500/35 text-violet-950 dark:text-white shadow-[0_0_10px_rgba(167,139,250,0.18)] hover:border-violet-300 hover:bg-violet-300/90 dark:hover:bg-violet-500/45"
            : "border-dark-border bg-dark-bg3 text-dark-text2 hover:border-indigo-400/40 hover:text-dark-text"
          }`}
      >
        {hasAssignedValue ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-violet-200/70 bg-violet-600 text-[9px] font-black text-white">
            {userInitial}
          </span>
        ) : (
          <User size={size === "xs" ? 9 : 11} />
        )}
        <span className="min-w-0 truncate">{nameLabel}</span>
      </button>

      {open && coords && createPortal(
        <div
          ref={menuRef}
          style={{ position: "fixed", top: coords.top, left: coords.left, zIndex: 9999 }}
          className="w-64 max-h-[340px] flex flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 backdrop-blur-2xl p-1.5 shadow-[0_12px_45px_rgba(0,0,0,0.35)] ring-1 ring-dark-border animate-in fade-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
        >
          {users.length > 3 && (
            <div className="relative mb-1 px-1 pt-0.5">
              <Search size={11} className="absolute left-2.5 top-2.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search or enter email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                autoFocus
                className="w-full rounded-lg bg-dark-bg3 border border-dark-border pl-6 pr-2 py-1 text-[11px] text-dark-text placeholder-dark-text3 outline-none focus:border-violet-500/50"
              />
            </div>
          )}

          <div className="custom-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pr-1">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onChange(null, null); setOpen(false); }}
              className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${value === null || value === 0 ? "bg-violet-500/20 text-violet-200" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
                }`}
            >
              <div className="flex items-center gap-2">
                <span className="w-4 h-4 rounded-full bg-slate-700/50 border border-white/10 text-[9px] flex items-center justify-center text-slate-400">
                  ∅
                </span>
                <span className="italic">Unassigned</span>
              </div>
              {(value === null || value === 0) && <Check size={11} className="text-violet-300" />}
            </button>

            {filteredUsers.map((u) => {
              const isSelected = String(value) === String(u.id);
              const label = userLabel(u) || "No name";
              const initial = label.charAt(0).toUpperCase();
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const numVal = typeof u.id === "number" ? u.id : parseInt(String(u.id), 10);
                    onChange(isNaN(numVal) ? null : numVal, u);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium transition-all ${isSelected
                      ? "bg-gradient-to-r from-violet-600/30 to-purple-600/20 text-violet-100 font-semibold border border-violet-500/30"
                      : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
                    }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-4 h-4 rounded-full text-[9px] flex items-center justify-center font-bold border shrink-0 ${isSelected
                        ? "bg-violet-500 text-white border-violet-300/50 shadow-[0_0_8px_rgba(167,139,250,0.5)]"
                        : "bg-slate-700/60 text-slate-200 border-white/10"
                      }`}>
                      {initial}
                    </span>
                    <span className="truncate">{label}</span>
                  </div>
                  {isSelected && <Check size={11} className="text-violet-300 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

// ── Public: Subtask Date Pill Picker ───────────────────────────────
export function SubtaskDatePicker({
  label, value, onChange, size = "sm", disabled,
}: {
  label: "Start" | "Due";
  value: string | null;
  onChange: (date: string | null) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const formattedDate = (() => {
    if (!value) return null;
    try {
      const d = new Date(value.includes("T") ? value : `${value}T00:00:00`);
      if (isNaN(d.getTime())) return value;
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    } catch {
      return value;
    }
  })();

  const isOverdue = label === "Due" && value && new Date(value.includes("T") ? value : `${value}T00:00:00`) < new Date();

  const px = size === "xs" ? "px-1.5 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]";

  const chipClass = label === "Start"
    ? value
      ? "border-emerald-400/40 dark:border-emerald-500/30 bg-emerald-100/80 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-200/80 dark:hover:bg-emerald-500/20"
      : "border-dark-border bg-dark-bg3 text-dark-text2 hover:border-emerald-400/50 hover:text-emerald-700 dark:hover:text-emerald-300"
    : value
      ? isOverdue
        ? "border-rose-400/50 dark:border-rose-500/40 bg-rose-100/90 dark:bg-rose-500/15 text-rose-800 dark:text-rose-300 hover:bg-rose-200"
        : "border-amber-400/40 dark:border-amber-500/30 bg-amber-100/80 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-200/80 dark:hover:bg-amber-500/20"
      : "border-dark-border bg-dark-bg3 text-dark-text2 hover:border-amber-400/50 hover:text-amber-700 dark:hover:text-amber-300";

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          const el = inputRef.current as any;
          if (!disabled && el) {
            if (typeof el.showPicker === "function") {
              el.showPicker();
            } else {
              el.focus?.();
              el.click?.();
            }
          }
        }}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border font-semibold backdrop-blur-md transition-all duration-150 cursor-pointer select-none ${px} ${chipClass}`}
      >
        <Calendar size={size === "xs" ? 9 : 11} />
        <span>{formattedDate ? `${label} ${formattedDate}` : `+ ${label}`}</span>
      </button>

      <input
        ref={inputRef}
        type="date"
        value={value || ""}
        disabled={disabled}
        onChange={(e) => {
          e.stopPropagation();
          onChange(e.target.value || null);
        }}
        className="absolute inset-0 opacity-0 w-full h-full cursor-pointer pointer-events-none"
        tabIndex={-1}
      />
    </div>
  );
}
