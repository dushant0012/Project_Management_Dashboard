import { useEffect, useMemo, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { ClipboardList, Printer } from "lucide-react";
import { pickDeskApi, type Section, type Sheet, type SheetGroup, type SheetLine } from "../../lib/pickDeskApi";
import { formatLongDate, SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import { Modal } from "../panel/Modal";
import { BUTTON, BUTTON_PRIMARY, FIELD } from "./ui";
import "./PickSheet.css";

type Props = {
  /** Open on one section, or as the slip for one order. Nothing set = every section. */
  initial: { section?: Section; orderRef?: string };
  notify: (text: string, tone?: "info" | "error") => void;
  onClose: () => void;
};

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** Heading names for the rack and channel columns. Vendor pickups print the vendor code and Conf. #. */
function columnNames(group: SheetGroup) {
  if (group.section === "pickup") return { rack: "Vendor", chan: "Conf. #" };
  if (group.section) return { rack: "Rack", chan: "Channel" };
  return { rack: "Rack / Vendor", chan: "Channel / Conf. #" };
}

function Row({ line }: { line: SheetLine }) {
  const pickup = line.section === "pickup";
  return <tr>
    <td className="c-box"><span className="pd-box" aria-hidden /></td>
    <td className="c-rack"><span className="pd-rack pd-mono">{pickup ? line.vendor_code : line.rack}</span></td>
    <td className="pd-mono">{line.sku}{line.is_closeout && <span className="pd-tag">Closeout</span>}{line.removed_after_pick && <span className="pd-tag">Removed after pick</span>}</td>
    <td className="c-qty"><strong>{line.qty > 1 ? `×${line.qty}` : "1"}</strong></td>
    <td className="c-order pd-mono">{line.order_ref}</td>
    <td className="c-chan">{pickup ? (line.vendor_conf ? `Conf. ${line.vendor_conf}` : "") : line.channel}</td>
    <td className="c-notes"><div className="pd-line-note">{line.finished ? line.status_label : ""}</div></td>
  </tr>;
}

/** The sheet itself: black on white, the same markup on screen and on paper. */
function Paper({ sheet }: { sheet: Sheet }) {
  return <article className="pd-paper" aria-label="Printable pick sheet">
    <header className="pd-sheet-head">
      <h1>{sheet.title}</h1>
      <p>{formatLongDate(sheet.date)} · {plural(sheet.line_count, "line")} · {plural(sheet.order_count, "order")}</p>
    </header>
    {sheet.groups.map(g => {
      const names = columnNames(g);
      return <section key={g.key} className="pd-sheet-group">
        <h2>{g.label} <span>· {plural(g.lines.length, "line")}</span></h2>
        <table>
          <thead><tr>
            <th className="c-box"><span className="sr-only">Done</span></th><th className="c-rack">{names.rack}</th><th>SKU</th>
            <th className="c-qty">Qty</th><th className="c-order">Order #</th><th className="c-chan">{names.chan}</th><th className="c-notes">Notes / OOS</th>
          </tr></thead>
          <tbody>{g.lines.map(l => <Row key={l.id} line={l} />)}</tbody>
        </table>
      </section>;
    })}
    <footer className="pd-sheet-sign"><span>Picked by</span><span>Checked by</span><span>Time</span></footer>
  </article>;
}

/** The paper the picker carries. Print rules live in PickSheet.css; only the sheet prints. */
export default function PickSheet({ initial, notify, onClose }: Props) {
  const [section, setSection] = useState<Section | "">(initial.section || "");
  const [group, setGroup] = useState<"section" | "order">("section");
  const [includeFinished, setIncludeFinished] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printCopy, setPrintCopy] = useState(false);   // the print-only copy exists just while the browser prints
  const slip = !!initial.orderRef;

  useEffect(() => {
    const ctrl = new AbortController();
    setError(null);
    pickDeskApi.pickSheet({ section, group, order_ref: initial.orderRef, include_finished: includeFinished }, ctrl.signal)
      .then(setSheet)
      .catch(e => { if ((e as Error).name !== "AbortError") { setSheet(null); setError((e as Error).message); } });
    return () => ctrl.abort();
  }, [section, group, includeFinished, initial.orderRef]);

  const ids = useMemo(() => sheet?.groups.flatMap(g => g.lines.map(l => l.id)) ?? [], [sheet]);

  async function print() {
    if (!sheet || !ids.length) return;
    setPrinting(true);
    try { await pickDeskApi.markPrinted(ids, sheet.title); }
    catch { notify("The print could not be recorded in the history. Printing anyway.", "error"); }
    flushSync(() => setPrintCopy(true));   // put the paper in the DOM, then let the browser print it
    window.print();
    setPrintCopy(false);
    setPrinting(false);
  }

  const empty = !!sheet && sheet.line_count === 0;
  const select = `${FIELD} cursor-pointer`;
  return <>
    <Modal workspace formDialog busy={printing} width={1760} height="100%" onClose={onClose} ariaLabel={sheet?.title || "Pick sheet"}
      title={sheet?.title || "Pick sheet"}
      subtitle={sheet ? `${formatLongDate(sheet.date)} · ${plural(sheet.line_count, "line")} · ${plural(sheet.order_count, "order")}` : "Preparing the sheet…"}
      toolbar={<div className="flex flex-wrap items-center gap-2 pb-3">
        {!slip && <>
          <label className="sr-only" htmlFor="pd-sheet-section">Section</label>
          <select id="pd-sheet-section" value={section} onChange={e => setSection(e.target.value as Section | "")} className={select}>
            <option value="">All sections</option>
            {SECTION_ORDER.map(s => <option key={s} value={s}>{SECTION_META[s].label}</option>)}
          </select>
          <label className="sr-only" htmlFor="pd-sheet-group">Group by</label>
          <select id="pd-sheet-group" value={group} onChange={e => setGroup(e.target.value as "section" | "order")} className={select}>
            <option value="section">Group by section (rack order)</option>
            <option value="order">Group by order</option>
          </select>
        </>}
        <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 px-1 text-xs font-semibold text-dark-text2">
          <input type="checkbox" checked={!includeFinished} onChange={e => setIncludeFinished(!e.target.checked)} className="h-4 w-4 cursor-pointer accent-dark-accent" />
          Leave out finished lines
        </label>
        <button type="button" disabled={printing || !ids.length} onClick={() => void print()} className={`${BUTTON_PRIMARY} ml-auto`}>
          <Printer size={14} aria-hidden />{printing ? "Preparing…" : "Print"}</button>
      </div>}>
      <div className="min-h-full bg-dark-bg3/60 px-3 py-4 sm:px-6">
        <p className="mx-auto mb-3 max-w-[8.5in] text-xs leading-relaxed text-dark-text2">
          {slip ? "A slip for one order, to go with the pieces." : "The paper a picker carries to the racks."} Lines are in walking order. Tick each box as you pick, write any out-of-stock note on the line, and sign at the bottom. Each print is recorded, so you can tell which lines were on paper.
        </p>
        {error && <p role="alert" className="mx-auto mb-3 max-w-[8.5in] rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{error}</p>}
        {!sheet && !error && <p role="status" className="py-10 text-center text-xs text-dark-text2">Preparing the sheet…</p>}
        {empty && <div className="mx-auto flex max-w-[8.5in] flex-col items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-6 py-12 text-center">
          <ClipboardList size={26} aria-hidden className="text-dark-text3" />
          <p className="text-sm font-semibold">Nothing to print right now</p>
          <p className="max-w-md text-xs text-dark-text2">{includeFinished ? "There are no lines in this view." : "There are no open lines in this view. Finished lines are left out."}</p>
          {!includeFinished && <button type="button" onClick={() => setIncludeFinished(true)} className={BUTTON}>Include finished lines</button>}
        </div>}
        {sheet && !empty && <div className="overflow-x-auto pb-2"><Paper sheet={sheet} /></div>}
      </div>
    </Modal>
    {printCopy && sheet && createPortal(<div id="pd-print-root"><Paper sheet={sheet} /></div>, document.body)}
  </>;
}
