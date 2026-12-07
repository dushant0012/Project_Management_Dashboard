/**
 * The Audit template's Board view. It looks like the AI master template's Board
 * (the same OldBoard columns and cards) but runs on the audit engine: columns by
 * audit status, fix status, group or owner; cards with the numbers, findings,
 * fix badge and owner; sub-rows (the ads inside a campaign) that open from the card.
 * What a card shows is set in Customize → Board (see board.ts).
 */
import { ChevronDown, UserRound } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { FieldDef, PageLook, TreeRow } from "../../types";
import { FixBadge } from "../../tasks/FixBadge";
import { FIX_LABEL, type RowFix } from "../../tasks/recordTasks";
import { Delta } from "../../ui/Delta";
import { ValueColor } from "../../ui/columnTools";
import { formatValue } from "../../ui/format";
import { OldBoard } from "../../ui/OldBoard";
import { VerdictPill } from "../../ui/Review";
import type { Health } from "../../ui/StatusBadge";
import type { AuditedRow } from "./types";
import "./auditBoardDesign.css";
import { boardColumns, HEALTH_COLOR, pickNumbers, resolveBoardLook, type BoardLook } from "./board";

const GAP = { compact: "mt-1.5", normal: "mt-2", roomy: "mt-3" } as const;
const SEVERITY_DOT = { problem: "bg-red-500", attention: "bg-amber-500" } as const;

interface CardCtx {
  b: BoardLook & ReturnType<typeof resolveBoardLook>;
  numbers: FieldDef[];
  look: PageLook;
  healthColor: Partial<Record<Health, string>>;
  auditOf: (r: TreeRow) => AuditedRow;
  fixOf: (r: TreeRow) => RowFix | null;
  healthLabel: (h: Health) => string;
  childNoun?: [string, string];
  periodLabel?: string;
  onOpen: (r: TreeRow) => void;
}

interface Props {
  rows: TreeRow[];
  auditOf: (r: TreeRow) => AuditedRow;
  fixOf: (r: TreeRow) => RowFix | null;
  healthLabel: (h: Health) => string;
  fields: FieldDef[];
  visibility: Record<string, boolean>;
  look: PageLook;
  /** The page's groups, with their names. */
  groups: { key: string; label: string }[];
  /** Everyone who can own a row. */
  owners: string[];
  canEdit: boolean;
  /** What a sub-row is called, e.g. ["ad", "ads"]. */
  childNoun?: [string, string];
  periodLabel?: string;
  activeId?: string | null;
  onOpen: (r: TreeRow) => void;
  /** Drop a card on an owner column. */
  onOwner?: (r: TreeRow, owner: string) => void;
  /** Overrides the saved look (the Template page shows a draft live). */
  boardOverride?: BoardLook;
  /** Full-page boards scroll inside a tall frame; a preview grows with its cards. */
  tall?: boolean;
  /** A preview shows at most this many cards in each column. */
  previewLimit?: number;
  empty: ReactNode;
}

