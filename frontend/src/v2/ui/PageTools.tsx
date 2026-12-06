/**
 * The shared tools for pages that aren't built on a template (Factory Orders,
 * Pick Desk): Customize (added columns + who sees which section) with the
 * people list loaded only while it's open, and the Work done summary in a dialog.
 */
import { BarChart3, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useGetLookQuery, useSaveLookMutation } from "../api/v2Api";
import { assigneeChoices } from "../../components/task_management/model";
import { usePageTasks } from "../tasks/recordTasks";
import { WorkDoneView } from "../tasks/taskExtras";
import { CustomizePanel, type CustomName } from "./CustomizePanel";
import { ADDED } from "./addedColumns";

export function PageCustomize({ page, title, description, sections, onClose }: { page: string; title: string; description: string; sections: CustomName[]; onClose: () => void }) {
  const { data: look } = useGetLookQuery(page);
  const [saveLook] = useSaveLookMutation();
  const tasks = usePageTasks(page);
  if (!look) return null;
  return (
    <CustomizePanel
      look={look}
      defaultTitle={title}
      defaultDescription={description}
      // Only the team's own columns: the page's built-in ones aren't movable here.
      columns={[{ key: "name", label: "Name" }, ...(look.addedColumns ?? []).map((c) => ({ key: ADDED + c.key, label: c.label, values: c.type === "choice" ? c.options : undefined }))]}
      sections={sections}
      groups={[]}
      statuses={[]}
      people={tasks.board ? assigneeChoices(tasks.board) : []}
      onSave={(next) => saveLook({ page, data: next }).unwrap()}
      onClose={onClose}
    />
  );
}

export function WorkDoneDialog({ page, onClose }: { page: string; onClose: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-[10050] grid place-items-center bg-black/30 p-4" onMouseDown={onClose}>
      <div className="max-h-[90vh] w-[min(980px,96vw)] overflow-auto rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Work done">
        <header className="flex items-center gap-2 border-b border-dark-border px-5 py-3">
          <BarChart3 size={16} className="text-dark-text3" />
          <h2 className="flex-1 text-[17px] font-semibold text-dark-text">Work done</h2>
          <button type="button" onClick={onClose} className="rounded p-1.5 text-dark-text3 hover:bg-dark-bg3" aria-label="Close"><X size={16} /></button>
        </header>
        <WorkDoneView page={page} />
      </div>
    </div>,
    document.body,
  );
}
