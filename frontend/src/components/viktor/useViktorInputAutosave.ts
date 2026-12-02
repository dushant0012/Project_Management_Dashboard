import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { InputSaveQueue, type InputSaveState } from "./inputSaveQueue";

export function useViktorInputAutosave(onSaved: (row: number, value: string) => void) {
  const [states, setStates] = useState<Record<number, InputSaveState>>({});
  const onSavedRef = useRef(onSaved);
  const mounted = useRef(true);
  useEffect(() => { onSavedRef.current = onSaved; }, [onSaved]);

  const [queue] = useState(() => new InputSaveQueue({
    write: async (row, value) => {
      await api.templateSheet.forSheet("viktor_logs", "Dashboard").updateCell({
        sheet_row: row,
        col_index: 4,
        value,
      });
    },
    onState: (row, state) => {
      if (!mounted.current) return;
      setStates(current => ({ ...current, [row]: state }));
      if (state.status === "saved") onSavedRef.current(row, state.value);
    },
  }));

  useEffect(() => {
    mounted.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!queue.hasPending()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      mounted.current = false;
      window.removeEventListener("beforeunload", beforeUnload);
      // Navigation between app pages must not discard debounced edits.
      void queue.flushAll().catch(() => undefined);
    };
  }, [queue]);

  const save = useCallback((row: number, value: string) => queue.enqueue(row, value), [queue]);
  const flush = useCallback((row: number) => queue.flush(row), [queue]);
  const pendingValue = useCallback((row: number) => queue.pendingValue(row), [queue]);
  const retry = useCallback((row: number) => { void queue.flush(row).catch(() => undefined); }, [queue]);

  return { states, save, flush, pendingValue, retry };
}
