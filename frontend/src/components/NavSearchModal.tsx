import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { ChevronRight, CornerDownLeft, Search, X, type LucideIcon } from "lucide-react";

/** An item with no `to` is a jump inside the open page (Task Management's panel): `onPick` does the moving. */
export type NavSearchItem = { id: string; label: string; crumbs: string[]; to?: string; icon?: LucideIcon };

export const NAV_REVEAL_EVENT = "tdo:nav-reveal";

function rank(item: NavSearchItem, words: string[]) {
  const label = item.label.toLowerCase();
  const all = `${item.crumbs.join(" ")} ${item.label}`.toLowerCase();
  if (!words.every(word => all.includes(word))) return -1;
  const first = words[0] ?? "";
  return label === first ? 0 : label.startsWith(first) ? 1 : label.includes(first) ? 2 : 3;
}

function Highlight({ text, words }: { text: string; words: string[] }): ReactNode {
  if (!words.length) return text;
  const escaped = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.split(new RegExp(`(${escaped})`, "ig")).map((part, index) => index % 2
    ? <mark key={index} className="rounded-sm bg-dark-accent/20 font-semibold text-dark-accent">{part}</mark>
    : part);
}

/** Small jump-to modal. The main sidebar passes every panel, tab and sub-tab; the secondary panel passes its own. */
export default function NavSearchModal<Item extends NavSearchItem = NavSearchItem>({ title, items, onClose, onPick }: { title: string; items: Item[]; onClose: () => void; onPick?: (item: Item) => void }) {
  const nav = useNavigate();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => () => opener.current?.focus?.(), []);

  const words = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const results = useMemo(() => items
    .map(item => ({ item, score: rank(item, words) }))
    .filter(entry => entry.score >= 0)
    .sort((a, b) => a.score - b.score)
    .map(entry => entry.item), [items, words]);
  useEffect(() => setCursor(0), [query]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [cursor]);

  const pick = (item: Item) => {
    onClose();
    if (item.to) nav(item.to);
    onPick?.(item);
    // A jump inside the open page moves neither nav panel, so there is nothing to reveal.
    if (item.to) window.dispatchEvent(new Event(NAV_REVEAL_EVENT));
  };

  return createPortal(<div className="tdo-dialog-scrim fixed inset-0 z-[10000] flex items-start justify-center bg-black/30 px-4 pt-[12vh]" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div role="dialog" aria-modal="true" aria-label={title} className="tdo-flyout-in flex max-h-[68vh] w-full max-w-[480px] flex-col overflow-hidden rounded-md border border-dark-border bg-dark-bg2 shadow-2xl">
      <div className="flex shrink-0 items-center gap-2 border-b border-dark-border px-3">
        <Search size={15} className="shrink-0 text-dark-text3" aria-hidden />
        <input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder={title} aria-label={title}
          role="combobox" aria-expanded="true" aria-controls="nav-search-results"
          onKeyDown={event => {
            if (event.key === "ArrowDown") { event.preventDefault(); setCursor(at => Math.min(at + 1, results.length - 1)); }
            if (event.key === "ArrowUp") { event.preventDefault(); setCursor(at => Math.max(at - 1, 0)); }
            if (event.key === "Enter" && results[cursor]) { event.preventDefault(); pick(results[cursor]); }
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
          }}
          className="h-11 min-w-0 flex-1 bg-transparent text-sm text-dark-text placeholder-dark-text3 focus:outline-none" />
        <button type="button" onClick={onClose} aria-label="Close search" className="cursor-pointer rounded-md p-1 text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text"><X size={14} /></button>
      </div>
      <div ref={list} id="nav-search-results" role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {results.map((item, index) => {
          const Icon = item.icon;
          return <button key={item.id} type="button" role="option" aria-selected={index === cursor} onMouseMove={() => setCursor(index)} onClick={() => pick(item)}
            className={`flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors duration-150 ${index === cursor ? "bg-dark-accent/10" : ""}`}>
            {Icon && <Icon size={15} className="shrink-0 text-dark-text3" aria-hidden />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-dark-text"><Highlight text={item.label} words={words} /></span>
              {item.crumbs.length > 0 && <span className="mt-0.5 flex flex-wrap items-center gap-0.5 text-[11px] text-dark-text3">
                {item.crumbs.map((crumb, at) => <span key={`${crumb}-${at}`} className="inline-flex items-center gap-0.5">{at > 0 && <ChevronRight size={10} aria-hidden />}<Highlight text={crumb} words={words} /></span>)}
              </span>}
            </span>
            {index === cursor && <CornerDownLeft size={12} className="shrink-0 text-dark-text3" aria-hidden />}
          </button>;
        })}
        {!results.length && <p className="px-3 py-8 text-center text-xs text-dark-text3">Nothing matches "{query}"</p>}
      </div>
      {words.length > 0 && results.length > 1 && <p className="shrink-0 border-t border-dark-border px-3 py-1.5 text-[11px] text-dark-text3">{results.length} matches. Use the arrow keys, then Enter.</p>}
    </div>
  </div>, document.body);
}
