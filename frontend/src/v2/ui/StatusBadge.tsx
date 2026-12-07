import { colorPill } from "./look";

export type Health = "problem" | "attention" | "good" | "idle";

export const HEALTH_LABEL: Record<Health, string> = {
  problem: "Problem",
  attention: "Needs attention",
  good: "Good",
  idle: "No sends",
};

const styles: Record<Health, string> = {
  problem: "bg-red-500/10 text-red-600 dark:text-red-400 ring-red-500/25",
  attention: "bg-amber-500/10 text-amber-700 dark:text-amber-400 ring-amber-500/25",
  good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 ring-emerald-500/25",
  idle: "bg-dark-bg3 text-dark-text3 ring-dark-border",
};

export function HealthBadge({ health, label, color }: { health: Health; label?: string; color?: string }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[13px] font-semibold ring-1 ring-inset ${color ? "" : styles[health]}`} style={color ? colorPill(color) : undefined}>
      {label ?? HEALTH_LABEL[health]}
    </span>
  );
}

/** Neutral pill for plain status text (e.g. "Active", "Campaign"). */
export function Pill({ children }: { children: string }) {
  if (!children) return <span className="text-dark-text3">–</span>;
  return <span className="inline-flex whitespace-nowrap rounded-md bg-dark-bg3 px-1.5 py-0.5 text-[13px] font-medium text-dark-text2">{children}</span>;
}