export function AuditBoard({ rows, auditOf, fixOf, healthLabel, fields, visibility, look, groups, owners, canEdit, childNoun, periodLabel, activeId, onOpen, onOwner, boardOverride, tall = true, previewLimit, empty }: Props) {
  const b = useMemo(() => resolveBoardLook(boardOverride ?? look.board), [boardOverride, look.board]);
  const numbers = useMemo(() => pickNumbers(fields, visibility, b.numbers, 3), [fields, visibility, b.numbers]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const healthColor = useMemo(() => ({
    problem: look.statuses?.problem?.color || undefined, attention: look.statuses?.attention?.color || undefined,
    good: look.statuses?.good?.color || undefined, idle: look.statuses?.idle?.color || undefined,
  }), [look.statuses]);

  if (!rows.length) return <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-16 text-center text-[15px] text-dark-text3">{empty}</div>;

  const columns = boardColumns(rows, {
    groupBy: b.groupBy, healthOf: (r) => auditOf(r).health, fixOf: (r) => fixOf(r)?.stage ?? null,
    healthLabel: (h) => healthLabel(h), fixLabel: FIX_LABEL, groups, owners, hideEmpty: b.hideEmpty, healthColor,
  });
  const shownColumns = previewLimit ? columns.map((c) => ({ ...c, items: c.items.slice(0, previewLimit) })) : columns;
  const ctx: CardCtx = { b, numbers, look, healthColor, auditOf, fixOf, healthLabel, childNoun, periodLabel, onOpen };
  const canDrop = b.groupBy === "owner" && canEdit && Boolean(onOwner);

  return (
    <div className="v2-audit-board">
      <OldBoard tall={tall} columns={shownColumns} keyOf={(r) => r.id} onOpen={onOpen} activeKey={activeId}
        onDropCard={canDrop ? (columnKey, itemKey) => { const r = byId.get(itemKey); if (r && (r.meta?.owner || "") !== columnKey) onOwner!(r, columnKey); } : undefined}
        empty={b.groupBy === "owner" && canDrop ? "Drop a card here" : "Nothing here"}
        card={(r) => <Card row={r} ctx={ctx} />} />
    </div>
  );
}

function Card({ row, ctx }: { row: TreeRow; ctx: CardCtx }) {
  const { b, numbers, look, healthColor, auditOf, fixOf, healthLabel, childNoun, periodLabel, onOpen } = ctx;
  const [open, setOpen] = useState(false);
  const a = auditOf(row);
  const image = typeof row.fields.image === "string" ? row.fields.image : "";
  const owner = row.meta?.owner || "";
  const fix = fixOf(row);
  const gap = GAP[b.density];
  const edge = healthColor[a.health] || HEALTH_COLOR[a.health];
  const findings = a.findings;
  return (
    <div style={b.edge ? { borderLeft: `4px solid ${edge}`, marginLeft: -4, paddingLeft: 8 } : undefined}>
      <div className="flex items-start gap-2">
        {b.showImage && image && <img src={image} alt="" loading="lazy" className={`shrink-0 rounded object-cover object-top ${b.density === "roomy" ? "h-16 w-12" : "h-12 w-9"}`} />}
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-dark-text">{row.title}</div>
          {row.subtitle && <div className="truncate text-[13px] text-dark-text3">{row.subtitle}</div>}
        </div>
      </div>

      {numbers.length > 0 && (
        <div className={`${gap} grid gap-2`} style={{ gridTemplateColumns: `repeat(${Math.min(numbers.length, 3)}, minmax(0, 1fr))` }}>
          {numbers.map((f) => (
            <div key={f.key} className="min-w-0">
              <div className="truncate text-[13px] font-semibold uppercase tracking-wide text-dark-text3">{look.columns?.[f.key]?.label || f.label}</div>
              <div className="truncate text-[15px] font-semibold tabular-nums text-dark-text">
                <ValueColor look={look.columns?.[f.key]}>{formatValue(f.type, row.fields[f.key], { compact: true })}</ValueColor>
              </div>
              {b.showChange && b.density !== "compact" && <Delta fieldKey={f.key} type={f.type} now={row.fields[f.key]} prev={row.prev?.[f.key]} periodLabel={periodLabel} compact />}
            </div>
          ))}
        </div>
      )}

      {b.showFindings && findings.length > 0 && (
        <ul className={`${gap} space-y-1`}>
          {findings.slice(0, b.density === "compact" ? 1 : 3).map((f) => (
            <li key={f.check.key} className="flex items-center gap-1.5 text-[13px] text-dark-text2" title={f.message}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${SEVERITY_DOT[f.check.severity]}`} />
              <span className="truncate">{f.check.label}</span>
            </li>
          ))}
          {findings.length > (b.density === "compact" ? 1 : 3) && <li className="text-[13px] text-dark-text3">+{findings.length - (b.density === "compact" ? 1 : 3)} more</li>}
        </ul>
      )}

      {b.showVerdict && row.review && <div className={gap}><VerdictPill review={row.review} /></div>}

      {((b.showFix && fix) || (b.showOwner && owner)) && (
        <div className={`${gap} flex flex-wrap items-center gap-x-3 gap-y-1`}>
          {b.showFix && fix && <FixBadge fix={fix} />}
          {b.showOwner && owner && (
            <span className="inline-flex max-w-[140px] items-center gap-1 truncate text-[13px] text-dark-text2" title={`Owner: ${owner}`}>
              <UserRound size={12} className="shrink-0 text-dark-text3" />
              <span className="truncate">{owner}</span>
            </span>
          )}
        </div>
      )}

      {b.showChildren && row.children.length > 0 && (
        <div className={gap}>
          <button type="button" onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} aria-expanded={open}
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-dark-accent hover:underline">
            <ChevronDown size={13} className={`transition-transform ${open ? "" : "-rotate-90"}`} />
            {row.children.length} {row.children.length === 1 ? (childNoun?.[0] ?? "item") : (childNoun?.[1] ?? "items")}
          </button>
          {open && (
            <ul className="mt-1 space-y-1 border-t border-dark-border/70 pt-1">
              {row.children.map((c) => {
                const ch = auditOf(c).health;
                return (
                  <li key={c.id}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(c); }} className="flex w-full items-center gap-2 text-left text-[13px] text-dark-text2 hover:text-dark-accent">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: healthColor[ch] || HEALTH_COLOR[ch] }} title={healthLabel(ch)} />
                      <span className="min-w-0 flex-1 truncate">{c.title}</span>
                      {numbers[0] && <span className="tabular-nums text-dark-text3">{formatValue(numbers[0].type, c.fields[numbers[0].key], { compact: true })}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
