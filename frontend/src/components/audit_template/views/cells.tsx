import { CalendarDays, ChevronDown, Flag } from "lucide-react";
import { ChoiceMenu } from "../../task_management/ui";
import { shortDate } from "../../task_management/model";
import { Item, Status } from "../types";
import { PRIORITIES, PRIORITY_COLOR, STATUS_KEYS, STATUS, GroupKey, GROUP } from "../config";
import { statusOf, progressOf, isLate, tone } from "../helpers";

export function PriorityPill({ value, caret = false }: { value: string; caret?: boolean }) {
  if (!value) return <span className={caret ? "tm-dchip empty" : "tm-muted"}>{caret ? "Set priority" : "—"}</span>;
  return <span className="tm-ppill" style={tone(PRIORITY_COLOR[value] ?? "#A0A3B1")}><Flag size={12} aria-hidden />{value}{caret && <ChevronDown size={12} className="tm-pcaret" aria-hidden />}</span>;
}
/** "A → B → C" paths from the sheet as a small breadcrumb of steps. */
export function ToolPath({ text }: { text?: string }) {
  if (!text) return <span className="tm-muted">—</span>;
  const steps = text.split(/\s*(?:→|->)\s*/).filter(Boolean);
  return <span className="tm-tpath" title={text}>{steps.map((step, i) => <span key={i} className="tm-tstep">{step}</span>)}</span>;
}
export function StatusPill({ status }: { status: Status }) {
  const s = STATUS[status];
  return <span className="tm-spill" style={tone(s.color)}><s.Icon size={13} aria-hidden />{s.label}</span>;
}
export function GroupChip({ group }: { group: GroupKey }) {
  const g = GROUP[group];
  return <span className="tm-gchip" style={tone(g.color)} title={g.label}><g.Icon size={13} aria-hidden />{g.label.split(" ")[0]}</span>;
}
export function Progress({ item }: { item: Item }) {
  const value = progressOf(item);
  return <span className="tm-hprogw" title={`${value}% done`}><span className="tm-hprog"><span style={{ width: `${value}%`, ...tone(STATUS[statusOf(item)].color) }} /></span><small>{value}%</small></span>;
}
export function PriorityCell({ value, canEdit, onPick }: { value: string; canEdit: boolean; onPick: (value: string) => void }) {
  if (!canEdit) return <PriorityPill value={value} />;
  return <ChoiceMenu label="Priority" value={value} options={PRIORITIES as readonly string[]} onPick={onPick} render={(p) => <PriorityPill value={p} caret />} />;
}
export function StatusCell({ status, canEdit, onPick }: { status: Status; canEdit: boolean; onPick: (value: Status) => void }) {
  if (!canEdit) return <StatusPill status={status} />;
  return <ChoiceMenu label="Status" value={status} options={STATUS_KEYS} onPick={onPick} render={(s) => <StatusPill status={s} />} />;
}
/** Last / next check as a small chip: the date with a calendar icon, red when overdue, "Not set" when empty. */
export function DateChip({ value, late = false, label }: { value?: string; late?: boolean; label: string }) {
  if (!value) return <span className="tm-dchip empty" title={`No ${label.toLowerCase()} yet`}>Not set</span>;
  return (
    <span className={`tm-dchip ${late ? "late" : ""}`} title={late ? `${label}: ${value} (overdue)` : `${label}: ${value}`}>
      <CalendarDays size={12} aria-hidden />{shortDate(value)}
    </span>
  );
}
export function NextCheck({ item }: { item: Item }) {
  return <DateChip value={item.data.next_check} late={isLate(item)} label="Next check" />;
}
