import { DropPanel } from "../components/task_management/DropPanel";
import ColorableTable from "../components/table/ColorableTable";
import { PanelTitle } from "../components/products/PanelTitle";
import { PopupApproval } from "../components/products/PanelApproval";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, CalendarDays, CheckCircle2, CircleCheck, Clock, Columns3, ExternalLink, LayoutGrid, Lock, Tag, LogOut, Plus, RefreshCw, Sheet, SlidersHorizontal, UserMinus, UserPlus, Users, X } from "lucide-react";
import { BoardAddButton, BoardEditButton } from "../components/task_management/BoardActionButtons";
import { DuplicateForm } from "../components/task_management/DuplicateForm";
import { RowMenu, type MenuItem } from "../components/task_management/RowMenu";
import { copyRecordValue, recordMenu, RecordDeleteDialog, RecordDuplicateDialog } from "../components/onboarding/RecordActions";
import { ListEditorDialog, listEntry, type ListEntry } from "../components/onboarding/ListEditorDialog";
import { OffboardingStepEditorDialog, offboardingStepEntry, type OffboardingStepEntry } from "../components/onboarding/OffboardingStepEditorDialog";
import { NONE_ROLE_GROUP, RoleEditorDialog, isNoneRoleFlag, roleEntry, type RoleEntry } from "../components/onboarding/RoleEditorDialog";
import { SYSTEM_FIELDS, SYSTEM_FLAGS, SYSTEM_SECTIONS, SystemEditorDialog, isSystemUrl, systemEntry, type SystemEntry } from "../components/onboarding/SystemEditorDialog";
import { OnboardingDetailsDialog } from "../components/onboarding/OnboardingDetailsDialog";
import { SettingEditorDialog, settingEntry, type SettingEntry } from "../components/onboarding/SettingEditorDialog";
import { TrackerDialog } from "../components/onboarding/TrackerDialog";
import { worksheetFlag } from "../components/onboarding/worksheetFlags";
import type { WorksheetData, WorksheetRowVersion } from "../components/onboarding/worksheetTypes";
import { CustomDateRangePicker } from "../components/ui/CustomDateRangePicker";
import { CustomDropdown, type DropdownOption } from "../components/ui/CustomDropdown";
import { NoticeToast, SearchBox, SubtaskChip, useNotice, ViewSwitch } from "../components/task_management/ui";
import { AddSubtaskButton, CardSubtasks, SubtaskAdder, SubtaskLine, checklist, useSubtaskSaving, type ChecklistItem } from "../components/task_template/views/checklist";
import { SignalsButton, useSignals } from "../components/task_template/views/signals";

type SignalStore = ReturnType<typeof useSignals>;
/** A person's or row's signals (light · flags · stage · tags), under the same key as its subtasks. */
function RowSignals({ name, signalKey, store, report }: { name: string; signalKey: string; store?: SignalStore; report: (error: string | null) => void }) {
  if (!store?.ready || !signalKey) return null;
  return <SignalsButton name={name} value={store.get(signalKey)} canEdit={store.canEdit} onChange={next => void store.change(signalKey, next).then(report)} />;
}
import PageLoader, { PageLoadError } from "../components/ui/PageLoader";
import { ApiError, request } from "../lib/api";
import { useNestedSubtabs, useWorkspaceSubtabs, type SubtabOption } from "../lib/workspaceSubtabs";
import "../components/task_management/template.css";
import "../components/ops_health/health.css";

const TRACKER_API = "/operations/onboarding-tracker";
function recordDetailPaths(key?: string | null, gid?: number) {
  if (!key) return {};
  const query = new URLSearchParams({ key });
  if (gid !== undefined) query.set("gid", String(gid));
  return { workPath: `${TRACKER_API}/records/work?${query}`, tagsPath: `${TRACKER_API}/records/tags?${query}` };
}
const SHEET_REFRESH_INTERVAL = 30_000;
const STATUS_STYLES = {
  onboarding: { label: "Onboarding", color: "#3B82F6", icon: UserPlus },
  active: { label: "Active", color: "#17A34A", icon: CircleCheck },
  offboarding: { label: "Offboarding", color: "#F5A524", icon: UserMinus },
  gone: { label: "Former", color: "#8A93A3", icon: LogOut },
};

interface AccessItem {
  id: string;
  name: string;
  state: string;
  category: string;
  owner: string;
  backup: string;
  sensitive: boolean;
  shared: boolean;
}

interface Person {
  id: string;
  sheet_id?: string;
  revision: string;
  name: string;
  email: string;
  type: string;
  roles: string[];
  start: string | null;
  end: string | null;
  status: string;
  manager: string;
  notes: string;
  group: string;
  items: AccessItem[];
}

interface TrackerData {
  people: Person[];
  roles: string[];
  types: string[];
  statuses: string[];
  groups: string[];
  source_url: string;
  can_edit: boolean;
}

function stageStyle(status: string) {
  return STATUS_STYLES[status.toLowerCase() as keyof typeof STATUS_STYLES] ?? { label: status, color: "#8A93A3", icon: Users };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The request failed. Try again.";
}

function useTrackerSheet<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);

  const load = useCallback(async (background = false) => {
    if (!background) {
      setLoading(true);
      setError("");
    }
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    try {
      const next = await request<T>(path, { signal: controller.signal, cache: "no-store" });
      if (!controller.signal.aborted) {
        setData(next);
        setError("");
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, [path]);

  useEffect(() => {
    void load();
    const refresh = () => { if (!document.hidden) void load(true); };
    const interval = window.setInterval(refresh, SHEET_REFRESH_INTERVAL);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      pending.current?.abort();
      pending.current = null;
    };
  }, [load]);

  function applyChange(update: (current: T) => T) {
    pending.current?.abort();
    pending.current = null;
    setLoading(false);
    setData(current => current === null ? null : update(current));
  }

  return { data, loading, error, load, applyChange };
}

const VIEWS = [
  { key: "sheet", label: "Sheet", icon: <Sheet size={15} aria-hidden /> },
  { key: "board", label: "Board", icon: <LayoutGrid size={15} aria-hidden /> },
] satisfies { key: "sheet" | "board"; label: string; icon: ReactNode }[];

const STATE_CLASSES: Record<string, string> = {
  Granted: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  Removed: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  Done: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  Requested: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
  "To do": "bg-dark-bg3 text-dark-text2",
  "Not needed": "bg-dark-bg3 text-dark-text2",
};

function fmtDate(date: string | null) {
  return date ? new Date(`${date}T00:00:00`).toLocaleDateString([], { month: "short", day: "numeric" }) : "—";
}

function isLeaving(person: Person) {
  return ["offboarding", "gone"].includes(person.status.toLowerCase());
}

function isComplete(item: AccessItem, leaving: boolean) {
  const state = item.state.toLowerCase();
  return (leaving ? ["removed", "done"] : ["granted", "not needed", "done"]).includes(state);
}

function accessProgress(person: Person) {
  const leaving = isLeaving(person);
  const items = leaving ? person.items.filter(item => item.state.toLowerCase() !== "not needed") : person.items;
  const completed = items.filter(item => isComplete(item, leaving)).length;
  return { completed, total: items.length, open: items.length - completed, label: leaving ? "removed" : "complete" };
}

function needsAttention(person: Person) {
  return accessProgress(person).open > 0 && (isLeaving(person) || (
    person.status.toLowerCase() === "onboarding" && person.start !== null &&
    new Date(`${person.start}T00:00:00`).getTime() < new Date().setHours(0, 0, 0, 0)
  ));
}

function matchesTab(person: Person, tab: string) {
  if (tab === "all") return true;
  if (tab === "open") return accessProgress(person).open > 0;
  return tab === `status:${person.status}`;
}

function StatusLabel({ status }: { status: string }) {
  const stage = stageStyle(status);
  return <span className="tm-glabel" style={{ "--c": stage.color } as CSSProperties}>{stage.label}</span>;
}

function PersonDate({ person }: { person: Person }) {
  const leaving = isLeaving(person);
  const label = leaving ? "Last day" : person.status.toLowerCase() === "active" ? "Since" : "Starts";
  return <span className="tm-kd"><CalendarDays size={13} aria-hidden />{label} {fmtDate(leaving ? person.end : person.start)}</span>;
}

function personSheetId(person: Person) {
  return person.sheet_id ?? (person.id.startsWith("sheet-row:") ? "" : person.id);
}

/* Subtasks on people: a plain checklist per person, saved in the dashboard (not the sheet) under the
   Person ID. Someone without a Person ID yet (an old sheet row) gets one when they are first saved. */
const SUBTASKS_API = `${TRACKER_API}/people-subtasks`;
type SavedSubtasks = { can_edit: boolean; items: Record<string, ChecklistItem[]> };
/** One person's subtasks for a card or row; null when they have no Person ID or the lists are not loaded. */
type PersonSubtasks = { list: ChecklistItem[]; canEdit: boolean; onChange: (next: ChecklistItem[]) => Promise<string | null> } | null;

type SubtaskStore = NonNullable<ReturnType<typeof useOnboardingSubtasks>>;
/** One item's subtasks (a person: their Person ID; a worksheet row: "ws:<tab>:<its ID>"). A failed save
 *  says why; a deleted subtask can be put back from the toast. Null without a key or before the lists load. */
function subtasksAt(store: SubtaskStore | null, key: string, show: ReturnType<typeof useNotice>["show"]): PersonSubtasks {
  if (!store || !key) return null;
  const list = store.lists[key] ?? [];
  const report = (problem: string | null) => { if (problem) show(problem, "error"); };
  return {
    list, canEdit: store.canEdit, onChange: next => {
      const gone = checklist.removed(list, next);
      const saved = store.change(key, next).then(problem => { report(problem); return problem; });
      if (gone) show("Subtask deleted", "ok", { label: "Undo", run: () => void store.change(key, checklist.restore(store.listsNow.current[key] ?? [], gone)).then(report) });
      return saved;
    },
  };
}

function useOnboardingSubtasks() {
  const [saved, setSaved] = useState<SavedSubtasks | null>(null);
  const [readAt, setReadAt] = useState<number | undefined>();
  const newest = useRef(0);
  const load = useCallback(async () => {
    const started = Date.now();
    try {
      const next = await request<SavedSubtasks>(SUBTASKS_API, { cache: "no-store" });
      if (started < newest.current) return; // an older read answered late
      newest.current = started;
      setSaved(next);
      setReadAt(started);
    } catch {
      // Without the lists the page simply shows no subtasks; the next read tries again.
    }
  }, []);
  useEffect(() => {
    void load();
    const refresh = () => { if (!document.hidden) void load(); };
    const interval = window.setInterval(refresh, SHEET_REFRESH_INTERVAL);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", refresh); };
  }, [load]);
  const { lists, change } = useSubtaskSaving(saved?.items, readAt, async (key, next) => {
    await request(SUBTASKS_API, { method: "PUT", body: JSON.stringify({ key, subtasks: next }) });
    void load(); // read back after the save
  });
  const listsNow = useRef(lists);
  listsNow.current = lists;
  return saved ? { lists, listsNow, canEdit: saved.can_edit, change } : null;
}

function PersonCard({ person, onOpen, onEdit, menu, subtasks, signals }: { person: Person; onOpen: () => void; onEdit?: () => void; menu: MenuItem[]; subtasks: PersonSubtasks; signals?: ReactNode }) {
  const { completed, total, open, label } = accessProgress(person);
  const [adding, setAdding] = useState(false);
  const canAdd = Boolean(subtasks?.canEdit);
  // The title leaves room for the hover buttons in the corner (edit, add subtask, ⋯).
  const room = ["pr-8", "pr-16", "pr-24"][(onEdit ? 1 : 0) + (canAdd ? 1 : 0)];

  return (
    <div className="tm-card-action-host relative">
      <article className="tm-kcard w-full" role="button" tabIndex={0} aria-label={`Open ${person.name}`} onClick={onOpen}
        onKeyDown={event => { if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) { event.preventDefault(); onOpen(); } }}>
        <div className={`flex w-full items-center justify-between gap-2 ${room}`}>
          <strong className="tm-ktitle tm-head-font min-w-0 break-words">{person.name}</strong>
          {needsAttention(person) && <AlertTriangle size={15} className="shrink-0 text-amber-600 dark:text-amber-400" aria-label="Needs attention" />}
        </div>
        <div className="tm-kmeta">
          {person.group && <StatusLabel status={person.status} />}
          <span className="tm-muted">{person.type}</span>
          <PersonDate person={person} />
          {signals}
        </div>
        {person.roles.length > 0 && (
          <div className="tm-ktags">
            {person.roles.map(role => <span key={role} className="tm-tag">{role}</span>)}
          </div>
        )}
        <div className="w-full border-t border-dark-border pt-2">
          <div className="flex justify-between gap-2 text-dark-text2">
            <span>{completed}/{total} {label}</span>
            {open > 0 && <span>{open} open</span>}
          </div>
          <div className="tm-mload mt-1.5" aria-hidden>
            <span style={{ width: `${total ? (completed / total) * 100 : 0}%` }} />
          </div>
        </div>
        {subtasks && <CardSubtasks list={subtasks.list} canEdit={subtasks.canEdit} onChange={subtasks.onChange} adding={adding} onAdding={setAdding} />}
      </article>
      <div className="tm-kc2-acts">
        {subtasks && canAdd && <AddSubtaskButton className="tm-kact" name={person.name} count={subtasks.list.length} onClick={() => setAdding(true)} />}
        {onEdit && <BoardEditButton label={`Edit ${person.name}`} onClick={onEdit} />}
        <RowMenu items={menu} label={`Actions for ${person.name}`} alwaysVisible align="end" followAnchor />
      </div>
    </div>
  );
}

