import ColorableTable from "../../table/ColorableTable";
import { useEffect, useRef } from "react";
import { CheckCircle2 } from "lucide-react";
import { PanelColumnControls as PC } from "../../panelColumns/PanelColumnControls";
import { RowMenu } from "../../task_management/RowMenu";
import { PRODUCT_TABLE_HEADER_PILL } from "../../ProductTableChrome";
import { GROUP, SHEET_COLUMNS, LONG_COLUMNS, PRIORITY_COLOR } from "../config";
import { Glance, countdownOf } from "../customize/Glance";
import { titleOf, codeOf, groupOf, statusOf, isLate, stop, tone } from "../helpers";
import { ToolPath, PriorityCell } from "./cells";
import { ViewProps } from "./types";

export function AuditSheet({ rows, canEdit, people, save, menuFor, open, openId, selected, onSelect }: ViewProps & {
  openId: number | null; selected: Set<number>; onSelect: (next: Set<number>) => void;
}) {
  const all = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const some = rows.some((r) => selected.has(r.id));
  const head = useRef<HTMLInputElement>(null);
  useEffect(() => { if (head.current) head.current.indeterminate = some && !all; }, [some, all]);
  const toggle = (id: number) => { const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); onSelect(next); };
  return (
    <div className="tm-htable">
      <ColorableTable id="AuditPage-1"><table>
        <thead>
          <tr>
            <th className="ck"><input ref={head} type="checkbox" checked={all} aria-label="Select all checks"
              onChange={() => onSelect(all ? new Set() : new Set(rows.map((r) => r.id)))} /></th>
            <PC.Headers>{SHEET_COLUMNS.map((c) => <th key={c} scope="col" className={LONG_COLUMNS.has(c) ? "" : "c"}><span className={PRODUCT_TABLE_HEADER_PILL}>{c}</span></th>)}</PC.Headers>
            <th className="w-10"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item, index) => (
            <tr key={item.id} className={`tm-row-click ${selected.has(item.id) || openId === item.id ? "sel" : ""} ${statusOf(item) === "passed" ? "is-done" : ""}`} style={tone(GROUP[groupOf(item)].color, "--g")} data-g="" data-late={isLate(item) ? "" : undefined} onClick={() => open(item.id)}>
              <td className="ck" onClick={stop}><input type="checkbox" checked={selected.has(item.id)} aria-label={`Select ${codeOf(item)}`} onChange={() => toggle(item.id)} /></td>
              <PC.Cells rowId={item.id} sortValues={[codeOf(item), item.data.main_category ?? "", item.data.subcategory ?? "", titleOf(item),
                item.data.tool ?? "", item.data.meaning ?? "", item.data.pass_criteria ?? "", item.data.priority ?? ""]}>
                <td className="c"><span className="tm-mono tm-hid">{codeOf(item)}</span></td>
                <td className="c"><span className="tm-gchip" style={tone(GROUP[groupOf(item)].color)}>{item.data.main_category || GROUP[groupOf(item)].label}</span></td>
                <td className="c">{item.data.subcategory || <span className="tm-dchip empty">Not set</span>}</td>
                <td className="tm-hlong strong" title={titleOf(item)}><span className="tm-clamp">{titleOf(item)}</span><Glance row due={countdownOf(item.data.next_check, statusOf(item) === "passed")}
                  light={item.data.priority ? { text: item.data.priority, color: PRIORITY_COLOR[item.data.priority] ?? "#A0A3B1" } : null} /></td>
                <td className="tm-hlong"><ToolPath text={item.data.tool} /></td>
                <td className="tm-hlong" title={item.data.meaning}>{item.data.meaning ? <span className="tm-hbox"><span className="tm-clamp">{item.data.meaning}</span></span> : <span className="tm-muted">—</span>}</td>
                <td className="tm-hlong" title={item.data.pass_criteria}>{item.data.pass_criteria ? <span className="tm-hbox pass"><CheckCircle2 size={13} aria-hidden /><span className="tm-clamp">{item.data.pass_criteria}</span></span> : <span className="tm-muted">—</span>}</td>
                <td className="c tm-pcell" onClick={stop}><PriorityCell value={item.data.priority ?? ""} canEdit={canEdit} onPick={(p) => void save(item, "priority", p)} /></td>
              </PC.Cells>
              <td className="w-10" onClick={stop}><RowMenu items={menuFor(item)} label={`Actions for ${codeOf(item)}`} /></td>
            </tr>
          ))}
        </tbody>
      </table></ColorableTable>
    </div>
  );
}

// ---------------------------------------------------------------- Grouping
/** Template E's grouping: one folding section per audit category. */
