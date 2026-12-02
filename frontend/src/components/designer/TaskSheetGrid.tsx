import ColorableTable from "../table/ColorableTable";
import { useState } from "react";
import { Plus, Sheet, Trash2 } from "lucide-react";

/* An editable grid you can paste a spreadsheet selection straight into.

   The point of it is the paste: copy any block out of Google Sheets or Excel —
   3 columns or 30, 2 rows or 200 — and it lands here in the same shape, with
   the grid growing to fit rather than clipping what does not already have a
   column. */

export type SheetGrid = { headers: string[]; rows: string[][] };

export const emptySheetGrid = (cols = 5, rows = 4): SheetGrid => ({
  headers: Array.from({ length: cols }, (_, i) => `Column ${i + 1}`),
  rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => "")),
});

/* Sheets copy as TSV. A cell containing a tab or a newline comes wrapped in
   quotes with inner quotes doubled, so parse the quoting rather than a plain
   split — a single address cell with a comma-free line break would otherwise
   blow the row apart. */
export function parseClipboardTable(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
      continue;
    }

    if (ch === '"' && cell === "") { quoted = true; continue; }
    if (ch === "\t") { row.push(cell); cell = ""; continue; }
    if (ch === "\r") continue;
    if (ch === "\n") { row.push(cell); out.push(row); row = []; cell = ""; continue; }
    cell += ch;
  }

  row.push(cell);
  out.push(row);

  /* A trailing newline is normal in a sheet copy and would otherwise add an
     empty row on every paste. */
  while (out.length > 1 && out[out.length - 1].every((c) => c === "")) out.pop();
  return out;
}

/** Write `block` into the grid at (row, col), growing rows and columns to fit. */
export function pasteIntoGrid(grid: SheetGrid, row: number, col: number, block: string[][]): SheetGrid {
  const neededCols = Math.max(grid.headers.length, col + Math.max(...block.map((r) => r.length)));
  const neededRows = Math.max(grid.rows.length, row + block.length);

  const headers = Array.from({ length: neededCols }, (_, c) => grid.headers[c] ?? `Column ${c + 1}`);
  const rows = Array.from({ length: neededRows }, (_, r) =>
    Array.from({ length: neededCols }, (_, c) => grid.rows[r]?.[c] ?? ""),
  );

  block.forEach((line, r) => line.forEach((value, c) => { rows[row + r][col + c] = value; }));
  return { headers, rows };
}

const CELL =
  "w-full min-w-[110px] rounded-md border border-transparent bg-transparent px-2 py-1 text-xs text-slate-800 outline-none transition-colors hover:border-slate-200 focus:border-indigo-600 focus:bg-white dark:text-dark-text dark:hover:border-dark-border2 dark:focus:border-dark-accent dark:focus:bg-dark-bg2";

