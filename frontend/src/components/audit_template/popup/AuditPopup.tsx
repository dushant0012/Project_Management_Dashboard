import { useState, type ReactNode } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Hash, Layers, ListChecks, ListPlus, Plus, ShieldCheck, User } from "lucide-react";
import { RowMenu, type MenuItem } from "../../task_management/RowMenu";
import { Avatar, PersonMenu } from "../../task_management/ui";
import { WorkPopup } from "../../task_management/popup/WorkPopup";
import { ChecklistTab, TagsTab } from "../../task_management/popup/parts";
import { CommitInput, Field, NotesBox, TitleInput } from "../../task_management/popup/TaskPopup";
import { AddBlockPanel, PanelButtons, TabsPanel, useBlockLayout, useLayoutTabs } from "../../task_management/popup/blocks";
import { newClientId, timeAgo, type ChecklistItem } from "../../task_management/model";
import { AuditField, Item } from "../types";
import { PRIORITY_COLOR, STATUS, GROUP, AuditBlock, AUDIT_BLOCKS, AUDIT_CATALOG, DETAIL_FIELD } from "../config";
import { tagsOf, subtasksOf, titleOf, codeOf, statusOf, groupOf, localToday, isLate, toolSteps, utc, tone } from "../helpers";
import { Progress, PriorityCell, StatusCell } from "../views/cells";
import { useHistory } from "../hooks/useHistory";

