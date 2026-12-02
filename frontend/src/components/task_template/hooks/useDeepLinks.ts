import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import type { BlockId } from "../../task_management/popup/blocks";

/** An open pop-up: a task, or one of its subtasks (path = the subtask's ids from the top). */
export type Layer = { taskId: number; path: string[]; tab?: BlockId };

/** Keeps the address bar and the open pop-up in step: ?task=<id>&step=<a/b> opens it, and ?space=<id> opens a space. */
export function useDeepLinks(stack: Layer[], setStack: (stack: Layer[]) => void, openSpace: (spaceId: string) => void) {
  const [params, setParams] = useSearchParams();
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current) return;
    linked.current = true;
    const spaceLink = params.get("space");
    if (spaceLink) openSpace(spaceLink);
    const id = Number(params.get("task"));
    if (!Number.isFinite(id) || id <= 0) return;
    const step = (params.get("step") || "").split("/").filter(Boolean);
    setStack([{ taskId: id, path: step }]);
  }, [params]);
  useEffect(() => {
    const top = stack[stack.length - 1];
    const next = new URLSearchParams(params);
    if (top) {
      next.set("task", String(top.taskId));
      if (top.path.length) next.set("step", top.path.join("/")); else next.delete("step");
    } else {
      next.delete("task");
      next.delete("step");
    }
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [stack, params, setParams]);
}
