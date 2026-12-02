/*
 * Task Management's Sheet, Grouping and Board views are the Task Template's own components
 * (../task_template/views), so a UI change made there shows on both pages. Only where each page
 * remembers a person's layout differs: Task Management keeps its own keys, so nobody's saved
 * Sheet columns or collapsed Board columns change.
 */
import type { ReactNode } from "react";
import { BoardView as TemplateBoardView, SheetColumns as TemplateSheetColumns, type TaskViewProps } from "../task_template/views";

export { GroupingView, SheetColumnsButton, SheetView, type StepFields, type TaskViewProps } from "../task_template/views";
export { useCardDrag } from "../task_template/views/useCardDrag";

export function SheetColumns(props: { active: boolean; user?: unknown; children: ReactNode }) {
  return <TemplateSheetColumns {...props} panelKey="task_management.sheet" />;
}

export function BoardView(props: TaskViewProps) {
  return <TemplateBoardView collapsedColumnsKey="tdo.task_management.collapsedColumns.v1" {...props} />;
}
