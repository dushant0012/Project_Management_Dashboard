import { X } from "lucide-react";
import type { Toast } from "./usePickDesk";

export default function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  if (!toasts.length) return null;
  return <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex w-[min(92vw,26rem)] -translate-x-1/2 flex-col gap-2" role="status" aria-live="polite">
    {toasts.map(t => <div key={t.id}
      className={`pointer-events-auto flex items-center gap-3 rounded-lg border px-3 py-2 text-xs shadow-lg ${t.tone === "error"
        ? "border-red-300 bg-red-50 text-red-900 dark:border-red-500/40 dark:bg-red-950 dark:text-red-200"
        : "border-dark-border2 bg-dark-bg2 text-dark-text"}`}>
      <span className="min-w-0 flex-1">{t.text}</span>
      {t.action && <button type="button" onClick={() => { t.action!.run(); onDismiss(t.id); }}
        className="cursor-pointer rounded px-2 py-1 font-bold text-dark-accent hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">{t.action.label}</button>}
      <button type="button" onClick={() => onDismiss(t.id)} aria-label="Dismiss" className="cursor-pointer rounded p-1 text-dark-text3 hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><X size={12} aria-hidden /></button>
    </div>)}
  </div>;
}
