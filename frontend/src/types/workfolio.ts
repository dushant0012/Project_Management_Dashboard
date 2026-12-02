export interface WorkfolioAppEntry {
  app: string;
  dur: string;
  durMin: number;
  cls: "Productive" | "Neutral" | "Unproductive";
}

export interface WorkfolioDayAppGroup {
  p: number;
  n: number;
  u: number;
  apps: WorkfolioAppEntry[];
}

export interface WorkfolioDayData {
  date: string;
  work: string;
  workMin: number;
  status: string;
  idle: string;
  idleMin: number;
  issue: string;
}

export interface WorkfolioEmployeeRaw {
  days: WorkfolioDayData[];
  appDays: Record<string, WorkfolioDayAppGroup>;
}

export interface WorkfolioStats {
  totalWork: number;
  totalIdle: number;
  workedDays: number;
  unsureDays: number;
  totalDays: number;
  p: number;
  n: number;
  u: number;
  trackedTotal: number;
  score: number;
  topUnproductive: [string, { dur: number; cls: string }][];
  topNeutral: [string, { dur: number; cls: string }][];
  topProductive: [string, { dur: number; cls: string }][];
}

export interface WorkfolioEmployee {
  name: string;
  emp: WorkfolioEmployeeRaw;
  stats: WorkfolioStats;
}

export interface WorkfolioResponse {
  title: string;
  period: string;
  employees: Record<string, WorkfolioEmployeeRaw>;
}
