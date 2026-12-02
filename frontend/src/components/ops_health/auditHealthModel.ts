import type { HealthAuditBoard, HealthAuditStatus, HealthLevel, HealthTone } from "../../types/opsHealth";
import type { Signals } from "../task_template/views/signals";
import type { HubItem, HubModel } from "./HealthHub";

export const AUDIT_STATUS_ORDER: HealthAuditStatus[] = ["error", "warning", "passed", "open"];
export const AUDIT_STATUS_STYLE: Record<HealthAuditStatus, { level: HealthLevel; tone: HealthTone; color: string }> = {
  error: { level: "RED", tone: "bad", color: "#E5484D" },
  warning: { level: "YELLOW", tone: "warn", color: "#F5A524" },
  passed: { level: "OK", tone: "good", color: "#17A34A" },
  open: { level: "OK", tone: "muted", color: "#8A93A3" },
};

export const healthAuditItemKey = (id: number) => `audit:${id}`;
const normalize = (label: string) => label.trim().toLowerCase().replaceAll(/[\s_-]+/g, " ");

export function readAuditValue<T>(value: string | undefined, fallback: T): T {
  try { return value ? (JSON.parse(value) as T | null) ?? fallback : fallback; } catch { return fallback; }
}

export function appendAuditBoard(model: HubModel, audit: HealthAuditBoard): HubModel {
  const columns = model.columns.map(column => ({ ...column }));
  const columnKeys = new Map<HealthAuditStatus, string>();
  const byLabel = new Map(AUDIT_STATUS_ORDER.map(status => [normalize(audit.statuses[status]), status]));
  for (const column of columns) {
    const status = column.auditStatus ?? byLabel.get(normalize(column.title)) ?? byLabel.get(normalize(column.key));
    if (!status || columnKeys.has(status)) continue;
    column.auditStatus = status;
    columnKeys.set(status, column.key);
  }
  for (const status of AUDIT_STATUS_ORDER) {
    if (columnKeys.has(status)) continue;
    const key = `audit:${status}`;
    columns.push({ key, title: audit.statuses[status], auditStatus: status, hint: "", ok: "No audit checks", tone: AUDIT_STATUS_STYLE[status].tone, addedToBoard: true });
    columnKeys.set(status, key);
  }
  const groups = new Map((audit.board_groups ?? []).map(group => [group.key, group]));
  const groupColumns = new Map<string, string>();
  for (const group of groups.values()) {
    const existing = columns.find(column => !column.auditStatus && !column.auditGroup && normalize(column.title) === normalize(group.label));
    if (existing) {
      existing.auditGroup = group.key;
      groupColumns.set(group.key, existing.key);
    } else {
      const key = `audit:${group.key}`;
      columns.push({ key, title: group.label, auditGroup: group.key, color: group.color, hint: "", ok: "No audit checks", tone: "neutral", addedToBoard: true });
      groupColumns.set(group.key, key);
    }
  }
  const items = audit.items.map((row): HubItem => {
    const { data } = row;
    const status = AUDIT_STATUS_ORDER.find(key => key === data.status) ?? "open";
    const title = data.check || data.code || "Audit check";
    const source = row.inherited ? "Audit Template" : "Added here";
    const key = healthAuditItemKey(row.id);
    const group = groups.get(data.board_group);
    const labels = readAuditValue<string[]>(data.tags, []);
    const fields = [
      { label: "Check ID", value: data.code }, { label: "Status", value: audit.statuses[status] },
      { label: "Board group", value: group?.label },
      { label: "Category", value: data.subcategory }, { label: "Priority", value: data.priority },
      { label: "Owner", value: data.owner }, { label: "Last checked", value: data.last_checked },
      { label: "Next check", value: data.next_check }, { label: "Where to look", value: data.tool },
      { label: "What to count", value: data.meaning }, { label: "Pass criteria", value: data.pass_criteria },
      { label: "Tags", value: labels.join(", ") }, ...row.custom_fields,
    ].flatMap(field => field.value ? [{ ...field, value: field.value, note: null, url: null }] : []);
    return {
      id: key, key, column: groupColumns.get(data.board_group) ?? columnKeys.get(status) ?? `audit:${status}`, title, tag: null,
      level: AUDIT_STATUS_STYLE[status].level, age: data.last_checked || "", what: data.meaning || data.tool || "",
      tags: [{ text: source, tone: "info" }, ...labels.map(text => ({ text, tone: "neutral" as const }))],
      audit: { id: row.id, position: row.position, status, labels: audit.statuses, priority: data.priority || "", category: data.subcategory || data.main_category || "", signals: readAuditValue<Signals | undefined>(data.signals, undefined) },
      detail: { title, subtitle: source, status: null, fields, more: 0, note: null, table: null, link: null },
    };
  });
  return { ...model, nativeColumnCount: model.columns.length, columns, items: [...model.items, ...items] };
}

export function visibleHealthBoard(model: HubModel, hiddenColumns: Record<string, string>): HubModel {
  const hiddenNativeKeys = new Set(Object.values(hiddenColumns).filter(Boolean));
  const hiddenGroupKeys = new Set(Object.keys(hiddenColumns));
  const items = model.items.filter(item => item.audit || !hiddenNativeKeys.has(item.column));
  const occupiedColumns = new Set(items.map(item => item.column));
  const columns = model.columns.filter(column => occupiedColumns.has(column.key) || (
    !column.auditStatus && !hiddenNativeKeys.has(column.key) && !(column.auditGroup && hiddenGroupKeys.has(column.auditGroup))
  ));
  return { ...model, columns, items };
}
