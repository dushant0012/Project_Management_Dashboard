/**
 * The three ways the AI master template shows a page's records:
 * - Sheet: the table (DataTable), with column tools.
 * - Board: one column per status, a card per record.
 * - Audit: records by group, each opening into sub-sections (what the audit
 *   found, its sub-rows, its key numbers).
 * Every view opens the same pop-up.
 */
import { ChevronDown, Columns3, ListTree, Table2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { FieldDef, PageLook, TreeRow } from "../../types";
import { Segmented } from "../../ui/Controls";
import { ValueColor } from "../../ui/columnTools";
import { formatValue } from "../../ui/format";
import type { Health } from "../../ui/StatusBadge";
import type { AuditedRow } from "../audit/types";

export type RecordLayout = "sheet" | "board" | "audit";

const ICON: Record<RecordLayout, ReactNode> = { sheet: <Table2 size={14} />, board: <Columns3 size={14} />, audit: <ListTree size={14} /> };
const NUMERIC = new Set(["number", "percent", "currency"]);

export function LayoutSwitch({ value, onChange }: { value: RecordLayout; onChange: (v: RecordLayout) => void }) {
  return (
    <span className="inline-flex items-center gap-2" title="How the records are shown">
      <span className="text-dark-text3">{ICON[value]}</span>
      <Segmented
        options={[
          { key: "sheet", label: "Sheet" },
          { key: "board", label: "Board" },
          { key: "audit", label: "Audit" },
        ]}
        value={value}
        onChange={onChange}
      />
    </span>
  );
}

/** The first few number columns that are showing, for cards and audit lines. */
export function keyNumbers(fields: FieldDef[], visibility: Record<string, boolean>, count = 3): FieldDef[] {
  return fields.filter((f) => NUMERIC.has(f.type) && visibility[f.key] !== false).slice(0, count);
}

function Numbers({ row, fields, look }: { row: TreeRow; fields: FieldDef[]; look?: PageLook }) {
  return (
    <div className="mt-2 grid grid-cols-3 gap-2">
      {fields.map((f) => (
        <div key={f.key} className="min-w-0">
          <div className="truncate text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{look?.columns?.[f.key]?.label || f.label}</div>
          <div className="truncate text-[15px] font-semibold tabular-nums text-dark-text">
            <ValueColor look={look?.columns?.[f.key]}>{formatValue(f.type, row.fields[f.key], { compact: true })}</ValueColor>
          </div>
        </div>
      ))}
    </div>
  );
}

const COLUMNS: { key: Health; tone: string }[] = [
  { key: "problem", tone: "border-t-red-500" },
  { key: "attention", tone: "border-t-amber-500" },
  { key: "good", tone: "border-t-emerald-500" },
  { key: "idle", tone: "border-t-slate-400" },
];

export function RecordBoard({ rows, auditOf, healthLabel, numbers, look, onOpen, activeId, empty }: {
  rows: TreeRow[];
  auditOf: (r: TreeRow) => AuditedRow;
  healthLabel: (h: Health) => string;
  numbers: FieldDef[];
  look?: PageLook;
  onOpen: (r: TreeRow) => void;
  activeId?: string | null;
  empty: ReactNode;
}) {
  if (!rows.length) return <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-16 text-center text-[15px] text-dark-text3">{empty}</div>;
  const columns = COLUMNS.filter((c) => c.key !== "idle" || rows.some((r) => auditOf(r).health === "idle"));
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {columns.map((c) => {
        const list = rows.filter((r) => auditOf(r).health === c.key);
        return (
          <div key={c.key} className={`rounded-xl border border-t-4 border-dark-border bg-dark-bg2 ${c.tone}`}>
            <div className="flex items-center gap-2 border-b border-dark-border px-3 py-2">
              <span className="text-[15px] font-semibold text-dark-text">{healthLabel(c.key)}</span>
              <span className="text-[15px] text-dark-text3">{list.length}</span>
            </div>
            <div className="max-h-[70vh] space-y-2 overflow-y-auto p-2">
              {list.map((r) => (
                <button key={r.id} type="button" onClick={() => onOpen(r)} className={`block w-full rounded-lg border bg-dark-bg px-3 py-2 text-left hover:border-dark-border2 ${activeId === r.id ? "border-dark-accent" : "border-dark-border"}`}>
                  <div className="flex items-start gap-2">
                    {typeof r.fields.image === "string" && r.fields.image && <img src={r.fields.image} alt="" loading="lazy" className="h-12 w-9 shrink-0 rounded object-cover object-top" />}
                    <div className="min-w-0">
                      <div className="truncate text-[15px] font-medium text-dark-text">{r.title}</div>
                      {r.subtitle && <div className="truncate text-[13px] text-dark-text3">{r.subtitle}</div>}
                    </div>
                  </div>
                  {numbers.length > 0 && <Numbers row={r} fields={numbers} look={look} />}
                  {auditOf(r).findings.length > 0 && <div className="mt-2 truncate text-[13px] text-dark-text3">{auditOf(r).findings.map((f) => f.check.label).join(" · ")}</div>}
                </button>
              ))}
              {list.length === 0 && <div className="px-2 py-4 text-center text-[15px] text-dark-text3">Nothing here</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function RecordAudit({ rows, groups, auditOf, badge, numbers, look, onOpen, empty }: {
  rows: TreeRow[];
  groups: { key: string; label: string }[];
  auditOf: (r: TreeRow) => AuditedRow;
  badge: (h: Health) => ReactNode;
  numbers: FieldDef[];
  look?: PageLook;
  onOpen: (r: TreeRow) => void;
  empty: ReactNode;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  if (!rows.length) return <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-16 text-center text-[15px] text-dark-text3">{empty}</div>;
  const labelOf = (key: string | null) => groups.find((g) => g.key === key)?.label ?? (key || "Other");
  const sections = [...new Set(rows.map((r) => r.group))].map((g) => ({ key: g, rows: rows.filter((r) => r.group === g) }));
  return (
    <div className="space-y-3">
      {sections.map((s) => (
        <section key={s.key ?? "other"} className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
          <h3 className="flex items-center gap-2 border-b border-dark-border bg-dark-bg px-4 py-2 text-[15px] font-bold uppercase tracking-wide text-dark-text3">
            {labelOf(s.key)} <span className="font-normal normal-case">· {s.rows.length}</span>
          </h3>
          {s.rows.map((r) => {
            const a = auditOf(r);
            const isOpen = open.has(r.id);
            return (
              <div key={r.id} className="border-t border-dark-border/70 first:border-t-0">
                <div onClick={() => toggle(r.id)} className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-2.5 hover:bg-dark-bg3/60">
                  <ChevronDown size={14} className={`text-dark-text3 transition-transform ${isOpen ? "" : "-rotate-90"}`} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-dark-text">{r.title}</span>
                    {r.subtitle && <span className="block truncate text-[13px] text-dark-text3">{r.subtitle}</span>}
                  </span>
                  <span className="ml-auto flex items-center gap-3">
                    {numbers.slice(0, 2).map((f) => (
                      <span key={f.key} className="hidden text-right text-[15px] tabular-nums sm:block">
                        <span className="block text-[13px] uppercase text-dark-text3">{look?.columns?.[f.key]?.label || f.label}</span>
                        <span className="font-semibold text-dark-text">{formatValue(f.type, r.fields[f.key], { compact: true })}</span>
                      </span>
                    ))}
                    {badge(a.health)}
                    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(r); }} className="text-[15px] font-semibold text-dark-accent">Open</button>
                  </span>
                </div>
                {isOpen && (
                  <div className="grid gap-4 bg-dark-bg/60 px-10 py-3 text-[15px] lg:grid-cols-3">
                    <div>
                      <div className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">What the audit found</div>
                      {a.findings.length ? (
                        <ul className="mt-1 space-y-1">{a.findings.map((f) => <li key={f.check.key} className="text-dark-text2"><b className="text-dark-text">{f.check.label}</b> · {f.message}</li>)}</ul>
                      ) : <p className="mt-1 text-dark-text3">Nothing found.</p>}
                    </div>
                    <div>
                      <div className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">Sub-rows</div>
                      {r.children.length ? (
                        <ul className="mt-1 space-y-1">
                          {r.children.map((c) => (
                            <li key={c.id} className="flex justify-between gap-2 text-dark-text2">
                              <button type="button" onClick={() => onOpen(c)} className="truncate text-left hover:text-dark-accent">{c.title}</button>
                              {numbers[0] && <span className="tabular-nums">{formatValue(numbers[0].type, c.fields[numbers[0].key], { compact: true })}</span>}
                            </li>
                          ))}
                        </ul>
                      ) : <p className="mt-1 text-dark-text3">None.</p>}
                    </div>
                    <div>
                      <div className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">Key numbers</div>
                      <Numbers row={r} fields={numbers} look={look} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
