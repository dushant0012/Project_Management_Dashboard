import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import type { FieldType, FieldValue } from "../types";
import { formatValue } from "./format";

/** Metrics where going up is bad (so the arrow colours flip). */
const LOWER_IS_BETTER = /bounce|spam|unsub|cost|cpa|cpc|refund|return/i;

export function changeOf(now: FieldValue, prev: FieldValue): { pct: number | null; diff: number } | null {
  if (typeof now !== "number" || typeof prev !== "number") return null;
  const diff = now - prev;
  return { diff, pct: prev === 0 ? (now === 0 ? 0 : null) : (diff / Math.abs(prev)) * 100 };
}

/** "▲ 12% vs previous 30 days", coloured by whether the change is good. */
export function Delta({ fieldKey, type, now, prev, periodLabel, compact = false }: { fieldKey: string; type: FieldType; now: FieldValue; prev: FieldValue; periodLabel?: string; compact?: boolean }) {
  const change = changeOf(now, prev);
  if (!change) return null;
  const lowerBetter = LOWER_IS_BETTER.test(fieldKey);
  const flat = Math.abs(change.pct ?? change.diff) < 0.5;
  const good = flat ? null : lowerBetter ? change.diff < 0 : change.diff > 0;
  const tone = flat || good === null ? "text-dark-text3" : good ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
  const Icon = flat ? Minus : change.diff > 0 ? ArrowUpRight : ArrowDownRight;
  const text = change.pct === null ? "new" : type === "percent" ? `${change.diff > 0 ? "+" : ""}${change.diff.toFixed(1)} pts` : `${change.pct > 0 ? "+" : ""}${change.pct.toFixed(0)}%`;
  return (
    <span className={`inline-flex items-center gap-0.5 whitespace-nowrap text-[13px] font-semibold tabular-nums ${tone}`} title={`Previous period: ${formatValue(type, prev)}${periodLabel ? ` (${periodLabel})` : ""}`}>
      <Icon size={12} />
      {text}
      {!compact && periodLabel && <span className="font-normal text-dark-text3"> vs previous</span>}
    </span>
  );
}
