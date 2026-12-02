import type { BoardTask } from "../task_management/model";

export function productTaskStyle(row: Record<string, unknown>): string {
  for (const key of ["Style Number", "style_number", "Style", "style"]) {
    const value = String(row[key] ?? "").trim();
    if (value) return value;
  }
  return "";
}

export type RecordTaskContext = { pageId?: string; sourceKey: string; recordTitle?: string; taskStyle?: string };

/** An explicit task style wins (records outside custom pages, e.g. Ads); product tasks keep their shared
 *  style identity; other records use their persisted page/source/row key. */
export function recordTaskIdentity(row: Record<string, unknown>, context: RecordTaskContext) {
  const taskStyle = context.taskStyle?.trim();
  if (taskStyle) {
    const name = context.recordTitle?.trim() || "Record";
    return { style: taskStyle, name, label: `Task: ${name}` };
  }
  const productStyle = productTaskStyle(row);
  if (productStyle) return { style: productStyle, name: productStyle, label: `Product Task: ${productStyle}` };
  const rowId = String(row._row_id ?? row.id ?? "").trim();
  if (!context.pageId || !rowId) return null;
  const style = `Custom Page: ${context.pageId}:${context.sourceKey}:${rowId}`;
  const name = context.recordTitle?.trim() || "Record";
  return { style, name, label: `Task: ${name}` };
}

export function tasksForProduct(tasks: BoardTask[], style: string): BoardTask[] {
  const linkedRecord = style.startsWith("Custom Page: ");
  const normalize = (value: string) => linkedRecord ? value.trim() : value.trim().toLowerCase();
  const key = normalize(style);
  if (!key) return [];
  return tasks.filter(task => task.id > 0 && normalize(task.style ?? "") === key)
    .sort((a, b) => b.id - a.id);
}