export function TaskSheetGrid({
  grid,
  onChange,
  title = "Sheet view",
  subtitle = "Paste a block straight from Google Sheets or Excel — rows and columns fit themselves.",
}: {
  grid: SheetGrid;
  onChange: (next: SheetGrid) => void;
  title?: string;
  subtitle?: string;
}) {
  /* Shown after a paste so it is obvious something landed, and how much. */
  const [note, setNote] = useState("");

  const setCell = (r: number, c: number, value: string) =>
    onChange({ ...grid, rows: grid.rows.map((row, ri) => (ri === r ? row.map((cell, ci) => (ci === c ? value : cell)) : row)) });

  const setHeader = (c: number, value: string) =>
    onChange({ ...grid, headers: grid.headers.map((h, ci) => (ci === c ? value : h)) });

  const addRow = () => onChange({ ...grid, rows: [...grid.rows, grid.headers.map(() => "")] });

  const addColumn = () =>
    onChange({
      headers: [...grid.headers, `Column ${grid.headers.length + 1}`],
      rows: grid.rows.map((row) => [...row, ""]),
    });

  const removeRow = (r: number) =>
    onChange({ ...grid, rows: grid.rows.length > 1 ? grid.rows.filter((_, ri) => ri !== r) : grid.rows });

  const removeColumn = (c: number) => {
    if (grid.headers.length <= 1) return;
    onChange({
      headers: grid.headers.filter((_, ci) => ci !== c),
      rows: grid.rows.map((row) => row.filter((_, ci) => ci !== c)),
    });
  };

  /* One handler for the whole grid: a paste carrying no tab and no newline is
     an ordinary single-cell paste and is left to the browser. */
  const handlePaste = (event: React.ClipboardEvent, r: number, c: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text || (!text.includes("\t") && !text.includes("\n"))) return;
    event.preventDefault();
    const block = parseClipboardTable(text);
    onChange(pasteIntoGrid(grid, r, c, block));
    setNote(`Pasted ${block.length} row${block.length === 1 ? "" : "s"} × ${Math.max(...block.map((x) => x.length))} column${Math.max(...block.map((x) => x.length)) === 1 ? "" : "s"}`);
    window.setTimeout(() => setNote(""), 2600);
  };

  /* Pasting onto a header writes the header row and everything under it. */
  const handleHeaderPaste = (event: React.ClipboardEvent, c: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text || (!text.includes("\t") && !text.includes("\n"))) return;
    event.preventDefault();
    const block = parseClipboardTable(text);
    const [head, ...body] = block;
    const widened = pasteIntoGrid(grid, 0, c, body.length ? body : [grid.headers.map(() => "")]);
    const headers = widened.headers.map((h, ci) => (ci >= c && head[ci - c] !== undefined ? head[ci - c] : h));
    onChange({ headers, rows: body.length ? widened.rows : grid.rows });
    setNote(`Pasted ${head.length} column${head.length === 1 ? "" : "s"} with headings`);
    window.setTimeout(() => setNote(""), 2600);
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-dark-border2 dark:bg-dark-bg3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-dark-text">
            <Sheet className="h-3.5 w-3.5 text-indigo-600 dark:text-dark-accent" />
            {title}
          </h3>
          <p className="text-[10px] font-medium text-slate-500 dark:text-dark-text3">{subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          {note && (
            <span className="rounded-md bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
              {note}
            </span>
          )}
          <span className="text-[10px] font-medium tabular-nums text-slate-400 dark:text-dark-text3">
            {grid.rows.length} × {grid.headers.length}
          </span>
          <button
            type="button"
            onClick={addColumn}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-600 dark:border-dark-border2 dark:bg-dark-bg2 dark:text-dark-text2"
          >
            <Plus className="h-3 w-3" /> Column
          </button>
          <button
            type="button"
            onClick={addRow}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/20 dark:bg-indigo-500/10 dark:text-indigo-300"
          >
            <Plus className="h-3 w-3" /> Row
          </button>
        </div>
      </div>

      <div className="max-h-[420px] overflow-auto rounded-xl border border-slate-200 dark:border-dark-border2">
        <ColorableTable id="TaskSheetGrid-1"><table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-dark-bg2">
            <tr>
              <th className="w-10 border-b border-r border-dark-border px-2 py-2 text-center text-[10px] font-semibold uppercase text-slate-400 dark:text-dark-text3">
                #
              </th>
              {grid.headers.map((header, c) => (
                <th key={c} className="group/col border-b border-dark-border px-2 py-1.5">
                  <div className="flex items-center gap-1">
                    <input
                      value={header}
                      onChange={(e) => setHeader(c, e.target.value)}
                      onPaste={(e) => handleHeaderPaste(e, c)}
                      aria-label={`Column ${c + 1} heading`}
                      className="w-full min-w-[110px] rounded-md border border-transparent bg-transparent px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-600 outline-none hover:border-slate-200 focus:border-indigo-600 focus:bg-white dark:text-dark-text2 dark:hover:border-dark-border2 dark:focus:border-dark-accent dark:focus:bg-dark-bg2"
                    />
                    <button
                      type="button"
                      onClick={() => removeColumn(c)}
                      title="Remove this column"
                      aria-label={`Remove column ${header || c + 1}`}
                      className="shrink-0 text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover/col:opacity-100 dark:text-dark-text3"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((row, r) => (
              <tr key={r} className="group/row border-b border-dark-border/50 last:border-0">
                <td className="border-r border-dark-border/50 px-1 py-1 text-center">
                  <span className="text-[10px] tabular-nums text-slate-400 group-hover/row:hidden dark:text-dark-text3">{r + 1}</span>
                  <button
                    type="button"
                    onClick={() => removeRow(r)}
                    title="Remove this row"
                    aria-label={`Remove row ${r + 1}`}
                    className="mx-auto hidden text-slate-300 hover:text-rose-500 group-hover/row:block dark:text-dark-text3"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </td>
                {grid.headers.map((_, c) => (
                  <td key={c} className="px-1 py-0.5">
                    <input
                      value={row[c] ?? ""}
                      onChange={(e) => setCell(r, c, e.target.value)}
                      onPaste={(e) => handlePaste(e, r, c)}
                      aria-label={`Row ${r + 1}, ${grid.headers[c] || `column ${c + 1}`}`}
                      className={CELL}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table></ColorableTable>
      </div>
    </div>
  );
}
