import ColorableTable from "../../table/ColorableTable";
import { PageLoadingBoundary } from "../../ui/PageLoadingBoundary";
import BodySkeleton from "../../loading/BodySkeleton";
import { useMemo } from "react";
import { AlertTriangle, AlertCircle, CheckCircle2, Users } from "lucide-react";
import { useGetMetaOverviewQuery } from "../../../store/metaAdsApi";

// ─── Constants ────────────────────────────────────────────────────────────────

const AGE_GROUPS = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
type AgeGroup = typeof AGE_GROUPS[number];

const AGE_COLORS: Record<AgeGroup, string> = {
  "18-24": "#8b5cf6", // violet
  "25-34": "#6366f1", // indigo
  "35-44": "#06b6d4", // cyan
  "45-54": "#f59e0b", // amber
  "55-64": "#f97316", // orange
  "65+":   "#ef4444", // red
};

// ─── Intent detection ─────────────────────────────────────────────────────────

function detectIntent(name: string): { label: string; ages: AgeGroup[] } | null {
  const n = name.toLowerCase();
  if (/prom|grad|teen|youth|junior|sweet/.test(n)) {
    return { label: "18–34", ages: ["18-24", "25-34"] };
  }
  if (/mob|mother|bride|wedding|mature|grandmother|grand|senior/.test(n)) {
    return { label: "45+", ages: ["45-54", "55-64", "65+"] };
  }
  return null;
}

// ─── Heatmap cell intensity ────────────────────────────────────────────────────

function cellOpacity(spend: number, maxSpend: number): number {
  if (maxSpend === 0 || spend === 0) return 0;
  return Math.max(0.06, (spend / maxSpend) * 0.85);
}

// ─── Stacked bar (age) ─────────────────────────────────────────────────────────

function AgeBar({ ageSpends, totalSpend }: { ageSpends: Record<string, number>; totalSpend: number }) {
  if (totalSpend === 0) return <div className="h-2.5 bg-dark-bg3 rounded-full" />;
  return (
    <div className="flex h-2.5 w-full rounded-full overflow-hidden">
      {AGE_GROUPS.map((ag) => {
        const pct = ((ageSpends[ag] ?? 0) / totalSpend) * 100;
        if (pct < 0.5) return null;
        return (
          <div
            key={ag}
            style={{ width: `${pct}%`, backgroundColor: AGE_COLORS[ag] }}
            title={`${ag}: ${pct.toFixed(1)}%`}
          />
        );
      })}
    </div>
  );
}

// ─── Gender bar ────────────────────────────────────────────────────────────────

function GenderBar({ female, male, other }: { female: number; male: number; other: number }) {
  const total = female + male + other;
  if (total === 0) return null;
  return (
    <div className="flex h-1.5 w-full rounded-full overflow-hidden mt-1">
      {female > 0 && (
        <div style={{ width: `${(female / total) * 100}%`, backgroundColor: "#ec4899" }} title={`Female: ${((female/total)*100).toFixed(0)}%`} />
      )}
      {male > 0 && (
        <div style={{ width: `${(male / total) * 100}%`, backgroundColor: "#3b82f6" }} title={`Male: ${((male/total)*100).toFixed(0)}%`} />
      )}
      {other > 0 && (
        <div style={{ width: `${(other / total) * 100}%`, backgroundColor: "rgb(var(--chart-axis))" }} title={`Other: ${((other/total)*100).toFixed(0)}%`} />
      )}
    </div>
  );
}

// ─── Main Component ────────────────────────────────────────────────────────────

