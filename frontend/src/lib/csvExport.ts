export type CsvColumn = { key: string; label: string };
export type CsvData = { columns: CsvColumn[]; rows: unknown[][] };
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '\"\"')}"` : text;
}
export function serializeCsv(headers: unknown[], rows: unknown[][]): string {
  return "\uFEFF" + [headers, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n");
}
export function downloadCsv(filename: string, headers: unknown[], rows: unknown[][]) {
  const url = URL.createObjectURL(new Blob([serializeCsv(headers, rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
/** Snapshot only direct body rows; expanded detail tables and spanning empty-state rows are excluded. */
export function readTableCsv(tableIds: string[]): CsvData {
  const root = tableIds.map(id => Array.from(document.querySelectorAll<HTMLElement>("[data-table-id]")).find(element => element.dataset.tableId === id)).find(Boolean);
  const table = root?.querySelector("table");
  const header = table?.tHead?.rows[table.tHead.rows.length - 1];
  if (!table || !header) return { columns: [], rows: [] };
  const text = (element: Element) => {
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll('.sr-only, [role="separator"], [data-color-slot]').forEach(node => node.remove());
    return (copy.textContent || "").replace(/\s+/g, " ").trim();
  };
  const columns = Array.from(header.cells).flatMap((cell, index) => {
    const label = text(cell);
    return !label || /^(actions?|add column|#)$/i.test(label) ? [] : [{ key: String(index), label }];
  });
  const rows = Array.from(table.tBodies).flatMap(body => Array.from(body.rows)).filter(row => row.cells.length >= header.cells.length && Array.from(row.cells).every(cell => cell.colSpan === 1)).map(row => columns.map(column => {
    const cell = row.cells[Number(column.key)];
    return text(cell) || cell.querySelector<HTMLImageElement>("img")?.src || cell.querySelector<HTMLAnchorElement>("a")?.href || "";
  }));
  return { columns, rows };
}
