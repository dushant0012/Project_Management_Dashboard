import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Loader2, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { comboEnterAction, comboGroupHeading, comboOptionControls, filterComboOptions, pendingComboCreation } from "./addableComboLogic";

export const ADDABLE_COMBO_OPEN_EVENT = "customer-master:addable-combo-open";

/* ── AddableCombo ─────────────────────────────────────────────────────────
 * A dropdown that can also create the thing it is missing.
 *
 * Both Reach Outs fields that pick from a managed list — Assigned and Channel
 * — need exactly this, and a native <select> can offer neither the search nor
 * the "add what I just typed" row. One component so the two are identical in
 * behaviour and in look; they sit side by side, and any drift between them
 * would be obvious.
 */

export type ComboOption = {
  value: string;
  label: string;
  /** Drawn before the label in the list and beside the selected value. */
  icon?: React.ReactNode;
  /** Hand-added entries only. A built-in option leaves this false and gets no
   *  delete control at all, so the five real channels and the actual employee
   *  roster cannot be removed from a dropdown by accident. */
  removable?: boolean;
  /** Optional heading this option sits under ("Standard channels", "Added by
   *  your team"). Options keep their given order; a heading is drawn the first
   *  time its group appears, so a caller groups by ORDERING its list, not by
   *  nesting it. Omit on every option to get the old flat list back — which is
   *  exactly what the Assigned combo sharing this component still does. */
  group?: string;
  /** A quieter second line under the label — what this option means, or a note
   *  attached to it. Optional for the same reason. */
  hint?: string;
  /** Show a rename control. Separate from `removable` on purpose: the standard
   *  outcomes should be re-wordable by the team without being destroyable —
   *  they are the vocabulary the whole history is recorded against. */
  editable?: boolean;
};

