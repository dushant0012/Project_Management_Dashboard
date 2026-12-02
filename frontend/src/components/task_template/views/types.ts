/* What the Sheet, Grouping and Board views take from the page. */
import { type MenuItem } from "../../task_management/RowMenu";
import { type NewTaskExtras } from "../../task_management/BoardChips";
import { type BoardList, type BoardTask, type Group, type Me, type StepSummary } from "../../task_management/model";

export type StepFields = Partial<{ text: string; priority: string; assignee: string; due_date: string }>;
export type TaskViewProps = {
  /** Subtasks edit in place (Sheet and Board): path = the subtask's ids from the top. */
  onStepUpdate?: (task: BoardTask, path: string[], value: StepFields) => void;
  /** A new subtask under parentPath ([] = straight under the task). */
  onAddChildStep?: (task: BoardTask, parentPath: string[], text: string) => void;
  groups: Group[];
  me: Me;
  collapsed: Set<string>;
  onToggleGroup: (title: string) => void;
  onOpen: (taskId: number, path?: string[]) => void;
  onPrefetch: (taskId: number) => void;
  menuFor: (task: BoardTask) => MenuItem[];
  groupMenuFor: (group: Group) => MenuItem[] | null;
  onCreate: (groupTitle: string, label: string, extras?: NewTaskExtras) => Promise<boolean>;
  onMove: (task: BoardTask, listTitle: string) => void;
  onStatus: (task: BoardTask, status: string) => void;
  onPriority: (task: BoardTask, priority: string) => void;
  onAssignee: (task: BoardTask, name: string) => void;
  /** Everyone already assigned somewhere on this board, for the People picker. */
  people: string[];
  /** The board's lists, for the List picker. */
  lists: BoardList[];
  onStepDone: (task: BoardTask, step: StepSummary, path?: string[]) => void;
  user?: unknown;
  /** Board only: "+ Add board" and dragging a column header to a new place. */
  /** Board "+ Add group": returns false when the name can't be used (the box stays open). */
  onAddGroup?: (title: string, color?: string) => boolean;
  onDeleteColumn?: (list: BoardList) => void;
  onRenameList?: (list: BoardList, title: string) => void;
  /** Team name for a status column ("" puts the original name back). */
  onRenameStatus?: (status: string, label: string) => void;
  /** A status column's colour, from the dot on its header (one open board only). */
  onRecolorStatus?: (group: Group, color: string) => void;
  /** Board card quick actions (ClickUp-style hover toolbar) and adding into a status column. */
  onDone?: (task: BoardTask) => void;
  onAddStep?: (task: BoardTask, text: string) => void;
  onRenameTask?: (task: BoardTask) => void;
  /** Set while one board is open: ⋯ → Edit statuses. */
  onEditStatuses?: () => void;
  onDeleteStatus?: (group: Group) => void;
  onCreateInStatus?: (status: string, label: string, extras?: NewTaskExtras) => Promise<boolean>;
  onDue?: (task: BoardTask, date: string) => void;
  /** Toolbar "Subtasks": show every card's subtasks open. */
  allSubtasks?: boolean;
  /** Saves a card's new place on the board (a value between its new neighbours). */
  onReorder?: (task: BoardTask, position: number) => void;
  onTag?: (task: BoardTask, tag: string, add: boolean) => void;
  /** Every tag used on the board, for the card's tag picker. */
  allTags?: string[];
  /** Column ⋯ → Archive all: moves those tasks to the Recycle Bin (asks first). */
  onArchive?: (tasks: BoardTask[], columnTitle: string) => void;
  onReorderColumns?: (from: string, to: string) => void;
  /** Board: where this page remembers each person's collapsed columns (Task Management and the template keep their own). */
  collapsedColumnsKey?: string;
};

export type EditCells = {
  me: Me; people: string[];
  onStatus: (task: BoardTask, status: string) => void; onPriority: (task: BoardTask, priority: string) => void; onAssignee: (task: BoardTask, name: string) => void;
};
