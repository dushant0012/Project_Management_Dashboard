import { Clock } from "lucide-react";
import { AlertCircle, Check, RotateCcw } from "lucide-react";
import type { InputSaveState } from "./inputSaveQueue";

interface InputSaveStatusProps {
  state?: InputSaveState;
  onRetry?: () => void;
  id?: string;
}

export default function InputSaveStatus({ state, onRetry, id }: InputSaveStatusProps) {
  const hasError = state?.status === "error";
  const isSaving = state?.status === "pending" || state?.status === "saving";

  return (
    <div id={id} className="mt-1 text-[10px] text-dark-text2" role={hasError ? "alert" : "status"} aria-live="polite">
      {hasError ? (
        <div className="flex flex-wrap items-center gap-1">
          <AlertCircle size={12} aria-hidden="true" />
          <span>{state?.error || "Could not save input."}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 font-semibold text-dark-accent hover:bg-dark-bg3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent cursor-pointer transition-colors duration-150"
            >
              <RotateCcw size={11} aria-hidden="true" /> Retry
            </button>
          )}
        </div>
      ) : isSaving ? (
        <span className="inline-flex items-center gap-1"><Clock size={11} className="motion-reduce:animate-none" aria-hidden="true" /> Saving…</span>
      ) : state?.status === "saved" ? (
        <span className="inline-flex items-center gap-1"><Check size={11} aria-hidden="true" /> Saved</span>
      ) : null}
    </div>
  );
}
