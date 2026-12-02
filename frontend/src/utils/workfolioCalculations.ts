import { WorkfolioEmployeeRaw, WorkfolioStats, WorkfolioEmployee, WorkfolioDayData, WorkfolioDayAppGroup } from "../types/workfolio";

export function fmtMin(m: number | null | undefined): string {
  if (m == null) return "—";
  const h = Math.floor(m / 60);
  const mm = Math.round(m % 60);
  return (h > 0 ? `${h}h ` : "") + `${mm}m`;
}

export function fmtHrs(m: number): string {
  return (m / 60).toFixed(1) + "h";
}

export function pct(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 100) : 0;
}

export function scoreClass(score: number): "good" | "mid" | "low" {
  if (score >= 80) return "good";
  if (score >= 60) return "mid";
  return "low";
}

export function computeStats(emp: WorkfolioEmployeeRaw): WorkfolioStats {
  const days = emp.days || [];
  const appDays = emp.appDays || {};
  
  let totalWork = 0;
  let totalIdle = 0;
  let workedDays = 0;
  let unsureDays = 0;

  days.forEach((d) => {
    totalWork += d.workMin;
    totalIdle += d.idleMin;
    if (d.status === "Productive" && d.workMin > 0) {
      workedDays++;
    }
    if (d.status === "Unsure") {
      unsureDays++;
    }
  });

  let p = 0;
  let n = 0;
  let u = 0;
  const appAgg: Record<string, { dur: number; cls: "Productive" | "Neutral" | "Unproductive" }> = {};

  Object.keys(appDays).forEach((date) => {
    const ad = appDays[date];
    p += ad.p || 0;
    n += ad.n || 0;
    u += ad.u || 0;

    (ad.apps || []).forEach((a) => {
      if (!appAgg[a.app]) {
        appAgg[a.app] = { dur: 0, cls: a.cls };
      }
      appAgg[a.app].dur += a.durMin;
    });
  });

  const trackedTotal = p + n + u;
  const score = pct(p, trackedTotal);

  const sortApps = (cls: string) => {
    return Object.entries(appAgg)
      .filter(([_, v]) => v.cls === cls)
      .sort((a, b) => b[1].dur - a[1].dur)
      .slice(0, 5) as [string, { dur: number; cls: "Productive" | "Neutral" | "Unproductive" }][];
  };

  const topUnproductive = sortApps("Unproductive");
  const topNeutral = sortApps("Neutral");
  const topProductive = sortApps("Productive");

  return {
    totalWork,
    totalIdle,
    workedDays,
    unsureDays,
    totalDays: days.length,
    p,
    n,
    u,
    trackedTotal,
    score,
    topUnproductive,
    topNeutral,
    topProductive,
  };
}

export function buildEmployeeInsights(emp: WorkfolioEmployee): { warn: boolean; list: string[] } {
  const s = emp.stats;
  const insights: string[] = [];
  let warn = false;

  if (s.workedDays === 0) {
    warn = true;
    return {
      warn,
      list: [
        "This employee shows zero Workfolio activity for the full week. Confirm whether they were on leave, or if tracking needs to be reinstalled/reconnected.",
      ],
    };
  }

  if (s.trackedTotal > 0 && s.score < 60) {
    warn = true;
    insights.push(`Productive time is only ${s.score}% of tracked time — well below the 80% target.`);
  } else if (s.trackedTotal > 0 && s.score < 80) {
    insights.push(`Productive time is ${s.score}% of tracked time, just under the 80% target.`);
  } else if (s.trackedTotal > 0) {
    insights.push(`Productive time is ${s.score}% of tracked time — on track.`);
  }

  if (s.topUnproductive.length > 0) {
    const [name, v] = s.topUnproductive[0];
    insights.push(`Top unproductive app: <strong>${name}</strong> (${fmtMin(v.dur)} this week).`);
  }

  if (s.topNeutral.length > 0 && pct(s.n, s.trackedTotal) >= 25) {
    const [name, v] = s.topNeutral[0];
    insights.push(
      `Neutral time is ${pct(s.n, s.trackedTotal)}% of tracked time, largely <strong>${name}</strong> (${fmtMin(
        v.dur
      )}). Worth confirming if this is work-related.`
    );
  }

  if (s.workedDays > 0 && s.totalIdle / s.workedDays > 15) {
    insights.push(
      `Average idle time of ${fmtMin(s.totalIdle / s.workedDays)}/day is on the higher side — check for long gaps mid-shift.`
    );
  }

  if (s.unsureDays > 0 && s.workedDays > 0) {
    insights.push(
      `${s.unsureDays} day(s) marked "Unsure" with no activity — confirm if these were scheduled off days.`
    );
  }

  return { warn, list: insights };
}

export interface KpiItem {
  label: string;
  value: string;
  sub: string;
  flag?: boolean;
}

export function computeKpis(employees: WorkfolioEmployee[]): KpiItem[] {
  const totalEmp = employees.length;
  const active = employees.filter((e) => e.stats.workedDays > 0).length;
  
  const scoreActive = employees.filter((e) => e.stats.trackedTotal > 0);
  const avgScore = scoreActive.length > 0
    ? Math.round(scoreActive.reduce((sum, e) => sum + e.stats.score, 0) / scoreActive.length)
    : 0;

  const totalHrs = employees.reduce((sum, e) => sum + e.stats.totalWork, 0) / 60;
  
  const flagged = employees.filter(
    (e) => e.stats.workedDays === 0 || (e.stats.trackedTotal > 0 && e.stats.score < 60)
  ).length;

  const totalIdleTime = employees.reduce((sum, e) => sum + e.stats.totalIdle, 0);

  return [
    {
      label: "Employees Tracked",
      value: String(totalEmp),
      sub: `${active} with logged activity`,
    },
    {
      label: "Avg. Productivity",
      value: `${avgScore}%`,
      sub: "across active employees",
    },
    {
      label: "Total Hours Logged",
      value: `${totalHrs.toFixed(0)}h`,
      sub: "this week, all employees",
    },
    {
      label: "Idle Time (avg/day)",
      value: fmtMin(totalIdleTime / Math.max(1, active)),
      sub: "per active employee",
    },
    {
      label: "Flagged for Review",
      value: String(flagged),
      sub: "low activity or <60% productive",
      flag: true,
    },
  ];
}
