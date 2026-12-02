/* ─────────────────────────────────────────────────────────────────────────────
   Email Marketing & Klaviyo — shared presentation primitives
   ───────────────────────────────────────────────────────────────────────────
   Everything the Klaviyo dashboard needs to look like the rest of TDO OS:
   stat tiles, a filter pill with its own popover, table header pills, status /
   type chips and a clean image lightbox.

   Colour policy. The tile accents are the app's own Tailwind hues, but the
   SET and its ORDER were chosen with the dataviz validator rather than by eye
   — `rose → indigo → cyan → amber → emerald` clears the lightness band, the
   chroma floor, the normal-vision floor (worst adjacent ΔE 17.0) and 3:1
   contrast against BOTH the light and the dark surface. The one warn is
   amber↔emerald at ΔE 7.9 under protanopia, which sits in the 6–8 band and is
   legal here only because every tile carries a written label and an icon, so
   identity is never colour-alone. Re-run the validator before re-ordering.
   ────────────────────────────────────────────────────────────────────────── */

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Maximize2, Minimize2, X } from "lucide-react";
import { HEADER_TONE, PILL_LIFT, type HeaderTone } from "../ColumnPill";

/* ── Tones ────────────────────────────────────────────────────────────────
   One entry per accent, so a tile, a pill and a sparkline that mean the same
   thing cannot drift apart. `ink` is the value text, `wash`/`edge` the chip. */
export type Tone = "indigo" | "cyan" | "emerald" | "amber" | "rose" | "violet" | "slate";

export const TONES: Record<Tone, { ink: string; wash: string; edge: string; stroke: string; glow: string }> = {
  indigo:  { ink: "text-indigo-600 dark:text-indigo-300",   wash: "bg-indigo-500/10",  edge: "border-indigo-500/25",  stroke: "#6366f1", glow: "shadow-indigo-500/10" },
  cyan:    { ink: "text-cyan-700 dark:text-cyan-300",       wash: "bg-cyan-500/10",    edge: "border-cyan-500/25",    stroke: "#0891b2", glow: "shadow-cyan-500/10" },
  emerald: { ink: "text-emerald-700 dark:text-emerald-300", wash: "bg-emerald-500/10", edge: "border-emerald-500/25", stroke: "#059669", glow: "shadow-emerald-500/10" },
  amber:   { ink: "text-amber-700 dark:text-amber-300",     wash: "bg-amber-500/10",   edge: "border-amber-500/25",   stroke: "#d97706", glow: "shadow-amber-500/10" },
  rose:    { ink: "text-rose-700 dark:text-rose-300",       wash: "bg-rose-500/10",    edge: "border-rose-500/25",    stroke: "#e11d48", glow: "shadow-rose-500/10" },
  violet:  { ink: "text-violet-700 dark:text-violet-300",   wash: "bg-violet-500/10",  edge: "border-violet-500/25",  stroke: "#7c3aed", glow: "shadow-violet-500/10" },
  slate:   { ink: "text-dark-text",                          wash: "bg-dark-bg3",       edge: "border-dark-border",    stroke: "#64748b", glow: "shadow-black/5" },
};

/* ── Sparkline ────────────────────────────────────────────────────────────
   A 12-point trend behind a stat tile's value. No axes, no labels — it says
   "shape", and the tile's own number says "how much". The last point gets a
   filled dot so the eye lands on the current period. */
export function Sparkline({
  values,
  tone = "indigo",
  width = 76,
  height = 22,
  className = "",
}: {
  values: number[];
  tone?: Tone;
  width?: number;
  height?: number;
  /** Lets a caller stretch it — the stat tile bleeds one to its full width. */
  className?: string;
}) {
  const pts = values.length > 12 ? bucket(values, 12) : values;
  if (pts.length < 2) return <div style={{ width, height }} />;

  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const pad = 3;
  const x = (i: number) => pad + (i * (width - pad * 2)) / (pts.length - 1);
  const y = (v: number) => height - pad - ((v - min) / span) * (height - pad * 2);

  const line = pts.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(pts.length - 1).toFixed(1)},${height} L${x(0).toFixed(1)},${height} Z`;
  const gid = `spark-${tone}-${pts.length}-${Math.round(max)}`;
  const stroke = TONES[tone].stroke;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      preserveAspectRatio="none"
      className={`overflow-visible ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x(pts.length - 1)} cy={y(pts[pts.length - 1])} r={2.5} fill={stroke} />
    </svg>
  );
}

