/*
 * The row above the tasks: Sheet / Board, "Show work from", Group by, the
 * person being filtered, the toolbar pills (the children) and the task count.
 * The Sheet's Columns button sits at its right end.
 */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { BookOpenCheck, Filter, Layers, LayoutGrid, Sheet, X } from "lucide-react";
import { SheetColumnsButton } from "../views/SheetView";
import { ChoiceMenu, ViewSwitch } from "../../task_management/ui";

export type View = "sheet" | "table" | "board";
/** Group by: Status (default, ClickUp-style: Open → Working on it → Stuck → Done) or List. */
export type GroupBy = "list" | "status";
/** Template E's "Show work from" choices; source comes from the task's source_module. */
export type SourceKey = "all" | "team" | "sop" | "agenthub";
const SOURCES: [SourceKey, string][] = [["all", "All work"], ["team", "People"], ["sop", "SOP"], ["agenthub", "AgentHub"]];

export function ViewBar({ view, onView, source, onSource, sourceCount, groupBy, onGroupBy, person, onClearPerson, shown, children }: {
  view: View; onView: (view: View) => void;
  source: SourceKey; onSource: (source: SourceKey) => void; sourceCount: (source: SourceKey) => number;
  groupBy: GroupBy; onGroupBy: (groupBy: GroupBy) => void;
  /** The person (or bot) whose tasks are showing, picked on the Team tab. */
  person: string | null; onClearPerson: () => void;
  shown: number; children: ReactNode;
}) {
  return (
    <div className="tm-vbar pb-1">
      <div className="tm-row">
        <ViewSwitch label="View" value={view} onChange={onView} options={[
          { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
          // Hidden for now, kept for later: { key: "table", label: "Grouping", icon: <Rows3 size={15} /> },
          { key: "board", label: "Board", icon: <LayoutGrid size={15} /> },
        ]} />
        <ChoiceMenu label="Show work from" value={source} options={SOURCES.map(([key]) => key)} onPick={onSource}
          render={(key) => <span className="tm-srcopt"><Filter size={14} aria-hidden />{SOURCES.find(([k]) => k === key)?.[1]}<span className="tm-n">{sourceCount(key)}</span></span>} />
        <ChoiceMenu label="Group by" value={groupBy} options={["list", "status"] as const} onPick={onGroupBy}
          render={(key) => <span className="tm-srcopt"><Layers size={14} aria-hidden />Group: {key === "list" ? "List" : "Status"}</span>} />
        {source === "sop" && <Link to="/sop" className="tm-btn ghost sm"><BookOpenCheck size={14} aria-hidden />Open SOP page</Link>}
        {person && <span className="tm-chip">{person}'s tasks<button type="button" aria-label="Show everyone's tasks" onClick={onClearPerson}><X size={14} /></button></span>}
        {children}
        <span className="tm-muted text-xs">{shown} {shown === 1 ? "task" : "tasks"}</span>
      </div>
      {view === "sheet" && <div className="tm-row"><SheetColumnsButton /></div>}
    </div>
  );
}
