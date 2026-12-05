/**
 * The three views every list in a page workspace offers (List, Board, Audit),
 * and the pop-up its items open in. The pop-up is the same record pop-up the
 * page's own rows use, so every pop-up looks the same.
 */
import { Columns3, ListTree, LayoutList } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Popup } from "../popup/Popup";
import { withSharedTabs } from "../popup/sharedTabs";
import { taskStyleFor } from "../tasks/recordTasks";
import type { TreeRow } from "../types";
import { Segmented } from "../ui/Controls";

export type ItemView = "list" | "board" | "audit";

const VIEW_ICON: Record<ItemView, ReactNode> = { list: <LayoutList size={14} />, board: <Columns3 size={14} />, audit: <ListTree size={14} /> };

/** The chosen view for one section of one page, remembered in this browser. */
export function useItemView(storageKey: string, fallback: ItemView): [ItemView, (v: ItemView) => void] {
  const [view, setView] = useState<ItemView>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved === "list" || saved === "board" || saved === "audit" ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (v: ItemView) => {
    setView(v);
    try {
      localStorage.setItem(storageKey, v);
    } catch {
      /* private mode */
    }
  };
  return [view, set];
}

export function ViewSwitch({ value, onChange }: { value: ItemView; onChange: (v: ItemView) => void }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="text-dark-text3">{VIEW_ICON[value]}</span>
      <Segmented
        options={[
          { key: "list", label: "List" },
          { key: "board", label: "Board" },
          { key: "audit", label: "Audit" },
        ]}
        value={value}
        onChange={onChange}
      />
    </span>
  );
}

/** Columns of small cards, one column per status. */
export function ItemBoard<T>({ columns, items, columnOf, title, meta, onOpen, keyOf }: {
  columns: { key: string; label: string; tone: string }[];
  items: T[];
  columnOf: (item: T) => string;
  title: (item: T) => string;
  meta?: (item: T) => ReactNode;
  onOpen: (item: T) => void;
  keyOf: (item: T) => string;
}) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {columns.map((c) => {
        const list = items.filter((i) => columnOf(i) === c.key);
        return (
          <div key={c.key} className="rounded-xl border border-dark-border bg-dark-bg2">
            <div className="flex items-center gap-2 border-b border-dark-border px-3 py-2">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${c.tone}`}>{c.label}</span>
              <span className="text-[12px] text-dark-text3">{list.length}</span>
            </div>
            <div className="space-y-2 p-2">
              {list.map((i) => (
                <button key={keyOf(i)} type="button" onClick={() => onOpen(i)} className="block w-full rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-left hover:border-dark-border2">
                  <div className="text-[13px] font-medium text-dark-text">{title(i)}</div>
                  {meta && <div className="mt-0.5 text-[12px] text-dark-text3">{meta(i)}</div>}
                </button>
              ))}
              {list.length === 0 && <div className="px-2 py-3 text-center text-[12px] text-dark-text3">Nothing here</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Opens a workspace item (an audit, a skill) in the shared record pop-up. */
export function ItemPopup({ rows, openId, page, context, kind, subtitle, render, onOpen, onClose }: {
  rows: TreeRow[];
  openId: string | null;
  page: string;
  context: string;
  kind: string;
  subtitle?: (row: TreeRow) => ReactNode;
  render: (row: TreeRow) => ReactNode;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const row = openId ? rows.find((r) => r.id === openId) ?? null : null;
  return (
    <Popup
      ctx={row ? { page, row, fields: [], range: { start: "", end: "" }, extras: {} } : null}
      tabs={[{ key: "overview", label: "Overview", render: (ctx) => render(ctx.row) }, ...withSharedTabs([])]}
      taskStyle={(r) => taskStyleFor(page, `${kind.toLowerCase()}:${r.id}`)}
      sequence={rows}
      context={context}
      kindOf={() => kind}
      subtitle={subtitle}
      onOpen={(r) => onOpen(r.id)}
      onClose={onClose}
    />
  );
}

/** A workspace item as a pop-up row. */
export function asRow(id: string, title: string, fields: TreeRow["fields"] = {}): TreeRow {
  return { id, parent_id: null, group: null, title, subtitle: "", fields, children: [] };
}
