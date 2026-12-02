import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";

/* ── "Do you want to delete this?" — Yes / No ──────────────────────────────
 * One question, two answers.
 *
 * The reach-out log used to open `ToolDeleteDialog` for this. That dialog is
 * built for removing a TOOL from a board, where the real choice is between a
 * cached removal and a permanent one — so with nothing cached to offer it drew
 * a single tall card reading "Permanent deletion", plus a Cancel underneath.
 * Three visual weights and the word "permanent" twice, for a question that is
 * just yes or no.
 *
 * This asks the question and takes the answer:
 *   • the safe answer holds focus, so a stray Enter on an opening dialog
 *     cannot destroy anything;
 *   • Escape and the scrim both mean No;
 *   • Tab is trapped inside the panel — otherwise it walks onto the page
 *     behind the scrim, where the controls look usable and are not;
 *   • it is portalled to the body, because these bins live deep inside a
 *     scrolling popup and `position: fixed` is only viewport-relative while no
 *     ancestor establishes a containing block.
 *
 * TDO design system: `rounded-md` throughout, semantic tokens only, every
 * interactive element `cursor-pointer` with a 150ms colour transition.
 */
export function ConfirmDialog({
  open,
  title,
  detail,
  icon,
  confirmLabel = "Yes",
  cancelLabel = "No",
  busy = false,
  busyLabel = "Deleting...",
  canConfirm = true,
  confirmVariant = "soft",
  size = "sm",
  onConfirm,
  onCancel,
}: {
  open: boolean;
  /** The question itself, e.g. "Delete this reach out?" */
  title: string;
  /** Optional. Usually omitted: the person pressed the bin on the row they
   *  mean, so naming it again is a second thing to read, not reassurance. */
  detail?: ReactNode;
  /** Optional decorative icon. Defaults to the W List warning glyph. */
  icon?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Keeps both answers un-pressable while the request is in flight, so one
   *  double-click cannot send two deletes. */
  busy?: boolean;
  busyLabel?: string;
  canConfirm?: boolean;
  /** `soft` preserves the W List action; `solid` adds stronger destructive emphasis. */
  confirmVariant?: "soft" | "solid";
  /** `sm` fits a bare question. `md` is for a detail line that names a file or
   *  spells out a consequence, which wraps to three cramped lines at `sm`. */
  size?: "sm" | "md";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onCancel(); return; }
      if (e.key !== "Tab") return;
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

  return createPortal(
    <div className="fixed inset-0 z-[10060] flex items-center justify-center p-4">
      <div className="tdo-dialog-scrim absolute inset-0" onClick={onCancel} aria-hidden />
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={detail ? "confirm-dialog-detail" : undefined}
        className={`tdo-dialog-panel relative w-full ${size === "md" ? "max-w-[400px]" : "max-w-[300px]"} overflow-hidden rounded-md border border-dark-border2/70 bg-dark-bg2 shadow-[0_24px_60px_-16px_rgba(15,23,42,0.45)] dark:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.75)]`}
      >
        {/* The question, centred, and nothing else.

            It carried a detail line — channel · date · who logged it — which
            reads as a second thing to check at the exact moment somebody has
            already decided. They pressed the bin ON that row; they know which
            one it is. What is left is the question and the two answers. */}
        <div className="flex flex-col items-center px-6 pb-5 pt-6 text-center">
          <span aria-hidden="true" className="grid h-11 w-11 place-items-center rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:text-rose-400 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]">
            {icon ?? <AlertTriangle size={18} />}
          </span>
          <h2 id="confirm-dialog-title" className="mt-3 text-[15px] font-bold leading-snug text-dark-text">
            {title}
          </h2>
          {detail && <p id="confirm-dialog-detail" className="mt-1.5 text-[12px] leading-relaxed text-dark-text2">{detail}</p>}

          {/* Equal halves: neither answer is the one the eye is pushed towards,
              beyond No holding focus. */}
          <div className="mt-5 grid w-full grid-cols-2 gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="inline-flex h-9 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg2 text-[12px] font-bold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={() => { if (canConfirm) onConfirm(); }}
              disabled={busy || !canConfirm}
              aria-busy={busy}
              className={`inline-flex h-9 cursor-pointer items-center justify-center rounded-md border text-[12px] font-bold transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:cursor-not-allowed disabled:opacity-60 ${confirmVariant === "solid" ? "border-rose-700 bg-rose-700 !text-white hover:border-rose-600 hover:bg-rose-600 dark:border-rose-600 dark:bg-rose-700 dark:hover:border-rose-500 dark:hover:bg-rose-600" : "border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"}`}
            >
              {busy ? busyLabel : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