/* Averages a long series down to `n` buckets, so a 90-day range still draws
   as a readable 12-point line instead of a scribble. */
function bucket(values: number[], n: number): number[] {
  const size = values.length / n;
  return Array.from({ length: n }, (_, i) => {
    const slice = values.slice(Math.floor(i * size), Math.max(Math.floor((i + 1) * size), Math.floor(i * size) + 1));
    return slice.length ? slice.reduce((s, v) => s + v, 0) / slice.length : 0;
  });
}

/* ── Stat tile ────────────────────────────────────────────────────────────
   label · value · optional delta · optional sparkline.

   Rebuilt to the same register as the rest of the dialog. What went:

   - the 2px coloured bar across the top edge. Pure ornament, and four of
     them in a row turned the header of the tab into a colour chart.
   - the glow shadow. "Restrained accent <= 10%" does not survive four
     tinted glows.
   - the icon in a tinted square. The label already names the metric; the
     badge was a second, louder copy of the same information.

   What stayed is the contract: the label is a small rectangular tag, the
   FIGURE is the biggest thing in the tile and the only thing wearing the
   accent, and the sparkline sits behind it in the same hue at low opacity
   so it reads as texture rather than as a second chart.

   The value keeps PROPORTIONAL figures on purpose — `tabular-nums` widens
   every digit to a `0`, which makes a large standalone number like "121"
   look loose. Tabular is for the columns in the tables and field grids,
   where digits have to line up vertically. */
