import { useEffect, useState } from "react";
import { FileText, Repeat, User, X } from "lucide-react";

/* ── Task description popover ─────────────────────────────────────────────
 * The Activity table dropped its description column: under every row it pushed
 * the seven day columns off screen, and those are what the table is FOR. But
 * the description still matters when you are deciding what a task means, so it
 * moved here — one click on the task name, read it, dismiss it.
 *
 * A popover rather than a full modal on purpose: a modal would bury the row you
 * clicked and the week you were reading. This floats above the table with the
 * work still visible behind it.
 */

export function TaskDescriptionPopover({
  open, title, description, owner, frequency, onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  owner?: string;
  frequency?: string;
  onClose: () => void;
}) {
  /* Mounted first, animated a frame later — a transition cannot run from a
     state the element never had, so opening without this would just snap. */
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!open) { setShown(false); return; }
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      {/* The work stays visible behind it — dimmed and blurred, not replaced. */}
      <div
        onClick={onClose}
        className={`absolute inset-0 bg-slate-900/40 backdrop-blur-[2px] transition-opacity duration-200 ${shown ? "opacity-100" : "opacity-0"}`}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${title} description`}
        className={`relative w-full max-w-lg overflow-hidden rounded-xl border border-white/60 bg-white/90 shadow-[0_24px_60px_-20px_rgba(15,23,42,0.45)] ring-1 ring-inset ring-white/70 backdrop-blur-2xl transition-all duration-200 ease-out dark:border-white/10 dark:bg-dark-bg2/90 dark:ring-white/10 ${
          shown ? "translate-y-0 scale-100 opacity-100" : "translate-y-2 scale-[0.97] opacity-0"
        }`}
      >
        {/* A thin lit edge along the top, so the card reads as raised glass. */}
        <span aria-hidden className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-indigo-400/70 to-transparent" />

        <div className="flex items-start gap-3 border-b border-slate-200/80 px-5 py-4 dark:border-dark-border">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-indigo-500/25 bg-gradient-to-b from-indigo-500/20 to-indigo-500/5 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]">
            <FileText size={15} className="text-indigo-600 dark:text-indigo-300" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-bold uppercase tracking-widest text-slate-400 dark:text-dark-text3">Task</div>
            <h3 className="mt-0.5 text-[15px] font-bold leading-snug text-slate-900 dark:text-dark-text">{title}</h3>
            {(owner || frequency) && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {owner && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-violet-400/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-200">
                    <User size={9} /> {owner}
                  </span>
                )}
                {frequency && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-200">
                    <Repeat size={9} /> {frequency}
                  </span>
                )}
              </div>
            )}
          </div>
          <button
            type="button" onClick={onClose} aria-label="Close"
            className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"
          >
            <X size={15} />
          </button>
        </div>

        <div className="max-h-[52vh] overflow-auto px-5 py-4">
          {description?.trim() ? (
            /* `whitespace-pre-line` keeps the line breaks the sheet author
               typed — a description written as steps stays steps. */
            <p className="whitespace-pre-line text-[13px] leading-relaxed text-slate-700 dark:text-dark-text2">
              {description}
            </p>
          ) : (
            <p className="py-6 text-center text-[12px] text-slate-400 dark:text-dark-text3">
              No description on this task yet.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
