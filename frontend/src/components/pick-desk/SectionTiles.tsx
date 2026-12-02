import { memo } from "react";
import type { Section, Summary } from "../../lib/pickDeskApi";
import { SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import { PILL } from "./ui";

type Props = { summary: Summary; active: Section | ""; loading: boolean; onPick: (section: Section | "") => void };

/** Four section tiles. Clicking one filters the board; clicking it again shows all. */
function SectionTiles({ summary, active, loading, onPick }: Props) {
  return <section aria-label="Section summaries" className="mb-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
    {SECTION_ORDER.map(section => {
      const meta = SECTION_META[section];
      const s = summary[section];
      const finishedPct = s.total ? (s.finished / s.total) * 100 : 0;
      const oosPct = s.total ? (s.oos / s.total) * 100 : 0;
      const isActive = active === section;
      return <button key={section} type="button" onClick={() => onPick(isActive ? "" : section)} aria-pressed={isActive}
        aria-label={`${meta.label}: ${s.open} ${meta.verb}, ${s.total} lines. ${isActive ? "Show all sections." : "Show only this section."}`}
        className={`flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl border border-l-4 bg-dark-bg2 px-4 py-3 text-left shadow-sm transition-colors duration-150 hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${meta.tileEdge} ${isActive ? "border-dark-accent ring-1 ring-dark-accent" : "border-dark-border"}`}>
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate text-xs font-semibold ${meta.text}`}>{meta.label}</span>
          <span className="hidden truncate text-[11px] text-dark-text3 sm:block">{meta.blurb}</span>
        </span>
        <span className="flex items-baseline gap-1.5">
          <span className="text-2xl font-bold leading-none tabular-nums text-dark-text">{loading ? "—" : s.open}</span>
          <span className="text-xs text-dark-text2">{meta.verb} · {loading ? "—" : s.total} {s.total === 1 ? "line" : "lines"}</span>
        </span>
        <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-dark-bg3" role="img"
          aria-label={`${s.finished} finished, ${s.oos} out of stock, of ${s.total} lines`}>
          <span className={meta.bar} style={{ width: `${finishedPct}%` }} />
          <span className="bg-red-500" style={{ width: `${oosPct}%` }} />
        </span>
        <span className="flex min-h-[20px] flex-wrap gap-1.5">
          {s.oos > 0 && <span className={`${PILL} border-red-400/40 bg-red-500/10 text-red-700 dark:text-red-300`}>{s.oos} OOS</span>}
          {s.confirmed > 0 && <span className={`${PILL} ${SECTION_META.pickup.chip}`}>{s.confirmed} confirmed</span>}
          {s.exchange > 0 && <span className={`${PILL} border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300`}>{s.exchange} exchange</span>}
          {s.closeout > 0 && <span className={`${PILL} border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300`}>{s.closeout} closeout</span>}
        </span>
      </button>;
    })}
  </section>;
}

export default memo(SectionTiles);