export function StatTile({
  icon: Icon,
  label,
  value,
  sub,
  delta,
  deltaGoodWhenUp = true,
  trend,
  tone = "indigo",
  onClick,
}: {
  icon: React.ComponentType<{ size?: number | string; className?: string }>;
  label: string;
  value: string;
  sub?: string;
  delta?: number | null;
  deltaGoodWhenUp?: boolean;
  trend?: number[];
  tone?: Tone;
  onClick?: () => void;
}) {
  const t = TONES[tone];
  const isGood = delta == null ? null : deltaGoodWhenUp ? delta >= 0 : delta <= 0;

  return (
    <div
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } : undefined}
      className={`group relative flex flex-col justify-between overflow-hidden rounded-lg border
        border-slate-200/90 bg-white px-3.5 py-3 transition-colors duration-150 hover:border-slate-300
        dark:border-dark-border dark:bg-dark-bg2 dark:hover:border-dark-border2
        ${onClick ? "cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40" : ""}`}
    >
      {/* The trend sits BEHIND the figure, bled to the tile's bottom edge and
          at low opacity — the shape of the period as texture, with the
          number reading on top of it. A sparkline in its own corner was a
          second object competing with the value for the same 2cm of space. */}
      {trend && trend.length > 1 && (
        <div className="pointer-events-none order-last -mx-3.5 -mb-3 mt-2 opacity-60 transition-opacity duration-200 group-hover:opacity-90">
          <Sparkline values={trend} tone={tone} width={260} height={28} className="h-7 w-full" />
        </div>
      )}

      <div className="relative flex items-center gap-1.5">
        <Icon size={10} className="shrink-0 text-slate-400 dark:text-dark-text3" />
        <Tag label={label} tone={tone as TagTone} size="xs" />
      </div>

      <div className="relative mt-2.5">
        <div className={`text-[20px] font-semibold leading-none ${t.ink}`}>{value}</div>

        {(sub || (delta != null && Number.isFinite(delta))) && (
          <div className="mt-1.5 flex items-center gap-2">
            {delta != null && Number.isFinite(delta) && (
              <span
                className={`inline-flex items-center gap-0.5 rounded px-1 py-[1px] text-[10px] font-semibold tabular-nums ${
                  isGood
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
                    : "bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
                }`}
              >
                {delta >= 0 ? "▲" : "▼"}
                {Math.abs(delta).toFixed(1)}%
              </span>
            )}
            {sub && (
              <span className="truncate text-[10.5px] font-medium text-slate-400 dark:text-dark-text3">{sub}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Filter pill ──────────────────────────────────────────────────────────
   Replaces a native `<select>`, which cannot be themed and looked like a
   1998 form control next to everything else. Closes on outside click and on
   Escape; the trigger takes the tone of the SELECTED option, so an active
   filter is visible without reading it. */
export type PillOption = { value: string; label: string; tone?: Tone; hint?: string };

export function FilterPill({
  icon: Icon,
  label,
  value,
  options,
  onChange,
  align = "left",
}: {
  icon?: React.ComponentType<{ size?: number | string; className?: string }>;
  label: string;
  value: string;
  options: PillOption[];
  onChange: (v: string) => void;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = options.find(o => o.value === value) ?? options[0];
  const tone = TONES[active?.tone ?? "slate"];
  const isDefault = !active?.tone || active.tone === "slate";

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${label}: ${active?.label ?? ""}`}
        className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[11px] font-semibold
          shadow-sm transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60
          ${isDefault
            ? "border-slate-200 bg-white/80 text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-dark-border dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:border-dark-border2 dark:hover:text-dark-text"
            : `${tone.edge} ${tone.wash} ${tone.ink} hover:brightness-110`}`}
      >
        {Icon && (
          <span className={`inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded ${isDefault ? "bg-slate-200/70 text-slate-500 dark:bg-slate-700/60 dark:text-slate-300" : "bg-white/15"}`}>
            <Icon size={10} />
          </span>
        )}
        {/* No "TYPE" eyebrow in front of the value. It read as "TYPE All
            types" — the dimension named twice in one control. The option
            labels say which dimension they belong to ("All types", "All
            statuses"), the icon repeats it, and the full label is still on
            the `title` for anyone who needs it. */}
        <span>{active?.label}</span>
        <ChevronDown size={11} className={`shrink-0 opacity-70 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute z-40 mt-1.5 min-w-[168px] overflow-hidden rounded-md border border-slate-200
            bg-white p-1 shadow-[0_18px_50px_rgba(15,23,42,0.18)] dark:border-dark-border dark:bg-dark-bg2
            ${align === "right" ? "right-0" : "left-0"}`}
        >
          {options.map(o => {
            const ot = TONES[o.tone ?? "slate"];
            const selected = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => { onChange(o.value); setOpen(false); }}
                className={`flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[11px]
                  font-semibold transition-colors duration-150
                  ${selected
                    ? "bg-slate-100 text-slate-900 dark:bg-dark-bg3 dark:text-dark-text"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-dark-text2 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"}`}
              >
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: ot.stroke }} />
                <span className="flex-1 truncate">{o.label}</span>
                {o.hint && <span className="shrink-0 text-[10px] tabular-nums text-dark-text3">{o.hint}</span>}
                {selected && <Check size={11} className="shrink-0 text-dark-accent" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── Table header pill ───────────────────────────────────────────────────
   The app ALREADY has its header plate: `ColumnPill`, whose own comment says
   the recipe is the W List dashboard's header plate — a -200 border over a
   -50/80 wash with -700 text, an inset ring and one hairline of top
   highlight. So this does not invent a third pill; it borrows that exact
   tone vocabulary (`HEADER_TONE` + `PILL_LIFT`) and adds the one thing
   `ColumnPill` deliberately does not do: being a button.

   Sizing is `ColumnPill size="sm"` (h-7, text-[11px]). The readability fix
   was never the point size — it was the TREATMENT: sentence case, normal
   tracking and `font-semibold`, instead of the uppercase / wide-tracked /
   bold plate, which turned a row of nine headers into shouting. Stepping the
   size up on top of that overshot, and the sheet read oversized at 100%
   browser zoom; the calmer treatment at 11px is the one that works at both.

   `rounded-md`, not `rounded-full`: the TDO radius hierarchy puts pill
   radius on BADGES and md radius on interactive controls, and a sort header
   is a control. The status and type chips below stay `rounded-full`. */
export function HeaderPill({
  children,
  align = "left",
  onClick,
  active = false,
  tone = "slate",
  title,
}: {
  children: React.ReactNode;
  align?: "left" | "right" | "center";
  onClick?: () => void;
  active?: boolean;
  tone?: HeaderTone;
  title?: string;
}) {
  const justify = align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start";
  /* The ACTIVE sort column wears indigo whatever its resting tone is, so
     "which column is sorted" is one colour across the whole header row
     instead of nine different highlight states. */
  const plate = HEADER_TONE[active ? "indigo" : tone];
  const Tag = onClick ? "button" : "span";
  return (
    <Tag
      {...(onClick ? { type: "button" as const, onClick, title } : { title })}
      className={`inline-flex h-7 ${justify} items-center gap-1.5 whitespace-nowrap rounded-md border px-3
        text-[11px] font-semibold tracking-normal ring-1 ring-inset transition-colors duration-150
        ${PILL_LIFT} ${plate} ${active ? "ring-2" : ""}
        ${onClick ? "cursor-pointer hover:brightness-[0.97] dark:hover:brightness-110" : ""}`}
    >
      {children}
    </Tag>
  );
}

/* ── Tag ──────────────────────────────────────────────────────────────────
   The label plate for the modal's sections and fields.

   Deliberately NOT `ColumnPill`, and deliberately not a pill. `ColumnPill`
   is the table-header plate — an inset ring plus a top-edge highlight plus a
   shadow — and a dialog with thirty of them on screen turned into a bag of
   glossy lozenges. The design register for this surface (Product App /
   Minimalist Editorial) asks for the opposite: low radius, NO pill
   containers, no heavy shadows, pastel tags at low saturation.

   So: a 4px rectangle, one hairline border, a 10%-ish tint, flat. It reads
   as a printed field label rather than a button, which is what a label is.
   `ColumnPill` stays exactly as it is for the tables — two surfaces, two
   jobs. */
export const TAG_TONE: Record<string, { tint: string; ink: string; rule: string }> = {
  indigo:  { tint: "bg-indigo-50 dark:bg-indigo-500/10",   ink: "text-indigo-700 dark:text-indigo-300",   rule: "bg-indigo-400" },
  sky:     { tint: "bg-sky-50 dark:bg-sky-500/10",         ink: "text-sky-700 dark:text-sky-300",         rule: "bg-sky-400" },
  cyan:    { tint: "bg-cyan-50 dark:bg-cyan-500/10",       ink: "text-cyan-700 dark:text-cyan-300",       rule: "bg-cyan-400" },
  emerald: { tint: "bg-emerald-50 dark:bg-emerald-500/10", ink: "text-emerald-700 dark:text-emerald-300", rule: "bg-emerald-400" },
  amber:   { tint: "bg-amber-50 dark:bg-amber-500/10",     ink: "text-amber-700 dark:text-amber-300",     rule: "bg-amber-400" },
  rose:    { tint: "bg-rose-50 dark:bg-rose-500/10",       ink: "text-rose-700 dark:text-rose-300",       rule: "bg-rose-400" },
  violet:  { tint: "bg-violet-50 dark:bg-violet-500/10",   ink: "text-violet-700 dark:text-violet-300",   rule: "bg-violet-400" },
  teal:    { tint: "bg-teal-50 dark:bg-teal-500/10",       ink: "text-teal-700 dark:text-teal-300",       rule: "bg-teal-400" },
  slate:   { tint: "bg-slate-100 dark:bg-dark-bg3",        ink: "text-slate-500 dark:text-dark-text3",    rule: "bg-slate-300 dark:bg-dark-border2" },
};
export type TagTone = keyof typeof TAG_TONE;

export function Tag({
  label,
  tone = "slate",
  size = "sm",
  className = "",
}: {
  label: string;
  tone?: TagTone;
  size?: "xs" | "sm";
  /** For grid placement — a column header needs `justify-self-end` to sit
   *  over the right-aligned figures it labels. */
  className?: string;
}) {
  const t = TAG_TONE[tone] ?? TAG_TONE.slate;
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border border-black/[0.06] font-semibold
        uppercase tracking-[0.07em] dark:border-white/[0.07] ${t.tint} ${t.ink}
        ${size === "xs" ? "px-1.5 py-[2px] text-[9.5px]" : "px-2 py-[3px] text-[10px]"} ${className}`}
    >
      {label}
    </span>
  );
}

/* ── Tab bar ──────────────────────────────────────────────────────────────
   ONE tab control for the whole feature: the page's four tabs, the Connection
   Sheet's three sub-tabs and the row modal's three tabs all render this.
   Before, each was its own inline `rounded-t-lg` border trick with slightly
   different weights and hovers — three controls that were meant to read as
   the same object.

   The treatment is the W List's: a tray holding rectangular plates, and the
   ACTIVE plate goes solid indigo with white text. Solid rather than tinted
   because a tab bar answers one question — where am I — and a filled plate
   answers it from across the room. The icon rides inline at the plate's own
   ink colour, so it never becomes a second competing badge. */
export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
  className = "",
}: {
  tabs: { key: T; label: string; icon?: React.ComponentType<{ size?: number | string; className?: string }>; badge?: number }[];
  value: T;
  onChange: (key: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={`inline-flex max-w-full gap-0.5 overflow-x-auto rounded-md border border-slate-200 bg-slate-50/80 p-1
        dark:border-dark-border dark:bg-dark-bg3/40 ${className}`}
    >
      {tabs.map(t => {
        const active = t.key === value;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.key)}
            className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5
              text-[11px] font-semibold transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 ${
              active
                ? "bg-indigo-600 text-white shadow-sm shadow-indigo-500/25"
                : "text-slate-500 hover:bg-white hover:text-slate-800 dark:text-dark-text3 dark:hover:bg-dark-bg2 dark:hover:text-dark-text"
            }`}
          >
            {t.icon && <t.icon size={12} className={active ? "" : "opacity-70"} />}
            {t.label}
            {t.badge != null && t.badge > 0 && (
              <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                active ? "bg-white/20 text-white" : "bg-slate-200/80 text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3"
              }`}>
                {t.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ── Chips ───────────────────────────────────────────────────────────────── */

/* ── Chips ────────────────────────────────────────────────────────────────
   `rounded`, not `rounded-full`. These were the last lozenges on the page:
   the TDO radius hierarchy reserves pill radius for BADGES, but in practice
   a row of them beside rectangular header plates and rectangular field tags
   read as a third visual language. One shape for every label now — a 4px
   rectangle — so a status in the table, a status in the modal header and a
   field tag in the Info tab are recognisably the same kind of object.

   The status dot stays round and stays put: it is the secondary channel
   that keeps state from being carried by colour alone. */

/** Campaign vs Flow. */
export function TypeChip({ type }: { type: string | null | undefined }) {
  const t = String(type || "").toLowerCase();
  const tone: TagTone = t === "campaign" ? "violet" : t === "flow" ? "cyan" : "slate";
  return <Tag label={type || "—"} tone={tone} />;
}

/** Sent / Active / Draft / anything else, with a dot so state is not colour-alone. */
export function StatusChip({ status }: { status: string | null | undefined }) {
  const s = String(status || "").toLowerCase();
  const tone: TagTone =
    s.includes("active") || s.includes("sent") || s.includes("live") || s.includes("complete") ? "emerald"
    : s.includes("draft") || s.includes("paused") || s.includes("inactive") ? "amber"
    : s.includes("fail") ? "rose"
    : "slate";
  const t = TAG_TONE[tone];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded border border-black/[0.06] px-2 py-[3px]
        text-[10px] font-semibold uppercase tracking-[0.07em] dark:border-white/[0.07] ${t.tint} ${t.ink}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${t.rule}`} aria-hidden="true" />
      {status || "—"}
    </span>
  );
}

/** A percentage with a hairline meter under it, so a column of rates can be
    compared by length instead of by reading five numbers. */
export function RateCell({
  pct,
  tone = "indigo",
  max = 100,
  digits = 1,
}: {
  pct: number | null | undefined;
  tone?: Tone;
  max?: number;
  digits?: number;
}) {
  if (pct == null || !Number.isFinite(pct)) return <span className="text-dark-text3/60">—</span>;
  const t = TONES[tone];
  const w = Math.max(2, Math.min(100, (pct / max) * 100));
  return (
    <span className="inline-flex w-full flex-col items-end gap-1">
      <span className={`text-[11px] font-semibold tabular-nums ${t.ink}`}>{pct.toFixed(digits)}%</span>
      <span className="h-[3px] w-full max-w-[52px] overflow-hidden rounded-full bg-dark-bg3">
        <span className="block h-full rounded-full" style={{ width: `${w}%`, background: t.stroke }} />
      </span>
    </span>
  );
}

/* ── Lightbox ─────────────────────────────────────────────────────────────
   An email creative is TALL, and they are not tall in the same way: a
   promo header is roughly 1:2, a full newsletter can be 1:10. One display
   rule cannot serve both.

   - Fit to HEIGHT is right for a normal creative: the whole email on screen
     at once, no scrolling, which is what "enlarge this row" should mean.
   - Fit to height is WRONG for a 1:10 newsletter — it shrinks it to a
     unreadable sliver of a column. Those need a readable WIDTH and a
     scroll.

   So the mode is chosen from the image's own measured aspect once it loads,
   and the viewer can override it. `READABLE_W` is the width below which an
   email body stops being readable; if fitting to height would force the
   image narrower than that, it opens scrollable instead.

   The earlier version had three other problems, all now fixed: it nested
   four surfaces (sheet → panel → plate → bordered image) so the sheet you
   clicked from vanished; its close button was white on white and invisible
   over a pale creative; and it covered the department rail. The chrome is
   now two dark plates pinned to the top of the overlay, and the whole thing
   sits between the rails. */

const READABLE_W = 380;

export function Lightbox({
  src,
  title,
  subtitle,
  onClose,
  zIndex = 120,
}: {
  src: string;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  zIndex?: number;
}) {
  /* "fit" = whole image on screen. "scroll" = readable width, scroll down.
     `null` until the image reports its size, so nothing flashes at the
     wrong scale on the first paint. */
  const [mode, setMode] = useState<"fit" | "scroll" | null>(null);
  const [tall, setTall] = useState(false);
  /* The creative's own pixel size. Needed because the fastest way to make a
     sharp image look blurry is to render it LARGER than it is: a 600px-wide
     export stretched into a 900px column is soft everywhere. Every width
     below is capped at this. */
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* A fresh image means a fresh decision. */
  useEffect(() => { setMode(null); setTall(false); setNatural(null); }, [src]);

  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
    if (!w || !h) { setMode("fit"); return; }
    setNatural({ w, h });
    const availableH = window.innerHeight - 112;        // the chrome's own room
    const widthIfFitted = availableH * (w / h);
    const isTall = widthIfFitted < READABLE_W;
    setTall(isTall);
    setMode(isTall ? "scroll" : "fit");
  };

  const railOffsets = { left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" };
  const scrolling = mode === "scroll";

  return createPortal(
    <div
      className="fixed inset-y-0 z-[120] transition-[left,right] duration-200 ease-out"
      style={{ ...railOffsets, zIndex }}
      role="dialog"
      aria-modal="true"
      aria-label={title || "Email preview"}
    >
      {/* Dimmed enough to separate, light enough that the sheet behind stays
          legible — the creative reads as a magnifier held over the row. */}
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-[3px]" onClick={onClose} aria-hidden="true" />

      {/* ── One toolbar ──────────────────────────────────────────────
          Was three floating plates at three different heights, and at
          slate-950/85 over a pale creative the whole bar disappeared. It is
          one SOLID surface now — no transparency to lose the text in — with
          the name left, the controls right, and hairline dividers between.
          Pinned to the OVERLAY rather than the image, so it stays put while
          a long creative scrolls underneath. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center px-4 pt-3">
        <div className="pointer-events-auto flex w-full max-w-[560px] items-stretch overflow-hidden rounded-lg bg-slate-900 shadow-[0_10px_34px_rgba(2,6,23,0.6)] ring-1 ring-white/20">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-2">
            <span className="truncate text-[12.5px] font-semibold text-white">{title || "Email creative"}</span>
            {/* The real pixel size — "is this asset big enough?" is a
                question anyone reviewing a creative actually has. Dimmed
                and tabular so it reads as metadata, not as a heading. */}
            {natural && (
              <span className="shrink-0 rounded bg-white/20 px-1.5 py-[2px] text-[10.5px] font-semibold tabular-nums text-white">
                {natural.w} × {natural.h}
              </span>
            )}
          </div>

          {tall && (
            <button
              type="button"
              onClick={() => setMode(m => (m === "scroll" ? "fit" : "scroll"))}
              title={scrolling ? "Fit the whole email on screen" : "Show at readable width and scroll"}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 border-l border-white/25 px-3.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-white/15"
            >
              {scrolling ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              {scrolling ? "Fit" : "Full"}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            title="Close (Esc, or click outside)"
            aria-label="Close preview"
            className="flex w-11 shrink-0 cursor-pointer items-center justify-center border-l border-white/25 text-white transition-colors hover:bg-rose-600"
          >
            <X size={16} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      {/* `overscroll-contain` stops a long creative's scroll from chaining
          through to the sheet behind it once it reaches the end. */}
      <div
        className={`absolute inset-0 overflow-y-auto overscroll-contain px-4 pb-6 pt-[72px] ${
          scrolling ? "" : "flex items-center justify-center"
        }`}
        onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <img
          src={src}
          alt={title || "Email preview"}
          onLoad={onLoad}
          onClick={(e) => e.stopPropagation()}
          /* Never wider than the file itself — an upscaled image is a blurry
             image, and a narrow creative centred at its true size is sharp.
             The height cap in fit mode does the rest. */
          style={natural ? { maxWidth: `min(100%, ${natural.w}px)` } : undefined}
          className={`mx-auto rounded-lg shadow-[0_24px_80px_rgba(2,6,23,0.5)] ring-1 ring-white/20 ${
            scrolling ? "h-auto w-full" : "max-h-[calc(100vh-7.5rem)] w-auto object-contain"
          } ${mode == null ? "opacity-0" : "opacity-100 transition-opacity duration-150"}`}
        />
      </div>
    </div>,
    document.body,
  );
}
