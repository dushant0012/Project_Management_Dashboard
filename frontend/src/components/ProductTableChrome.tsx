import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { CustomDropdown } from "./ui/CustomDropdown";

export const PRODUCT_TABLE_HEADER_PILL =
  "tc-pill inline-flex min-w-0 max-w-full items-center justify-center gap-1 whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-100/85";

export const PRODUCT_TABLE_HEADER_CELL =
  "sticky top-0 z-20 border-b-2 border-dark-border bg-dark-bg2 px-2 py-2.5 text-center align-middle font-medium";

/** Same visible sort indicator and pill used by the Products table headers. */
export function ProductTableSortButton({ children, direction, onSort }: {
  children: string; direction?: "asc" | "desc"; onSort: () => void;
}) {
  const Icon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
  return <button type="button" onClick={onSort} title={`Sort by ${children}`} aria-label={`Sort by ${children}`}
    className={`${PRODUCT_TABLE_HEADER_PILL} cursor-pointer hover:bg-indigo-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${direction ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-800 dark:text-indigo-200" : ""}`}>
    <span>{children}</span><Icon size={10} aria-hidden="true" />
  </button>;
}

type ProductTablePaginationProps = {
  page: number;
  totalPages: number;
  pageSize: number;
  totalCount: number;
  onPageChange: (page: number) => void;
  pageSizeOptions?: number[];
  onPageSizeChange?: (pageSize: number) => void;
  noun?: string;
  pageSizeControl?: ReactNode;
  className?: string;
};

function visiblePages(page: number, totalPages: number) {
  const count = Math.min(totalPages, 7);
  if (totalPages <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  const start = page <= 4 ? 1 : page >= totalPages - 3 ? totalPages - 6 : page - 3;
  return Array.from({ length: count }, (_, i) => start + i);
}

export function ProductTablePagination({
  page,
  totalPages,
  pageSize,
  totalCount,
  onPageChange,
  pageSizeOptions,
  onPageSizeChange,
  noun = "items",
  pageSizeControl,
  className = "",
}: ProductTablePaginationProps) {
  const pages = Math.max(1, totalPages);
  const current = Math.min(Math.max(1, page), pages);
  const first = totalCount ? (current - 1) * pageSize + 1 : 0;
  const last = Math.min(current * pageSize, totalCount);

  return (
    <div className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-dark-border bg-dark-bg2 px-4 py-2.5 ${className}`}>
      <div className="text-[10px] text-dark-text3">
        Page {current} of {pages.toLocaleString()} - Showing {first.toLocaleString()}-{last.toLocaleString()} of {totalCount.toLocaleString()} {noun}
      </div>
      <div className="flex items-center gap-1">
        {pageSizeControl ?? (pageSizeOptions && onPageSizeChange && (
          <CustomDropdown ariaLabel="Rows per page" value={String(pageSize)} onChange={value => onPageSizeChange(Number(value))}
            options={pageSizeOptions.map(size => ({ value: String(size), label: `${size}/page` }))} className="mr-1 min-w-24" portal />
        ))}
        <button
          type="button"
          disabled={current === 1}
          onClick={() => onPageChange(current - 1)}
          aria-label="Previous page"
          className="rounded-lg border border-dark-border bg-dark-bg3 p-1.5 text-dark-text3 transition-colors hover:text-dark-text disabled:opacity-30"
        >
          <ChevronLeft size={14} />
        </button>
        {visiblePages(current, pages).map(number => (
          <button
            key={number}
            type="button"
            onClick={() => onPageChange(number)}
            aria-current={current === number ? "page" : undefined}
            className={`h-8 w-8 rounded-lg border text-[10px] font-bold transition-colors ${current === number
              ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-400"
              : "border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text"
            }`}
          >
            {number}
          </button>
        ))}
        <button
          type="button"
          disabled={current === pages}
          onClick={() => onPageChange(current + 1)}
          aria-label="Next page"
          className="rounded-lg border border-dark-border bg-dark-bg3 p-1.5 text-dark-text3 transition-colors hover:text-dark-text disabled:opacity-30"
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
