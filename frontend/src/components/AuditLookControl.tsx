import { useEffect, useState } from "react";
import { AlignLeft, Link2, ListChecks, Paintbrush, Plus, ShieldCheck, Sheet, SlidersHorizontal, SquareKanban, Users } from "lucide-react";
import { AuditCustomizeModal } from "./audit_template/customize/AuditCustomizeModal";
import { normalize, type TaskDesign } from "./task_template/design/design";
import { StepsProgress, SubtaskIcon, ViewSwitch } from "./task_management/ui";
import { Glance, countdownOf } from "./audit_template/customize/Glance";
import { PRODUCT_TABLE_HEADER_PILL } from "./ProductTableChrome";
import { saveMasterShared } from "../lib/masterShared";
import { setAuditDraft, useAuditDesign } from "../lib/auditDesign";

/**
 * Audit Template › Customize: the Audit Template's own editor (audit_template/customize), built like Task Template's but separate from it,
 * saving to the Audit Template's own shared design, which every page linked to it shows. Task Template and Task Management are not touched.
 */

/** days: from today (a negative number is late); the card shows it as the date chip and, when Customize turns it on, as the countdown. */
type Card = { title: string; group: string; groupColor: string; priority: string; days: number; pct: number; next?: string; steps?: [number, number]; tag?: string; code: string; note?: boolean };
const dateIn = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d; };
const isoIn = (days: number) => { const d = dateIn(days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const shortIn = (days: number) => dateIn(days).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const PRIORITY: Record<string, string> = { Critical: "#E2445C", High: "#FDAB3D", Medium: "#579BFC", Low: "#A0A3B1" };
type SheetRow = { title: string; group: string; groupColor: string; status: string; priority: string; days: number; selected?: boolean };
const SHEET_GROUPS: { status: string; color: string; rows: SheetRow[] }[] = [
  { status: "Error", color: "#E5484D", rows: [
    { title: "Account is suspended", group: "Account", groupColor: "#7C5CFF", status: "Error", priority: "Critical", days: -2, selected: true },
    { title: "Products are disapproved", group: "Products", groupColor: "#0AA5A0", status: "Error", priority: "High", days: 0 }] },
  { status: "Not checked", color: "#8A93A3", rows: [
    { title: "Shipping is incomplete", group: "Shipping", groupColor: "#00A0E0", status: "Not checked", priority: "High", days: 1 },
    { title: "Feed is submitted", group: "Feed", groupColor: "#F5A524", status: "Not checked", priority: "Low", days: 4 }] },
  { status: "Passed", color: "#17A34A", rows: [
    { title: "Policies are listed", group: "Account", groupColor: "#7C5CFF", status: "Passed", priority: "Medium", days: 20 },
    { title: "Returns policy is set", group: "Shipping", groupColor: "#00A0E0", status: "Passed", priority: "Medium", days: 22 }] },
];
const COLUMNS: { title: string; color: string; cards: Card[] }[] = [
  { title: "Error", color: "#E5484D", cards: [
    { title: "Account is suspended", group: "Account", groupColor: "#7C5CFF", priority: "Critical", days: -2, code: "GMC-014", note: true, pct: 20, next: "Appeal the suspension", steps: [1, 4], tag: "urgent" },
    { title: "Products are disapproved", group: "Products", groupColor: "#0AA5A0", priority: "High", days: 0, code: "GMC-021", pct: 40, next: "Fix the image sizes", steps: [2, 5], tag: "feed" },
    { title: "Checkout page is not working", group: "Website", groupColor: "#3B82F6", priority: "High", days: 2, code: "WEB-007", pct: 0, next: "Test a payment", steps: [0, 3] },
    { title: "Feed has missing prices", group: "Feed", groupColor: "#F5A524", priority: "Medium", days: 5, code: "FED-003", pct: 10, next: "Re-sync the sheet", steps: [0, 2] }] },
  { title: "Not checked", color: "#8A93A3", cards: [
    { title: "Shipping is incomplete", group: "Shipping", groupColor: "#00A0E0", priority: "High", days: 1, code: "SHP-005", note: true, pct: 0, next: "Add the rates", steps: [0, 3], tag: "rates" },
    { title: "Feed is submitted", group: "Feed", groupColor: "#F5A524", priority: "Low", days: 4, code: "FED-009", pct: 0, next: "Open the feed list", steps: [0, 2] },
    { title: "Contact details are shown", group: "Website", groupColor: "#3B82F6", priority: "Medium", days: 6, code: "WEB-011", pct: 0, steps: [0, 1] },
    { title: "Sale prices match the site", group: "Products", groupColor: "#0AA5A0", priority: "Low", days: 12, code: "PRD-018", pct: 0 }] },
  { title: "Passed", color: "#17A34A", cards: [
    { title: "Policies are listed", group: "Account", groupColor: "#7C5CFF", priority: "Medium", days: 20, code: "ACC-002", note: true, pct: 100, steps: [3, 3] },
    { title: "Returns policy is set", group: "Shipping", groupColor: "#00A0E0", priority: "Medium", days: 22, code: "SHP-001", pct: 100, steps: [2, 2] },
    { title: "Business address is verified", group: "Account", groupColor: "#7C5CFF", priority: "Low", days: 30, code: "ACC-006", pct: 100 }] },
];
const colour = (value: string) => ({ ["--c" as string]: value, ["--g" as string]: value }) as React.CSSProperties;

/** The audit page in miniature (Page preview): its header, KPI tiles, category rail, toolbar and board, drawn by the audit's own classes
 *  inside the same framed 900 x 1040 sheet Task Template's Page preview uses, so every page look shows exactly as it will. */
function PagePreview() {
  const noop = () => undefined;
  const KPIS = [["Total audit checks", "24", "#64748B"], ["Error", "6", "#E5484D"], ["Not checked", "9", "#8A93A3"], ["Passed", "9", "#17A34A"], ["Warning", "3", "#F5A524"]];
  return <div className="td-page-preview"><div className="tm-e tm-page oh-head td-page-frame">
    <div className="tm-top">
      <div className="tm-phead">
        <div>
          <h1 className="tm-h1">Audit Template</h1>
          <p className="tm-lead tm-lead-pills">
            <span className="tm-lpill place"><ShieldCheck size={12} aria-hidden />Merchant Center</span>
            <span className="tm-lpill">Shared with child pages</span>
          </p>
        </div>
        <div className="tm-row">
          <ViewSwitch label="Audit page" value="checks" onChange={noop} options={[{ key: "checks", label: "Checks", icon: <ListChecks size={15} /> }, { key: "connection", label: "Connection", icon: <Link2 size={15} /> }]} />
          <button type="button" className="tm-btn ghost"><Paintbrush size={15} aria-hidden />Customize</button>
          <button type="button" className="tm-btn tm-cta"><Plus size={16} aria-hidden />New audit check</button>
        </div>
      </div>
    </div>
    <div className="tm-scroll">
      <div className="tm-hub">
        <div className="tm-hkpis" style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}>
          {KPIS.map(([label, value, color]) => (
            <div key={label} className={`tm-hk${label === "Total audit checks" ? " total" : ""}`} style={colour(color)}><span className="tm-hkl">{label}</span><div className="tm-hkv"><b>{value}</b></div></div>
          ))}
        </div>
        <div className="tm-hgrid">
          <aside className="tm-hleft"><nav className="tm-hcats" aria-label="Preview categories">
            {[["All checks", 24], ["Account", 6], ["Shipping", 5], ["Products", 7], ["Website", 4], ["Feed", 2]].map(([label, count], index) => <button key={label} type="button" className={index === 0 ? "on" : ""}><span>{label}</span><em>{count}</em></button>)}
          </nav></aside>
          <section className="tm-hmain">
            <div className="tm-htools">
              <ViewSwitch label="View" value="board" onChange={noop} options={[{ key: "sheet", label: "Sheet", icon: <Sheet size={15} /> }, { key: "board", label: "Board", icon: <SquareKanban size={15} /> }]} />
              <button type="button" className="tm-btn ghost sm"><SlidersHorizontal size={14} aria-hidden />Quick filters</button>
              <button type="button" className="tm-btn ghost sm">All status</button>
              <button type="button" className="tm-btn ghost sm">All priority</button>
            </div>
            <div className="tm-hbody"><Sample mode="board" tall bare /></div>
          </section>
        </div>
      </div>
    </div>
  </div></div>;
}

/** A small table / board in the audit's own classes; the page's marks on <html> restyle it as the draft changes. */
function Sample({ mode, tall = false, bare = false }: { mode: "sheet" | "board"; tall?: boolean; bare?: boolean }) {
  const noop = () => undefined;
  return <div className="tm-e td-audit-sample" style={{ padding: 8 }}>
    {/* The page's own controls, so the accent, tab style and toolbar settings show: the Sheet / Board switch, a filter and the main button. */}
    {!bare && <div className="tm-htools" style={{ padding: "0 0 8px", border: 0, alignItems: "flex-start" }}>
      <ViewSwitch label="View" value={mode} onChange={noop} options={[{ key: "sheet", label: "Sheet", icon: <Sheet size={15} /> }, { key: "board", label: "Board", icon: <SquareKanban size={15} /> }]} />
      <button type="button" className="tm-btn ghost sm"><SlidersHorizontal size={14} aria-hidden />Quick filters</button>
      <span className="flex-1" />
      <button type="button" className="tm-btn tm-cta sm" style={{ marginBottom: 12 }}><Plus size={14} aria-hidden />New audit check</button>
    </div>}
    {mode === "sheet"
      ? <div className="tm-sheet tm-mainsheet au-sheet"><table className="w-full">
        <thead><tr><th scope="col" className="ck" />{["Check", "Category", "Status"].map(label => <th key={label} scope="col"><span className={PRODUCT_TABLE_HEADER_PILL}>{label}</span></th>)}</tr></thead>
        <tbody>{SHEET_GROUPS.flatMap(group => [
          <tr key={`g:${group.status}`} className="tm-sgroup" style={colour(group.color)}><td colSpan={4}><span className="tm-glabel" style={colour(group.color)}>{group.status}</span> <span className="tm-n">{group.rows.length}</span></td></tr>,
          ...group.rows.map(row => <tr key={row.title} className={`tm-row-click${row.selected ? " sel" : ""}`} data-late={row.days < 0 && row.status !== "Passed" ? "" : undefined}>
            <td className="ck"><input type="checkbox" readOnly checked={Boolean(row.selected)} aria-label={`Select ${row.title}`} /></td>
            <td className="tw"><b>{row.title}</b><Glance row due={countdownOf(isoIn(row.days), row.status === "Passed")} light={{ text: row.priority, color: PRIORITY[row.priority] }} /></td>
            <td><span className="tm-gchip" style={colour(row.groupColor)}>{row.group}</span></td>
            <td><span className="tm-spill" style={colour(group.color)}>{row.status}</span></td>
          </tr>)])}</tbody>
      </table></div>
      : <div className="tm-kan tm-audit-board" style={{ display: "grid", gridAutoFlow: "column", gridAutoColumns: "var(--tm-board-column-width)", gap: 8, width: "100%", overflow: "hidden" }}>
        {[COLUMNS[0], COLUMNS[2]].map(column => <section key={column.title} className="tm-kcol" style={{ ...colour(column.color), width: "auto", minWidth: 0, maxWidth: "none", minHeight: tall ? 640 : 0, padding: 8, gap: 8 }}>
          <div className="tm-kh"><span className="tm-glabel" style={colour(column.color)}>{column.title}</span><span className="tm-n">{column.cards.length}</span></div>
          <div className="tm-kbody" style={{ padding: 0 }}>{(tall ? column.cards : column.cards.slice(0, 2)).map(card => <article key={card.title} className={`tm-kcard${column.title === "Passed" ? " is-done" : ""}`} data-late={column.title === "Error" || (card.days < 0 && column.title !== "Passed") ? "" : undefined}>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="tm-gchip" style={colour(card.groupColor)}>{card.group}</span>
              <span className="contents" data-field="priority"><span className="tm-ppill" style={colour(PRIORITY[card.priority])}>{card.priority}</span></span>
            </div>
            <div className="tm-ktitle">{card.title}<Glance due={countdownOf(isoIn(card.days), column.title === "Passed")} light={{ text: card.priority, color: PRIORITY[card.priority] }}
              next={card.next ?? null} steps={card.steps ? { done: card.steps[0], total: card.steps[1] } : null} /></div>
            <div className="tm-kmeta">
              <span className="contents" data-field="people"><span className="tm-emptyav" aria-hidden /></span>
              <span className={`tm-kd ${card.days < 0 && column.title !== "Passed" ? "tm-late" : ""}`} data-field="due">{shortIn(card.days)}</span>
              <span className="tm-hprog"><span style={{ width: `${card.pct}%`, ...colour(column.color) }} /></span>
            </div>
            <div className="tm-kcchips">
              <span className="tm-kchip muted" data-field="marks" title={`ID ${card.code}`}>{card.code}</span>
              {card.note && <span className="tm-kchip icon" data-field="marks" title="Has a description"><AlignLeft size={13} aria-label="Has a description" /></span>}
              {card.tag && <span className="contents" data-field="tags"><span className="oh-ktag">{card.tag}</span></span>}
            </div>
            {card.steps && card.steps[1] > 0 && <div className="tm-ksubs"><SubtaskIcon size={13} />{card.steps[1]} {card.steps[1] === 1 ? "subtask" : "subtasks"}<span className="flex-1" /><StepsProgress done={card.steps[0]} total={card.steps[1]} /></div>}
          </article>)}</div>
        </section>)}
      </div>}
  </div>;
}


export function AuditLookControl({ canEdit: canEditHere }: { canEdit?: boolean } = {}) {
  const { design, canEdit: canEditShared, loaded } = useAuditDesign();
  const [draft, setDraft] = useState<TaskDesign | null>(null);
  const [comparing, setComparing] = useState(false);
  // The page already knows whether this person may edit the audit; the server checks again when saving.
  const canEdit = canEditHere ?? canEditShared;
  // While the editor is open the audit pages show the draft (or the saved design while Compare is held).
  useEffect(() => { setAuditDraft(draft && !comparing ? draft : null); }, [draft, comparing]);
  useEffect(() => () => setAuditDraft(null), []);
  if (!loaded) return null;
  if (!canEdit) return <span className="tm-lpill" title="Only Audit Template editors can change the shared look"><Users size={12} aria-hidden />Shared look (view only)</span>;
  return <>
    <button type="button" onClick={() => setDraft(design)} aria-haspopup="dialog" title="Customize the design of the Audit Template and every page linked to it"
      className="tm-btn ghost"><Paintbrush size={15} aria-hidden />Customize</button>
    {draft && <AuditCustomizeModal pagePreview={<PagePreview />}
      draft={draft} published={design} canPublish={canEdit} ready={loaded} updatedBy={null} updatedAt={null} onDraft={setDraft} onCompare={setComparing}
      onClose={() => { setComparing(false); setDraft(null); }}
      preview={mode => <Sample mode={mode} />}
      onPublish={async next => { await saveMasterShared("audit.look", normalize(next)); setComparing(false); setDraft(null); }} />}
  </>;
}
