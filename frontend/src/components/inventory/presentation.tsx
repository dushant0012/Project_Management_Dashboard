import type { ReactNode } from "react";
import { ProductTablePagination } from "../ProductTableChrome";
import { InventorySelect } from "./InventorySelect";
import { formatDateTimeShort } from "../../lib/dates";
export const inputClass = "rounded-lg border border-dark-border bg-dark-bg px-3 py-2 text-xs text-dark-text outline-none focus:border-indigo-400";
export const buttonClass = "btn-secondary inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-xs disabled:opacity-50";
export const toolbarButtonClass = `${buttonClass} !gap-1.5 !px-2 !py-1.5 !text-[11px]`;
export const tableClass = "inventory-data-table w-full text-center text-xs [&_th]:text-center [&_th]:align-middle [&_td]:text-center [&_td]:align-middle [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-dark-border [&_th]:bg-dark-bg2 [&_th]:p-3 [&_th]:font-semibold [&_td]:border-b [&_td]:border-dark-border/50 [&_td]:p-3";
export const quantity = (value: number | null | undefined) => value == null ? "Unconfirmed" : value.toLocaleString();
export const dateLabel = (value: string | null | undefined) => value ? formatDateTimeShort(value) : "Not recorded";
export function StateBadge({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  const text = typeof children === "string" ? children : "";
  const tone = /\bunavailable\b/i.test(text) ? "danger" : warning ? "warning" : /\b(confirmed|verified|corrected|completed)\b/i.test(text) ? "success" : "neutral";
  return <span className="inventory-state-badge" data-tone={tone}>{children}</span>;
}
export function Empty({ children }: { children: ReactNode }) { return <div className="p-10 text-center text-sm text-dark-text3">{children}</div>; }
export function Pager({ page, total, size = 50, onChange, onSizeChange }: { page: number; total: number; size?: number; onChange: (page: number) => void; onSizeChange?: (size: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="inventory-pagination"><ProductTablePagination page={page} totalPages={pages} pageSize={size} totalCount={total} onPageChange={onChange} noun="records" pageSizeControl={onSizeChange ? <InventorySelect aria-label="Rows per page" className="mr-1" value={size} onChange={event => onSizeChange(Number(event.target.value))}>{[25, 50, 100].map(value => <option key={value} value={value}>{value}/page</option>)}</InventorySelect> : undefined} /></div>;
}
