/** The audit logic, kept apart from the screen so it is easy to test. */
import type { FieldDef, FieldValue, Row, TreeRow } from "../../types";
import type { Health } from "../../ui/StatusBadge";
import type { AuditConfig, AuditedRow, Finding } from "./types";

export const HEALTH_RANK: Record<Health, number> = { problem: 3, attention: 2, good: 1, idle: 0 };

export function buildTree(rows: Row[]): TreeRow[] {
  const byId = new Map<string, TreeRow>();
  for (const r of rows) byId.set(r.id, { ...r, children: [] });
  const roots: TreeRow[] = [];
  for (const r of byId.values()) {
    const parent = r.parent_id ? byId.get(r.parent_id) : undefined;
    if (parent) parent.children.push(r);
    else roots.push(r);
  }
  return roots;
}

/** Status and findings for every row; a parent also reflects its children. */
export function auditRows(roots: TreeRow[], config: AuditConfig): Map<string, AuditedRow> {
  const out = new Map<string, AuditedRow>();
  const [one, many] = config.childNoun ?? ["item", "items"];

  const visit = (row: TreeRow): AuditedRow => {
    const children = row.children.map(visit);
    let health: Health;
    const findings: Finding[] = [];
    const dismissed: Finding[] = [];
    const dismissals = row.meta?.dismissed ?? {};
    const keep = (f: Finding): boolean => {
      if (!dismissals[f.check.key]) return true;
      dismissed.push(f);
      return false;
    };

    const known = row.findings ?? [];
    if (config.isIdle?.(row) && known.length === 0) {
      health = "idle";
    } else {
      health = "good";
      for (const check of config.checks) {
        if (check.applies && !check.applies(row)) continue;
        if (!check.fails(row)) continue;
        const f: Finding = { check, message: check.explain?.(row) ?? "" };
        if (!keep(f)) continue;
        findings.push(f);
        if (HEALTH_RANK[check.severity] > HEALTH_RANK[health]) health = check.severity;
      }
    }

    for (const f of known) {
      const finding: Finding = { check: { key: f.key, label: f.label, severity: f.severity, fails: () => true, fix: f.fix, human: f.human }, message: f.message, source: f.source, taskTitle: f.task_title };
      if (!keep(finding)) continue;
      findings.push(finding);
      if (HEALTH_RANK[f.severity] > HEALTH_RANK[health]) health = f.severity;
    }

    for (const sev of ["problem", "attention"] as const) {
      const n = children.filter((c) => c.health === sev).length;
      if (!n) continue;
      findings.push({
        check: { key: `children-${sev}`, label: `${n} ${n === 1 ? one : many} ${sev === "problem" ? (n === 1 ? "has a problem" : "have problems") : n === 1 ? "needs attention" : "need attention"}`, severity: sev, fails: () => true },
        message: `Open each ${one} to see why.`,
      });
      if (HEALTH_RANK[sev] > HEALTH_RANK[health]) health = sev;
    }

    findings.sort((a, b) => HEALTH_RANK[b.check.severity] - HEALTH_RANK[a.check.severity]);
    const result = { health, findings, dismissed };
    out.set(row.id, result);
    return result;
  };

  roots.forEach(visit);
  return out;
}

/**
 * Keep rows that match, and the parents of rows that match. A parent that
 * matches by itself keeps all its children.
 */
export function filterTree(roots: TreeRow[], matches: (row: TreeRow) => boolean): TreeRow[] {
  const walk = (row: TreeRow): TreeRow | null => {
    if (matches(row)) return row;
    const kids = row.children.map(walk).filter((c): c is TreeRow => c !== null);
    return kids.length ? { ...row, children: kids } : null;
  };
  return roots.map(walk).filter((r): r is TreeRow => r !== null);
}

/** Sum the summable fields over top-level rows (parents already include their children). */
export function sumTotals(roots: TreeRow[], fields: FieldDef[], derive?: AuditConfig["deriveTotals"]): Record<string, FieldValue> {
  const sums: Record<string, number> = {};
  for (const f of fields) {
    if (f.summary !== "sum") continue;
    sums[f.key] = roots.reduce((acc, r) => acc + (typeof r.fields[f.key] === "number" ? (r.fields[f.key] as number) : 0), 0);
  }
  return { ...sums, ...(derive?.(sums) ?? {}) };
}

export function rowMatchesText(row: TreeRow, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const hay = [row.title, row.subtitle, ...Object.values(row.fields).filter((v) => typeof v === "string")].join(" ").toLowerCase();
  return hay.includes(q);
}
