import { useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Hash, LayoutGrid, Link2, ListPlus, RotateCcw, Sheet, ShieldCheck, SquareKanban, Trash2, User, X } from "lucide-react";
import { request } from "../../lib/api";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import { ConfirmDialog } from "../customer-master/ConfirmDialog";
import { PanelColumnControls as PC } from "../panelColumns/PanelColumnControls";
import { errorMessage, useGetBoardConnectionQuery, useApplyOpsMutation, useCreateTaskMutation, usePatchTaskMutation } from "../../store/taskManagementApi";
import { type MenuItem } from "../task_management/RowMenu";
import { ChoiceMenu, NoticeToast, PersonMenu, ViewSwitch, useNotice } from "../task_management/ui";
import { newClientId, shortDate, type Op } from "../task_management/model";
import { AuditConnection } from "../audit/AuditConnection";
import { type BellSection } from "../task_management/NotificationBell";
import { Item, View, Status, Quick } from "./types";
import { AUDIT_KEY, VIEW_KEY, PRIORITIES, TASK_PRIORITY, STATUSES, STATUS_KEYS, STATUS, GROUPS, GroupKey } from "./config";
import { tagsOf, titleOf, codeOf, statusOf, groupOf, isLate, toolSteps, emptyQuick, tone } from "./helpers";
import { PriorityPill, StatusPill } from "./views/cells";
import { AuditSheet } from "./views/SheetView";
import { AuditBoard } from "./views/BoardView";
import { AuditPopup } from "./popup/AuditPopup";
import { NewCheck } from "./popup/NewCheck";
import { MissingCheck } from "./popup/MissingCheck";
import { useAuditData } from "./hooks/useAuditData";
import { PageHeader } from "./page/PageHeader";
import "../task_management/template.css";

