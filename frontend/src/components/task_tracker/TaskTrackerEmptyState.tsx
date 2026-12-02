/**
 * Empty state for the task board.
 *
 * Two different situations look identical if you only check `tasks.length === 0`,
 * and they need opposite advice:
 *
 *   • filters are narrowing — the fix is to widen them, not to create work
 *   • the board is genuinely empty — the fix is to create the first task
 *
 * So the caller passes `filtered`, and only the genuinely-empty case offers the
 * create button.
 */
import { ClipboardList, FilterX, Plus } from "lucide-react";

interface Props {
  templates?: unknown[];
  filtered: boolean;
  canCreate: boolean;
  onClearFilters: () => void;
  onCreate: () => void;
}

export default function TaskTrackerEmptyState({
  filtered,
  canCreate,
  onClearFilters,
  onCreate,
}: Props) {
  if (filtered) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm text-center flex flex-col items-center gap-2">
          <FilterX className="w-5 h-5 text-dark-text3" />
          <p className="text-[12px] text-dark-text2">No tasks match these filters.</p>
          <p className="text-[10px] text-dark-text3">
            Every filter is applied on the server, so this really is the whole set — widen one to see
            more.
          </p>
          <button
            onClick={onClearFilters}
            className="mt-1 rounded border border-dark-border bg-dark-bg3 px-2.5 py-1 text-[10px]
                       text-dark-text2 transition-colors hover:text-dark-text hover:border-dark-accent"
          >
            Clear all filters
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div
        className="w-full max-w-md rounded-lg border border-dark-border bg-dark-bg2/80 p-5
                   flex flex-col gap-4 shadow-xl backdrop-blur-sm"
      >
        <div className="flex flex-col items-center gap-1.5 text-center">
          <span className="grid h-9 w-9 place-items-center rounded-lg border border-dark-border bg-dark-bg3">
            <ClipboardList className="w-4 h-4 text-dark-accent" />
          </span>
          <h3 className="text-[13px] font-semibold text-dark-text">No tasks yet</h3>
          <p className="text-[10.5px] text-dark-text3 max-w-[300px] leading-relaxed">
            {canCreate
              ? "Create your first task to get started."
              : "Nothing has been assigned to you yet. Tasks you are given will appear here."}
          </p>
        </div>

        {canCreate && (
          <button
            onClick={onCreate}
            className="flex items-center justify-center gap-1.5 rounded bg-dark-accent px-3 py-2
                       text-[11px] font-medium text-white transition-opacity hover:opacity-90"
          >
            <Plus className="w-3.5 h-3.5" />
            Create first task
          </button>
        )}
      </div>
    </div>
  );
}
