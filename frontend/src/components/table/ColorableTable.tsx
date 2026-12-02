import { Children, cloneElement, Fragment, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Palette } from "lucide-react";
import { api } from "../../lib/api";
import ProductColumnColorEditor from "../products/ProductColumnColorEditor";
import { PRODUCT_TABLE_HEADER_PILL } from "../ProductTableChrome";
import { patchColumnColors, resolveColumnColors, type ColumnColors } from "../../lib/columnColors";
import { usePagePrerequisite } from "../ui/PageLoadingBoundary";

/** Columns that never get a colour control (checkbox / action / blank headers). */
const SKIP = /^(|row|select( all)?|actions?|open detail|#)$/i;
const PILL_EXCLUDE = 'button, input, select, textarea, [role="button"], [role="checkbox"], .sr-only, [aria-hidden="true"]';
const text = (el: Element) => (el.textContent || "").replace(/\s+/g, " ").trim();
// Change only text-node values; never replace React-owned elements or sort controls.
const renamedText = new WeakMap<Text, { original: string; displayed: string }>();
function restoreHeaderText(th: Element) {
  const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const saved = renamedText.get(node);
    if (!saved) continue;
    if (node.data === saved.displayed) node.data = saved.original;
    renamedText.delete(node);
  }
}
function displayHeaderName(th: Element, name: string) {
  const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
  let first = true;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data.trim() || node.parentElement?.closest('[data-color-slot], svg, .sr-only, [aria-hidden="true"]')) continue;
    const displayed = first ? name : "";
    renamedText.set(node, { original: node.data, displayed });
    node.data = displayed;
    first = false;
  }
}
/** Header label without our injected slot (pill + icon). */
const headText = (th: Element) => {
  if (th.hasAttribute("data-column-label")) return th.getAttribute("data-column-label") || "";
  const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
  let out = "";
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest("[data-color-slot]")) out += `${renamedText.get(walker.currentNode as Text)?.original ?? walker.currentNode.textContent} `;
  return out.replace(/\s+/g, " ").trim();
};

function contrast(hex?: string) {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return undefined;
  const lum = parseInt(hex.slice(1, 3), 16) * .299 + parseInt(hex.slice(3, 5), 16) * .587 + parseInt(hex.slice(5, 7), 16) * .114;
  return lum > 160 ? "#17243E" : "#FFFFFF";
}

/** Wrap primitive values in React so coloring never moves React-owned DOM nodes. */
function withCellValues(children: ReactNode): ReactNode {
  return Children.map(children, child => {
    if (!isValidElement<{ children?: ReactNode; colSpan?: number }>(child)) return child;
    if (child.type === "td") {
      const value = child.props.children;
      return (child.props.colSpan ?? 1) === 1 && (typeof value === "string" || typeof value === "number")
        ? cloneElement(child, {}, <span data-cell-value>{value}</span>) : child;
    }
    return typeof child.type === "string" || child.type === Fragment
      ? cloneElement(child, {}, withCellValues(child.props.children)) : child;
  });
}

/**
 * Wrap any plain <table> to give every column header the same colour control as Products.
 * Colours are saved per user under `table-colors:<id>`.
 * ponytail: maps cells to headers by cellIndex, so tables with colSpan body cells colour by position only.
 */
