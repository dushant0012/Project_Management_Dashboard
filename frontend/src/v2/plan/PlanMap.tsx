/**
 * The page's mind map — the same map as the Communication board: the page in
 * the middle, its areas around it (coloured by how they are doing), and short
 * boxes off each area. A box that points at a plan item shows "→" and its
 * share; clicking any box opens the regular pop-up.
 */
import { useState, type ReactElement } from "react";
import type { MapBranch, MapLeaf, PlanMap as PlanMapData } from "../types";

const ICON: Record<string, string> = { own: "", ok: "✅", warn: "⚠️", idea: "💡", gap: "❗" };
const KIND: Record<string, string> = { own: "In charge", ok: "Covered", warn: "Problem", idea: "Opportunity", gap: "No one in charge" };
const TONE = {
  red: { bg: "rgba(226,68,92,0.14)", fg: "#e2445c" },
  amber: { bg: "rgba(253,171,61,0.18)", fg: "#d98b14" },
  green: { bg: "rgba(0,200,117,0.14)", fg: "#00a862" },
} as const;
type Tone = keyof typeof TONE;

export const branchTone = (b: MapBranch): Tone =>
  b.status ?? ((b.leaves ?? []).some((l) => l.k === "gap") ? "red" : (b.leaves ?? []).some((l) => l.k === "warn") ? "amber" : "green");

const pctText = (v: unknown) => (typeof v === "number" ? `${v}%` : v === "All" ? "All" : "");
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const label = (l: MapLeaf) => `${l.k && l.k !== "own" ? `${ICON[l.k]} ` : ""}${l.t ?? ""}`;
export const leafId = (b: MapBranch, i: number) => `leaf:${b.id}|${i}`;