export function AuditPopup({ item, label, fields, canEdit, rows, people, allTags, save, onOpen, onFixTask, menu }: {
  item: Item; label: string; fields: AuditField[]; canEdit: boolean; rows: Item[]; people: string[]; allTags: string[];
  save: (item: Item, field: string, value: string) => Promise<boolean>; onOpen: (id: number | null) => void;
  onFixTask: (item: Item) => Promise<void>; menu: MenuItem[];
}) {
  const layout = useBlockLayout(AUDIT_CATALOG);
  const { tabs: tabItems, inOverview } = useLayoutTabs(layout.layout);
  const [tab, setTab] = useState<AuditBlock>("overview");
  const [panel, setPanel] = useState<"tabs" | "add" | null>(null);
  const [fixing, setFixing] = useState(false);
  const subtasks = subtasksOf(item);
  const tags = tagsOf(item);
  const steps = toolSteps(item);
  const status = statusOf(item);
  const index = rows.findIndex((row) => row.id === item.id);
  const history = useHistory(item.id, item.updated_at);
  const setSubtasks = (next: ChecklistItem[]) => void save(item, "subtasks", JSON.stringify(next));
  const setTags = (next: string[]) => void save(item, "tags", JSON.stringify(next));
  const stepsAsSubtasks = () => setSubtasks([...subtasks, ...steps.map((text) => ({ id: newClientId("s"), text: text.slice(0, 500), done: false }))]);
  const textFields = fields.filter((f) => f.kind === "text");
  const labelOf = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  // A detail block someone added (as a tab or inside Overview) shows its field there; otherwise Overview shows it.
  const added = (id: AuditBlock) => layout.layout.some((it) => it.id === id && !it.hidden);
  const edited = item.updated_by && item.updated_by !== "seed" && item.updated_by !== "sheet import";
  const activeTab = tabItems.some((t) => t.id === tab) ? tab : "overview";

  const whereSteps = steps.length > 0 && (
    <div className="tm-awsteps">
      <div className="tm-sh"><b>Steps</b><span className="tm-muted text-[12.5px]">Follow these in order</span>
        {canEdit && !subtasks.length && <button type="button" className="tm-btn ghost sm ml-auto" onClick={() => { stepsAsSubtasks(); setTab("subtasks"); }}><ListPlus size={14} aria-hidden />Add as subtasks</button>}
      </div>
      <ol className="tm-nsteps">{steps.map((x, j) => <li key={`${j}-${x}`}><span>{j + 1}</span><p>{x}</p></li>)}</ol>
    </div>
  );
  const fieldBox = (key: string) => (
    <NotesBox key={key} title={labelOf(key)} label={labelOf(key)} value={item.data[key] ?? ""} disabled={!canEdit}
      placeholder={`Add ${labelOf(key).toLowerCase()}. Saves on its own.`} onSave={(v) => save(item, key, v)} />
  );

  const content = (id: AuditBlock): ReactNode => {
    switch (id) {
      case "overview":
        return (
          <div className="flex flex-col gap-5">
            <div className="tm-ntip"><b>How to use this check</b>
              <p>Follow the steps under <i>Where to look</i>, count what is listed under <i>What to count</i>, then switch the status.</p></div>
            <div className="tm-atiles">
              <div className="tm-atile" style={tone("#64748B", "--t")}><span>ID</span><b className="font-mono">{codeOf(item)}</b></div>
              <div className="tm-atile" style={tone(GROUP[groupOf(item)].color, "--t")}><span>Category</span><b>{item.data.subcategory || "—"}</b>
                <small>{GROUP[groupOf(item)].label}{item.data.main_category ? ` · ${item.data.main_category}` : ""}</small></div>
              <div className="tm-atile" style={tone(PRIORITY_COLOR[item.data.priority] ?? "#A0A3B1", "--t")}><span>Priority</span>
                <PriorityCell value={item.data.priority ?? ""} canEdit={canEdit} onPick={(p) => void save(item, "priority", p)} /></div>
              <div className="tm-atile" style={tone(STATUS[status].color, "--t")}><span>Status</span>
                <StatusCell status={status} canEdit={canEdit} onPick={(s) => void save(item, "status", s)} />
                <small><User size={12} aria-hidden />{item.data.owner || "No owner yet"}</small></div>
            </div>
            <div className="tm-fgrid2">
              <div className="tm-fcol">
                {textFields.map((f) => (
                  <Field key={f.key} icon={f.key === "code" ? <Hash size={15} /> : <Layers size={15} />} label={f.label}>
                    {f.key === "code"  // the ID is fixed once a check exists
                      ? <span className="tm-idchip" title="IDs can't be changed">{item.data.code || "—"}</span>
                      : <CommitInput label={f.label} value={item.data[f.key] ?? ""} disabled={!canEdit} placeholder="—" max={200} onSave={(v) => void save(item, f.key, v)} />}
                  </Field>
                ))}
                <Field icon={<ShieldCheck size={15} />} label="Last change">
                  <span className="tm-muted">{edited ? `${item.updated_by} · ${timeAgo(utc(item.updated_at))}` : "Original audit"}</span>
                </Field>
              </div>
              <div className="tm-fcol">
                <Field icon={<User size={15} />} label="Owner">
                  <PersonMenu value={item.data.owner || null} people={people} disabled={!canEdit} onPick={(name) => void save(item, "owner", name)} />
                </Field>
                <Field icon={<CalendarDays size={15} />} label="Last checked">
                  <input type="date" value={item.data.last_checked ?? ""} max={localToday()} disabled={!canEdit} aria-label="Last checked"
                    onChange={(e) => void save(item, "last_checked", e.target.value)} />
                </Field>
                <Field icon={<CalendarDays size={15} />} label="Next check">
                  <input type="date" value={item.data.next_check ?? ""} min={[localToday(), item.data.last_checked ?? ""].sort().pop()} max="2100-12-31" disabled={!canEdit} aria-label="Next check"
                    onChange={(e) => void save(item, "next_check", e.target.value)} />
                  {isLate(item) && <span className="tm-late text-[12px]">Overdue</span>}
                </Field>
                <Field icon={<ListChecks size={15} />} label="Progress"><Progress item={item} /></Field>
              </div>
            </div>
            <div className="tm-ov-anotes flex flex-col gap-5">
              {!added("where") && (whereSteps || item.data.tool) && <div className="flex flex-col gap-3">{whereSteps}{fieldBox("tool")}</div>}
            {!added("count") && fieldBox("meaning")}
            {!added("pass") && fieldBox("pass_criteria")}
            </div>
            {inOverview.map((it) => (
              <section key={it.id} className="tm-tsec">
                <div className="tm-tsech">{AUDIT_BLOCKS[it.id].icon}<b className="font-medium">{AUDIT_BLOCKS[it.id].label}</b></div>
                {content(it.id)}
              </section>
            ))}
          </div>
        );
      case "subtasks":
        return (
          <div className="flex flex-col gap-3">
            {canEdit && !subtasks.length && steps.length > 0 && (
              <div className="tm-ntip flex flex-wrap items-center gap-3"><span className="flex-1 text-[12.5px]">This check has {steps.length} steps under <i>Where to look</i>.</span>
                <button type="button" className="tm-btn ghost sm" onClick={stepsAsSubtasks}><ListPlus size={14} aria-hidden />Use them as subtasks</button></div>
            )}
            <ChecklistTab title="Subtasks" hint="Break this check into small steps" placeholder="Add a subtask, then Enter" items={subtasks} canEdit={canEdit}
              onToggle={(s) => setSubtasks(subtasks.map((x) => x.id === s.id ? { ...x, done: !x.done } : x))}
              onAdd={(text, id) => setSubtasks([...subtasks, { id: id || newClientId("s"), text, done: false }])}
              onRename={(s, text) => setSubtasks(subtasks.map((x) => x.id === s.id ? { ...x, text } : x))}
              onMove={(s, to) => { const rest = subtasks.filter((x) => x.id !== s.id); rest.splice(Math.max(0, to), 0, s); setSubtasks(rest); }}
              onDelete={(s) => setSubtasks(subtasks.filter((x) => x.id !== s.id))} />
          </div>
        );
      case "tags":
        return (
          <TagsTab max={60} tags={tags} suggestions={allTags} canEdit={canEdit}
            onAdd={(t) => { if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) setTags([...tags, t]); }}
            onRemove={(t) => setTags(tags.filter((x) => x !== t))} />
        );
      case "activity":
        if (history === null) return <div className="tm-empty" aria-busy="true">Loading activity…</div>;
        if (!history.length) return <div className="tm-empty">No changes yet. Every change to this check shows up here.</div>;
        return (
          <ol className="tm-timeline">
            {history.map((entry) => (
              <li key={entry.id}>
                <span className="tm-tdot" aria-hidden /><Avatar name={entry.actor || "Someone"} />
                <span className="tm-tbody"><span><b className="font-medium">{entry.actor || "Someone"}</b> {entry.body}</span></span>
                <small className="tm-muted whitespace-nowrap">{timeAgo(utc(entry.created_at))}</small>
              </li>
            ))}
          </ol>
        );
      case "where":
        return <div className="flex flex-col gap-3">{whereSteps}{fieldBox("tool")}</div>;
      default:
        return fieldBox(DETAIL_FIELD[id] ?? "check");
    }
  };

  return (
    <WorkPopup ariaLabel={`Audit check ${codeOf(item)}`} onClose={() => onOpen(null)}
      crumbs={<><ShieldCheck size={13} aria-hidden /><span>Audit</span><ChevronRight size={13} aria-hidden /><span>{item.data.subcategory || label}</span><ChevronRight size={13} aria-hidden /><span className="tm-mono">{codeOf(item)}</span></>}
      kind={<span className="tm-pillbtn"><ShieldCheck size={13} />Audit check</span>}
      title={<TitleInput key={item.id} value={titleOf(item)} disabled={!canEdit} max={1000} onSave={(text) => save(item, "check", text)} />}
      actions={<>
        {canEdit && <button type="button" className="tm-btn ghost sm" disabled={fixing}
          onClick={() => { setFixing(true); void onFixTask(item).finally(() => setFixing(false)); }}><ListPlus size={14} aria-hidden />{fixing ? "Creating…" : "Create fix task"}</button>}
        <span className="tm-navpair">
          <button type="button" className="tm-ibtn sm" aria-label="Previous check" title="Previous" disabled={index <= 0} onClick={() => onOpen(rows[index - 1].id)}><ChevronLeft size={16} /></button>
          <span className="tabular-nums">{index >= 0 ? `${index + 1} of ${rows.length}` : ""}</span>
          <button type="button" className="tm-ibtn sm" aria-label="Next check" title="Next" disabled={index < 0 || index >= rows.length - 1} onClick={() => onOpen(rows[index + 1].id)}><ChevronRight size={16} /></button>
        </span>
        <PanelButtons open={panel} setOpen={setPanel} />
        <RowMenu items={menu.filter((m) => !("label" in m) || (m.label !== "Open" && m.label !== "Create fix task"))} label="Check actions" alwaysVisible />
        {panel === "tabs" && <TabsPanel api={layout} onClose={() => setPanel(null)} />}
        {panel === "add" && <AddBlockPanel api={layout} onAdded={(id) => setTab(id)} onClose={() => setPanel(null)} />}
      </>}
      tabs={tabItems.map((it) => ({
        key: it.id, label: AUDIT_BLOCKS[it.id].label, icon: AUDIT_BLOCKS[it.id].icon,
        count: it.id === "subtasks" ? (subtasks.length ? `${subtasks.filter((s) => s.done).length}/${subtasks.length}` : undefined) : it.id === "tags" ? tags.length || undefined : undefined,
      }))}
      tabsEnd={<button type="button" data-panel-trigger className="tm-padd" aria-label="Add a block" title="Add a block" onClick={() => setPanel(panel === "add" ? null : "add")}><Plus size={15} /></button>}
      activeTab={activeTab} onTab={(key) => setTab(key as AuditBlock)}>
      {content(activeTab)}
    </WorkPopup>
  );
}
