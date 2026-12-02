/**
 * AdsRevenuePlatformPanel — shared component used across all Ads tabs.
 *
 * Shows real GA4 purchaseRevenue per sessionDefaultChannelGroup, mapped
 * to human-readable platform names. No fake data — all live GA4.
 */
import type { AdsRevenueChannel } from "../../types/ads";

interface Props {
  channels: AdsRevenueChannel[];
  /** Optional compact mode — less vertical padding, smaller font */
  compact?: boolean;
  /** Optional custom title — defaults to "Revenue by Platform" */
  title?: string;
}

function fmtCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}
function fmtNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/** GA4 channel group → friendly platform label */
const PLATFORM_NAMES: Record<string, string> = {
  "Paid Search":   "Google Ads (Search)",
  "Paid Social":   "Meta / Social Ads",
  "Paid Shopping": "Google Shopping",
  "Paid Video":    "YouTube Ads",
  "Display":       "Display Network",
  "Cross-network": "Performance Max",
  "Paid Other":    "Other Paid",
};

export default function AdsRevenuePlatformPanel({ channels, compact = false, title = "Revenue by Platform" }: Props) {
  if (!channels || channels.length === 0) {
    return (
      <div className="card">
        <div className="flex items-center justify-between mb-3">
          <h3 className={`font-semibold text-dark-text ${compact ? "text-xs" : "text-sm"}`}>
            {title}
          </h3>
          <span className="text-[9px] px-2 py-0.5 rounded border bg-emerald-500/10 text-emerald-300 border-emerald-500/25 font-semibold">
            Live GA4
          </span>
        </div>
        <p className="text-[11px] text-dark-text3 py-4 text-center">
          No paid channel revenue data for this period.
        </p>
      </div>
    );
  }

  const maxRev    = Math.max(...channels.map(c => c.revenue), 1);
  const totalRev  = channels.reduce((sum, c) => sum + c.revenue, 0);

  return (
    <div className="card">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className={`font-semibold text-dark-text ${compact ? "text-xs" : "text-sm"}`}>
            {title}
          </h3>
          {!compact && (
            <p className="text-[10px] text-dark-text3 mt-0.5">
              GA4 paid channel attribution — real revenue per platform
            </p>
          )}
        </div>
        <span className="text-[9px] px-2 py-0.5 rounded border bg-emerald-500/10 text-emerald-300 border-emerald-500/25 font-semibold shrink-0">
          Live GA4
        </span>
      </div>

      {/* Platform rows */}
      <div className="space-y-3">
        {channels.map(c => (
          <div key={c.name}>
            {/* Label row */}
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2 min-w-0">
                <div
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ background: c.color }}
                />
                <span className={`text-dark-text2 truncate ${compact ? "text-[10px]" : "text-xs"}`}>
                  {PLATFORM_NAMES[c.name] ?? c.name}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0 ml-2">
                <span className={`text-dark-text font-semibold tabular-nums ${compact ? "text-[10px]" : "text-xs"}`}>
                  {fmtCurrency(c.revenue)}
                </span>
                <span className="text-dark-text3 text-[9px] w-8 text-right tabular-nums">
                  {c.revenue_pct}%
                </span>
              </div>
            </div>

            {/* Progress bar */}
            <div className="w-full h-1.5 bg-dark-bg3 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{
                  width: `${(c.revenue / maxRev) * 100}%`,
                  background: c.color,
                }}
              />
            </div>

            {/* Sessions sub-label */}
            <div className="text-[9px] text-dark-text3 mt-0.5 text-right">
              {fmtNumber(c.sessions)} sessions ({c.sessions_pct}%)
            </div>
          </div>
        ))}
      </div>

      {/* Total footer */}
      <div className="mt-3 pt-3 border-t border-dark-border/50 flex items-center justify-between text-[10px]">
        <span className="text-dark-text3">Total paid revenue</span>
        <span className="font-bold text-dark-text tabular-nums">{fmtCurrency(totalRev)}</span>
      </div>
    </div>
  );
}
