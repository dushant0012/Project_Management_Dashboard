/*
 * Task Template: every reusable piece, in one place.
 *
 *   TaskTemplateBoard   the whole workspace, put together from the pieces below
 *   useDemoBoard        runs it on the saved template board (it never reaches Task Management)
 *
 *   page/    what sits above the tasks: header, section tabs, view bar, name dialog,
 *            plus the default status columns and what this page remembers
 *   views/   Sheet, Board and Grouping, the Board card, and the cells and subtask
 *            rows they share
 *   hooks/   the page's logic, one job each
 *   demo/    the template board and the stand-in API that serves and saves it
 *   design/  Customize: Task Management's design without code, published to it with Publish
 *
 * The side panel, toolbar pills, chips, menus, modals and the task pop-up are Task
 * Management's own components (../task_management); they are used here as they are.
 * Task Management's Sheet, Grouping and Board are these views (../task_management/TaskViews).
 */
export { default as TaskTemplateBoard } from "./TaskTemplateBoard";
export { useDemoBoard } from "./useDemoBoard";

// ---- page
export { PageHeader } from "./page/PageHeader";
export { SectionTabs, SECTIONS, type Section } from "./page/SectionTabs";
export { ViewBar, type GroupBy, type SourceKey, type View } from "./page/ViewBar";
export { NameDialog } from "./page/NameDialog";
export * from "./page/statusColumns";
export * from "./page/storage";

// ---- views
export { SheetView, SheetColumns, SheetColumnsButton } from "./views/SheetView";
export { BoardView } from "./views/BoardView";
export { BoardCard } from "./views/BoardCard";
export { GroupingView } from "./views/GroupingView";
export { StatusCell, ListCell, PriorityCell } from "./views/cells";
export { StepName, StepPriority, StepAdder } from "./views/steps";
export { AddSubtaskButton, CardSubtasks, SubtaskAdder, SubtaskLine, checklist, MAX_SUBTASKS } from "./views/checklist";
export { useCardDrag } from "./views/useCardDrag";
export type { StepFields, TaskViewProps } from "./views/types";

// ---- hooks
export { useDeepLinks, type Layer } from "./hooks/useDeepLinks";
export { useBoardStatuses } from "./hooks/useBoardStatuses";
export { useVisibleGroups } from "./hooks/useVisibleGroups";
export { usePanelActions } from "./hooks/usePanelActions";
export { useTaskCreation } from "./hooks/useTaskCreation";

// ---- demo data
export { createDemoServer } from "./demo/server";

// ---- design (Customize)
export { CustomizeModal, type PreviewMode } from "./design/CustomizeModal";
export { ACCENTS, PRESETS, describeChanges, designAttributes, normalize, sameDesign, useApplyDesign, useTaskDesign, type TaskDesign } from "./design/design";