export function AuditTemplateBoard({ auth, title = "Audit" }: { auth?: { user?: unknown }; title?: string }) {
  const { pathname } = useLocation();
  const tab = AUDIT_KEY;
  // Panel keys are "<section>.<table>" (one dot); its own key keeps the hub's columns apart from the old sheet's.
  const panelKey = `audit.${tab}_hub`;
  const { data, setData, failed, load } = useAuditData(tab, panelKey);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<GroupKey | "all">("all");
  const [statusF, setStatusF] = useState<Status | "">("");
  const [priorityF, setPriorityF] = useState("");
  const [ownerF, setOwnerF] = useState("");
  const [quick, setQuick] = useState<Quick>(emptyQuick);
  const [draft, setDraft] = useState<Quick>(emptyQuick);
  const [view, setView] = useState<View>(() => { try { return localStorage.getItem(VIEW_KEY) === "board" ? "board" : "sheet"; } catch { return "sheet"; } });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirm, setConfirm] = useState<Item[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [page, setPage] = useState<"checks" | "connection">("checks");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { notice, show, dismiss } = useNotice();
  const openId = Number(params.get("check")) || null;

  // "Create fix task" lands on the same board Task Management shows.
  const { data: boardConnection } = useGetBoardConnectionQuery();
  const connectionKey = boardConnection?.connection_key ?? "default_connection";
  const [createTask] = useCreateTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [patchTask] = usePatchTaskMutation();

  const changeView = (next: View) => { setView(next); setSelected(new Set()); try { localStorage.setItem(VIEW_KEY, next); } catch { /* private mode */ } };
  const open = useCallback((id: number | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (id) next.set("check", String(id)); else next.delete("check");
    return next;
  }, { replace: true }), [setParams]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const fields = data?.audit.fields ?? [];
  const canEdit = Boolean(data?.can_edit);
  const people = useMemo(() => data?.people ?? [], [data]);
  const owners = useMemo(() => [...new Set(items.map((i) => i.data.owner).filter((o): o is string => Boolean(o)))].sort(), [items]);
  const subcategories = useMemo(() => [...new Set(items.map((i) => i.data.subcategory).filter(Boolean))].sort(), [items]);
  const allTags = useMemo(() => [...new Set(items.flatMap(tagsOf))].sort(), [items]);
  const countAll = useCallback((test: (item: Item) => boolean) => items.filter(test).length, [items]);
  // KPIs and quick-filter counts follow the category picked on the left (BUG-40).
  const inGroup = useMemo(() => (group === "all" ? items : items.filter((i) => groupOf(i) === group)), [items, group]);
  const countBy = useCallback((test: (item: Item) => boolean) => inGroup.filter(test).length, [inGroup]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const status = statusOf(item);
      if (group !== "all" && groupOf(item) !== group) return false;
      if (statusF && status !== statusF) return false;
      if (priorityF && item.data.priority !== priorityF) return false;
      if (ownerF && (item.data.owner || "") !== ownerF) return false;
      if (quick.stat.size && !quick.stat.has(status)) return false;
      if (quick.pri.size && !quick.pri.has(item.data.priority)) return false;
      if (!q) return true;
      return [item.data.code, item.data.subcategory, item.data.check, item.data.tool, item.data.meaning, item.data.pass_criteria, item.data.owner, ...tagsOf(item)]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [items, query, group, statusF, priorityF, ownerF, quick]);

  // Optimistic: the row changes at once; a failed save puts it back and says why.
  const save = useCallback(async (item: Item, field: string, value: string) => {
    if ((item.data[field] ?? "") === value) return true;
    const before = item;
    setData((prev) => prev && { ...prev, items: prev.items.map((row) => row.id === item.id ? { ...row, data: { ...row.data, [field]: value } } : row) });
    try {
      const saved = await request<Item>(`/audits/${tab}/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ field, value }) });
      setData((prev) => prev && { ...prev, items: prev.items.map((row) => row.id === item.id ? saved : row) });
      return true;
    } catch (error) {
      setData((prev) => prev && { ...prev, items: prev.items.map((row) => row.id === item.id ? before : row) });
      show(error instanceof Error ? error.message : "Couldn't save", "error");
      return false;
    }
  }, [tab, show]);

  const createCheck = async (values: Record<string, string>) => {
    try {
      const item = await request<Item>(`/audits/${tab}/items`, { method: "POST", body: JSON.stringify({ data: values }) });
      setData((prev) => prev && { ...prev, items: [...prev.items, item] });
      setCreating(false);
      open(item.id);
      show(`${codeOf(item)} added`);
      return true;
    } catch (error) {
      show(error instanceof Error ? error.message : "Couldn't add the check", "error");
      return false;
    }
  };
  const remove = async (list: Item[]) => {
    let done = 0;
    for (const item of list) {
      try {
        await request(`/audits/${tab}/items/${item.id}`, { method: "DELETE" });
        done += 1;
        setData((prev) => prev && { ...prev, items: prev.items.filter((row) => row.id !== item.id) });
        if (openId === item.id) open(null);
      } catch (error) { show(error instanceof Error ? error.message : `Couldn't delete ${codeOf(item)}`, "error"); }
    }
    setSelected(new Set());
    if (done) show(done === 1 ? `${codeOf(list[0])} moved to the Recycle Bin` : `${done} checks moved to the Recycle Bin`);
  };
  const bulk = async (list: Item[], field: string, value: string, what: string) => {
    let done = 0;
    for (const item of list) if (await save(item, field, value)) done += 1;
    if (done) show(`${what} set on ${done} ${done === 1 ? "check" : "checks"}`);
  };

  /** Template E's "Create fix task": a Task Management task with the check's steps as subtasks. */
  const fixTask = async (item: Item) => {
    const code = codeOf(item);
    const steps = toolSteps(item);
    if (item.data.pass_criteria) steps.push(`Confirm: ${item.data.pass_criteria}`);
    try {
      const { id } = await createTask({
        connectionKey, label: `Fix ${code}: ${titleOf(item)}`.slice(0, 300), board_list: "TODO",
        priority: TASK_PRIORITY[item.data.priority] ?? "Medium", assigned_user: item.data.owner || undefined,
      }).unwrap();
      const ops: Op[] = [
        ...steps.map((text): Op => ({ target: "steps", op: "add", path: [], value: { id: newClientId("s"), text: text.slice(0, 500) } })),
        { target: "tags", op: "add", value: "Audit" },
        ...(item.data.code ? [{ target: "tags", op: "add", value: item.data.code.slice(0, 40) } as Op] : []),
      ];
      await applyOps({ connectionKey, id, ops }).unwrap();
      const note = [
        item.data.meaning && `What to count: ${item.data.meaning}`,
        item.data.pass_criteria && `Pass when: ${item.data.pass_criteria}`,
        `From audit check ${code}: ${window.location.origin}${pathname}?check=${item.id}`,
      ].filter(Boolean).join("\n\n");
      await patchTask({ connectionKey, id, patch: { note: note.slice(0, 20000) } }).unwrap();
      show(`Fix task created with ${steps.length} ${steps.length === 1 ? "subtask" : "subtasks"}`, "ok",
        { label: "Open task", run: () => navigate(`/task-management?task=${id}`) });
    } catch (error) {
      show(errorMessage(error), "error");
    }
  };

  const copy = (text: string, what: string) => void navigator.clipboard?.writeText(text).then(() => show(`${what} copied`), () => show(`Couldn't copy the ${what.toLowerCase()}`, "error"));
  const menuFor = (item: Item): MenuItem[] => [
    { label: "Open", icon: <ShieldCheck size={14} />, onSelect: () => open(item.id) },
    ...(canEdit ? [{ label: "Create fix task", icon: <ListPlus size={14} />, onSelect: () => void fixTask(item) }] : []),
    { label: "Copy ID", icon: <Hash size={14} />, onSelect: () => copy(item.data.code || String(item.id), "ID") },
    { label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(`${window.location.origin}${pathname}?check=${item.id}`, "Link") },
    ...(canEdit ? [{ separator: true } as const, { label: "Delete", icon: <Trash2 size={14} />, danger: true, onSelect: () => setConfirm([item]) }] : []),
  ];
  const toggleDraftStatus = (value: Status) => setDraft((prev) => {
    const stat = new Set(prev.stat); if (stat.has(value)) stat.delete(value); else stat.add(value); return { ...prev, stat };
  });
  const toggleDraftPriority = (value: string) => setDraft((prev) => {
    const pri = new Set(prev.pri); if (pri.has(value)) pri.delete(value); else pri.add(value); return { ...prev, pri };
  });
  const draftChanged = [...draft.stat].join() !== [...quick.stat].join() || [...draft.pri].join() !== [...quick.pri].join();
  const anyFilter = group !== "all" || statusF || priorityF || ownerF || query || quick.stat.size || quick.pri.size;
  const reset = () => { setGroup("all"); setStatusF(""); setPriorityF(""); setOwnerF(""); setQuery(""); setQuick(emptyQuick()); setDraft(emptyQuick()); };

  const chosen = rows.filter((r) => selected.has(r.id));
  const current = openId ? items.find((item) => item.id === openId) ?? null : null;
  const total = inGroup.length;
  const pct = (x: number) => (total ? Math.round((x / total) * 100) : 0);
  const errorsByGroup = GROUPS.map((g) => ({ g, v: countAll((i) => groupOf(i) === g.key && statusOf(i) === "error") })).sort((a, b) => b.v - a.v);
  const maxErrors = Math.max(1, ...errorsByGroup.map((x) => x.v));
  const viewProps = { rows, canEdit, people, save, menuFor, open };
  // The bell: checks past their next-check date, and errors nobody owns yet.
  const bellSections: BellSection[] = [
    { title: "Overdue checks", items: items.filter(isLate).map((i) => ({ id: i.id, label: titleOf(i), note: `${codeOf(i)} · next check was ${shortDate(i.data.next_check)}` })) },
    { title: "Errors with no owner", items: items.filter((i) => statusOf(i) === "error" && !i.data.owner).map((i) => ({ id: i.id, label: titleOf(i), note: `${codeOf(i)} · ${i.data.subcategory || "Audit"}` })) },
  ];

  return (
    <PageLoadingBoundary scope="page" skeletonKey="task_management" name="Audit" loading={!data && !failed} error={failed}>
      <PC.Provider panelKey={panelKey} user={auth?.user} baseVisibility>
        <div className="tm-e tm-page" style={{ background: "transparent" }}>
          <PageHeader title={title} auditLabel={data?.audit.label} page={page} setPage={setPage} query={query} setQuery={setQuery} bellSections={bellSections} open={open} canEdit={canEdit} onCreate={() => setCreating(true)} />

          <div className={`tm-scroll ${page === "checks" ? "tm-hubfix" : ""}`}>
            {page === "connection" && data ? <AuditConnection auditKey={tab} label={data.audit.label} canEdit={canEdit} onSynced={() => void load()} /> : (
            <div className="tm-hub">
              {/* KPI row — click a status to show only those checks */}
              <div className="tm-hkpis">
                <button type="button" className="tm-hk total" style={tone("#64748B")} onClick={() => setStatusF("")} title="Show every status">
                  <span className="tm-hkl">Total audit checks</span><div className="tm-hkv"><b>{total}</b></div>
                </button>
                {STATUSES.map((s) => {
                  const n = countBy((i) => statusOf(i) === s.key);
                  return (
                    <button key={s.key} type="button" aria-pressed={statusF === s.key} className={`tm-hk ${statusF === s.key ? "on" : ""}`} style={tone(s.color)}
                      onClick={() => setStatusF(statusF === s.key ? "" : s.key)} title={`Show ${s.label.toLowerCase()} checks`}>
                      <span className="tm-hkl">{s.kpi}</span>
                      <div className="tm-hkv"><b>{n}</b><small>{s.key === "passed" ? "↑ " : ""}{pct(n)}%</small></div>
                      <span className="tm-hki"><s.Icon size={16} aria-hidden /></span>
                    </button>
                  );
                })}
                <div className="tm-hk wide" style={tone("#E5484D")}>
                  <span className="tm-hkl">Errors by category</span>
                  <div className="tm-ebars">
                    {errorsByGroup.map(({ g, v }) => (
                      <button key={g.key} type="button" title={`${g.label}: ${v} ${v === 1 ? "error" : "errors"}`} onClick={() => { setGroup(g.key); setStatusF("error"); }}>
                        <em>{g.label}</em><span style={{ ...tone(g.color), ["--w" as string]: `${v ? Math.max(8, (v / maxErrors) * 100) : 0}%` }} /><small>{v}</small>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="tm-hgrid">
                <aside className="tm-hleft">
                  <nav className="tm-hcats" aria-label="Audit categories">
                    {[{ key: "all" as const, label: "All audits", color: "rgb(var(--text2))", Icon: LayoutGrid, count: items.length },
                      ...GROUPS.map((g) => ({ key: g.key, label: g.label, color: g.color, Icon: g.Icon, count: countAll((i) => groupOf(i) === g.key) }))].map((c) => (
                      <button key={c.key} type="button" aria-pressed={group === c.key} className={group === c.key ? "on" : ""} style={tone(c.color)} onClick={() => setGroup(c.key)}>
                        <c.Icon size={16} aria-hidden /><span>{c.label}</span><em>{c.count}</em>
                      </button>
                    ))}
                  </nav>
                  <section className="tm-qf" aria-label="Quick filters">
                    <div className="tm-qfh"><b>Quick filters</b>
                      {(quick.stat.size > 0 || quick.pri.size > 0 || draftChanged) && (
                        <button type="button" className="tm-ibtn sm" aria-label="Clear quick filters" title="Clear quick filters" onClick={() => { setQuick(emptyQuick()); setDraft(emptyQuick()); }}><X size={14} /></button>
                      )}
                    </div>
                    <div className="tm-qfc">
                      <div>
                        <span className="tm-qft">Status</span>
                        {STATUSES.map((s) => (
                          <label key={s.key}><input type="checkbox" checked={draft.stat.has(s.key)} onChange={() => toggleDraftStatus(s.key)} />{s.label}<em>{countBy((i) => statusOf(i) === s.key)}</em></label>
                        ))}
                      </div>
                      <div>
                        <span className="tm-qft">Priority</span>
                        {PRIORITIES.map((p) => (
                          <label key={p}><input type="checkbox" checked={draft.pri.has(p)} onChange={() => toggleDraftPriority(p)} />{p}<em>{countBy((i) => i.data.priority === p)}</em></label>
                        ))}
                      </div>
                    </div>
                    <button type="button" className="tm-btn sm tm-qfa" disabled={!draftChanged}
                      onClick={() => { setQuick({ stat: new Set(draft.stat), pri: new Set(draft.pri) }); show("Filters applied"); }}>Apply filters</button>
                  </section>
                </aside>

                <section className="tm-hmain">
                  <div className="tm-htools">
                    <ViewSwitch label="View" value={view} onChange={changeView} options={[
                      { key: "sheet", label: "Sheet", icon: <Sheet size={15} /> },
                      { key: "board", label: "Board", icon: <SquareKanban size={15} /> },
                    ]} />
                    <ChoiceMenu label="Status" value={statusF} options={["", ...STATUS_KEYS] as (Status | "")[]} onPick={setStatusF}
                      render={(k) => <span className="tm-srcopt">{k ? STATUS[k].label : "All status"}</span>} />
                    <ChoiceMenu label="Priority" value={priorityF} options={["", ...PRIORITIES]} onPick={setPriorityF}
                      render={(p) => <span className="tm-srcopt">{p || "All priority"}</span>} />
                    <ChoiceMenu label="Owner" value={ownerF} options={["", ...owners]} onPick={setOwnerF}
                      render={(o) => <span className="tm-srcopt">{o || (owners.length ? "All owners" : "No owners yet")}</span>} />
                    <button type="button" className="tm-btn ghost sm tm-hreset" disabled={!anyFilter} onClick={reset}><RotateCcw size={14} aria-hidden />Reset</button>
                    <span className="flex-1" />
                    {view === "sheet" && <PC.MasterToolbar />}
                  </div>

                  {view === "sheet" && chosen.length > 0 && (
                    <div className="tm-bulk" role="toolbar" aria-label="Selected checks">
                      <b>{chosen.length} selected</b>
                      {canEdit && <>
                        <ChoiceMenu label="Set status" value={"" as Status | ""} options={STATUS_KEYS} onPick={(k) => void bulk(chosen, "status", k, "Status")}
                          render={(k) => (k ? <StatusPill status={k} /> : <span className="tm-srcopt">Set status</span>)} />
                        <ChoiceMenu label="Set priority" value="" options={PRIORITIES as readonly string[]} onPick={(p) => void bulk(chosen, "priority", p, "Priority")}
                          render={(p) => (p ? <PriorityPill value={p} /> : <span className="tm-srcopt">Set priority</span>)} />
                        <span className="tm-bulkowner"><User size={14} aria-hidden />
                          <PersonMenu value={null} people={people} onPick={(name) => void bulk(chosen, "owner", name, "Owner")} /></span>
                        <button type="button" className="tm-btn ghost sm" onClick={() => setConfirm(chosen)}><Trash2 size={14} aria-hidden />Delete</button>
                      </>}
                      <button type="button" className="tm-btn ghost sm" onClick={() => setSelected(new Set())}>Clear selection</button>
                    </div>
                  )}

                  {!rows.length
                    ? <div className="tm-empty">No audit checks match these filters. {anyFilter && <button type="button" className="tm-link" onClick={reset}>Reset filters</button>}</div>
                    : view === "sheet"
                      ? <AuditSheet {...viewProps} openId={openId} selected={selected} onSelect={setSelected} />
                      : <div className="tm-hbody"><AuditBoard {...viewProps} /></div>}

                  <div className="tm-hfoot">
                    <span>{rows.length} of {total} checks</span>
                  </div>
                </section>
              </div>
            </div>
            )}
          </div>

          {current && data && (
            <AuditPopup key={current.id} item={current} label={data.audit.label} fields={fields} canEdit={canEdit} rows={rows} people={people}
              allTags={allTags} save={save} onOpen={open} onFixTask={fixTask} menu={menuFor(current)} />
          )}
          {openId && data && !current && <MissingCheck onClose={() => open(null)} />}
          {creating && data && (
            <NewCheck items={items} fields={fields} subcategories={subcategories} defaultGroup={group} onCancel={() => setCreating(false)} onCreate={createCheck} />
          )}
          {confirm && (
            <ConfirmDialog open title={confirm.length === 1 ? "Delete this check?" : `Delete ${confirm.length} checks?`} size="md" confirmVariant="solid"
              confirmLabel="Delete" cancelLabel={confirm.length === 1 ? "Keep it" : "Keep them"}
              detail={<><strong className="font-mono">{confirm.slice(0, 6).map(codeOf).join(", ")}{confirm.length > 6 ? "…" : ""}</strong> will move to the Recycle Bin. An admin can restore {confirm.length === 1 ? "it" : "them"} from Settings › Recycle Bin.</>}
              onCancel={() => setConfirm(null)} onConfirm={() => { const list = confirm; setConfirm(null); void remove(list); }} />
          )}
          <NoticeToast notice={notice} onDismiss={dismiss} />
        </div>
      </PC.Provider>
    </PageLoadingBoundary>
  );
}