export function AddableCombo({
  value, options, onChange, onCreate, onDelete, onRename, onApplyAll, onClearAll, disabled,
  placeholder = "Select...", searchPlaceholder = "Search or add...",
  createLabel = (t: string) => `Add "${t}"`, openOnMount = false, onClose,
  triggerClass = "", id, portal = false, portalWidth = 280, searchable = true, showNativeTitles = true, preferCreateOnEnter = false, confirmDelete = true,
}: {
  value: string;
  options: ComboOption[];
  onChange: (value: string) => void;
  /** Resolves to the value to select. Omit to drop the create row entirely. */
  onCreate?: (typed: string) => Promise<string | null>;
  /** Removes a hand-added option. Resolves true when it is gone. */
  onDelete?: (option: ComboOption) => Promise<boolean>;
  /** Renames an option in place. Resolves true when the new label is saved. */
  onRename?: (option: ComboOption, label: string) => Promise<boolean>;
  /** Clears the value from every row in the current column. */
  onClearAll?: () => Promise<void>;
  /** Applies the currently selected value to every row in the column. */
  onApplyAll?: () => Promise<void>;
  disabled?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  createLabel?: (typed: string) => string;
  /** Open immediately when a table cell mounts this control on first click. */
  openOnMount?: boolean;
  /** Return an activated table cell to its ordinary display after closing. */
  onClose?: () => void;
  triggerClass?: string;
  id?: string;
  /** Opt-in for controls in scrolling sheets; existing W List layout is unchanged. */
  portal?: boolean;
  /** Width of the portalled menu. Non-portalled menus continue matching their trigger. */
  portalWidth?: number;
  /** Fixed short lists can omit the search row and open as a compact menu. */
  searchable?: boolean;
  /** Native tooltips are useful for clipped table values but noisy in wider menus. */
  showNativeTitles?: boolean;
  preferCreateOnEnter?: boolean;
  confirmDelete?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [creating, setCreating] = useState(false);
  /* Two-step delete, inline: the first click arms the row and the second
     confirms. A modal for removing a mistyped name is heavier than the mistake,
     and a bare one-click trash is too easy to hit by accident. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  /* Which option is being renamed, and the text so far. Held here rather than
     in the row so that opening a second rename closes the first — two open
     editors in one list is a way to lose an edit you thought you had made. */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [applyingAll, setApplyingAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const comboId = useRef(`addable-combo-${Math.random().toString(36).slice(2)}`);
  const navigatedRef = useRef(false);
  const wasOpenRef = useRef(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { if (disabled) { setOpen(false); setConfirming(null); setRenaming(null); } }, [disabled]);
  useEffect(() => {
    if (!openOnMount || disabledRef.current) return;
    window.dispatchEvent(new CustomEvent(ADDABLE_COMBO_OPEN_EVENT, { detail: comboId.current }));
    setOpen(true);
  }, [openOnMount]);
  useEffect(() => {
    if (wasOpenRef.current && !open) onClose?.();
    wasOpenRef.current = open;
  }, [onClose, open]);
  useEffect(() => {
    const closeWhenAnotherPickerOpens = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== comboId.current) setOpen(false);
    };
    window.addEventListener(ADDABLE_COMBO_OPEN_EVENT, closeWhenAnotherPickerOpens);
    return () => window.removeEventListener(ADDABLE_COMBO_OPEN_EVENT, closeWhenAnotherPickerOpens);
  }, []);
  const choose = (next: string) => {
    if (disabledRef.current || !mountedRef.current) return;
    onChange(next);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node) && !popupRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); boxRef.current?.querySelector("button")?.focus(); } };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open) { setQuery(""); setActive(0); navigatedRef.current = false; if (searchable) inputRef.current?.focus(); }
    else setConfirming(null);
  }, [open, searchable]);

  const matches = useMemo(() => filterComboOptions(options, query), [options, query]);

  /* Only offer to create when the typed text is not already an option —
     otherwise "Add Phone" would sit directly under the existing Phone. */
  const pending = useMemo(() => pendingComboCreation(options, query, Boolean(onCreate)), [query, options, onCreate]);

  const selected = options.find(o => o.value === value);

  const toggleOpen = () => {
    if (disabledRef.current) return;
    if (!open) window.dispatchEvent(new CustomEvent(ADDABLE_COMBO_OPEN_EVENT, { detail: comboId.current }));
    setOpen(current => !current);
  };

  const create = async () => {
    if (!pending || creating || !onCreate || disabledRef.current || !mountedRef.current) return;
    setCreating(true);
    try {
      const next = await onCreate(pending);
      if (next) choose(next);
    } finally {
      setCreating(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabledRef.current) return;
    const total = matches.length + (pending ? 1 : 0);
    if (e.key === "ArrowDown") { e.preventDefault(); navigatedRef.current = true; setActive(i => (total ? (i + 1) % total : 0)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); navigatedRef.current = true; setActive(i => (total ? (i - 1 + total) % total : 0)); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const action = comboEnterAction(matches, pending, active, preferCreateOnEnter, navigatedRef.current);
      if (action?.kind === "select") choose(action.value);
      else if (action?.kind === "create") void create();
    }
  };

  const popup = (
        <div ref={portal ? undefined : popupRef} className={`${portal ? "" : "absolute left-0 right-0 top-[calc(100%+4px)] z-40"} overflow-hidden rounded-md border border-slate-200 bg-white/95 shadow-2xl backdrop-blur-xl dark:border-dark-border dark:bg-dark-bg2/95`}>
          {searchable && <div className="relative border-b border-slate-200 dark:border-dark-border">
            <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-dark-text3" />
            <input
              ref={inputRef} value={query}
              onChange={e => { setQuery(e.target.value); setActive(0); navigatedRef.current = false; }}
              onKeyDown={onKeyDown}
              placeholder={searchPlaceholder}
              className="h-8 w-full bg-transparent pl-8 pr-2.5 text-[12px] font-semibold text-slate-800 outline-none placeholder:font-normal placeholder:text-slate-400 dark:text-dark-text dark:placeholder:text-dark-text3"
            />
          </div>}

          <div role="listbox" className="max-h-56 overflow-auto py-1">
            {matches.map((o, i) => (
              <div key={`row-${o.value}`}>
              {/* A heading whenever the group changes. Rendered from the list's
                  own order rather than from a nested structure, so filtering by
                  the search box cannot leave a heading stranded above no rows —
                  a heading only exists because a row underneath it does. */}
              {comboGroupHeading(matches, i) && (
                <div className="px-3 pb-1 pt-2 text-[9px] font-bold uppercase tracking-wider text-slate-400 dark:text-dark-text3">
                  {comboGroupHeading(matches, i)}
                </div>
              )}
              <div
                key={o.value}
                role="option" aria-selected={o.value === value}
                onMouseEnter={() => setActive(i)}
                className={`group flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] font-semibold transition-colors duration-150 ${
                  i === active
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200"
                    : "text-slate-700 dark:text-dark-text2"
                }`}
              >
                {renaming === o.value ? (
                  <input
                    autoFocus
                    value={renameText}
                    disabled={savingRename || disabled}
                    onChange={e => setRenameText(e.target.value)}
                    onKeyDown={async e => {
                      if (disabledRef.current) return;
                      if (e.key === "Escape") { setRenaming(null); return; }
                      if (e.key !== "Enter") return;
                      const next = renameText.trim();
                      if (!next || next === o.label) { setRenaming(null); return; }
                      setSavingRename(true);
                      const ok = await onRename?.(o, next);
                      setSavingRename(false);
                      if (ok) setRenaming(null);
                    }}
                    /* Blur cancels rather than saves. A dropdown closes for all
                       sorts of reasons — a click elsewhere, an Escape, the list
                       re-rendering — and silently writing on every one of those
                       would rename things nobody meant to touch. Enter saves. */
                    onBlur={() => setRenaming(null)}
                    className="min-w-0 flex-1 rounded border border-indigo-400/60 bg-white px-1.5 py-0.5 text-[12px] font-semibold text-slate-800 outline-none disabled:opacity-60 dark:bg-dark-bg dark:text-dark-text"
                  />
                ) : (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => choose(o.value)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                >
                  {o.icon && <span className="shrink-0">{o.icon}</span>}
                  <span className="min-w-0 flex-1 truncate" title={showNativeTitles ? o.label : undefined}>
                    {o.label}
                    {o.hint && (
                      <span className="block truncate text-[10px] font-medium text-slate-400 dark:text-dark-text3">
                        {o.hint}
                      </span>
                    )}
                  </span>
                </button>
                )}

                {o.value === value && confirming !== o.value && renaming !== o.value && (
                  <Check size={12} className="shrink-0 text-indigo-600 dark:text-indigo-300" />
                )}

                {/* Rename, for anything the team is allowed to re-word. It is a
                    PENCIL and not a bin because these are the standard outcomes:
                    the whole history is recorded against them, so the safe act
                    (change the wording) gets the affordance and the destructive
                    one is reserved for entries somebody added themselves. */}
                {comboOptionControls(o, Boolean(onDelete), Boolean(onRename)).editable && renaming !== o.value && confirming !== o.value && (
                  <button
                    type="button"
                    aria-label={`Rename ${o.label}`}
                    title="Rename"
                    onClick={() => { setRenaming(o.value); setRenameText(o.label); }}
                    className="grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-slate-300 opacity-0 transition-all duration-150 hover:bg-indigo-50 hover:text-indigo-600 focus-visible:opacity-100 group-hover:opacity-100 dark:text-dark-text3 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"
                  >
                    <Pencil size={11} />
                  </button>
                )}

                {onDelete && comboOptionControls(o, true, Boolean(onRename)).removable && (
                  confirming === o.value ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={async () => {
                          if (disabledRef.current) return;
                          setDeleting(o.value);
                          const gone = await onDelete(o);
                          setDeleting(null);
                          if (gone) setConfirming(null);
                        }}
                        className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-bold text-white bg-red-600 transition-colors duration-150 hover:bg-red-700"
                      >
                        {deleting === o.value ? "..." : "Remove"}
                      </button>
                      <button
                        type="button" onClick={() => setConfirming(null)}
                        className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-500 transition-colors duration-150 hover:bg-slate-100 dark:text-dark-text3 dark:hover:bg-dark-bg3"
                      >
                        Keep
                      </button>
                    </span>
                  ) : (
                    /* Revealed on hover, so a tidy list stays tidy. */
                    <button
                      type="button" aria-label={`Remove ${o.label}`}
                      disabled={deleting === o.value}
                      onClick={async () => {
                        if (disabledRef.current || deleting === o.value) return;
                        if (confirmDelete) { setConfirming(o.value); return; }
                        setDeleting(o.value);
                        try { await onDelete(o); } finally { setDeleting(null); }
                      }}
                      className="grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-slate-300 opacity-0 transition-all duration-150 hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100 dark:text-dark-text3 dark:hover:bg-red-500/15 dark:hover:text-red-300"
                    >
                      {deleting === o.value ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
                    </button>
                  )
                )}
              </div>
              </div>
            ))}
            {matches.length === 0 && !pending && (
              <div className="px-3 py-3 text-center text-[11px] text-slate-400 dark:text-dark-text3">No matches.</div>
            )}
          </div>

          {value && (onApplyAll || onClearAll) && <div className="grid border-t border-slate-200 dark:border-dark-border">
            {onApplyAll && value && <button type="button" disabled={applyingAll || clearingAll || disabled} onClick={async () => { setApplyingAll(true); try { await onApplyAll(); setOpen(false); } finally { setApplyingAll(false); } }} className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-[11px] font-bold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-60 dark:text-indigo-300 dark:hover:bg-indigo-500/10"><Check size={12} className="shrink-0" /><span>{applyingAll ? "Applying to column..." : "Apply to whole column"}</span></button>}
            {onClearAll && <button type="button" disabled={clearingAll || applyingAll || disabled} onClick={async () => { setClearingAll(true); try { await onClearAll(); setOpen(false); } finally { setClearingAll(false); } }} className="flex w-full cursor-pointer items-center gap-2 border-t border-slate-200 px-3 py-2 text-left text-[11px] font-bold text-amber-700 transition-colors hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-dark-border dark:text-amber-300 dark:hover:bg-amber-500/10"><Trash2 size={12} className="shrink-0" /><span>{clearingAll ? "Resetting column..." : "Reset whole column"}</span></button>}
          </div>}

          {/* Pinned below the list so it does not shift as the search narrows. */}
          {pending && (
            <button
              type="button" disabled={creating}
              onMouseEnter={() => setActive(matches.length)}
              onClick={() => void create()}
              className={`flex w-full cursor-pointer items-center gap-2 border-t border-slate-200 px-3 py-2 text-left text-[12px] font-bold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 dark:border-dark-border ${
                active === matches.length
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"
                  : "text-emerald-700 dark:text-emerald-300"
              }`}
             aria-busy={creating}>
              {<Plus size={12} className="shrink-0" />}
              <span className="min-w-0 flex-1 truncate">{createLabel(pending)}</span>
            {creating && <span className="sr-only">Working…</span>}</button>
          )}
        </div>
  );
  return (
    <div className="relative min-w-0 max-w-full" ref={boxRef}>
      <button id={id} type="button" disabled={disabled} onClick={toggleOpen}
        aria-haspopup="listbox" aria-expanded={open}
        className={`${triggerClass} flex cursor-pointer items-center gap-2 pr-7 text-left disabled:cursor-not-allowed disabled:opacity-50`}>
        {selected?.icon && <span className="shrink-0">{selected.icon}</span>}
        <span title={showNativeTitles ? selected?.label : undefined} className={`min-w-0 flex-1 truncate ${selected ? "" : "font-normal text-slate-400 dark:text-dark-text3"}`}>{selected?.label ?? placeholder}</span>
        <ChevronsUpDown size={12} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-dark-text3" />
      </button>
      {open && (portal ? <AnchoredPopover anchorRef={boxRef} panelRef={popupRef} width={Math.min(portalWidth, Math.max(boxRef.current?.offsetWidth ?? portalWidth, 160))}>{popup}</AnchoredPopover> : popup)}
    </div>
  );
}
