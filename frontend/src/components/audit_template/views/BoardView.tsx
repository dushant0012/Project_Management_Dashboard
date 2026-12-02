import { useState } from "react";
import { AlignLeft, CalendarDays, ChevronsLeft, ChevronsRight } from "lucide-react";
import { RowMenu } from "../../task_management/RowMenu";
import { useCardDrag } from "../../task_management/TaskViews";
import { Avatar, StepsProgress, SubtaskIcon, TagChips } from "../../task_management/ui";
import { shortDate } from "../../task_management/model";
import { STATUSES, PRIORITY_COLOR } from "../config";
import { Glance, countdownOf } from "../customize/Glance";
import { tagsOf, subtasksOf, titleOf, codeOf, statusOf, groupOf, progressOf, isLate, stop, tone } from "../helpers";
import { PriorityPill, GroupChip } from "./cells";
import { ViewProps } from "./types";
import { AUDIT_COL_ORDER_KEY, AUDIT_COL_COLLAPSED_KEY, readList, writeList } from "../page/storage";

export function AuditBoard({ rows, canEdit, save, menuFor, open }: ViewProps) {
  const [over, setOver] = useState<string | null>(null);
  const { dragging, start } = useCardDrag({
    enabled: canEdit, onOver: setOver,
    onDrop: (key, id) => { const item = rows.find((r) => r.id === id); if (item && statusOf(item) !== key) void save(item, "status", key); },
  });
  const [order, setOrder] = useState<string[]>(() => readList(AUDIT_COL_ORDER_KEY));
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(readList(AUDIT_COL_COLLAPSED_KEY)));
  const [moving, setMoving] = useState<string | null>(null);
  const [colOver, setColOver] = useState<string | null>(null);
  const rank = (key: string) => { const i = order.indexOf(key); return i < 0 ? 99 : i; };
  const columns = [...STATUSES].sort((x, y) => rank(x.key) - rank(y.key));
  const moveColumn = (from: string, to: string) => {
    const keys = columns.map((c) => c.key as string);
    const a = keys.indexOf(from), b = keys.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    keys.splice(b, 0, keys.splice(a, 1)[0]);
    setOrder(keys);
    writeList(AUDIT_COL_ORDER_KEY, keys);
  };
  const toggleCollapsed = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    writeList(AUDIT_COL_COLLAPSED_KEY, [...next]);
    return next;
  });
  return (
    <div className="tm-kan tm-audit-board">
      {columns.map((s) => {
        const list = rows.filter((r) => statusOf(r) === s.key);
        if (collapsed.has(s.key)) {
          return (
            <button key={s.key} type="button" className="tm-kcol tm-kcol-min" style={tone(s.color)} onClick={() => toggleCollapsed(s.key)}
              data-col={canEdit ? s.key : undefined} title={`Expand ${s.label}`} aria-label={`Expand ${s.label} column (${list.length} checks)`}>
              <ChevronsRight size={14} aria-hidden />
              <span className="tm-kmin-label"><span className="tm-glabel" style={tone(s.color)}>{s.label}</span></span>
              <span className="tm-n">{list.length}</span>
            </button>
          );
        }
        return (
          <div key={s.key} data-col={canEdit ? s.key : undefined}
            className={`tm-kcol ${over === s.key ? "over" : ""} ${moving === s.key ? "moving" : ""} ${colOver === s.key && moving !== s.key ? "colover" : ""}`} style={tone(s.color)}
            onDragOver={moving ? (e) => { e.preventDefault(); setColOver(s.key); } : undefined}
            onDrop={moving ? (e) => { e.preventDefault(); moveColumn(moving, s.key); setMoving(null); setColOver(null); } : undefined}>
            <div className="tm-kh tm-kh-drag" draggable title="Drag to move this column"
              onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.key); setMoving(s.key); }}
              onDragEnd={() => { setMoving(null); setColOver(null); }}>
              <span className="tm-glabel" style={tone(s.color)}>{s.label}</span><span className="tm-n">{list.length}</span>
              <span className="flex-1" />
              <span className="tm-kh-acts">
                <button type="button" className="tm-ibtn sm" aria-label={`Collapse ${s.label} column`} title="Collapse column" onClick={() => toggleCollapsed(s.key)}><ChevronsLeft size={14} /></button>
              </span>
            </div>
            <div className="tm-kbody">
              {list.map((item) => {
                const subs = subtasksOf(item);
                return (
                  <article key={item.id} className={`tm-kcard ${dragging === item.id ? "drag" : ""} ${statusOf(item) === "passed" ? "is-done" : ""}`} data-late={isLate(item) ? "" : undefined} onPointerDown={(e) => start(e, item.id)}
                    onClick={() => open(item.id)} role="button" tabIndex={0} aria-label={`Open ${codeOf(item)}`}
                    onKeyDown={(e) => { if (e.key === "Enter") open(item.id); }}>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <GroupChip group={groupOf(item)} /><span className="contents" data-field="priority"><PriorityPill value={item.data.priority ?? ""} /></span>
                      <span className="flex-1" />
                      <span onClick={stop}><RowMenu items={menuFor(item)} label={`Actions for ${codeOf(item)}`} /></span>
                    </div>
                    <div className="tm-ktitle">{titleOf(item)}<Glance due={countdownOf(item.data.next_check, statusOf(item) === "passed")}
                      light={item.data.priority ? { text: item.data.priority, color: PRIORITY_COLOR[item.data.priority] ?? "#A0A3B1" } : null}
                      next={subs.find((x) => !x.done)?.text ?? null} steps={{ done: subs.filter((x) => x.done).length, total: subs.length }} /></div>
                    <div className="tm-kmeta">
                      <span className="contents" data-field="people">{item.data.owner ? <span title={item.data.owner}><Avatar name={item.data.owner} /></span> : <span className="tm-emptyav" title="No owner yet" aria-label="No owner yet" />}</span>
                      {item.data.next_check && <span className={`tm-kd ${isLate(item) ? "tm-late" : ""}`} data-field="due" title={isLate(item) ? "Overdue" : "Next check"}><CalendarDays size={13} aria-hidden />{shortDate(item.data.next_check)}</span>}
                      <span className="tm-hprog" title={`${progressOf(item)}% done${subs.length ? ` · ${subs.filter((x) => x.done).length}/${subs.length} subtasks` : ""}`}>
                        <span style={{ width: `${progressOf(item)}%`, ...tone(s.color) }} /></span>
                    </div>
                    <div className="tm-kcchips">
                      <span className="tm-kchip muted" data-field="marks" title={`ID ${codeOf(item)}`}>{codeOf(item)}</span>
                      {item.data.meaning && <span className="tm-kchip icon" data-field="marks" title="Has a description"><AlignLeft size={13} aria-label="Has a description" /></span>}
                      {tagsOf(item).length > 0 && <span className="contents" data-field="tags"><TagChips tags={tagsOf(item)} max={3} /></span>}
                    </div>
                    {subs.length > 0 && <div className="tm-ksubs"><SubtaskIcon size={13} />{subs.length} {subs.length === 1 ? "subtask" : "subtasks"}<span className="flex-1" /><StepsProgress done={subs.filter((x) => x.done).length} total={subs.length} /></div>}
                  </article>
                );
              })}
              {!list.length && <p className="tm-muted px-1 py-4 text-center text-[12px]">{canEdit ? "Drop a check here" : "No checks"}</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- pop-up