function PeopleSheet({ people, onOpen, onEdit, menuFor, subtasksFor, signalsFor }: {
  signalsFor: (person: Person) => ReactNode;
  people: Person[]; onOpen: (id: string) => void; onEdit?: (person: Person) => void; menuFor: (person: Person) => MenuItem[]; subtasksFor: (person: Person) => PersonSubtasks;
}) {
  return (
    <div className="tm-htable">
      <ColorableTable id="Onboarding-people"><table aria-label="People">
        <thead>
          <tr>
            <th scope="col"><span className={HEADER_PILL}>Person</span></th>
            <th scope="col"><span className={HEADER_PILL}>Status</span></th>
            <th scope="col"><span className={HEADER_PILL}>Group</span></th>
            <th scope="col"><span className={HEADER_PILL}>Type</span></th>
            <th scope="col"><span className={HEADER_PILL}>Roles</span></th>
            <th scope="col"><span className={HEADER_PILL}>Date</span></th>
            <th scope="col"><span className={HEADER_PILL}>Access checklist</span></th>
            <th scope="col"><span className={HEADER_PILL}>Signals</span></th>
          </tr>
        </thead>
        <tbody>
          {people.map(person => <PersonRow key={person.id} person={person} onOpen={onOpen} onEdit={onEdit} menu={menuFor(person)} subtasks={subtasksFor(person)} signals={signalsFor(person)} />)}
        </tbody>
      </table></ColorableTable>
    </div>
  );
}

/** A person's Sheet row; the subtask chip after the name opens their subtasks as rows under it. */
function PersonRow({ person, onOpen, onEdit, menu, subtasks, signals }: { person: Person; onOpen: (id: string) => void; onEdit?: (person: Person) => void; menu: MenuItem[]; subtasks: PersonSubtasks; signals?: ReactNode }) {
  const { completed, total, label } = accessProgress(person);
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="tm-row-click" onClick={() => onOpen(person.id)}>
        <td className="tw">
          <div className="flex items-center gap-1">
            <button type="button" className="tm-link font-semibold" onClick={event => { event.stopPropagation(); onOpen(person.id); }}>{person.name}</button>
            {subtasks && <SubtaskChip count={subtasks.list.length} open={open} onToggle={() => setOpen(value => !value)} name={person.name} canAdd={subtasks.canEdit} />}
            {onEdit && <BoardEditButton className="tm-rowmenu" label={`Edit ${person.name}`} onClick={() => onEdit(person)} />}
            <RowMenu items={menu} label={`Actions for ${person.name}`} align="end" followAnchor />
          </div>
          {person.email && <div className="tm-muted">{person.email}</div>}
        </td>
        <td><StatusLabel status={person.status} /></td>
        <td>{person.group || "—"}</td>
        <td>{person.type}</td>
        <td>{person.roles.join(", ") || "—"}</td>
        <td><PersonDate person={person} /></td>
        <td>{completed}/{total} {label}</td>
        <td onClick={event => event.stopPropagation()}>{signals}</td>
      </tr>
      {open && subtasks?.list.map(sub => (
        <tr key={sub.id} className="tm-subrow tm-steprow"><td colSpan={8} className="oh-subcell"><SubtaskLine list={subtasks.list} sub={sub} canEdit={subtasks.canEdit} onChange={subtasks.onChange} /></td></tr>
      ))}
      {open && subtasks?.canEdit && (
        <tr className="tm-subrow tm-steprow"><td colSpan={8} className="oh-subcell"><SubtaskAdder list={subtasks.list} canEdit onChange={subtasks.onChange} autoFocus={!subtasks.list.length}
          onDismiss={() => { if (!subtasks.list.length) setOpen(false); }} /></td></tr>
      )}
    </>
  );
}

