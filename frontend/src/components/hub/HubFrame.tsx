import { PanelTitle } from "../products/PanelTitle";
/*
 * The Audit ("Google health") frame, in one place. Google health and Audit Template (AuditPage) and
 * every health page (HealthHub: Inventory, Customer Service, Product Listings, Returns, Out of Stock,
 * Image Health, Product Sync) build their page from these pieces, so a change here reaches all of
 * them. The look is template E's tm-* classes in task_management/template.css.
 */
import type { CSSProperties, ReactNode } from "react";
import { Sheet, SquareKanban, X, type LucideIcon } from "lucide-react";
import { ViewSwitch } from "../task_management/ui";
import "../task_management/template.css";

/** A colour handed to the template's CSS as --c (or another custom property). */
export const hubTone = (color: string, name = "--c") => ({ [name]: color }) as CSSProperties;

/** Page shell: title with its pills, the controls on the same row, then the scrolling body. */
export function HubPage({ className = "", onClick, title, titleClassName = "", pills, controls, scrollClassName = "tm-hubfix", children, after }: {
  className?: string;
  onClick?: () => void;
  title: ReactNode;
  /** "max-lg:hidden" inside a workspace: below lg the workspace band shows the title with its menu button. */
  titleClassName?: string;
  pills: ReactNode;
  controls: ReactNode;
  scrollClassName?: string;
  children: ReactNode;
  /** Pop-ups and toasts, outside the scrolling body. */
  after?: ReactNode;
}) {
  return (
    <div className={`tm-e tm-page oh-head ${className}`} onClick={onClick}>
      <div className="tm-top">
        <div className="tm-phead">
          <div>
            <PanelTitle className={`tm-h1 ${titleClassName}`}>{title}</PanelTitle>
            <p className="tm-lead tm-lead-pills">{pills}</p>
          </div>
          <div className="tm-row">{controls}</div>
        </div>
      </div>
      <div className={`tm-scroll ${scrollClassName}`}>{children}</div>
      {after}
    </div>
  );
}

/** KPI row on top, then the category rail beside the main panel. */
export function HubBody({ kpis, rail, children }: { kpis: ReactNode; rail: ReactNode; children: ReactNode }) {
  return (
    <div className="tm-hub">
      <div className="tm-hkpis">{kpis}</div>
      <div className="tm-hgrid">
        <aside className="tm-hleft">{rail}</aside>
        <section className="tm-hmain">{children}</section>
      </div>
    </div>
  );
}

/** One clickable KPI tile: label, number, a small note (share, "of 22") and an icon. */
export function KpiTile({ label, value, note, color, icon, active, onClick, title, className = "" }: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  color: string;
  icon?: ReactNode;
  /** Whether the tile's filter is on; leave out for a tile that only resets (Total). */
  active?: boolean;
  onClick: () => void;
  title?: string;
  className?: string;
}) {
  return (
    <button type="button" aria-pressed={active} className={`tm-hk ${className} ${active ? "on" : ""}`} style={hubTone(color)} title={title} onClick={onClick}>
      <span className="tm-hkl">{label}</span>
      <div className="tm-hkv"><b>{value}</b>{note !== undefined && <small>{note}</small>}</div>
      {icon && <span className="tm-hki">{icon}</span>}
    </button>
  );
}

/** The wide tile at the end of the KPI row (errors by category, at a glance). */
export function KpiWide({ label, color, className = "", children }: { label: string; color: string; className?: string; children: ReactNode }) {
  return <div className={`tm-hk wide ${className}`} style={hubTone(color)}><span className="tm-hkl">{label}</span>{children}</div>;
}

export interface RailItem<K extends string> { key: K; label: string; color: string; Icon: LucideIcon; count: number; hint?: string }

/** The category list on the left: one row per category with its icon, colour and count. */
export function CategoryRail<K extends string>({ label, items, value, onPick }: { label: string; items: RailItem<K>[]; value: K; onPick: (key: K) => void }) {
  return (
    <nav className="tm-hcats" aria-label={label}>
      {items.map(item => (
        <button key={item.key} type="button" aria-pressed={value === item.key} className={value === item.key ? "on" : ""} style={hubTone(item.color)}
          title={item.hint} onClick={() => onPick(item.key)}>
          <item.Icon size={16} aria-hidden /><span>{item.label}</span><em>{item.count}</em>
        </button>
      ))}
    </nav>
  );
}

export interface FilterGroup { title: string; options: { key: string; label: string; count: number }[]; isOn: (key: string) => boolean; onToggle: (key: string) => void }

/** Quick filters: ticks are a draft until Apply; the X clears them. One group fills the width. */
export function QuickFilters({ groups, dirty, showClear, onClear, onApply }: {
  groups: FilterGroup[]; dirty: boolean; showClear: boolean; onClear: () => void; onApply: () => void;
}) {
  return (
    <section className="tm-qf" aria-label="Quick filters">
      <div className="tm-qfh"><b>Quick filters</b>
        {showClear && <button type="button" className="tm-ibtn sm" aria-label="Clear quick filters" title="Clear quick filters" onClick={onClear}><X size={14} /></button>}
      </div>
      <div className={`tm-qfc ${groups.length === 1 ? "tm-qfc1" : ""}`}>
        {groups.map(group => (
          <div key={group.title}>
            <span className="tm-qft">{group.title}</span>
            {group.options.map(option => (
              <label key={option.key}><input type="checkbox" checked={group.isOn(option.key)} onChange={() => group.onToggle(option.key)} />{option.label}<em>{option.count}</em></label>
            ))}
          </div>
        ))}
      </div>
      <button type="button" className="tm-btn sm tm-qfa" disabled={!dirty} onClick={onApply}>Apply filters</button>
    </section>
  );
}

export type HubView = "sheet" | "board";

/** The Sheet / Board switch every hub page has. */
export function SheetBoardSwitch({ value, onChange, label = "View" }: { value: HubView; onChange: (view: HubView) => void; label?: string }) {
  return <ViewSwitch label={label} value={value} onChange={onChange} options={[
    { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
    { key: "board", label: "Board", icon: <SquareKanban size={15} /> },
  ]} />;
}
