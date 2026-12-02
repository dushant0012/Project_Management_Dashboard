import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { AnchoredPopover } from "../ui/AnchoredPopover";
import { useEscapeLayer } from "./escape";

export type MenuItem =
  | { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }
  | { label: string; icon?: ReactNode; submenu: { label: string; icon?: ReactNode; onSelect: () => void }[] }
  | { separator: true }
  | { heading: string };

const SUBMENU_WIDTH = 240;

/** A row that opens its choices beside the menu, on hover or click; long lists get a search box. */
function SubmenuRow({ item, onDone }: { item: Extract<MenuItem, { submenu: unknown }>; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [style, setStyle] = useState<CSSProperties>({});
  const row = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = () => {
    window.clearTimeout(timer.current);
    const rect = row.current?.getBoundingClientRect();
    if (rect) {
      // The page may be CSS-zoomed; fixed positions here are in unscaled px.
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const vw = window.innerWidth / zoom, vh = window.innerHeight / zoom;
      const right = rect.right / zoom, left = rect.left / zoom;
      const height = Math.min(360, vh - 16);
      setStyle({
        position: "fixed", width: SUBMENU_WIDTH, maxHeight: height, zIndex: 1,
        left: right + SUBMENU_WIDTH + 8 <= vw ? right : Math.max(8, left - SUBMENU_WIDTH),
        top: Math.max(8, Math.min(rect.top / zoom - 4, vh - height - 8)),
      });
    }
    setOpen(true);
  };
  const hide = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { setOpen(false); setQuery(""); }, 180); };
  const words = query.trim().toLowerCase();
  const shown = item.submenu.filter((choice) => choice.label.toLowerCase().includes(words));
  return (
    <div onMouseEnter={show} onMouseLeave={hide}>
      <button ref={row} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); show(); }}
        onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); show(); } if (e.key === "ArrowLeft") setOpen(false); }}>
        {item.icon}<span className="flex-1">{item.label}</span><ChevronRight size={14} aria-hidden />
      </button>
      {open && (
        <div className="tm-menu tm-submenu" role="menu" aria-label={item.label} style={style}>
          {item.submenu.length > 8 && (
            <input data-esc-local autoFocus autoComplete="off" className="tm-menu-search" placeholder="Search lists…" aria-label="Search lists"
              value={query} onChange={(e) => setQuery(e.target.value)} onClick={(e) => e.stopPropagation()} />
          )}
          <div className="tm-submenu-list">
            {shown.map((choice) => (
              <button key={choice.label} type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); onDone(); choice.onSelect(); }}>
                {choice.icon}<span className="min-w-0 flex-1 truncate" title={choice.label}>{choice.label}</span>
              </button>
            ))}
            {!shown.length && <p className="tm-muted px-2.5 py-1.5 text-xs">No match</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The ⋯ menu at the end of a row, card or pop-up header. */
export function RowMenu({ items, label = "More actions", alwaysVisible = false, align = "end", followAnchor = false, width = 230 }: {
  items: MenuItem[];
  label?: string;
  alwaysVisible?: boolean;
  align?: "start" | "end";
  followAnchor?: boolean;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEscapeLayer(close, open);
  return (
    <>
      <button ref={anchor} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        className={`tm-ibtn sm ${alwaysVisible ? "" : "tm-rowmenu"}`}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>
        <MoreHorizontal size={16} aria-hidden />
      </button>
      {open && (
        <AnchoredPopover anchorRef={anchor} width={width} align={align} followAnchor={followAnchor} onClose={close} className="tm-e tm-menu">
          <div role="menu" aria-label={label}>
            {items.map((item, index) => {
              if ("separator" in item) return <div key={`s${index}`} className="sep" role="separator" />;
              if ("heading" in item) return <div key={`h${index}`} className="lbl">{item.heading}</div>;
              if ("submenu" in item) return <SubmenuRow key={item.label + index} item={item} onDone={close} />;
              return (
                <button key={item.label + index} type="button" role="menuitem" disabled={item.disabled}
                  title={item.disabled ? item.hint : undefined} className={item.danger ? "danger" : ""}
                  onClick={(e) => { e.stopPropagation(); close(); item.onSelect(); }}>
                  {item.icon}{item.label}
                </button>
              );
            })}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}