export default function MetaAgeGroupTab({ start, end }: { start?: string; end?: string }) {
  const { data: ov, isLoading, isError, error } = useGetMetaOverviewQuery({ start, end });

  // ── Loading ──────────────────────────────────────────────────────────────────
  if (isLoading) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Age Group" kind="table" labels={["Age","Female","Male","Other"]} rows={4} />
    )}>{null}</PageLoadingBoundary>;
  }

  // ── Error ────────────────────────────────────────────────────────────────────
  if (isError) {
    return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Age Group" kind="table" labels={["Age","Female","Male","Other"]} rows={4} />
    )}>{(
      <div className="card border-red-500/30 bg-red-500/5 text-red-300 text-xs flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
        <div>
          <div className="font-semibold">Age group data unavailable</div>
          <div className="mt-1 text-red-200/80">
            {(error as any)?.data?.detail ?? "Failed to load Meta overview data"}
          </div>
        </div>
      </div>
    )}</PageLoadingBoundary>;
  }

  const campaigns: any[] = ov?.campaigns ?? [];
  const withDemographics = campaigns.filter((c: any) => c.demographics?.age_groups);

  // ── Global heatmap data ──────────────────────────────────────────────────────
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const heatmap = useMemo(() => {
    const grid: Record<AgeGroup, { female: number; male: number; other: number }> = {
      "18-24": { female: 0, male: 0, other: 0 },
      "25-34": { female: 0, male: 0, other: 0 },
      "35-44": { female: 0, male: 0, other: 0 },
      "45-54": { female: 0, male: 0, other: 0 },
      "55-64": { female: 0, male: 0, other: 0 },
      "65+":   { female: 0, male: 0, other: 0 },
    };

    for (const c of withDemographics) {
      const ag = c.demographics.age_groups as Record<AgeGroup, { spend: number; purchases: number }>;
      const gf = c.demographics.female?.spend ?? 0;
      const gm = c.demographics.male?.spend ?? 0;
      const go = c.demographics.other?.spend ?? 0;
      const gt = gf + gm + go;

      for (const age of AGE_GROUPS) {
        const ageSpend = ag[age]?.spend ?? 0;
        const frac = gt > 0 ? ageSpend / gt : 0; // proportional gender allocation
        grid[age].female += gf * frac;
        grid[age].male   += gm * frac;
        grid[age].other  += go * frac;
      }
    }

    const maxFemale = Math.max(...AGE_GROUPS.map((a) => grid[a].female), 1);
    const maxMale   = Math.max(...AGE_GROUPS.map((a) => grid[a].male),   1);
    const maxOther  = Math.max(...AGE_GROUPS.map((a) => grid[a].other),  1);

    return { grid, maxFemale, maxMale, maxOther };
  }, [withDemographics]);

  // Gender column totals
  const genderTotals = useMemo(() => {
    return {
      female: AGE_GROUPS.reduce((s, a) => s + heatmap.grid[a].female, 0),
      male:   AGE_GROUPS.reduce((s, a) => s + heatmap.grid[a].male,   0),
      other:  AGE_GROUPS.reduce((s, a) => s + heatmap.grid[a].other,  0),
    };
  }, [heatmap]);

  // ── Mismatch detection ───────────────────────────────────────────────────────
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const mismatches = useMemo(() => {
    return withDemographics.flatMap((c: any) => {
      const intent = detectIntent(c.name ?? "");
      if (!intent) return [];

      const ag = c.demographics.age_groups as Record<AgeGroup, { spend: number; purchases: number }>;
      const totalSpend = AGE_GROUPS.reduce((s, a) => s + (ag[a]?.spend ?? 0), 0);
      if (totalSpend === 0) return [];

      const intendedSpend = intent.ages.reduce((s, a) => s + (ag[a]?.spend ?? 0), 0);
      const nonIntendedSpend = totalSpend - intendedSpend;
      const mismatchPct = (nonIntendedSpend / totalSpend) * 100;

      if (mismatchPct <= 40) return [];

      // Find actual top spending age group
      const topAge = AGE_GROUPS.reduce(
        (best, a) => ((ag[a]?.spend ?? 0) > (ag[best]?.spend ?? 0) ? a : best),
        AGE_GROUPS[0]
      );

      return [{
        campaign: c.name,
        intent: intent.label,
        topAge,
        mismatchPct,
        spend: totalSpend,
      }];
    });
  }, [withDemographics]);

  // ── Per-campaign age breakdown data ──────────────────────────────────────────
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const campaignBreakdowns = useMemo(() => {
    return withDemographics
      .filter((c: any) => (c.spend ?? 0) > 0)
      .map((c: any) => {
        const ag = c.demographics.age_groups as Record<AgeGroup, { spend: number; purchases: number }>;
        const totalAgeSpend = AGE_GROUPS.reduce((s, a) => s + (ag[a]?.spend ?? 0), 0);
        const ageSpends: Record<string, number> = {};
        for (const a of AGE_GROUPS) ageSpends[a] = ag[a]?.spend ?? 0;

        const topAgeByPurchases = AGE_GROUPS.reduce(
          (best, a) => ((ag[a]?.purchases ?? 0) > (ag[best]?.purchases ?? 0) ? a : best),
          AGE_GROUPS[0]
        );

        return {
          name: c.name,
          spend: c.spend,
          ageSpends,
          totalAgeSpend,
          topAgeByPurchases,
          female: c.demographics.female?.spend ?? 0,
          male:   c.demographics.male?.spend   ?? 0,
          other:  c.demographics.other?.spend  ?? 0,
        };
      });
  }, [withDemographics]);

  // ── Render ───────────────────────────────────────────────────────────────────
  return <PageLoadingBoundary compact loading={!!(isLoading)} skeleton={(
      <BodySkeleton name="Meta Age Group" kind="table" labels={["Age","Female","Male","Other"]} rows={4} />
    )}>{(
    <div className="space-y-5 mt-1">

      {/* ── Global Age × Gender Heatmap ───────────────────────── */}
      <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4">
        <h3 className="text-xs font-semibold text-dark-text mb-4 flex items-center gap-2">
          <Users size={13} className="text-indigo-400" />
          Global Age × Gender Heatmap
        </h3>

        {withDemographics.length === 0 ? (
          <p className="text-xs text-dark-text3 italic">No campaign demographic data available.</p>
        ) : (
          <div className="overflow-x-auto">
            <ColorableTable id="MetaAgeGroupTab-1"><table className="w-full text-xs">
              <thead>
                <tr className="text-dark-text3 text-[10px] uppercase tracking-wide border-b-2 border-dark-border">
                  <th className="text-left px-2 py-2.5 w-20">Age</th>
                  <th className="px-2 py-2.5 text-center text-pink-400">Female</th>
                  <th className="px-2 py-2.5 text-center text-blue-400">Male</th>
                  <th className="px-2 py-2.5 text-center text-gray-400">Other</th>
                </tr>
              </thead>
              <tbody>
                {AGE_GROUPS.map((age) => {
                  const row = heatmap.grid[age];
                  return (
                    <tr key={age} className="border-b border-dark-border/50 h-10">
                      <td className="px-2 py-2 font-semibold text-dark-text2">{age}</td>
                      {/* Female */}
                      <td className="px-2 py-2 text-center">
                        <div
                          className="inline-flex flex-col items-center gap-0.5 px-3 py-1 rounded-lg text-pink-300 tabular-nums text-[11px] font-medium"
                          style={{ backgroundColor: `rgba(236, 72, 153, ${cellOpacity(row.female, heatmap.maxFemale)})` }}
                        >
                          ${row.female.toFixed(0)}
                        </div>
                      </td>
                      {/* Male */}
                      <td className="px-2 py-2 text-center">
                        <div
                          className="inline-flex flex-col items-center gap-0.5 px-3 py-1 rounded-lg text-blue-300 tabular-nums text-[11px] font-medium"
                          style={{ backgroundColor: `rgba(59, 130, 246, ${cellOpacity(row.male, heatmap.maxMale)})` }}
                        >
                          ${row.male.toFixed(0)}
                        </div>
                      </td>
                      {/* Other */}
                      <td className="px-2 py-2 text-center">
                        <div
                          className="inline-flex flex-col items-center gap-0.5 px-3 py-1 rounded-lg text-gray-300 tabular-nums text-[11px] font-medium"
                          style={{ backgroundColor: `rgba(107, 114, 128, ${cellOpacity(row.other, heatmap.maxOther)})` }}
                        >
                          ${row.other.toFixed(0)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-dark-border/50 bg-dark-bg3/30 font-bold text-[11px] h-10">
                  <td className="px-2 py-2 text-dark-text3">Total</td>
                  <td className="px-2 py-2 text-center text-pink-300 tabular-nums">${genderTotals.female.toFixed(0)}</td>
                  <td className="px-2 py-2 text-center text-blue-300 tabular-nums">${genderTotals.male.toFixed(0)}</td>
                  <td className="px-2 py-2 text-center text-gray-300 tabular-nums">${genderTotals.other.toFixed(0)}</td>
                </tr>
              </tfoot>
            </table></ColorableTable>
          </div>
        )}
      </div>

      {/* ── Audience Mismatch Alerts ──────────────────────────── */}
      <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4">
        <h3 className="text-xs font-semibold text-dark-text mb-4 flex items-center gap-2">
          <AlertCircle size={13} className="text-amber-400" />
          Audience Mismatch Alerts
        </h3>

        {mismatches.length === 0 ? (
          <div className="flex items-center gap-2.5 bg-emerald-500/5 border border-emerald-500/20 rounded-xl px-4 py-3">
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
            <div>
              <p className="text-xs font-semibold text-emerald-400">No audience mismatches detected</p>
              <p className="text-[11px] text-dark-text3 mt-0.5">
                All campaigns are serving to their intended age groups (mismatch &lt; 40%).
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {mismatches.map((m) => {
              const level = m.mismatchPct >= 65 ? "red" : "amber";
              const levelCls =
                level === "red"
                  ? "border-red-500/25 bg-red-500/5"
                  : "border-amber-500/25 bg-amber-500/5";
              const badgeCls =
                level === "red"
                  ? "bg-red-500/15 text-red-300 border-red-500/25"
                  : "bg-amber-500/15 text-amber-300 border-amber-500/25";
              const iconCls = level === "red" ? "text-red-400" : "text-amber-400";
              return (
                <div key={m.campaign} className={`border ${levelCls} rounded-xl px-4 py-3 flex items-start gap-3`}>
                  <AlertTriangle size={14} className={`${iconCls} mt-0.5 shrink-0`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-[11px] font-bold text-dark-text truncate" title={m.campaign}>{m.campaign}</span>
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded border border-indigo-500/25 bg-indigo-500/10 text-indigo-300 uppercase tracking-wide shrink-0">
                        Target: {m.intent}
                      </span>
                      <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${badgeCls} uppercase tracking-wide shrink-0`}>
                        {m.mismatchPct.toFixed(0)}% Mismatch
                      </span>
                    </div>
                    <p className="text-[10px] text-dark-text3">
                      Top spend going to <span className="text-dark-text2 font-semibold">{m.topAge}</span> age group.{" "}
                      <span className="text-amber-300/80">
                        Consider narrowing audience targeting in Ad Set settings.
                      </span>
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Per-Campaign Age Breakdown ────────────────────────── */}
      {campaignBreakdowns.length > 0 && (
        <div className="bg-dark-bg2 border border-dark-border rounded-xl p-4">
          <h3 className="text-xs font-semibold text-dark-text mb-4 flex items-center gap-2">
            <Users size={13} className="text-cyan-400" />
            Per-Campaign Age Breakdown
          </h3>

          <div className="space-y-5">
            {campaignBreakdowns.map((c) => {
              const topColor = AGE_COLORS[c.topAgeByPurchases as AgeGroup] ?? "#6366f1";
              return (
                <div key={c.name}>
                  {/* Campaign name + top performer */}
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[11px] font-semibold text-dark-text truncate" title={c.name}>{c.name}</span>
                    <span
                      className="text-[9px] font-bold px-1.5 py-0.5 rounded border shrink-0"
                      style={{
                        backgroundColor: topColor + "22",
                        borderColor: topColor + "55",
                        color: topColor,
                      }}
                    >
                      Top: {c.topAgeByPurchases}
                    </span>
                  </div>

                  {/* Age spend stacked bar */}
                  <AgeBar ageSpends={c.ageSpends} totalSpend={c.totalAgeSpend} />

                  {/* Legend */}
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1.5">
                    {AGE_GROUPS.map((ag) => {
                      const sp = c.ageSpends[ag] ?? 0;
                      if (sp === 0) return null;
                      const pct = c.totalAgeSpend > 0 ? ((sp / c.totalAgeSpend) * 100).toFixed(0) : "0";
                      return (
                        <span key={ag} className="flex items-center gap-1 text-[9px] text-dark-text3">
                          <span className="w-1.5 h-1.5 rounded-sm shrink-0" style={{ backgroundColor: AGE_COLORS[ag] }} />
                          {ag}: {pct}%
                        </span>
                      );
                    })}
                  </div>

                  {/* Gender split mini-bar */}
                  <GenderBar female={c.female} male={c.male} other={c.other} />
                  {(c.female + c.male + c.other) > 0 && (
                    <div className="flex gap-3 mt-0.5">
                      <span className="text-[9px] text-pink-400/80 tabular-nums">
                        👩 {((c.female / (c.female + c.male + c.other)) * 100).toFixed(0)}%
                      </span>
                      <span className="text-[9px] text-blue-400/80 tabular-nums">
                        👨 {((c.male / (c.female + c.male + c.other)) * 100).toFixed(0)}%
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Legend key */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-5 pt-4 border-t border-dark-border/40">
            {AGE_GROUPS.map((ag) => (
              <span key={ag} className="flex items-center gap-1.5 text-[10px] text-dark-text3">
                <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: AGE_COLORS[ag] }} />
                {ag}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )}</PageLoadingBoundary>;
}
