import { CalendarDays, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DateRange } from "../types";
import { formatDate } from "./format";

/* ── Search ─────────────────────────────────────────────────── */

export function SearchInput({ value, onChange, placeholder = "Search…" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="relative flex h-9 w-full max-w-xs items-center">
      <Search size={15} className="pointer-events-none absolute left-3 text-dark-text3" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-9 w-full rounded-lg border border-dark-border bg-dark-bg2 pl-9 pr-8 text-[15px] text-dark-text outline-none placeholder:text-dark-text3 focus:border-dark-accent/60 focus:ring-2 focus:ring-dark-accent/15"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} className="absolute right-2 rounded p-0.5 text-dark-text3 hover:text-dark-text" aria-label="Clear search">
          <X size={14} />
        </button>
      )}
    </label>
  );
}

/* ── Segmented switch (group tabs, status filters) ─────────── */

export interface SegmentOption<K extends string> {
  key: K;
  label: string;
  count?: number;
  tone?: "default" | "red" | "amber" | "green";
}

const toneDot: Record<string, string> = {
  red: "bg-red-500",
  amber: "bg-amber-500",
  green: "bg-emerald-500",
};

export function Segmented<K extends string>({ options, value, onChange }: { options: SegmentOption<K>[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-dark-border bg-dark-bg2 p-0.5" role="tablist">
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.key)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[15px] font-medium transition-colors ${
              active ? "bg-dark-accent text-white shadow-sm" : "text-dark-text2 hover:bg-dark-bg3 hover:text-dark-text"
            }`}
          >
            {o.tone && o.tone !== "default" && <span className={`h-1.5 w-1.5 rounded-full ${toneDot[o.tone]}`} />}
            {o.label}
            {o.count !== undefined && (
              <span className={`rounded px-1 text-[13px] tabular-nums ${active ? "bg-white/20 text-white" : "bg-dark-bg3 text-dark-text3"}`}>{o.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ── Date range ─────────────────────────────────────────────── */

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function rangeForDays(days: number, endIso?: string): DateRange {
  const end = endIso ? new Date(`${endIso}T12:00:00`) : new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  return { start: iso(start), end: iso(end) };
}

const PRESETS = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "12 months" },
];

export function RangePicker({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const activePreset = PRESETS.find((p) => {
    const r = rangeForDays(p.days);
    return r.start === value.start && r.end === value.end;
  });

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2"
      >
        <CalendarDays size={15} className="text-dark-text3" />
        {activePreset ? `Last ${activePreset.label}` : `${formatDate(value.start, true)} – ${formatDate(value.end, true)}`}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 rounded-xl border border-dark-border bg-dark-bg2 p-3 shadow-xl">
          <div className="grid grid-cols-2 gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.days}
                type="button"
                onClick={() => {
                  onChange(rangeForDays(p.days));
                  setOpen(false);
                }}
                className={`h-8 rounded-md text-[15px] ${activePreset?.days === p.days ? "bg-dark-accent text-white" : "bg-dark-bg3 text-dark-text2 hover:text-dark-text"}`}
              >
                Last {p.label}
              </button>
            ))}
          </div>
          <div className="mt-3 border-t border-dark-border pt-3">
            <div className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-dark-text3">Custom</div>
            <div className="flex items-center gap-2">
              <input type="date" value={draft.start} max={draft.end} onChange={(e) => setDraft({ ...draft, start: e.target.value })} className="h-8 flex-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text" />
              <input type="date" value={draft.end} min={draft.start} onChange={(e) => setDraft({ ...draft, end: e.target.value })} className="h-8 flex-1 rounded-md border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text" />
            </div>
            <button
              type="button"
              disabled={!draft.start || !draft.end}
              onClick={() => {
                onChange(draft);
                setOpen(false);
              }}
              className="mt-2 h-8 w-full rounded-md bg-dark-accent text-[15px] font-medium text-white disabled:opacity-50"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface ChoiceOption<K extends string> {
  key: K;
  label: string;
  count?: number;
}

/** A dropdown in place of a row of spelled-out chips: one line, same choices. */
export function ChoiceSelect<K extends string>({ options, value, onChange, label, icon, width = "w-[140px]" }: { options: ChoiceOption<K>[]; value: K; onChange: (k: K) => void; label: string; icon?: ReactNode; width?: string }) {
  return (
    <label className="relative inline-flex h-9 items-center" title={label}>
      {icon && <span className="pointer-events-none absolute left-3 text-dark-text3">{icon}</span>}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as K)}
        aria-label={label}
        className={`h-9 ${width} truncate appearance-none rounded-lg border border-dark-border bg-dark-bg2 ${icon ? "pl-9" : "pl-3"} pr-8 text-[15px] font-medium text-dark-text outline-none hover:border-dark-border2 focus:border-dark-accent/60`}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}{typeof o.count === "number" ? ` (${o.count})` : ""}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-2.5 text-[11px] text-dark-text3">▼</span>
    </label>
  );
}

/** Two or three views as icons only; the name shows on hover. */
export function IconSwitch<K extends string>({ options, value, onChange }: { options: { key: K; label: string; icon: ReactNode }[]; value: K; onChange: (k: K) => void }) {
  return (
    <span className="inline-flex h-9 items-center overflow-hidden rounded-lg border border-dark-border bg-dark-bg2" role="tablist">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          role="tab"
          aria-selected={value === o.key}
          aria-label={o.label}
          title={o.label}
          onClick={() => onChange(o.key)}
          className={`grid h-9 w-10 place-items-center ${value === o.key ? "bg-dark-accent text-white" : "text-dark-text3 hover:text-dark-text"}`}
        >
          {o.icon}
        </button>
      ))}
    </span>
  );
}
