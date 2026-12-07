/**
 * The dashboard team's tasks meant for this page, brought into its Tasks once.
 * After that they're ordinary tasks: they open in the page's pop-up, where the
 * work is reported. Shows nothing when they're all in.
 */
import { Download } from "lucide-react";
import { useState } from "react";
import { useDispatch } from "react-redux";
import { useBringInStarterTasksMutation, useGetStarterTasksQuery } from "../api/v2Api";
import type { BoardResponse } from "../../components/task_management/model";
import { taskManagementApi } from "../../store/taskManagementApi";

export function StarterTasks({ page, board, connectionKey }: { page: string; board: BoardResponse; connectionKey: string }) {
  const { data } = useGetStarterTasksQuery(page);
  const [bring, { isLoading }] = useBringInStarterTasksMutation();
  const dispatch = useDispatch();
  const [error, setError] = useState("");
  const fill = data?.needs_filling ?? 0;
  const waiting = data?.missing ?? [];
  if ((!waiting.length && !fill) || !board.me.can_create) return null;
  const list = board.lists.find((l) => /^to\s?do$/i.test(l.title))?.title ?? board.lists[0]?.title ?? "TODO";
  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-indigo-500/30 bg-indigo-500/5 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold text-dark-text">
          {waiting.length
            ? `${waiting.length} dashboard team task${waiting.length === 1 ? "" : "s"} belong on this page`
            : `${fill} task${fill === 1 ? " here is" : "s here are"} missing what each step is and how it will be done`}
        </div>
        <div className="truncate text-[15px] text-dark-text3">
          {waiting.length ? waiting.map((t) => t.title).join(" · ") : "Nobody's status, approvals or reports are touched."}
        </div>
      </div>
      <button
        type="button"
        disabled={isLoading}
        onClick={() =>
          void bring({ page, connectionKey, board_list: list })
            .unwrap()
            .then((r) => {
              setError(r.failed.length ? `${r.failed.length} couldn't be added: ${r.failed[0].error}` : "");
              dispatch(taskManagementApi.util.invalidateTags(["Board"]));
            })
            .catch(() => setError("Couldn't add them. Try again."))
        }
        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-500 px-3 text-[15px] font-semibold text-white hover:bg-indigo-600 disabled:opacity-50"
      >
        <Download size={13} /> {isLoading ? "Working…" : waiting.length ? "Bring them in" : "Fill them in"}
      </button>
      {error && <p role="alert" className="w-full text-[15px] text-red-500">{error}</p>}
    </div>
  );
}