export function PlanMap({ map, planPct, onOpen }: {
  map: PlanMapData;
  /** A plan item's share, so a box that points at it can show it. */
  planPct: (planId: string) => unknown;
  /** Opens the pop-up: the plan item a box points at, or the box itself. */
  onOpen: (rowId: string) => void;
}) {
  const [filter, setFilter] = useState<"" | Tone>("");
  const B = [...(map.branches ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const short = (map.center ?? "").split(" ")[0] || "the page";
  const shortName = short.charAt(0).toUpperCase() + short.slice(1);
  const counts = { red: 0, amber: 0, green: 0 };
  B.forEach((b) => (counts[branchTone(b)] += 1));
  const leafPct = (l: MapLeaf) => (l.pct != null ? pctText(l.pct) : l.plan ? pctText(planPct(l.plan)) : "");

  if (!B.length) return <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-16 text-center text-[15px] text-dark-text3">No map yet.</div>;

  // Same layout as the Communication board: half the areas left, half right.
  const W = 1180, cx = 590, LH = 34, half = Math.ceil(B.length / 2), L = B.slice(0, half), R = B.slice(half);
  const blk = (b: MapBranch) => Math.max(52, (b.leaves ?? []).length * LH) + 18;
  const hL = L.reduce((s, b) => s + blk(b), 0), hR = R.reduce((s, b) => s + blk(b), 0);
  const H = Math.max(hL, hR) + 60, cy = H / 2;
  const lines: ReactElement[] = [], leaves: ReactElement[] = [], nodes: ReactElement[] = [];

  const side = (arr: MapBranch[], left: boolean, tot: number) => {
    let y = (H - tot) / 2;
    arr.forEach((b) => {
      const h = blk(b), c = y + h / 2;
      y += h;
      const tone = TONE[branchTone(b)], on = !filter || branchTone(b) === filter;
      const mx = left ? 296 : 754, mw = 130, ex = left ? mx : mx + mw, lx = left ? 36 : 910, lw = 226, lex = left ? lx + lw : lx;
      const sx = left ? cx - 118 : cx + 118, inner = left ? mx + mw : mx;
      lines.push(<path key={`l-${b.id}`} d={`M${sx} ${cy} C${(sx + inner) / 2} ${cy} ${(sx + inner) / 2} ${c} ${inner} ${c}`} fill="none" stroke={tone.fg} strokeWidth={2} opacity={on ? 1 : 0.18} />);
      const ls = b.leaves ?? [], y0 = c - ((ls.length - 1) * LH) / 2;
      ls.forEach((l, i) => {
        const ly = y0 + i * LH, mid = (ex + lex) / 2, pct = leafPct(l);
        leaves.push(<path key={`d-${b.id}-${i}`} d={`M${ex} ${c} C${mid} ${c} ${mid} ${ly} ${lex} ${ly}`} fill="none" className="stroke-dark-text3" strokeWidth={1} strokeDasharray="4 3" opacity={on ? 1 : 0.18} />);
        leaves.push(
          <g key={`g-${b.id}-${i}`} role="button" tabIndex={0} aria-label={`${b.name}: ${label(l)}`} className="cursor-pointer outline-none [&:hover_rect]:stroke-dark-text [&:focus-visible_rect]:stroke-dark-accent" opacity={on ? 1 : 0.18}
            onClick={() => onOpen(l.plan ?? leafId(b, i))} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(l.plan ?? leafId(b, i)); } }}>
            <title>{`${label(l)}${l.d ? ` — ${l.d}` : ""}`}</title>
            <rect x={lx} y={ly - 13} width={lw} height={26} rx={7} strokeWidth={1}
              className={l.k === "gap" ? "fill-dark-bg3" : "fill-dark-bg3 stroke-dark-border"}
              stroke={l.k === "gap" ? "#e2445c" : undefined} strokeDasharray={l.k === "gap" ? "4 3" : undefined} />
            <text x={lx + 12} y={ly} dominantBaseline="central" className="fill-dark-text" style={{ font: `${l.k === "own" ? 700 : 400} 13px Inter, system-ui, sans-serif` }}>
              {cut(label(l), pct ? 25 : l.plan ? 30 : 32)}{l.plan ? " →" : ""}
            </text>
            {pct && <text x={lx + lw - 10} y={ly} textAnchor="end" dominantBaseline="central" className="fill-dark-text" style={{ font: "700 12px Inter, system-ui, sans-serif" }}>{pct}</text>}
          </g>,
        );
      });
      nodes.push(
        <g key={`n-${b.id}`} opacity={on ? 1 : 0.18}>
          <rect x={mx} y={c - 20} width={mw} height={40} rx={10} fill={tone.bg} stroke={tone.fg} strokeWidth={1} />
          <text x={mx + mw / 2} y={pctText(b.pct) ? c - 8 : c} textAnchor="middle" dominantBaseline="central" fill={tone.fg} style={{ font: "700 14px Inter, system-ui, sans-serif" }}>{cut(b.name ?? "", 16)}</text>
          {pctText(b.pct) && <text x={mx + mw / 2} y={c + 10} textAnchor="middle" dominantBaseline="central" fill={tone.fg} style={{ font: "700 12px Inter, system-ui, sans-serif" }}>{b.pct === "All" ? "All stores" : `${b.pct}% of ${shortName}`}</text>}
        </g>,
      );
    });
  };
  side(L, true, hL);
  side(R, false, hR);

  const chip = (key: "" | Tone, text: string, n: number) => (
    <button key={key || "all"} type="button" onClick={() => setFilter(filter === key ? "" : key)}
      className={`rounded-full border px-3 py-1 text-[13px] font-semibold ${filter === key ? "border-dark-text bg-dark-text text-dark-bg" : "border-dark-border bg-dark-bg2 text-dark-text2 hover:text-dark-text"}`}>
      {text} <b>{n}</b>
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {chip("", "All areas", B.length)}
        {chip("red", "🔴 Problem", counts.red)}
        {chip("amber", "🟡 Needs attention", counts.amber)}
        {chip("green", "🟢 Good", counts.green)}
      </div>
      <div className="overflow-x-auto rounded-xl border border-dark-border bg-dark-bg2">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ minWidth: W, display: "block" }} role="img" aria-label={`${map.center ?? "Page"} mind map`}>
          {lines}
          {leaves}
          {nodes}
          <g>
            <rect x={cx - 118} y={cy - 34} width={236} height={68} rx={12} className="fill-dark-bg2 stroke-dark-text" strokeWidth={1.5} />
            <text x={cx} y={cy - 8} textAnchor="middle" dominantBaseline="central" className="fill-dark-text" style={{ font: "700 18px Inter, system-ui, sans-serif" }}>{map.center}</text>
            <text x={cx} y={cy + 16} textAnchor="middle" dominantBaseline="central" className="fill-dark-text3" style={{ font: "13px Inter, system-ui, sans-serif" }}>{map.leads}</text>
          </g>
        </svg>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-dark-text3">
        <span>🟢 Good</span><span>🟡 Needs attention</span><span>🔴 Problem or no owner</span><span>✅ Covered</span><span>⚠️ Problem</span><span>💡 Opportunity</span><span>❗ No one in charge</span><span>Bold box = who is in charge</span><span>→ = on the plan, click to open</span>
      </div>
    </div>
  );
}

export { KIND as LEAF_KIND, ICON as LEAF_ICON };