function PersonDetails({ person, subtasks, canEdit, onClose, onEdit }: {
  person: Person; subtasks: PersonSubtasks; canEdit: boolean; onClose: () => void; onEdit?: () => void;
}) {
  const { completed, total, label } = accessProgress(person);
  const leaving = isLeaving(person);
  const categories = new Map<string, AccessItem[]>();
  for (const item of person.items) {
    const category = leaving && item.category !== "Offboarding Steps" ? "Remove access" : item.category;
    const items = categories.get(category) ?? [];
    items.push(item);
    categories.set(category, items);
  }

  return (
    <OnboardingDetailsDialog section="People" name={person.name} id={personSheetId(person)} onClose={onClose}
      trackerPath={TRACKER_API} {...recordDetailPaths(personSheetId(person))} subtasks={subtasks} canEdit={canEdit}
      unavailableMessage={personSheetId(person) ? "The subtasks for this person are unavailable." : "Save this person once to assign a Person ID before adding record details."}
      actions={<>
        <PopupApproval kind="person" label="Person" />
        {onEdit && <BoardEditButton label={`Edit ${person.name}`} onClick={onEdit} />}
      </>}>
      <div>
        <div className="tm-row justify-between">
          <div className="tm-row">
            <StatusLabel status={person.status} />
            <span className="text-dark-text2">{person.type}</span>
            {person.group && <span className="tm-tag">{person.group}</span>}
            {person.email && <span className="tm-muted break-all">{person.email}</span>}
          </div>
          <strong>{completed}/{total} {label}</strong>
        </div>
        <div className="tm-row mt-2">
          <span className="tm-muted">Start {fmtDate(person.start)}{person.end && ` · Last day ${fmtDate(person.end)}`}</span>
          {person.roles.map(role => <span key={role} className="tm-tag">{role}</span>)}
        </div>
        {person.manager && <div className="mt-2"><span className="tm-muted mr-2">Manager</span>{person.manager}</div>}
        {person.notes && <div className="mt-2"><div className="tm-muted">Notes</div><p className="whitespace-pre-wrap break-words">{person.notes}</p></div>}
        {[...categories].map(([category, items]) => (
          <section key={category} className="mt-5">
            <h3 className="tm-head-font mb-2 text-dark-text2">{category}</h3>
            <ul className="tm-timeline">
              {items.map((item, index) => {
                const complete = isComplete(item, leaving);
                const Icon = complete ? CheckCircle2 : Clock;
                return (
                  <li key={`${item.id}-${index}`}>
                    <Icon size={15} aria-hidden className={complete ? "shrink-0 text-emerald-500" : "tm-muted shrink-0"} />
                    <div className="tm-tbody">
                      <span className="flex items-center gap-1.5 font-medium">
                        {item.name}
                        {item.sensitive && <Lock size={12} aria-label="High-risk system" className="tm-muted shrink-0" />}
                      </span>
                      <span className="tm-muted">
                        {item.category === "Offboarding Steps" ? "Done by" : leaving ? "Remove by" : "Granted by"} {item.owner || "—"}
                        {!leaving && item.backup && ` · Backup ${item.backup}`}
                        {!leaving && item.shared && " · Shared login"}
                      </span>
                    </div>
                    <span className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ${STATE_CLASSES[item.state] ?? "bg-dark-bg3 text-dark-text2"}`}>{item.state || "—"}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </OnboardingDetailsDialog>
  );
}

function PersonEditorDialog({ data, person, initialGroup = "", onClose, onSave, onRefresh }: {
  data: TrackerData;
  person?: Person;
  initialGroup?: string;
  onClose: () => void;
  onSave: (person: Person) => void;
  onRefresh?: () => void;
}) {
  const [requestId] = useState(() => person ? null : crypto.randomUUID());
  const [name, setName] = useState(person?.name ?? "");
  const [email, setEmail] = useState(person?.email ?? "");
  const [type, setType] = useState(person?.type ?? data.types[0] ?? "");
  const [status, setStatus] = useState(person?.status ?? "");
  const [group, setGroup] = useState(person?.group ?? initialGroup);
  const [start, setStart] = useState(() => {
    if (person) return person.start ?? "";
    const date = new Date();
    date.setDate(date.getDate() + 3);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
  const [end, setEnd] = useState(person?.end ?? "");
  const [manager, setManager] = useState(person?.manager ?? "");
  const [notes, setNotes] = useState(person?.notes ?? "");
  const [roles, setRoles] = useState<string[]>(person?.roles ?? []);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);

  async function handleSubmit() {
    if (saving.current) return;
    if (!name.trim() || (!person && (!type || !roles.length))) {
      setError(person ? "Enter a name." : "Enter a name, choose a type, and select at least one role.");
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const fields = { name, email, type, roles, start: start || null, manager, notes, group };
      const url = `${TRACKER_API}/people${person ? `/${encodeURIComponent(person.id)}` : ""}`;
      const saved = await request<Person>(url, {
        method: person ? "PATCH" : "POST",
        body: JSON.stringify(person ? { ...fields, revision: person.revision, status, end: end || null } : { ...fields, request_id: requestId }),
      });
      onSave(saved);
    } catch (error) {
      setError(errorMessage(error));
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) onRefresh?.();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (!saving.current) onClose();
  }

  const typeOptions = [...new Set([...data.types, person?.type ?? "", type].filter(Boolean))].map(value => ({ value, label: value }));
  const groupOptions = [...new Set([...data.groups, person?.group ?? "", group].filter(Boolean))].map(value => ({ value, label: value }));
  const roleOptions = [...new Set([...data.roles, ...(person?.roles ?? [])])];

  return (
    <TrackerDialog title={person ? `Edit ${person.name}` : "Add new person"} onClose={close} onSubmit={() => void handleSubmit()} busy={busy}
      submitLabel={person ? <><CheckCircle2 size={15} aria-hidden />Save changes</> : <><Plus size={15} aria-hidden />Add person</>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {error && <p role="alert" className="tm-fielderr sm:col-span-2">{error}</p>}
        <label className="flex flex-col gap-1.5 text-dark-text2">
          Full name
          <input data-dialog-focus required maxLength={200} value={name} onChange={event => setName(event.target.value)} className="input-field w-full" />
        </label>
        <label className="flex flex-col gap-1.5 text-dark-text2">
          Login email
          <input type={person?.email === email ? "text" : "email"} inputMode="email" maxLength={320} value={email} onChange={event => setEmail(event.target.value)} className="input-field w-full" />
        </label>
        <div className="flex flex-col gap-1.5 text-dark-text2">
          <span>Type</span>
          <CustomDropdown value={type} onChange={setType} options={typeOptions} ariaLabel="Person type" appearance="input" portal matchTriggerWidth />
        </div>
        <label className="flex flex-col gap-1.5 text-dark-text2">
          Start date
          <input type="date" value={start} onChange={event => setStart(event.target.value)} className="input-field w-full" />
        </label>
        {person && <>
          <label className="flex flex-col gap-1.5 text-dark-text2">
            Last day
            <input type="date" value={end} onChange={event => setEnd(event.target.value)} className="input-field w-full" />
          </label>
          <div className="flex flex-col gap-1.5 text-dark-text2">
            <span>Status</span>
            <CustomDropdown value={status} onChange={setStatus} options={[...new Set([...data.statuses, status])].map(value => ({ value, label: value }))}
              ariaLabel="Person status" appearance="input" portal matchTriggerWidth />
          </div>
        </>}
        {groupOptions.length > 0 && (
          <div className="flex flex-col gap-1.5 text-dark-text2 sm:col-span-2">
            <span>Board group</span>
            <CustomDropdown
              value={group}
              onChange={setGroup}
              options={[{ value: "", label: "Group by status" }, ...groupOptions]}
              ariaLabel="Board group"
              appearance="input"
              portal
              matchTriggerWidth
            />
          </div>
        )}
        <label className="flex flex-col gap-1.5 text-dark-text2 sm:col-span-2">
          Manager (optional)
          <input maxLength={200} value={manager} onChange={event => setManager(event.target.value)} className="input-field w-full" />
        </label>
        <fieldset className="min-w-0 sm:col-span-2">
          <legend className="mb-2 text-dark-text2">Roles</legend>
          <div className="tm-row">
            {roleOptions.map(role => {
              const selected = roles.includes(role);
              return (
                <button
                  key={role}
                  type="button"
                  aria-pressed={selected}
                  className={`tm-btn ghost sm${selected ? " on" : ""}`}
                  onClick={() => setRoles(current => selected ? current.filter(value => value !== role) : [...current, role])}
                >
                  {role}
                </button>
              );
            })}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1.5 text-dark-text2 sm:col-span-2">
          Notes (optional, never passwords)
          <textarea maxLength={10000} value={notes} onChange={event => setNotes(event.target.value)} rows={2} className="input-field w-full" />
        </label>
      </div>
    </TrackerDialog>
  );
}

function AddGroupDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (group: string) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);

  async function handleSubmit() {
    if (saving.current || !name.trim()) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const group = await request<{ name: string }>(`${TRACKER_API}/groups`, {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      onAdd(group.name);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (!saving.current) onClose();
  }

  return (
    <TrackerDialog title="Add group" onClose={close} onSubmit={() => void handleSubmit()} busy={busy} canSubmit={Boolean(name.trim())} submitLabel="Add group">
      {error && <p role="alert" className="tm-fielderr">{error}</p>}
      <label className="flex flex-col gap-1.5 text-dark-text2">
        Group name
        <input data-dialog-focus required maxLength={80} value={name} onChange={event => setName(event.target.value)} className="input-field w-full" />
      </label>
    </TrackerDialog>
  );
}

const tone = (color: string) => ({ "--c": color }) as CSSProperties;
const pctOf = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);
const HEADER_PILL = "tc-pill inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-800 dark:text-indigo-100/85";
const toggle = (set: Set<string>, value: string) => { const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next; };

/** Google health's frame (template.css tm-hub) for every Onboarding Tracker tab: header with pills and the title-level controls,
    KPI tiles and a full-width Sheet / Board panel with toolbar filters. Everything shown comes from the sheet. */
function Frame({ title, pills, controls, kpis, children }: { title: string; pills: ReactNode; controls: ReactNode; kpis: ReactNode; children: ReactNode }) {
  return (
    <div className="tm-e tm-page oh-head oh-hub ob-page">
      <div className="tm-top">
        <div className="tm-phead">
          <div>
            <PanelTitle className="tm-h1">{title}</PanelTitle>
            <p className="tm-lead tm-lead-pills">{pills}</p>
          </div>
          <div className="tm-row">{controls}</div>
        </div>
      </div>
      <div className="tm-scroll tm-hubfix">
        <div className="tm-hub">
          <div className="tm-hkpis">{kpis}</div>
          <div className="au-grid">
            <section className="tm-hmain">{children}</section>
          </div>
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, color, icon: Icon, pct, on, onClick, title }: { label: string; value: number; color: string; icon?: typeof Users; pct?: number; on?: boolean; onClick?: () => void; title?: string }) {
  return (
    <button type="button" className={`tm-hk ${Icon ? "" : "total"} ${on ? "on" : ""}`} aria-pressed={on} style={tone(color)} onClick={onClick} title={title}>
      <span className="tm-hkl">{label}</span>
      <div className="tm-hkv"><b>{value}</b>{pct !== undefined && <small>{pct}%</small>}</div>
      {Icon && <span className="tm-hki"><Icon size={16} aria-hidden /></span>}
    </button>
  );
}

function PeopleTracker({ worksheets, onGroupAdded }: { worksheets: readonly SubtabOption[]; onGroupAdded: () => void }) {
  const { data, loading, error: loadError, load: loadTracker, applyChange } = useTrackerSheet<TrackerData>(TRACKER_API);
  const { notice, show, dismiss } = useNotice();
  const saved = useOnboardingSubtasks();
  const signalStore = useSignals("onboarding");
  const [requestedTab, setTab] = useTrackerFilter();
  const [view, setView] = useState<"sheet" | "board">("board");
  const [search, setSearch] = useState("");
  const [typeF, setTypeF] = useState("");
  const [roleF, setRoleF] = useState("");
  const [quick, setQuick] = useState<{ types: Set<string>; roles: Set<string> }>({ types: new Set(), roles: new Set() });
  const [draft, setDraft] = useState<{ types: Set<string>; roles: Set<string> }>({ types: new Set(), roles: new Set() });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ group: string } | null>(null);
  const [editing, setEditing] = useState<Person | null>(null);
  const [recordAction, setRecordAction] = useState<{ kind: "duplicate" | "delete"; person: Person } | null>(null);
  const [addingGroup, setAddingGroup] = useState(false);
  const pendingGroup = useRef("");

  const people = data?.people;
  const stages = (data?.statuses ?? []).map(status => ({ key: `status:${status}`, status, ...stageStyle(status) }));
  const tab = requestedTab === "open" || stages.some(stage => stage.key === requestedTab) ? requestedTab : "all";
  const visiblePeople = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (people ?? [])
      .filter(person => matchesTab(person, tab))
      .filter(person => !typeF || person.type === typeF)
      .filter(person => !roleF || person.roles.includes(roleF))
      .filter(person => !quick.types.size || quick.types.has(person.type))
      .filter(person => !quick.roles.size || person.roles.some(role => quick.roles.has(role)))
      .filter(person => [person.name, person.email, person.group, person.type, ...person.roles].join(" ").toLowerCase().includes(query))
      .sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)));
  }, [people, search, tab, typeF, roleF, quick]);

  if (!data) {
    return <>
      <TrackerNavigation worksheets={worksheets} active={PEOPLE_TAB.key} />
      {loading
        ? <PageLoader name="Onboarding Tracker" skeletonKey="task_management" />
        : <PageLoadError name="Onboarding Tracker" message={loadError} onRetry={() => void loadTracker()} />}
    </>;
  }

  const all = data.people;
  const selectedPerson = all.find(person => person.id === selectedId);
  const quickOn = quick.types.size > 0 || quick.roles.size > 0;
  const draftChanged = [...draft.types].join() !== [...quick.types].join() || [...draft.roles].join() !== [...quick.roles].join();
  const filtered = Boolean(search.trim() || typeF || roleF || quickOn || tab !== "all");
  const items = all.flatMap(person => person.items.map(item => ({ person, item })));
  const openItems = items.filter(({ person, item }) => !isComplete(item, isLeaving(person)) && item.state.toLowerCase() !== "not needed").length;
  const stateCount = (state: string) => items.filter(({ item }) => item.state === state).length;
  const attention = all.filter(needsAttention).length;
  const overall = attention ? { label: `${attention} need${attention === 1 ? "s" : ""} attention`, color: "#E5484D" }
    : openItems ? { label: "Access still open", color: "#F5A524" } : { label: "Nothing open", color: "#17A34A" };

  const columns = [
    ...stages.map(stage => ({ ...stage, group: "", canAdd: stage.status.toLowerCase() === "onboarding", people: visiblePeople.filter(person => !person.group && person.status === stage.status) })),
    ...data.groups.map(group => ({ key: `group:${group}`, group, label: group, color: "#64748B", canAdd: true, people: visiblePeople.filter(person => person.group === group) })),
  ].filter(column => !tab.startsWith("status:") || tab === column.key);

  function clearFilters() {
    setSearch(""); setTypeF(""); setRoleF(""); setTab("all");
    setQuick({ types: new Set(), roles: new Set() }); setDraft({ types: new Set(), roles: new Set() });
  }
  function handleAdd(person: Person) {
    applyChange(current => ({ ...current, people: [...current.people.filter(item => item.id !== person.id), person] }));
    clearFilters(); setAdding(null); setSelectedId(person.id);
  }
  function handleEdit(saved: Person) {
    const originalId = editing?.id ?? saved.id;
    applyChange(current => {
      const replaced = current.people.map(person => person.id === originalId ? saved : person);
      return { ...current, people: replaced.some(person => person.id === saved.id) ? replaced : [...replaced, saved] };
    });
    setEditing(null);
    void loadTracker(true);
  }
  function handleAddGroup(group: string) {
    pendingGroup.current = group;
    applyChange(current => current.groups.includes(group) ? current : { ...current, groups: [...current.groups, group] });
    clearFilters(); setView("board"); setAddingGroup(false); onGroupAdded();
  }

  const subtasksFor = (person: Person) => subtasksAt(saved, personSheetId(person), show);
  const signalsFor = (person: Person) => <RowSignals name={person.name} signalKey={personSheetId(person)} store={signalStore}
    report={problem => { if (problem) show(problem, "error"); }} />;

  function menuFor(person: Person) {
    const id = personSheetId(person);
    return recordMenu({
      onOpen: () => setSelectedId(person.id),
      onDuplicate: data?.can_edit ? () => setRecordAction({ kind: "duplicate", person }) : undefined,
      onCopyId: id ? () => void copyRecordValue(id, "ID", show) : undefined,
      onDelete: data?.can_edit ? () => setRecordAction({ kind: "delete", person }) : undefined,
    });
  }

  async function duplicatePerson(person: Person, name: string, requestId: string) {
    const saved = await request<Person>(`${TRACKER_API}/people/duplicate/${encodeURIComponent(person.id)}`, {
      method: "POST", body: JSON.stringify({ name, request_id: requestId, revision: person.revision }),
    });
    handleAdd(saved);
    show(`Duplicated “${person.name}”`);
  }

  async function removePerson(person: Person) {
    await request(`${TRACKER_API}/people/${encodeURIComponent(person.id)}`, {
      method: "DELETE", body: JSON.stringify({ revision: person.revision }),
    });
    applyChange(current => ({ ...current, people: current.people.filter(entry => entry.id !== person.id) }));
    show(`Deleted “${person.name}”`);
    void loadTracker(true);
  }

  const filters = [
    { key: "all", label: "All people" },
    { key: "open", label: "Needs work" },
    ...stages.map(({ key, label }) => ({ key, label })),
  ].map(filter => ({ ...filter, count: all.filter(person => matchesTab(person, filter.key)).length }));

  return (
    <>
      <TrackerNavigation worksheets={worksheets} active={PEOPLE_TAB.key} filters={filters} selectedFilter={tab} />
      <Frame
        title="Onboarding Tracker"
        pills={<>
          <span className="tm-lpill"><span className="oh-sdot" style={tone(overall.color)} aria-hidden />{overall.label}</span>
          <span className="tm-lpill"><Users size={12} aria-hidden />{all.length} {all.length === 1 ? "person" : "people"}</span>
        </>}
        controls={<>
          <span className="tm-hsearch [--page-search-width:280px]"><SearchBox value={search} onChange={setSearch} placeholder="Search name, email, or role…" /></span>
          <button type="button" className="tm-btn tm-cta" disabled={loading} title="Read the sheet again now" onClick={() => void loadTracker()}>
            <RefreshCw size={16} aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : ""} />{loading ? "Refreshing…" : "Refresh"}
          </button>
          {data.can_edit && (view === "sheet" || !columns.some(column => column.canAdd)) && <BoardAddButton label="Add person" disabled={loading} onClick={() => setAdding({ group: "" })} />}
        </>}
        kpis={<>
          <Kpi label="Total people" value={all.length} color="#64748B" onClick={() => setTab("all")} title="Show everyone" />
          {stages.map(stage => {
            const n = all.filter(person => person.status === stage.status).length;
            return <Kpi key={stage.key} label={stage.label} value={n} color={stage.color} icon={stage.icon} pct={pctOf(n, all.length)} on={tab === stage.key}
              onClick={() => setTab(tab === stage.key ? "all" : stage.key)} title={`Show ${stage.label.toLowerCase()} people`} />;
          })}
          <div className="tm-hk wide oh-glance" style={tone("#64748B")}>
            <span className="tm-hkl">Access checklist</span>
            <dl className="oh-nums">
              <div><dt>Items open</dt><dd>{openItems}</dd></div>
              <div><dt>Need attention</dt><dd>{attention}</dd></div>
              <div><dt>Requested</dt><dd>{stateCount("Requested")}</dd></div>
              <div><dt>Granted</dt><dd>{stateCount("Granted")}</dd></div>
              <div><dt>To do</dt><dd>{stateCount("To do")}</dd></div>
              <div><dt>Removed</dt><dd>{stateCount("Removed")}</dd></div>
            </dl>
          </div>
        </>}
      >
        <div className="tm-htools">
          <ViewSwitch label="People view" value={view} onChange={setView} options={VIEWS} />
          <CustomDropdown value={tab} onChange={setTab} options={filters.map(({ key, label, count }) => ({ value: key, label: `${label} (${count})` }))} ariaLabel="Filter people by status" portal />
          <DropPanel label="Quick filters" icon={<SlidersHorizontal size={14} aria-hidden />} badge={quick.types.size + quick.roles.size}
            onOpenChange={open => { if (open) setDraft({ types: new Set(quick.types), roles: new Set(quick.roles) }); }}>
            {close => (
              <section className="tm-qf" aria-label="Quick filters">
                <div className="tm-qfh"><b>Quick filters</b>
                  {(quickOn || draftChanged) && <button type="button" className="tm-ibtn sm" aria-label="Clear quick filters" title="Clear quick filters"
                    onClick={() => { setQuick({ types: new Set(), roles: new Set() }); setDraft({ types: new Set(), roles: new Set() }); }}><X size={14} /></button>}
                </div>
                <div className="tm-qfc oh-qstack">
                  <div>
                    <span className="tm-qft">Type</span>
                    {data.types.map(type => <label key={type}><input type="checkbox" checked={draft.types.has(type)} onChange={() => setDraft(d => ({ ...d, types: toggle(d.types, type) }))} />{type}<em>{all.filter(person => person.type === type).length}</em></label>)}
                  </div>
                  <div>
                    <span className="tm-qft">Role</span>
                    {data.roles.map(role => <label key={role}><input type="checkbox" checked={draft.roles.has(role)} onChange={() => setDraft(d => ({ ...d, roles: toggle(d.roles, role) }))} />{role}<em>{all.filter(person => person.roles.includes(role)).length}</em></label>)}
                  </div>
                </div>
                <button type="button" className="tm-btn sm tm-qfa" disabled={!draftChanged} onClick={() => { setQuick({ types: new Set(draft.types), roles: new Set(draft.roles) }); close(); }}>Apply filters</button>
              </section>
            )}
          </DropPanel>
          <CustomDropdown value={typeF} onChange={setTypeF} options={[{ value: "", label: "All types" }, ...data.types.map(value => ({ value, label: value }))]} ariaLabel="Filter by type" portal />
          <CustomDropdown value={roleF} onChange={setRoleF} options={[{ value: "", label: "All roles" }, ...data.roles.map(value => ({ value, label: value }))]} ariaLabel="Filter by role" portal />
          <button type="button" className="tm-btn ghost sm tm-hreset" disabled={!filtered} onClick={clearFilters}><RefreshCw size={14} aria-hidden />Reset</button>
          <span className="flex-1" />
          {data.can_edit && view === "board" && <button type="button" className="tm-btn ghost sm" disabled={loading} onClick={() => setAddingGroup(true)}><Columns3 size={14} aria-hidden />Add group</button>}
        </div>
        {loadError && <p role="alert" className="tm-fielderr mx-3 mt-2">{loadError}</p>}
        {view === "sheet" ? (
          visiblePeople.length ? <PeopleSheet people={visiblePeople} onOpen={setSelectedId} onEdit={data.can_edit ? setEditing : undefined} menuFor={menuFor} subtasksFor={subtasksFor} signalsFor={signalsFor} />
            : <div className="tm-empty">{filtered ? "No people match these filters." : "No people in the sheet yet."}</div>
        ) : (
          <div className="tm-hbody oh-boardbody">
            <div className="tm-kan tm-audit-board">
              {columns.map(column => (
                <section key={column.key} className="tm-kcol" aria-label={column.label} style={tone(column.color)}
                  ref={element => { if (!element || !column.group || pendingGroup.current !== column.group) return; pendingGroup.current = ""; element.scrollIntoView({ block: "nearest", inline: "nearest" }); }}>
                  <div className="tm-kh">
                    <span className="tm-glabel" style={tone(column.color)}>{column.label}</span><span className="tm-n">{column.people.length}</span>
                    {data.can_edit && column.canAdd && <span className="tm-kh-acts ml-auto"><BoardAddButton label={`Add person to ${column.label}`} disabled={loading} onClick={() => setAdding({ group: column.group })} /></span>}
                  </div>
                  <div className="tm-kbody">
                    {column.people.map(person => <PersonCard key={person.id} person={person} onOpen={() => setSelectedId(person.id)} menu={menuFor(person)}
                      onEdit={data.can_edit ? () => setEditing(person) : undefined} subtasks={subtasksFor(person)} signals={signalsFor(person)} />)}
                    {!column.people.length && <p className="oh-kempty none">{filtered ? "No matches" : "No people"}</p>}
                  </div>
                </section>
              ))}
            </div>
          </div>
        )}
        <div className="tm-hfoot"><span>{visiblePeople.length} of {all.length} {all.length === 1 ? "person" : "people"}</span></div>
      </Frame>
      {selectedPerson && <PersonDetails person={selectedPerson} subtasks={subtasksFor(selectedPerson)} canEdit={data.can_edit} onClose={() => setSelectedId(null)}
        onEdit={data.can_edit ? () => { setSelectedId(null); setEditing(selectedPerson); } : undefined} />}
      {adding && <PersonEditorDialog data={data} initialGroup={adding.group} onClose={() => setAdding(null)} onSave={handleAdd} />}
      {editing && <PersonEditorDialog data={data} person={editing} onClose={() => setEditing(null)} onSave={handleEdit} onRefresh={() => void loadTracker(true)} />}
      {addingGroup && <AddGroupDialog onClose={() => setAddingGroup(false)} onAdd={handleAddGroup} />}
      {recordAction?.kind === "duplicate" && <RecordDuplicateDialog section="People" name={recordAction.person.name} maxLength={200}
        detail="Creates a new Person ID and a fresh Access checklist based on the person’s roles."
        onClose={() => setRecordAction(null)} onDuplicate={(name, id) => duplicatePerson(recordAction.person, name, id)} />}
      {recordAction?.kind === "delete" && <RecordDeleteDialog detail={`“${recordAction.person.name}” and their linked Access entries and board group membership will be removed from the Google Sheet.`}
        onClose={() => setRecordAction(null)} onDelete={() => removePerson(recordAction.person)} />}
      <NoticeToast notice={notice} onDismiss={dismiss} />
    </>
  );
}

interface WorksheetTab {
  key: string;
  label: string;
  gid: number;
}

interface AccessEditorEntry {
  version?: WorksheetRowVersion;
  copy?: { personId: string; itemId: string };
  item: string;
  fields: { column: number; label: string; value: string }[];
}

interface AccessChoices {
  people: DropdownOption[];
  items: DropdownOption[];
}

const PEOPLE_TAB = { key: "people", label: "People" };

function TrackerNavigation({ worksheets, active, filters, selectedFilter }: {
  worksheets: readonly SubtabOption[];
  active: string;
  filters?: readonly SubtabOption[];
  selectedFilter?: string;
}) {
  // The worksheet and its filter are read from the URL after the workspace navigates.
  useWorkspaceSubtabs(worksheets, active, () => { });
  useNestedSubtabs(filters ? active : null, filters ?? [], selectedFilter, () => { });
  return null;
}

function useTrackerFilter() {
  const [params, setParams] = useSearchParams();
  const legacyFilter = params.get("filter");
  const filter = params.get("category") ?? legacyFilter ?? "all";

  useEffect(() => {
    if (legacyFilter === null) return;
    const updated = new URLSearchParams(params);
    if (!updated.has("category") && legacyFilter !== "all") updated.set("category", legacyFilter);
    updated.delete("filter");
    setParams(updated, { replace: true });
  }, [legacyFilter, params, setParams]);

  function setFilter(next: string) {
    if (next === filter) return;
    const updated = new URLSearchParams(params);
    updated.delete("filter");
    if (next === "all") updated.delete("category");
    else updated.set("category", next);
    setParams(updated, { replace: true });
  }
  return [filter, setFilter] as const;
}

// The column each worksheet is naturally grouped by (KPIs, filter and board); other tabs fall back to their best short column.
const GROUP_COLUMN: Record<string, string> = { access: "State", offboarding_steps: "Done by", history: "To" };
// Google health / Audit palette only (HealthHub TONE + LEVEL), so every board reads the same across the app.
const GROUP_COLORS = ["#3B82F6", "#17A34A", "#F5A524", "#E5484D", "#64748B", "#8A93A3"];
const STATE_COLORS: Record<string, string> = { "To do": "#8A93A3", Requested: "#F5A524", Granted: "#17A34A", "Not needed": "#64748B", Removed: "#E5484D", Done: "#17A34A" };
const ID_COLUMN = /(^|\s)id$/i;
const ACCESS_EDIT_STATES = ["To do", "Requested", "Granted", "Not needed", "Removed"];
const ACCESS_STATES = [...ACCESS_EDIT_STATES, "Done"];
const ACCESS_AUDIT_COLUMNS = new Set(["changed by", "changed (pt)"]);
const ACCESS_CARD_COLUMNS = new Set(["person", ...ACCESS_AUDIT_COLUMNS]);
const ACCESS_LINK_COLUMNS = new Set(["person id", "person", "item id", "item", "state"]);
const YES_NO = /^(y|n)?$/i;
const UNASSIGNED_ROLES = "__unassigned_roles__";
const groupLabel = (value: string) => value === NONE_ROLE_GROUP ? "None" : value === UNASSIGNED_ROLES ? "No roles assigned" : value;

function AccessEditorDialog({ entry, path, onClose, onSave, onRefresh }: {
  entry: AccessEditorEntry;
  path: string;
  onClose: () => void;
  onSave: (data: WorksheetData, addedState?: string) => void;
  onRefresh: () => void;
}) {
  const creating = !entry.version;
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [choices, setChoices] = useState<AccessChoices | null>(null);
  const [choicesError, setChoicesError] = useState("");
  const [choicesAttempt, setChoicesAttempt] = useState(0);
  const [personId, setPersonId] = useState(entry.copy?.personId ?? "");
  const [itemId, setItemId] = useState(entry.copy?.itemId ?? "");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!creating) return;
    const controller = new AbortController();
    request<AccessChoices>(`${path}/access-options`, { signal: controller.signal })
      .then(setChoices)
      .catch(reason => { if (!controller.signal.aborted) setChoicesError(errorMessage(reason)); });
    return () => controller.abort();
  }, [creating, path, choicesAttempt]);

  const changes = Object.fromEntries(entry.fields.flatMap(({ column, value }) => {
    const next = draft[column]?.trim();
    return next === undefined || next === value ? [] : [[column, next]];
  }));
  const stateField = entry.fields.find(field => field.label.toLowerCase() === "state");
  const state = stateField ? draft[stateField.column] ?? stateField.value : "";
  const sameTarget = entry.copy?.personId === personId && entry.copy?.itemId === itemId;
  const validTarget = choices?.people.some(choice => choice.value === personId) && choices.items.some(choice => choice.value === itemId);
  const canSave = creating ? Boolean(validTarget && state && !sameTarget) : Object.keys(changes).length > 0;

  async function save() {
    if (saving.current || !canSave) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const extra = Object.fromEntries(entry.fields.flatMap(({ column, label, value }) => {
        const name = label.toLowerCase();
        const next = entry.copy ? (draft[column] ?? value).trim() : changes[column];
        return next && !ACCESS_LINK_COLUMNS.has(name) && !ACCESS_AUDIT_COLUMNS.has(name) ? [[name, next]] : [];
      }));
      const updated = await request<WorksheetData>(`${path}/access-row`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify(creating ? { person_id: personId, item_id: itemId, state, changes: extra } : { ...entry.version, changes }),
      });
      onSave(updated, creating ? state : undefined);
    } catch (reason) {
      setError(errorMessage(reason));
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (!saving.current) onClose();
  }

  const fields = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {entry.copy && sameTarget && <p className="tm-muted sm:col-span-2">Choose a different person or item for this copy.</p>}
      {error && <p role="alert" className="tm-fielderr sm:col-span-2">{error}</p>}
      {creating && !choices && (
        <div className="sm:col-span-2">
          {choicesError ? <>
            <p role="alert" className="tm-fielderr">{choicesError}</p>
            <button type="button" className="tm-btn ghost sm" onClick={() => { setChoicesError(""); setChoicesAttempt(attempt => attempt + 1); }}>Retry</button>
          </> : <p role="status" className="tm-muted">Loading people and items…</p>}
        </div>
      )}
      {entry.fields.map(field => {
        const name = field.label.toLowerCase();
        if (creating && (name === "person id" || name === "item id" || ACCESS_AUDIT_COLUMNS.has(name))) return null;
        if (creating && (name === "person" || name === "item")) {
          const person = name === "person";
          const options = (person ? choices?.people : choices?.items) ?? [];
          return (
            <div key={field.column} className="flex flex-col gap-1.5 text-dark-text2">
              <span>{field.label}</span>
              <CustomDropdown value={person ? personId : itemId} onChange={person ? setPersonId : setItemId} options={options}
                ariaLabel={field.label} placeholder={`Choose ${person ? "a person" : "an item"}`} disabled={busy || !options.length}
                searchable appearance="input" portal matchTriggerWidth />
            </div>
          );
        }
        const value = draft[field.column] ?? field.value;
        const setValue = (next: string) => setDraft(current => ({ ...current, [field.column]: next }));
        if (name === "state") {
          const options = ACCESS_EDIT_STATES.map(state => ({ value: state, label: state, disabled: false }));
          if (field.value && !ACCESS_EDIT_STATES.includes(field.value)) {
            options.unshift({ value: field.value, label: field.value, disabled: true });
          }
          return (
            <div key={field.column} className="flex flex-col gap-1.5 text-dark-text2">
              <span>{field.label}</span>
              <CustomDropdown value={value} onChange={setValue} options={options} disabled={busy}
                ariaLabel="Access state" placeholder="Choose a state" appearance="input" portal matchTriggerWidth />
            </div>
          );
        }
        const readOnly = ACCESS_AUDIT_COLUMNS.has(name);
        const multiline = /^notes?$/.test(name) || name.startsWith("login used") || field.value.includes("\n");
        return (
          <label key={field.column} className={`flex flex-col gap-1.5 text-dark-text2${multiline ? " sm:col-span-2" : ""}`}>
            {field.label}
            {multiline ? <textarea rows={2} className="input-field w-full" value={value} readOnly={readOnly} disabled={busy}
              onChange={event => setValue(event.target.value)} />
              : <input className={`input-field w-full${readOnly ? " opacity-70" : ""}`} value={value} readOnly={readOnly} disabled={busy}
                onChange={event => setValue(event.target.value)} />}
          </label>
        );
      })}
    </div>
  );

  if (entry.copy) return <DuplicateForm title="Duplicate access entry" busy={busy} canSubmit={canSave} onCancel={close} onSubmit={() => void save()}>{fields}</DuplicateForm>;

  return (
    <TrackerDialog title={creating ? "Add access entry" : `Edit ${entry.item}`} onClose={close}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={creating ? "Add entry" : "Save changes"}>
      {fields}
    </TrackerDialog>
  );
}

const HISTORY_FIELDS = { who: "Who", person: "Person", item: "Item", from_date: "From", to_date: "To", detail: "Detail" } as const;
type HistoryField = keyof typeof HISTORY_FIELDS;
type HistoryValues = Record<HistoryField, string>;
const HISTORY_FIELD_KEYS = Object.keys(HISTORY_FIELDS) as HistoryField[];

interface HistoryEntry {
  version?: WorksheetRowVersion;
  values: HistoryValues;
}

function historyDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : "";
}

function HistoryEditorDialog({ entry, path, onClose, onSave, onRefresh }: {
  entry: HistoryEntry;
  path: string;
  onClose: () => void;
  onSave: (data: WorksheetData, addedEnd?: string) => void;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState(entry.values);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const range = useRef<HTMLDivElement>(null);
  const start = historyDate(draft.from_date);
  const end = historyDate(draft.to_date);
  const fields = Object.fromEntries(HISTORY_FIELD_KEYS.flatMap(key => {
    const value = draft[key].trim();
    if (entry.version ? value === entry.values[key] : !value) return [];
    return [[key, key === "from_date" || key === "to_date" ? value || null : value]];
  }));
  const canSave = Object.keys(fields).length > 0;

  function close() {
    if (!saving.current) onClose();
  }

  function changeCalendarOpen(open: boolean) {
    if (!open && range.current?.contains(document.activeElement)) {
      range.current.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.focus();
    }
    setCalendarOpen(open);
  }

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await request<WorksheetData>(`${path}/history-row`, {
        method: entry.version ? "PATCH" : "POST",
        body: JSON.stringify({ ...entry.version, ...fields }),
      });
      onSave(updated, entry.version ? undefined : end);
    } catch (reason) {
      setError(errorMessage(reason));
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) onRefresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <TrackerDialog title={entry.version ? "Edit history entry" : "Add history entry"} onClose={close}
      onSubmit={() => void save()} busy={busy} canSubmit={canSave} submitLabel={entry.version ? "Save changes" : "Add entry"}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {error && <p role="alert" className="tm-fielderr sm:col-span-2">{error}</p>}
        {(["who", "person", "item"] as const).map(key => (
          <label key={key} className="flex flex-col gap-1.5 text-dark-text2">
            {HISTORY_FIELDS[key]}
            <input data-dialog-focus={key === "who" ? "" : undefined} className="input-field w-full" value={draft[key]} maxLength={200} disabled={busy}
              onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} />
          </label>
        ))}
        <div ref={range} data-esc-local={calendarOpen ? "" : undefined} className="flex flex-col gap-1.5 text-dark-text2 sm:col-span-2" onKeyDown={event => {
          if (event.key === "Escape" && calendarOpen) { event.stopPropagation(); changeCalendarOpen(false); }
        }}>
          <span>From and To</span>
          <CustomDateRangePicker startDate={start} endDate={end} open={calendarOpen} onOpenChange={changeCalendarOpen}
            onChange={(from, to) => setDraft(current => ({ ...current, from_date: from, to_date: to }))}
            iconOnly={false} inline disabled={busy} className="max-w-xs" placeholder="Choose a date range" />
          {draft.from_date && !start && <span className="tm-muted">Current From: {draft.from_date}</span>}
          {draft.to_date && !end && <span className="tm-muted">Current To: {draft.to_date}</span>}
        </div>
        <label className="flex flex-col gap-1.5 text-dark-text2 sm:col-span-2">
          Detail
          <textarea rows={3} className="input-field w-full" value={draft.detail} maxLength={10000} disabled={busy}
            onChange={event => setDraft(current => ({ ...current, detail: event.target.value }))} />
        </label>
      </div>
    </TrackerDialog>
  );
}

function groupColumnOf(key: string, headers: string[], rows: string[][]) {
  const named = headers.findIndex(header => header.toLowerCase() === GROUP_COLUMN[key]?.toLowerCase());
  if (named >= 0) return named;
  let best = -1, bestScore = 0;
  headers.forEach((header, index) => {
    if (ID_COLUMN.test(header)) return;
    const values = rows.map(row => row[index]).filter(Boolean);
    const distinct = new Set(values).size;
    if (distinct >= 2 && distinct <= 8 && values.length >= rows.length * 0.6 && values.length > bestScore) { best = index; bestScore = values.length; }
  });
  return best;
}

function WorksheetView({ worksheet, worksheets }: { worksheet: WorksheetTab; worksheets: readonly SubtabOption[] }) {
  const path = `${TRACKER_API}/worksheets/${worksheet.gid}`;
  const { data, loading, error, load: loadWorksheet, applyChange } = useTrackerSheet<WorksheetData>(path);
  const [search, setSearch] = useState("");
  const [requestedGroup, setGroup] = useTrackerFilter();
  const [view, setView] = useState<"sheet" | "board">("board");
  const [editor, setEditor] = useState<{ kind: "access"; entry: AccessEditorEntry } | { kind: "history"; entry: HistoryEntry }
    | { kind: "system"; entry: SystemEntry } | { kind: "role"; entry: RoleEntry } | { kind: "step"; entry: OffboardingStepEntry }
    | { kind: "setting"; entry: SettingEntry } | { kind: "list"; entry: ListEntry } | null>(null);
  const [opened, setOpened] = useState<{ row: string[]; version?: WorksheetRowVersion; settingId?: string; recordKey?: string | null } | null>(null);
  const [recordAction, setRecordAction] = useState<{ kind: "duplicate" | "delete"; row: string[]; version: WorksheetRowVersion } | null>(null);
  const { notice, show, dismiss } = useNotice();
  const pendingRow = useRef<number | null>(null);
  const savedSubtasks = useOnboardingSubtasks();
  const signalStore = useSignals("onboarding");
  const [adding, setAdding] = useState<string | null>(null);        // the card whose ⊕ was pressed
  const [openSubs, setOpenSubs] = useState<Set<string>>(() => new Set()); // Sheet rows showing their subtasks

  if (!data) return <>
    <TrackerNavigation worksheets={worksheets} active={worksheet.key} />
    {error ? <PageLoadError name={worksheet.label} message={error} onRetry={() => void loadWorksheet()} /> : <PageLoader name={worksheet.label} skeletonKey="task_management" />}
  </>;

  const headers = data.headers;
  const columnCount = data.rows.reduce((width, row) => Math.max(width, row.length), headers.length);
  const headings = Array.from({ length: columnCount }, (_, index) => headers[index] || `Column ${index + 1}`);
  const isAccess = worksheet.label === "Access";
  const isHistory = worksheet.label === "History";
  const isSystems = worksheet.label === "Systems";
  const isRoles = worksheet.label === "Roles";
  const isOffboarding = worksheet.label === "Offboarding Steps";
  const isSettings = worksheet.label === "Settings";
  const isLists = worksheet.label === "Lists";
  const matrix = headings.map((_, index) => index).filter(index => isRoles ? index >= 2 && Boolean(headers[index])
    : !ID_COLUMN.test(headings[index]) && data.rows.some(row => worksheetFlag(row[index]) === "Y") && data.rows.every(row => YES_NO.test((row[index] ?? "").trim())));
  const canManage = Boolean(data.can_edit ?? data.access_rows);
  const canEdit = (isAccess || isHistory || isSystems || isRoles || isOffboarding || isSettings || isLists) && canManage;
  const isMatrix = isRoles || (!isAccess && !isHistory && !isSystems && !isOffboarding && !isSettings && !isLists && matrix.length >= 3);
  const groupIndex = isMatrix || isSystems ? -1 : groupColumnOf(worksheet.key, headings, data.rows);
  const byAccessState = isAccess && headings[groupIndex]?.toLowerCase() === "state";
  const byHistoryEnd = isHistory && headings[groupIndex]?.toLowerCase() === "to";
  const byStepOwner = isOffboarding && headings[groupIndex]?.toLowerCase() === "done by";
  const versions = data.row_versions ?? (isHistory ? data.history_rows : data.access_rows);
  const rowVersions = new Map(versions?.map((version, index) => [data.rows[index], version]));
  const recordKeys = new Map(data.record_keys?.map((recordKey, index) => [data.rows[index], recordKey]));
  const settingIds = new Map(data.setting_ids?.map((settingId, index) => [data.rows[index], settingId]));
  const groupName = byHistoryEnd ? "End date" : isSystems ? "Flag" : isMatrix ? "Role" : groupIndex >= 0 ? headings[groupIndex] : "";
  const systemFlagColumns = new Map(SYSTEM_FLAGS.map(field => [field, headings.findIndex(heading => heading.toLowerCase() === SYSTEM_FIELDS[field].toLowerCase())]));
  const flagOf = (row: string[], field: (typeof SYSTEM_FLAGS)[number]) => worksheetFlag(row[systemFlagColumns.get(field) ?? -1]);
  const flagFieldsByLabel = new Map<string, (typeof SYSTEM_FLAGS)[number]>(SYSTEM_SECTIONS.map(({ label, field }) => [label, field]));
  const systemSections = SYSTEM_SECTIONS.map(section => section.label);
  const hasNone = (row: string[]) => matrix.some(index => isNoneRoleFlag(row[index]));
  const hasNoRoles = (row: string[]) => !hasNone(row) && matrix.every(index => worksheetFlag(row[index]) !== "Y");
  const groupValue = (row: string[]) => {
    const value = row[groupIndex] || "—";
    return byAccessState ? ACCESS_STATES.find(state => state.toLowerCase() === value.toLowerCase()) ?? value : value;
  };
  const inGroup = (row: string[], value: string) => {
    const flagField = isSystems ? flagFieldsByLabel.get(value) : undefined;
    if (flagField) return flagOf(row, flagField) === "Y";
    if (isRoles && value === NONE_ROLE_GROUP) return hasNone(row);
    if (isRoles && value === UNASSIGNED_ROLES) return hasNoRoles(row);
    return isMatrix ? worksheetFlag(row[headings.indexOf(value)]) === "Y" : groupValue(row) === value;
  };
  const countOf = (value: string) => data.rows.filter(row => inGroup(row, value)).length;
  const found = isMatrix ? matrix.map(index => headings[index]) : groupIndex >= 0 ? [...new Set(data.rows.map(groupValue))] : [];
  if (isRoles && matrix.length) found.push(NONE_ROLE_GROUP);
  if (isRoles && data.rows.some(hasNoRoles)) found.push(UNASSIGNED_ROLES);
  const top = isSystems ? systemSections : byAccessState ? [...ACCESS_STATES, ...found.filter(value => !ACCESS_STATES.includes(value))]
    : byHistoryEnd && canEdit && !found.length ? ["—"] : isMatrix ? found : [...found].sort((a, b) => countOf(b) - countOf(a));
  const group = top.includes(requestedGroup) ? requestedGroup : "all";
  const filterLabel = (value: string) => {
    if (byHistoryEnd) {
      if (value === "—") return "No end date";
      const date = historyDate(value);
      if (date) return new Date(`${date}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }
    return groupLabel(value);
  };
  const filters = [
    { key: "all", label: `All ${worksheet.label.toLowerCase()}`, count: data.rows.length },
    ...top.map(value => ({ key: value, label: filterLabel(value), count: countOf(value) })),
  ];
  const colorOf = (value: string) => STATE_COLORS[value] ?? GROUP_COLORS[Math.max(0, top.indexOf(value)) % GROUP_COLORS.length];
  const query = search.trim().toLowerCase();
  const rows = data.rows.filter(row => (group === "all" || inGroup(row, group)) && (!query || row.some(cell => cell.toLowerCase().includes(query))));
  // "Person ID" next to "Person" (or "Item ID" next to "Item") is machine data: keep the readable column only.
  const visible = headings.map((_, index) => index).filter(index => !(ID_COLUMN.test(headings[index]) && headings.includes(headings[index].replace(/\s*id$/i, ""))));
  const hiddenSystemColumns = new Set(systemFlagColumns.values());
  const cardColumns = isAccess ? visible.filter(index => ACCESS_CARD_COLUMNS.has(headings[index].toLowerCase()))
    : isSystems ? visible.filter(index => !hiddenSystemColumns.has(index)) : visible;
  const named = ["item", "system", "step", "setting"].map(name => headings.findIndex(heading => heading.toLowerCase() === name)).find(index => index >= 0);
  const titleIndex = named ?? visible.find(index => !ID_COLUMN.test(headings[index]) && !(isMatrix && matrix.includes(index))) ?? visible[0] ?? 0;
  const idIndex = headings.findIndex(heading => ID_COLUMN.test(heading));
  const roleSystemIds = isRoles ? data.rows.map(row => row[idIndex]).filter(Boolean) : [];
  const linkIndex = headings.findIndex(heading => heading.toLowerCase() === "link");
  const hasGroups = top.length > 0;
  const boardView = view === "board" && hasGroups;
  const shownGroups = group === "all" ? top : [group];
  const canAddTo = (value: string) => canEdit && (isSystems || isHistory || isRoles || isOffboarding || isSettings || (byAccessState && ACCESS_EDIT_STATES.includes(value)));
  const addLabel = isLists ? "Add Lists entry" : isSettings ? "Add setting" : isOffboarding ? "Add offboarding step" : isRoles ? "Add Roles entry" : isSystems ? "Add system" : isHistory ? "Add history entry" : "Add access entry";
  const categoryColumn = headings.findIndex(heading => heading.toLowerCase() === "category");
  const categories = isSystems ? [...new Set(data.rows.map(row => row[categoryColumn]).filter(Boolean))].sort((a, b) => a.localeCompare(b)) : [];
  const glance = hasGroups ? [...top].sort((a, b) => countOf(b) - countOf(a)).slice(0, 6).map(value => [value, countOf(value)] as const)
    : headings.slice(0, 6).map((heading, index) => [heading, data.rows.filter(row => row[index]).length] as const);
  const emptyMessage = query || group !== "all" ? "No matching rows." : "No entries in this tab yet.";

  function openEditor(row?: string[], initialGroup = "", version = row && rowVersions.get(row)) {
    if (!data || !canEdit) return;
    if (row && !version) return;

    if (isLists) {
      setEditor({ kind: "list", entry: listEntry(headers, row, version) });
    } else if (isSettings) {
      const preset = initialGroup !== "all" && initialGroup !== "—" ? { column: groupIndex, value: initialGroup } : undefined;
      setEditor({ kind: "setting", entry: settingEntry(headers, row, version, preset) });
    } else if (isOffboarding) {
      const owner = byStepOwner && initialGroup !== "all" && initialGroup !== "—" ? initialGroup : "";
      setEditor({ kind: "step", entry: offboardingStepEntry(headers, row, version, owner) });
    } else if (isRoles) {
      setEditor({ kind: "role", entry: roleEntry(headers, row, version, initialGroup) });
    } else if (isSystems) {
      setEditor({ kind: "system", entry: systemEntry(headings, row, version) });
    } else if (isHistory) {
      const values = Object.fromEntries(HISTORY_FIELD_KEYS.map(key => {
        const label = HISTORY_FIELDS[key].toLowerCase();
        const column = headings.findIndex(heading => heading.toLowerCase() === label);
        const initial = key === "to_date" && byHistoryEnd ? historyDate(initialGroup) : "";
        return [key, row ? row[column] ?? "" : initial];
      })) as HistoryValues;
      setEditor({ kind: "history", entry: { version, values } });
    } else if (isAccess) {
      const initialState = ACCESS_EDIT_STATES.includes(initialGroup) ? initialGroup : ACCESS_EDIT_STATES[0];
      const fields = data.headers.flatMap((label, column) => label
        ? [{
          column, label, value: row
            ? (byAccessState && column === groupIndex && row[column] ? groupValue(row) : row[column]) ?? ""
            : label.toLowerCase() === "state" ? initialState : ""
        }]
        : []);
      setEditor({ kind: "access", entry: { version, item: row?.[titleIndex] || "access entry", fields } });
    }
  }

  function rowName(row: string[]) {
    if (isLists) {
      const { admins, type, status, state, flag } = listEntry(headers, row).values;
      return admins || type || status || state || flag || "Lists entry";
    }
    return row[titleIndex] || (isHistory ? "History entry" : isAccess ? "Access entry" : `${worksheet.label} entry`);
  }

  // Subtasks hang on what the sheet itself calls the row: all its ID columns (System ID; Access: Person ID +
  // Item ID, so one person's access rows don't share a list), never its position. History has no ID column:
  // an entry is when it happened, for whom and what. Other rows use their record key. Settings rows already keep
  // their own, fuller subtasks (Setting details › Subtasks), so they get no second list here.
  const subKeyParts = isHistory
    ? ["when (pt)", "person", "item"].map(name => headings.findIndex(heading => heading.toLowerCase() === name))
    : headings.flatMap((heading, index) => (ID_COLUMN.test(heading) ? [index] : []));
  const subKeyOf = (row: string[], recordKey = recordKeys.get(row)) => {
    if (isSettings || recordKey === null) return "";
    const parts = subKeyParts.map(index => (index < 0 ? "" : (row[index] ?? "").trim().toLowerCase()));
    return parts[0] ? `ws:${worksheet.key}:${parts.join("|")}`.slice(0, 200) : recordKey ?? "";
  };
  const toggleSubs = (key: string) => setOpenSubs(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  // Signals use the subtask key; Settings rows (no checklist here) still take signals, under their Setting ID.
  const signalKeyOf = (row: string[]) => subKeyOf(row) || (isSettings && settingIds.get(row) ? `ws:${worksheet.key}:${String(settingIds.get(row)).toLowerCase()}` : "");
  const reportSignal = (problem: string | null) => { if (problem) show(problem, "error"); };
  const closeSubs = (key: string) => setOpenSubs(prev => { if (!prev.has(key)) return prev; const next = new Set(prev); next.delete(key); return next; });

  function editButton(row: string[], inSheet = false) {
    return <BoardEditButton className={inSheet ? "tm-rowmenu" : undefined} label={`Edit ${rowName(row)}`} onClick={() => openEditor(row)} />;
  }

  function openAccessCopy(row: string[]) {
    if (!data) return;
    const fields = data.headers.flatMap((label, column) => {
      if (!label) return [];
      const value = row[column] ?? "";
      if (label.toLowerCase() !== "state") return [{ column, label, value }];
      const state = ACCESS_EDIT_STATES.find(choice => choice.toLowerCase() === value.toLowerCase()) ?? ACCESS_EDIT_STATES[0];
      return [{ column, label, value: state }];
    });
    const valueOf = (heading: string) => fields.find(field => field.label.toLowerCase() === heading)?.value ?? "";
    setEditor({ kind: "access", entry: { item: rowName(row), fields, copy: { personId: valueOf("person id"), itemId: valueOf("item id") } } });
  }

  function openRecord(row: string[]) {
    setOpened({ row, version: rowVersions.get(row), settingId: settingIds.get(row), recordKey: recordKeys.get(row) });
  }

  function recordInteraction(row: string[]) {
    return {
      tabIndex: 0,
      "aria-label": `Open ${rowName(row)}`,
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
        const control = event.target.closest("a, button, input, textarea, [role=button], [role=combobox], [role=menuitem]");
        if (!control || control === event.currentTarget) openRecord(row);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
          event.preventDefault();
          openRecord(row);
        }
      },
    };
  }

  function menuFor(row: string[], inSheet = false) {
    const version = rowVersions.get(row);
    const id = row[idIndex];
    const link = row[linkIndex] ?? "";
    const canManageRecord = canManage && version && !isSettings && !isLists;
    const items = recordMenu({
      onOpen: () => openRecord(row),
      onDuplicate: canManageRecord ? () => {
        if (isAccess) openAccessCopy(row);
        else if (isRoles) setEditor({ kind: "role", entry: roleEntry(headers, row, undefined, "", true) });
        else setRecordAction({ kind: "duplicate", row, version });
      } : undefined,
      onCopyLink: isSystems ? (isSystemUrl(link) ? () => void copyRecordValue(link, "Link", show) : null) : undefined,
      onCopyId: id ? () => void copyRecordValue(id, "ID", show) : undefined,
      onDelete: canManageRecord ? () => setRecordAction({ kind: "delete", row, version }) : undefined,
    });
    return <RowMenu items={items} label={`Actions for ${rowName(row)}`} alwaysVisible={!inSheet} align="end" followAnchor />;
  }

  async function changeWorksheet(action: NonNullable<typeof recordAction>, copy?: { name: string; requestId: string }) {
    const updated = await request<WorksheetData>(`${path}/${copy ? "duplicate-row" : "record"}`, {
      method: copy ? "POST" : "DELETE",
      body: JSON.stringify({ ...action.version, ...(copy && { name: copy.name, request_id: copy.requestId }) }),
    });
    if (group !== "all" && !updated.rows.some(row => inGroup(row, group))) setGroup("all");
    if (copy && query && !copy.name.toLowerCase().includes(query)) setSearch("");
    applyChange(() => updated);
    show(`${copy ? "Duplicated" : "Deleted"} “${rowName(action.row)}”`);
    void loadWorksheet(true);
  }

  function handleSave(updated: WorksheetData, addedGroup?: string) {
    const version = editor?.entry.version;
    const nextVersions = updated.row_versions ?? (isHistory ? updated.history_rows : updated.access_rows);
    const index = version ? (nextVersions?.findIndex(row => row.row_index === version.row_index) ?? -1)
      : isSettings && addedGroup ? updated.setting_ids?.indexOf(addedGroup) ?? -1
        : (isSystems || isRoles || isOffboarding) && addedGroup ? updated.rows.findIndex(row => row[idIndex] === addedGroup) : -1;
    const row = updated.rows[index];
    if (row) {
      if (boardView && version && !isSystems) pendingRow.current = version.row_index;
      if (group !== "all" && (byAccessState || byHistoryEnd || byStepOwner)) setGroup(groupValue(row));
      if ((isRoles || isSystems || isSettings || isLists) && group !== "all" && !inGroup(row, group)) setGroup("all");
      if (query && !row.some(cell => cell.toLowerCase().includes(query))) setSearch("");
    } else if (!version) {
      if (group !== "all" && (byAccessState || byHistoryEnd)) setGroup(addedGroup || "—");
      if (isLists && group !== "all") setGroup("all");
      if (query) setSearch("");
    } else if (isLists && group !== "all" && !updated.rows.some(row => inGroup(row, group))) {
      setGroup("all");
    }
    applyChange(() => updated);
    if (editor?.kind === "access" && editor.entry.copy) show(`Duplicated “${editor.entry.item}”`);
    if (editor?.kind === "system") show(version ? "System updated" : "System added");
    if (editor?.kind === "role") show(editor.entry.duplicate ? "Roles entry duplicated" : version ? "Roles updated" : "Roles entry added");
    if (editor?.kind === "step") show(version ? "Offboarding step updated" : "Offboarding step added");
    if (editor?.kind === "setting") show(version ? "Setting updated" : "Setting added");
    if (editor?.kind === "list") show(version ? "Lists entry updated" : "Lists entry added");
    setEditor(null);
  }

  const openedActions = opened && canEdit && opened.version && <BoardEditButton label={`Edit ${rowName(opened.row)}`} onClick={() => {
    openEditor(opened.row, "", opened.version);
    setOpened(null);
  }} />;
  const openedFields = opened && <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
    {headings.map((heading, index) => (
      <div key={index} className="min-w-0 rounded-md border border-dark-border p-3">
        <dt className="tm-muted mb-1">{heading}</dt>
        <dd className="whitespace-pre-wrap break-words">{opened.row[index] || "—"}</dd>
      </div>
    ))}
  </dl>;
  const settingDetailsPath = isSettings && opened?.settingId ? `${path}/settings/${encodeURIComponent(opened.settingId)}` : undefined;
  const openedPaths = settingDetailsPath
    ? { workPath: `${settingDetailsPath}/work`, tagsPath: `${settingDetailsPath}/tags` }
    : recordDetailPaths(opened?.recordKey, worksheet.gid);

  return (
    <Frame
      title={worksheet.label}
      pills={<>
        <span className="tm-lpill"><LayoutGrid size={12} aria-hidden />{data.rows.length} {data.rows.length === 1 ? "row" : "rows"}</span>
        <span className="tm-lpill"><Columns3 size={12} aria-hidden />{headings.length} columns</span>
      </>}
      controls={<>
        <span className="tm-hsearch [--page-search-width:280px]"><SearchBox value={search} onChange={setSearch} placeholder={`Search ${worksheet.label}…`} /></span>
        {canEdit && (!boardView || !shownGroups.some(canAddTo)) && <BoardAddButton label={addLabel} disabled={loading} onClick={() => openEditor(undefined, group)} />}
        <button type="button" className="tm-btn tm-cta" disabled={loading} title="Read the sheet again now" onClick={() => void loadWorksheet()}>
          <RefreshCw size={16} aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : ""} />{loading ? "Refreshing…" : "Refresh"}
        </button>
      </>}
      kpis={<>
        <Kpi label={isMatrix ? "Systems" : `Total ${worksheet.label.toLowerCase()}`} value={data.rows.length} color="#64748B" onClick={() => setGroup("all")} title="Show every row" />
        {[...top].sort((a, b) => countOf(b) - countOf(a)).slice(0, 4).map(value => (
          <Kpi key={value} label={filterLabel(value)} value={countOf(value)} color={colorOf(value)} icon={CircleCheck} pct={pctOf(countOf(value), data.rows.length)}
            on={group === value} onClick={() => setGroup(group === value ? "all" : value)} title={`Show ${groupLabel(value)}`} />
        ))}
        <div className="tm-hk wide oh-glance" style={tone("#64748B")}>
          <span className="tm-hkl">{groupName ? `By ${groupName.toLowerCase()}` : "Filled per column"}</span>
          <dl className="oh-nums">{glance.map(([label, n]) => <div key={label}><dt>{filterLabel(label)}</dt><dd>{n}</dd></div>)}</dl>
        </div>
      </>}

    >
      <TrackerNavigation worksheets={worksheets} active={worksheet.key} filters={filters} selectedFilter={group} />
      <div className="tm-htools">
        {!hasGroups && <DropPanel label="Columns" icon={<Columns3 size={14} aria-hidden />}>
          {() => <section className="tm-qf" aria-label="Columns"><div className="tm-qfh"><b>Columns</b></div><ul className="oh-cols">{headings.map(heading => <li key={heading}>{heading}</li>)}</ul></section>}
        </DropPanel>}
        {hasGroups && <ViewSwitch label={`${worksheet.label} view`} value={view} onChange={setView} options={VIEWS} />}
        {hasGroups && <CustomDropdown value={group} onChange={setGroup} options={[{ value: "all", label: `All ${groupName.toLowerCase().replace(/(?<!s)$/, "s")}` }, ...filters.slice(1).map(({ key, label }) => ({ value: key, label }))]} ariaLabel={`Filter by ${groupName}`} portal />}
        <button type="button" className="tm-btn ghost sm tm-hreset" disabled={group === "all" && !query} onClick={() => { setGroup("all"); setSearch(""); }}><RefreshCw size={14} aria-hidden />Reset</button>
      </div>
      {error && <p role="alert" className="tm-fielderr mx-3 mt-2">{error}</p>}
      {boardView && (rows.length > 0 || canEdit || isSystems || isRoles) ? (
        <div className="tm-hbody oh-boardbody">
          <div className="tm-kan tm-audit-board">
            {shownGroups.map(value => {
              const list = isSystems ? rows : rows.filter(row => inGroup(row, value));
              const label = filterLabel(value);
              const systemSection = isSystems ? SYSTEM_SECTIONS.find(section => section.label === value) : undefined;
              return (
                <section key={value} className="tm-kcol" aria-label={label} style={tone(colorOf(value))}>
                  <div className="tm-kh">
                    <span className="tm-glabel" style={tone(colorOf(value))}>{label}</span><span className="tm-n">{list.length}</span>
                    {canAddTo(value) && <span className="tm-kh-acts ml-auto"><BoardAddButton label={`${addLabel} to ${label}`} disabled={loading} onClick={() => openEditor(undefined, value)} /></span>}
                  </div>
                  <div className="tm-kbody">
                    {list.map((row, index) => {
                      const subKey = subKeyOf(row);
                      const subs = subtasksAt(savedSubtasks, subKey, show);
                      const canAddSub = Boolean(subs?.canEdit);
                      const editable = canEdit && rowVersions.has(row);
                      return (
                        <article key={rowVersions.get(row)?.row_index ?? index} className="tm-kcard oh-kcard tm-card-action-host relative" role="button" {...recordInteraction(row)}
                          ref={element => {
                            if (!element || rowVersions.get(row)?.row_index !== pendingRow.current) return;
                            pendingRow.current = null;
                            element.scrollIntoView({ block: "nearest", inline: "nearest" });
                          }}>
                          <div className={`tm-ktitle oh-ktitle ${["pr-8", "pr-16", "pr-24"][(editable ? 1 : 0) + (canAddSub ? 1 : 0)]}`}>{row[titleIndex] || "—"}</div>
                          <div className="tm-kc2-acts">
                            {subs && canAddSub && <AddSubtaskButton className="tm-kact" name={rowName(row)} count={subs.list.length} onClick={() => setAdding(`${value}|${subKey}`)} />}
                            {editable && editButton(row)}{menuFor(row)}
                          </div>
                          {value === NONE_ROLE_GROUP && <div className="oh-what"><span className="tm-muted">None: </span>{matrix.filter(index => isNoneRoleFlag(row[index])).map(index => headings[index]).join(", ")}</div>}
                          {isMatrix && value !== UNASSIGNED_ROLES && value !== NONE_ROLE_GROUP && (() => {
                            const others = matrix.filter(index => headings[index] !== value && worksheetFlag(row[index]) === "Y").map(index => headings[index]);
                            return <div className="oh-what"><span className="tm-muted">Also for: </span>{others.length ? others.join(", ") : "Only this role"}</div>;
                          })()}
                          {systemSection && <div className="oh-what flex items-center gap-1.5">
                            <span className="tm-muted">{systemSection.label.replace(" (Y/N)", "")}</span>
                            <span className="tm-tag">{flagOf(row, systemSection.field) || "—"}</span>
                          </div>}
                          {cardColumns.map(column => [headings[column], column] as const).map(([heading, column]) => column !== titleIndex && column !== groupIndex && !(isMatrix && matrix.includes(column)) && row[column] && !ID_COLUMN.test(heading)
                            ? <div key={column} className="oh-what"><span className="tm-muted">{heading}: </span>{/^https?:\/\//i.test(row[column]) ? <a className="tm-link" href={row[column]} target="_blank" rel="noreferrer">Open link</a> : row[column]}</div>
                            : null)}
                          {signalStore.ready && signalKeyOf(row) && <div className="tm-kmeta"><RowSignals name={rowName(row)} signalKey={signalKeyOf(row)} store={signalStore} report={reportSignal} /></div>}
                          {subs && <CardSubtasks list={subs.list} canEdit={subs.canEdit} onChange={subs.onChange} adding={adding === `${value}|${subKey}`} onAdding={on => setAdding(on ? `${value}|${subKey}` : null)} />}
                        </article>
                      );
                    })}
                    {!list.length && <p className="oh-kempty none">{data.rows.length ? "No matches" : "No entries yet"}</p>}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      ) : rows.length || ((isHistory || isSystems || isRoles || isOffboarding || isSettings || isLists) && visible.length) ? (
        <div className="tm-htable">
          <ColorableTable id={`Onboarding-sheet-${worksheet.key}`}><table aria-label={worksheet.label}>
            <thead><tr>{visible.map(index => <th key={index} scope="col" className={index === groupIndex || (isMatrix && matrix.includes(index)) ? "c" : ""}><span className={HEADER_PILL}>{headings[index]}</span></th>)}</tr></thead>
            <tbody>
              {rows.map((row, index) => {
                const subKey = subKeyOf(row);
                const subs = subtasksAt(savedSubtasks, subKey, show);
                const subsOpen = Boolean(subs) && openSubs.has(subKey);
                return (<Fragment key={rowVersions.get(row)?.row_index ?? index}>
                  <tr className="tm-row-click" {...recordInteraction(row)}>
                    {visible.map(column => {
                      const value = row[column];
                      if (isMatrix && matrix.includes(column)) {
                        const flag = worksheetFlag(value);
                        if (isRoles && isNoneRoleFlag(value)) return <td key={column} className="c tm-muted">None</td>;
                        return <td key={column} className="c">{flag === "Y"
                          ? <span className="oh-yes" style={tone(colorOf(headings[column]))} aria-label="Yes"><CircleCheck size={14} aria-hidden /></span>
                          : <span className="tm-muted" aria-label={flag ? "No" : "No value"}>{isRoles ? flag || value || "—" : "—"}</span>}</td>;
                      }
                      const content = !value ? <span className="tm-muted">—</span>
                        : column === groupIndex ? <span className="tm-gchip" style={tone(colorOf(groupValue(row)))}>{groupValue(row)}</span>
                          : /^https?:\/\/\S+$/i.test(value) ? <a className="tm-link" href={value} target="_blank" rel="noreferrer">{value.replace(/^https?:\/\//, "")}</a>
                            : value;
                      return (
                        <td key={column} className={column === titleIndex ? "oh-item" : column === groupIndex ? "c" : ID_COLUMN.test(headings[column]) ? "oh-idcell" : "oh-wcell"} title={ID_COLUMN.test(headings[column]) ? value : undefined}>
                          {column === titleIndex ? <div className="oh-itemline"><span className="oh-itemname">{content}</span>
                            <span className="oh-itemactions inline-flex items-center whitespace-nowrap">
                              {subs && <SubtaskChip count={subs.list.length} open={subsOpen} onToggle={() => toggleSubs(subKey)} name={rowName(row)} canAdd={subs.canEdit} />}
                              <RowSignals name={rowName(row)} signalKey={signalKeyOf(row)} store={signalStore} report={reportSignal} />
                              {canEdit && rowVersions.has(row) && editButton(row, true)}{menuFor(row, true)}
                            </span></div> : content}
                        </td>
                      );
                    })}
                  </tr>
                  {subsOpen && subs && subs.list.map(sub => (
                    <tr key={sub.id} className="tm-subrow tm-steprow"><td colSpan={visible.length} className="oh-subcell"><SubtaskLine list={subs.list} sub={sub} canEdit={subs.canEdit} onChange={subs.onChange} /></td></tr>
                  ))}
                  {subsOpen && subs?.canEdit && (
                    <tr className="tm-subrow tm-steprow"><td colSpan={visible.length} className="oh-subcell"><SubtaskAdder list={subs.list} canEdit onChange={subs.onChange} autoFocus={!subs.list.length}
                      onDismiss={() => { if (!subs.list.length) closeSubs(subKey); }} /></td></tr>
                  )}
                </Fragment>);
              })}
              {!rows.length && <tr><td className="oh-sheetempty" colSpan={visible.length}><div className="tm-empty">{emptyMessage}</div></td></tr>}
            </tbody>
          </table></ColorableTable>
        </div>
      ) : <div className="tm-empty">{emptyMessage}</div>}
      <div className="tm-hfoot"><span>{rows.length} of {data.rows.length} rows</span></div>
      {editor?.kind === "access" && <AccessEditorDialog entry={editor.entry} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {editor?.kind === "history" && <HistoryEditorDialog entry={editor.entry} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {editor?.kind === "system" && <SystemEditorDialog entry={editor.entry} categories={categories} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {editor?.kind === "role" && <RoleEditorDialog entry={editor.entry} existingSystemIds={roleSystemIds} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {editor?.kind === "step" && <OffboardingStepEditorDialog entry={editor.entry} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {editor?.kind === "setting" && <SettingEditorDialog entry={editor.entry} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {editor?.kind === "list" && <ListEditorDialog entry={editor.entry} path={path} onClose={() => setEditor(null)} onSave={handleSave} onRefresh={() => void loadWorksheet(true)} />}
      {opened && <OnboardingDetailsDialog section={worksheet.label} name={rowName(opened.row)} id={opened.row[idIndex]}
        trackerPath={TRACKER_API} {...openedPaths} sheetTags={Boolean(settingDetailsPath)}
        unavailableMessage={opened.recordKey === null ? "This row has an identical copy in the sheet. Give the rows unique values before adding record details." : undefined}
        subtasks={subtasksAt(savedSubtasks, subKeyOf(opened.row, opened.recordKey), show)} canEdit={savedSubtasks?.canEdit ?? canEdit}
        actions={openedActions} onClose={() => setOpened(null)}>{openedFields}</OnboardingDetailsDialog>}
      {recordAction?.kind === "duplicate" && <RecordDuplicateDialog section={worksheet.label} name={rowName(recordAction.row)}
        onClose={() => setRecordAction(null)} onDuplicate={(name, requestId) => changeWorksheet(recordAction, { name, requestId })} />}
      {recordAction?.kind === "delete" && <RecordDeleteDialog detail={`“${rowName(recordAction.row)}” will be removed from the ${worksheet.label} worksheet.`}
        onClose={() => setRecordAction(null)} onDelete={() => changeWorksheet(recordAction)} />}
      <NoticeToast notice={notice} onDismiss={dismiss} />
    </Frame>
  );
}

const WORKSHEETS_CACHE = "onboarding.worksheets";

export default function OnboardingTrackerPage() {
  const [params] = useSearchParams();
  // The sheet's tab list from the last visit, so every section shows in the panel at once while it refreshes.
  const [worksheets, setWorksheets] = useState<WorksheetTab[] | null>(() => { try { return JSON.parse(localStorage.getItem(WORKSHEETS_CACHE) || "null"); } catch { return null; } });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function loadWorksheets() {
    setLoading(true);
    setError("");
    try {
      const tabs = await request<WorksheetTab[]>(`${TRACKER_API}/worksheets`);
      setWorksheets(tabs);
      try { localStorage.setItem(WORKSHEETS_CACHE, JSON.stringify(tabs)); } catch { /* storage unavailable: list just loads each visit */ }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadWorksheets(); }, []);

  const requested = params.get("tab") || PEOPLE_TAB.key;
  const active = worksheets?.find(tab => tab.key === requested);
  if (!worksheets && requested !== PEOPLE_TAB.key) {
    return <>
      <TrackerNavigation worksheets={[PEOPLE_TAB]} active={requested} />
      {loading
        ? <PageLoader name="Onboarding Tracker" />
        : <PageLoadError name="Onboarding Tracker worksheets" message={error} onRetry={() => void loadWorksheets()} />}
    </>;
  }

  if (worksheets && active && active.key !== PEOPLE_TAB.key) return <WorksheetView key={active.gid} worksheet={active} worksheets={worksheets} />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {error && (
        <div role="alert" className="flex items-center gap-3 border-b border-dark-border px-5 py-2 text-xs text-dark-text2">
          <span>{error}</span>
          <button type="button" className="btn-secondary text-xs" onClick={() => void loadWorksheets()}>Retry worksheet list</button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <PeopleTracker worksheets={worksheets ?? [PEOPLE_TAB]} onGroupAdded={() => void loadWorksheets()} />
      </div>
    </div>
  );
}