export default function ColorableTable({ id, children, className, retiredDefaultColors, canConfigure = true, colorMarkedValues = false, onHeaderNamesChange }: { id: string; children: ReactNode; className?: string; retiredDefaultColors?: Record<string, ColumnColors>; canConfigure?: boolean; colorMarkedValues?: boolean; onHeaderNamesChange?: (names: Record<string, string>) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [appearance, setAppearance] = useState<{ key: string; colors: Record<string, ColumnColors>; edited?: boolean } | null>(null);
  const [slots, setSlots] = useState<{ el: HTMLElement; key: string; plain: boolean }[]>([]);
  const [editor, setEditor] = useState<{ key: string; values: string[] } | null>(null);
  const prefKey = `table-colors:${id}`;
  const colors = appearance?.key === prefKey ? appearance.colors : null;
  usePagePrerequisite(colors === null);
  const tableChildren = useMemo(() => withCellValues(children), [children]);
  const cellValue = (cell: Element) => text((colorMarkedValues && cell.querySelector("[data-cell-value]")) || cell);

  useEffect(() => {
    let cancelled = false;
    const migrationKey = `${prefKey}:selective-pills-v1`;
    Promise.all([
      api.getPreference<Record<string, ColumnColors>>(prefKey),
      retiredDefaultColors ? api.getPreference<boolean>(migrationKey) : Promise.resolve({ value: true }),
    ]).then(async ([r, migration]) => {
      if (cancelled) return;
      const next: Record<string, ColumnColors> = { ...r.value };
      if (retiredDefaultColors && migration.value !== true) {
        for (const [key, retired] of Object.entries(retiredDefaultColors)) {
          if (!next[key]) continue;
          next[key] = { ...next[key] };
          for (const field of ["pillColor", "textColor"] as const) if (next[key][field] === retired[field]) delete next[key][field];
        }
        try {
          await api.setPreference(prefKey, next);
          await api.setPreference(migrationKey, true);
        } catch { /* Retry the cleanup on the next load if saving preferences fails. */ }
      }
      if (!cancelled) setAppearance({ key: prefKey, colors: next });
    }, () => { if (!cancelled) setAppearance({ key: prefKey, colors: {} }); });
    return () => { cancelled = true; };
  }, [prefKey, retiredDefaultColors]);

  useEffect(() => {
    if (appearance?.key === prefKey && appearance.edited) {
      void api.setPreference(prefKey, appearance.colors).catch(() => undefined);
    }
  }, [appearance, prefKey]);

  useEffect(() => {
    if (colors && onHeaderNamesChange) onHeaderNamesChange(Object.fromEntries(
      Object.entries(colors).filter(([, value]) => value.headerLabel).map(([key, value]) => [key, value.headerLabel!]),
    ));
  }, [colors, onHeaderNamesChange]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !colors) return;
    let frame = 0;
    const paint = () => {
      observer.disconnect();
      const next: { el: HTMLElement; key: string; plain: boolean }[] = [];
      root.querySelectorAll("table").forEach(table => {
        const head = table.tHead?.rows[table.tHead.rows.length - 1];
        if (!head) return;
        const keys = Array.from(head.cells).map(th => {
          restoreHeaderText(th);
          const key = headText(th);
          if (!th.title) th.title = key;
          let slot = th.querySelector<HTMLElement>("[data-color-slot]");
          const visible = Array.from(th.childNodes).some(node => node !== slot && (node.nodeType === Node.TEXT_NODE ? Boolean(node.textContent?.trim()) : node instanceof Element && !node.classList.contains("sr-only") && Boolean(text(node))));
    if (SKIP.test(key) || !visible) {
      slot?.remove();
      if (th.classList.contains("tc-head") || th.classList.contains("tc-plain")) th.classList.remove("tc-head", "tc-plain");
      return "";
    }
    if (!th.classList.contains("tc-head") || !th.classList.contains("group/th")) th.classList.add("group/th", "tc-head");
          // Managed custom headers own their palette and saved value colours.
          // Do not inject a second palette beside their React-owned control.
          if (th.querySelector("[data-column-own-palette]")) { slot?.remove(); return ""; }
          // Text-only header: we render the pill. Otherwise reuse the header's own pill, or pill its label element.
          const plain = Array.from(th.childNodes).every(node => node === slot || node.nodeType === Node.TEXT_NODE);
          th.classList.toggle("tc-plain", plain);
          let host: HTMLElement = th;
          if (!plain) {
            const usable = (el: Element) => el !== slot && !slot?.contains(el) && !el.closest(".sr-only") && !/(^|\s)absolute(\s|$)/.test(el.getAttribute("class") || "") && Boolean(text(el));
            const pill = Array.from(th.querySelectorAll<HTMLElement>("*")).find(el => usable(el) && /(^|\s)(bg|border)-/.test(el.getAttribute("class") || ""));
            const label = pill || Array.from(th.children).find(usable) as HTMLElement | undefined;
            if (label) {
              host = label;
              const missingClasses = PRODUCT_TABLE_HEADER_PILL.split(" ").filter(token => !label.classList.contains(token));
              if (missingClasses.length) label.classList.add(...missingClasses);
            }
          }
          if (!slot) { slot = document.createElement("span"); slot.dataset.colorSlot = ""; }
          // Palette leads the pill: palette | LABEL ⇅
          const first = Array.from(host.childNodes).find(node => node !== slot && !(node instanceof Element && node.hasAttribute("data-column-move-grip"))) || null;
          if (slot.parentElement !== host || slot.nextSibling !== first) host.insertBefore(slot, first);
          const slotClass = plain ? PRODUCT_TABLE_HEADER_PILL : "contents";
          if (slot.className !== slotClass) slot.className = slotClass;
          if (!plain && !onHeaderNamesChange && colors[key]?.headerLabel) displayHeaderName(th, colors[key].headerLabel!);
          next.push({ el: slot, key, plain });
          return key;
        });
        // Fixed-width columns too narrow for pill + icon: let the table size columns to their headers.
        if (!table.classList.contains("tc-auto") && !table.hasAttribute("data-fixed-columns") && getComputedStyle(table).tableLayout === "fixed"
          && Array.from(head.cells).some(th => th.classList.contains("tc-head") && th.scrollWidth > th.clientWidth + 1)) table.classList.add("tc-auto");
        Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => Array.from(row.cells).forEach((td, index) => {
          const c = td.colSpan === 1 && keys[index] ? resolveColumnColors(colors[keys[index]], cellValue(td)) : undefined;
          const fill = c?.pillColor;
          const ink = c?.textColor || contrast(fill);
          const repaint = fill || ink || td.classList.contains("tc-fill") || td.classList.contains("tc-text");
          td.classList.toggle("tc-fill", Boolean(fill));
          td.classList.toggle("tc-text", Boolean(ink));
          if (fill) td.style.setProperty("--tc-fill", fill); else td.style.removeProperty("--tc-fill");
          if (ink) td.style.setProperty("--tc-text", ink); else td.style.removeProperty("--tc-text");
          if (repaint) td.querySelectorAll(".tc-value").forEach(el => el.classList.remove("tc-value"));
          if (fill || ink) {
            const marked = Array.from(td.querySelectorAll<HTMLElement>("[data-cell-value]")).filter(el => el.closest("td") === td && !(colorMarkedValues
              ? el.matches(PILL_EXCLUDE) || el.closest('.sr-only, [aria-hidden="true"], [role="checkbox"]')
              : el.closest(PILL_EXCLUDE)));
            const values = marked.length ? marked : Array.from(td.querySelectorAll<HTMLElement>("span, a, div, p")).filter(el =>
              el.closest("td") === td && !el.children.length && text(el)
              && !el.closest(PILL_EXCLUDE));
            values.forEach(el => el.classList.add("tc-value"));
          }
        })));
      });
      setSlots(prev => prev.length === next.length && prev.every((s, i) => s.el === next[i].el && s.key === next[i].key && s.plain === next[i].plain) ? prev : next);
      observer.observe(root, { childList: true, subtree: true, characterData: true,
        ...(colorMarkedValues ? { attributes: true, attributeFilter: ["class", "style"] } : {}) });
    };
    const observer = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); });
    paint();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [colors, colorMarkedValues, tableChildren, onHeaderNamesChange]);

  function open(key: string) {
    const root = ref.current;
    const values: string[] = [];
    root?.querySelectorAll("table").forEach(table => {
      const head = table.tHead?.rows[table.tHead.rows.length - 1];
      const index = head ? Array.from(head.cells).findIndex(th => headText(th) === key) : -1;
      if (index < 0) return;
      Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => { const td = row.cells[index]; if (td?.colSpan === 1) values.push(cellValue(td)); }));
    });
    setEditor({ key, values });
  }

  return <div ref={ref} data-table-id={id} aria-busy={!colors} className={`tc-table ${!colors ? "invisible" : ""} ${className || ""}`}>
    {tableChildren}
    {slots.map(({ el, key, plain }, index) => createPortal(<>
      {canConfigure && <span role="button" tabIndex={0} draggable={false} aria-label={`Change colors for ${key}`} title={`Change colors for ${key}`}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); event.preventDefault(); open(key); }}
        onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open(key); } }}
        className="tc-seg">
        <Palette size={10} aria-hidden />
      </span>}{plain && <span>{colors?.[key]?.headerLabel || key}</span>}</>, el, `${index}:${key}`))}
    {canConfigure && editor && colors && <ProductColumnColorEditor key={editor.key} label={editor.key} values={editor.values} colors={colors[editor.key] || {}}
      headerName={colors[editor.key]?.headerLabel || editor.key}
      onRenameHeader={async name => {
        const column = { ...colors[editor.key] };
        if (name === editor.key) delete column.headerLabel; else column.headerLabel = name;
        const next = { ...colors, [editor.key]: column };
        await api.setPreference(prefKey, next);
        setAppearance({ key: prefKey, colors: next });
      }}
      onClose={() => setEditor(null)}
      onChange={(patch, value) => setAppearance(current => current?.key === prefKey ? {
        key: prefKey,
        colors: { ...current.colors, [editor.key]: patchColumnColors(current.colors[editor.key] || {}, patch, value) },
        edited: true,
      } : current)} />}
  </div>;
}
