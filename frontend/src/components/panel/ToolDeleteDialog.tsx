import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Archive, Trash2, X } from "lucide-react";

/* ── "Remove this tool?" ──────────────────────────────────────
 * Two buttons and a title. Nothing else.
 *
 * The first version explained each option in a short paragraph. That reads once
 * and is skipped every time after — and this dialog is met mid-task, by someone
 * who has already decided to remove something. What they need is the two things
 * they can do, told apart at a glance: "cached" keeps the contents, "permanent"
 * does not, with colour and icon saying it again for anyone moving fast.
 *
 * Focus still lands on the SAFE button, so a stray Enter on an opening dialog
 * cannot erase anything. When nothing is stored there is nothing to cache, so
 * only the permanent option is drawn — a choice between two identical outcomes
 * is worse than no choice at all.
 */
export function ToolDeleteDialog({
  open, toolLabel, hasData, onKeep, onPurge, onCancel,
}: {
  open: boolean;
  /** The tool's own name, e.g. "Sheet View". */
  toolLabel: string;
  /** Whether anything was actually stored against this placement. */
  hasData: boolean;
  onKeep: () => void;
  onPurge: () => void;
  onCancel: () => void;
}) {
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  /* Focus the SAFE action, never the destructive one — a stray Enter on an
     opening dialog must not be able to delete anything for good. */
  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => keepRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onCancel(); return; }
      if (e.key !== "Tab") return;
      /* Focus trap. Without it, Tab walks out of the dialog and onto the page
         behind the scrim, where the controls look usable but are not. */
      const nodes = panelRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])");
      if (!nodes || nodes.length === 0) return;
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onCancel]);

  if (!open) return null;

  /* Portalled to the body for the same reason the customer and draft dialogs
     are: these bins live deep inside a scrolling popup, and `position: fixed`
     is only viewport-relative while no ancestor establishes a containing
     block — otherwise the scrim starts halfway down the page. */
  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div
        className="tdo-dialog-scrim absolute inset-0"
        onClick={onCancel}
        aria-hidden
      />
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="tool-delete-title"
        className="relative w-full max-w-[360px] overflow-hidden rounded-md border border-dark-border2/70 bg-dark-bg2 tdo-dialog-panel shadow-[0_24px_60px_-16px_rgba(15,23,42,0.45)] dark:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.75)]"
      >
        <div className="flex items-center gap-3 px-4 pb-1 pt-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:text-amber-400 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]">
            <AlertTriangle size={16} />
          </span>
          <h2 id="tool-delete-title" className="min-w-0 flex-1 truncate text-[14px] font-bold text-dark-text">
            Remove {toolLabel}?
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel"
            className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
          >
            <X size={14} />
          </button>
        </div>

        {/* Two buttons, no prose.
            The long explanations that used to sit here were read once and
            skipped every time after; what a person needs at this moment is the
            two things they can do, told apart at a glance. The words carry the
            meaning now — "cached" keeps it, "permanent" does not — and colour
            and icon carry it again for anyone moving fast.

            `hasData` still decides whether keeping is even offered: with
            nothing stored there is nothing to cache, and a choice between two
            identical outcomes is worse than no choice. */}
        <div className={`grid gap-2 p-3 ${hasData ? "grid-cols-2" : "grid-cols-1"}`}>
          {hasData && (
            <button
              ref={keepRef}
              type="button"
              onClick={onKeep}
              className="group flex cursor-pointer flex-col items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/[0.07] px-3 py-4 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-emerald-500/60 hover:bg-emerald-500/[0.14] hover:shadow-[0_8px_20px_-8px_rgba(16,185,129,0.55)] active:translate-y-0 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 motion-reduce:transform-none motion-reduce:transition-none"
            >
              <span className="grid h-9 w-9 place-items-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 transition-transform duration-200 group-hover:scale-110 dark:text-emerald-300 motion-reduce:transform-none">
                <Archive size={16} />
              </span>
              <span className="text-[12px] font-bold text-emerald-800 dark:text-emerald-300">Cached deletion</span>
            </button>
          )}

          <button
            ref={hasData ? undefined : keepRef}
            type="button"
            onClick={onPurge}
            className="group flex cursor-pointer flex-col items-center gap-2 rounded-md border border-rose-500/30 bg-rose-500/[0.07] px-3 py-4 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-rose-500/60 hover:bg-rose-500/[0.14] hover:shadow-[0_8px_20px_-8px_rgba(244,63,94,0.55)] active:translate-y-0 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 motion-reduce:transform-none motion-reduce:transition-none"
          >
            <span className="grid h-9 w-9 place-items-center rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-700 transition-transform duration-200 group-hover:scale-110 dark:text-rose-300 motion-reduce:transform-none">
              <Trash2 size={16} />
            </span>
            <span className="text-[12px] font-bold text-rose-800 dark:text-rose-300">Permanent deletion</span>
          </button>
        </div>

        <div className="flex justify-end px-3 pb-3">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex h-7 cursor-pointer items-center rounded-md px-3 text-[11px] font-bold text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
