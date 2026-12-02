import type { AdsFunnel as AdsFunnelData } from "../../types/ads";

interface Props {
  funnel?: AdsFunnelData;
}

const STAGE_COLORS = ["#6366f1", "#8b5cf6", "#a855f7", "#ec4899", "#22c55e"];

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

export default function AdsFunnel({ funnel }: Props) {
  const stages = funnel?.stages ?? [];
  const hasData = stages.some((s) => s.count > 0);

  // End-to-end conversion rate — Sessions → Purchase
  const sessions  = stages[0]?.count  ?? 0;
  const purchases = stages[stages.length - 1]?.count ?? 0;
  const e2eRate   = sessions > 0 ? (purchases / sessions) * 100 : 0;

  return (
    <div className="card">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-sm font-semibold">Conversion Funnel</h3>
        <span className="text-[10px] text-dark-text3">Paid traffic only · unique sessions</span>
      </div>
      <p className="text-[10px] text-dark-text3 mb-4">
        Unique sessions reaching each funnel stage, with % drop between stages.
      </p>

      {!hasData ? (
        <div className="text-[11px] text-dark-text3 py-8 text-center">
          No funnel events yet for this period
        </div>
      ) : (
        <>
          <div className="space-y-0">
            {stages.map((s, i) => {
              const color = STAGE_COLORS[i % STAGE_COLORS.length];
              const width = Math.min(Math.max(s.pct_of_top, 4), 100);

              // Drop to next stage
              const nextStage = stages[i + 1];
              const dropPct = nextStage && s.count > 0
                ? ((s.count - nextStage.count) / s.count) * 100
                : null;

              return (
                <div key={s.name}>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-dark-text2 font-medium">{s.name}</span>
                    <span className="text-dark-text3">
                      <span className="text-dark-text font-bold">{fmtNum(s.count)}</span>
                      {i === 0 ? (
                        <span className="ml-1 text-dark-text3">sessions</span>
                      ) : (
                        <>
                          <span className="mx-1">·</span>
                          <span>{s.pct_of_top.toFixed(1)}% of sessions</span>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="h-3 bg-dark-bg3 rounded-md overflow-hidden">
                    <div
                      className="h-full rounded-md transition-all"
                      style={{ width: `${width}%`, background: color }}
                    />
                  </div>

                  {/* Drop indicator between this stage and the next */}
                  {dropPct !== null && (
                    <div className="flex items-center justify-end gap-1 mt-1 mb-2">
                      <div className="h-px flex-1 bg-dark-border/30" />
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                        dropPct > 80 ? "text-red-400 bg-red-500/10 border-red-500/20" :
                        dropPct > 50 ? "text-amber-400 bg-amber-500/10 border-amber-500/20" :
                        "text-dark-text3 bg-dark-bg3 border-dark-border/40"
                      }`}>
                        ↓ {dropPct.toFixed(0)}% drop
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* End-to-end summary */}
          <div className="mt-4 pt-3 border-t border-dark-border flex items-center justify-between text-[11px]">
            <span className="text-dark-text3">End-to-end conversion (Sessions → Purchase)</span>
            <span className={`font-bold ${e2eRate >= 2 ? "text-emerald-400" : e2eRate >= 1 ? "text-amber-400" : "text-red-400"}`}>
              {e2eRate.toFixed(2)}%
            </span>
          </div>
        </>
      )}
    </div>
  );
}
