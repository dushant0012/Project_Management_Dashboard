/* ── The shared header pill ────────────────────────────────────────────────
 * One colour vocabulary for every table header and section title in the app.
 *
 * It lived inside StyleHubPage, so the SOP drawer grew its own near-copy with
 * slightly different weights and a gradient. Two pills that are meant to read
 * as the same object should not be two pieces of code, so this is now the one
 * definition both import.
 *
 * Every tone carries an explicit light AND dark value. A pill is a coloured
 * surface with text on it, which is exactly where a single-mode colour goes
 * unreadable the moment the theme flips.
 */
/* The recipe is the W List dashboard's header plate, which is the one in this
 * app that already reads well: a -200 border over a -50/80 wash with -700 text,
 * a 10%-opacity inset ring, and ONE hairline of inset highlight along the top.
 * Light enough that a row of them is calm, lifted just enough to read as a
 * control. Heavier treatments — full gradients, drop shadows, brand-sand fills —
 * were tried here and made the same row look muddy. */
export const HEADER_TONE = {
  indigo: "border-indigo-200 bg-indigo-50/80 text-indigo-700 ring-indigo-500/10 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-400/10",
  sky: "border-sky-200 bg-sky-50/80 text-sky-700 ring-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/10",
  violet: "border-violet-200 bg-violet-50/80 text-violet-700 ring-violet-500/10 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-400/10",
  emerald: "border-emerald-200 bg-emerald-50/80 text-emerald-700 ring-emerald-500/10 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400 dark:ring-emerald-400/10",
  amber: "border-amber-200 bg-amber-50/80 text-amber-700 ring-amber-500/10 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/10",
  cyan: "border-cyan-200 bg-cyan-50/80 text-cyan-700 ring-cyan-500/10 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-300 dark:ring-cyan-400/10",
  teal: "border-teal-200 bg-teal-50/80 text-teal-700 ring-teal-500/10 dark:border-teal-500/40 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/10",
  rose: "border-rose-200 bg-rose-50/80 text-rose-700 ring-rose-500/10 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/10",
  slate: "border-slate-200 bg-slate-50/80 text-slate-600 ring-slate-500/5 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:ring-white/5",
} as const;

/** The one hairline of top-edge highlight every pill shares. */
export const PILL_LIFT =
  "shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";

export type HeaderTone = keyof typeof HEADER_TONE;

/** `size="md"` is the section-title pill; `sm` is the table-column pill; `xs` is ultra-compact.
 *
 * `sm` and `md` were sized for the first, narrow tables that used them and read
 * as footnotes on a wide operational sheet — a header you have to lean in for is
 * not doing its job. Both were stepped up one notch; `xs` is left alone as the
 * escape hatch for genuinely cramped rows. */
export function ColumnPill({
  label,
  tone = "slate",
  size = "sm",
  icon,
  iconEnd = false,
  maxWidthClass,
}: {
  label: string;
  tone?: HeaderTone;
  size?: "xs" | "sm" | "md";
  icon?: React.ReactNode;
  /** Draw the icon after the label (e.g. a column's ⋯ menu). */
  iconEnd?: boolean;
  /** Cap the width; a longer label ends in … and shows in full on hover. */
  maxWidthClass?: string;
}) {
  /* No backdrop-blur. These pills always sit on an opaque section surface, so
     the filter cost bought nothing and only softened the text edges. */
  return (
    <span
      title={label}
      className={`inline-flex min-w-0 ${maxWidthClass ?? "max-w-full"} items-center justify-center gap-1 whitespace-nowrap rounded-md border font-semibold uppercase tracking-wider ring-1 ring-inset transition-colors duration-150 ${PILL_LIFT} ${
        size === "md"
          ? "h-8 px-3.5 text-[12px]"
          : size === "xs"
          ? "h-4.5 px-1.5 text-[8.5px]"
          : "h-7 px-3 text-[11px]"
      } ${HEADER_TONE[tone]}`}
    >
      {!iconEnd && icon}
      <span className="min-w-0 truncate">{label}</span>
      {iconEnd && icon}
    </span>
  );
}

export default ColumnPill;
