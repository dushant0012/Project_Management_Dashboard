/**
 * Columns a team adds itself (Customize → Columns → Add a column): text,
 * number, a pick list, a date or a person. Values are typed straight into the
 * table and saved per row for everyone (row meta "custom").
 */
import { useEffect, useMemo, useState } from "react";
import { useUpdateRowMetaMutation } from "../api/v2Api";
import type { AddedColumn, PageLook, TreeRow } from "../types";
import type { ExtraColumn } from "./DataTable";
import { colorPill } from "./look";

export const ADDED = "added:";

function Cell({ page, row, col, canEdit, color }: { page: string; row: TreeRow; col: AddedColumn; canEdit: boolean; color?: string }) {
  const saved = row.meta?.custom?.[col.key];
  const [value, setValue] = useState(saved === undefined ? "" : String(saved));
  const [update] = useUpdateRowMetaMutation();
  useEffect(() => setValue(saved === undefined ? "" : String(saved)), [saved]);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const commit = (v: string) => {
    if (v === (saved === undefined ? "" : String(saved))) return;
    const out = col.type === "number" && v !== "" ? Number(v) : v;
    void update({ page, row: row.id, change: { custom: { [col.key]: v === "" ? null : out } } });
  };
  if (!canEdit) {
    if (!value) return <span className="text-dark-text3">–</span>;
    return col.type === "choice" && color ? <span className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold" style={colorPill(color)}>{value}</span> : <span>{value}</span>;
  }
  const base = "h-7 w-full min-w-[90px] rounded-md border border-transparent bg-transparent px-1.5 text-[13px] text-dark-text outline-none hover:border-dark-border focus:border-dark-accent/60 focus:bg-dark-bg";
  if (col.type === "choice") {
    return (
      <select value={value} onClick={stop} onChange={(e) => { setValue(e.target.value); commit(e.target.value); }} className={base} style={value && color ? colorPill(color) : undefined}>
        <option value="">–</option>
        {(col.options ?? []).map((o) => <option key={o}>{o}</option>)}
      </select>
    );
  }
  return (
    <input
      type={col.type === "number" ? "number" : col.type === "date" ? "date" : "text"}
      value={value}
      placeholder="–"
      onClick={stop}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setValue(saved === undefined ? "" : String(saved));
      }}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => commit(value)}
      list={col.type === "person" ? "v2-people" : undefined}
      className={base}
    />
  );
}

/** The page's added columns as table columns. */
export function useAddedColumns(page: string, look: PageLook, canEdit: boolean): ExtraColumn[] {
  return useMemo(
    () =>
      (look.addedColumns ?? []).map((col) => ({
        id: ADDED + col.key,
        header: look.columns?.[ADDED + col.key]?.label || col.label,
        render: (row: TreeRow) => {
          const v = row.meta?.custom?.[col.key];
          const color = v !== undefined ? look.columns?.[ADDED + col.key]?.values?.[String(v).trim().toLowerCase()] : undefined;
          return <Cell page={page} row={row} col={col} canEdit={canEdit} color={color} />;
        },
        sortValue: (row: TreeRow) => row.meta?.custom?.[col.key] ?? null,
      })),
    [page, look.addedColumns, look.columns, canEdit],
  );
}

/** Names for the "person" columns' suggestions. */
export function PeopleList({ people }: { people: string[] }) {
  return (
    <datalist id="v2-people">
      {people.map((p) => <option key={p} value={p} />)}
    </datalist>
  );
}

/** Tabs this person may see: locked ones come from the Access page (admins see all). */
export function canSeeTab(_look: PageLook, tab: string, _me?: { name?: string; role?: string }, hidden: string[] = []): boolean {
  return !hidden.includes(tab);
}

/** The signed-in person (name, role) from the session, without loading the task board. */
export function readMe(): { name?: string; role?: string } | undefined {
  try {
    const raw = localStorage.getItem("tdo_user");
    return raw ? (JSON.parse(raw) as { name?: string; role?: string }) : undefined;
  } catch {
    return undefined;
  }
}
