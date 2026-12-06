/**
 * The Plan: where everything is seen, and nothing gets done.
 *
 * One place to lay the whole page out — like the communication board's map —
 * then push each piece where it belongs: a task (work to do now), a skill
 * (a way of working to keep), or just leave it on the map. Three views of the
 * same plan: the Map (the page in one picture), a Sheet, and a Board.
 */
import { Columns3, ListChecks, Map as MapIcon, Plus, Send, Sparkles, Table2, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { BoardResponse, BoardTask } from "../../components/task_management/model";
import { errorMessage, useApplyOpsMutation, useCreateTaskMutation } from "../../store/taskManagementApi";
import { useSaveWorkspaceMutation } from "../api/v2Api";
import type { MapBranch, MapLeaf, Workspace } from "../types";
import { asRow, ItemPopup } from "../workspace/ItemViews";
import { LEAF_ICON, LEAF_KIND, leafId, PlanMap } from "./PlanMap";
import { IconSwitch } from "../ui/Controls";
import { OldBoard } from "../ui/OldBoard";
import { taskCategory } from "../tasks/Categories";
import { taskIsDone } from "../tasks/TaskSheet";
import { newStepId } from "../skills/SkillSteps";

type PlanItem = NonNullable<Workspace["plan"]>[number];
export interface PlanCategory { label: string; color: string }

/** Where a plan item stands. Planning words, not doing words: the doing happens in Tasks. */
const STAGES = [
  { key: "idea", label: "💡 Idea", color: "#64748B" },
  { key: "discussing", label: "💬 Discussing", color: "#579bfc" },
  { key: "yes", label: "👍 Yes — do it", color: "#FDAB3D" },
  { key: "parked", label: "🧊 Parked — not now", color: "#9AA4B2" },
  { key: "pushed", label: "📤 Pushed", color: "#00C875" },
] as const;
type Stage = (typeof STAGES)[number]["key"];
const stageOf = (p: PlanItem): Stage => (STAGES.some((s) => s.key === p.status) ? (p.status as Stage) : "idea");
const stage = (key: Stage) => STAGES.find((s) => s.key === key)!;

const card = "rounded-xl border border-dark-border bg-dark-bg2";
const h3 = "text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const cell = "h-8 max-w-full rounded-md border border-transparent bg-transparent px-1.5 text-[15px] text-dark-text outline-none hover:border-dark-border focus:border-dark-accent/60 disabled:opacity-60";
const newId = () => `pl-${Date.now().toString(36)}`;

export function PlanBoard({ ws, onSave, page, pageTitle, canEdit, categories, board, connectionKey, tasks, newTaskStyle }: {
  ws: Workspace;
  onSave: (next: Workspace) => Promise<unknown>;
  page: string;
  pageTitle: string;
  canEdit: boolean;
  categories: PlanCategory[];
  board?: BoardResponse;
  connectionKey: string;
  tasks: BoardTask[];
  newTaskStyle: string;
}) {
  const [view, setView] = useState<"map" | "sheet" | "board">(() => {
    try { const v = localStorage.getItem(`v2:${page}:plan-view`); return v === "sheet" || v === "board" ? v : "map"; } catch { return "map"; }
  });
  const setViewKeep = (v: "map" | "sheet" | "board") => { setView(v); try { localStorage.setItem(`v2:${page}:plan-view`, v); } catch { /* private mode */ } };
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [createTask] = useCreateTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  const [saveWorkspace] = useSaveWorkspaceMutation();

  const plan = ws.plan ?? [];
  const map = ws.map;
  const [openId, setOpenId] = useState<string | null>(null);
  // Every box on the map that is not already a plan item still opens the same pop-up.
  const mapLeaves: { id: string; branch: MapBranch; leaf: MapLeaf }[] = (map?.branches ?? []).flatMap((b) =>
    (b.leaves ?? []).map((leaf, i) => ({ id: leafId(b, i), branch: b, leaf })),
  );
  const loneLeaves = mapLeaves.filter((x) => !x.leaf.plan || !plan.some((p) => p.id === x.leaf.plan));
  const popupRows = [...plan.map((p) => asRow(p.id, p.t)), ...loneLeaves.map((x) => asRow(x.id, x.leaf.t))];
  const leafOf = (id: string) => mapLeaves.find((x) => x.id === id);
  /** Map boxes that point at a plan item, so its pop-up can say where it sits. */
  const onMap = (planId: string) => mapLeaves.filter((x) => x.leaf.plan === planId);
  const save = (list: PlanItem[]) => { setError(""); void onSave({ ...ws, plan: list }).then(undefined, () => setError("Could not save. Try again.")); };
  const patch = (id: string, p: Partial<PlanItem>) => save(plan.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const add = (area?: string) => {
    const t = draft.trim() || "New plan item";
    save([...plan, { id: newId(), t, area: area ?? categories[0]?.label, status: "idea", priority: 2 }]);
    setDraft("");
  };
  const remove = (id: string) => { if (window.confirm("Remove this plan item?")) save(plan.filter((x) => x.id !== id)); };

  // The areas: the page's categories, plus any area the plan already uses.
  const areas: PlanCategory[] = useMemo(() => {
    const known = categories.map((c) => c.label);
    const extra = [...new Set(plan.map((p) => p.area).filter((a): a is string => Boolean(a && !known.includes(a))))];
    return [...categories, ...extra.map((label) => ({ label, color: "#64748B" }))];
  }, [categories, plan]);

  const openTasks = (area: string) => tasks.filter((t) => taskCategory(t) === area && !taskIsDone(t)).length;
  const routines = (ws.skills ?? []).filter((x) => x.routine && x.routine !== "none").length;

  /** The plan item becomes a task in this category; the item stays on the map, marked pushed. */
  const pushToTask = (p: PlanItem) => {
    if (!board?.me.can_create) return;
    const list = board.lists.find((l) => /^to\s?do$/i.test(l.title))?.title ?? board.lists[0]?.title ?? "TODO";
    void createTask({ connectionKey, label: p.t, style: newTaskStyle, board_list: list, note: [p.what, p.why && `Why: ${p.why}`].filter(Boolean).join("\n") || undefined })
      .unwrap()
      .then(async (made) => {
        // The new task lands in the same category as its branch on the map.
        if (p.area && made?.id) await applyOps({ connectionKey, id: made.id, ops: [{ target: "tags", op: "add", value: `cat: ${p.area}` }] }).unwrap().catch(() => undefined);
        patch(p.id, { status: "pushed" });
      }, (e) => setError(errorMessage(e)));
  };

  /** The plan item becomes a skill (a way of working); the item stays, marked pushed. */
  const pushToSkill = (p: PlanItem) => {
    const all = ws.skills ?? [];
    let title = p.t;
    for (let i = 2; all.some((x) => x.title === title); i += 1) title = `${p.t} ${i}`;
    const steps = (p.how ?? []).map((text) => ({ id: newStepId(), text, doer: "bot" as const, status: "Open" as const }));
    void saveWorkspace({ page, data: { ...ws, skills: [...all, { title, summary: p.what, skillStatus: "draft", priority: 2, routine: "none", runs: [], steps, stores: [] }], plan: plan.map((x) => (x.id === p.id ? { ...x, status: "pushed" } : x)) } })
      .unwrap().then(undefined, (e) => setError(errorMessage(e)));
  };

  const pushButtons = (p: PlanItem) => canEdit && (
    <span className="flex gap-1">
      <button type="button" onClick={() => pushToTask(p)} className="btn-secondary inline-flex h-7 items-center gap-1 px-2 text-[13px]" title="Make a task out of it"><ListChecks size={12} /> → Task</button>
      <button type="button" onClick={() => pushToSkill(p)} className="btn-secondary inline-flex h-7 items-center gap-1 px-2 text-[13px]" title="Keep it as a way of working"><Sparkles size={12} /> → Skill</button>
    </span>
  );

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="text-[15px] text-red-500">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[15px] text-dark-text3">Nothing gets done here — this is where you plan and discuss whether to do a thing at all. When the answer is yes, push it to Tasks or Skills; a no gets parked, so you can see what you said no to.</p>
        <span className="ml-auto flex items-center gap-2">
          <IconSwitch
            options={[
              { key: "map" as const, label: "Map", icon: <MapIcon size={16} /> },
              { key: "sheet" as const, label: "Sheet", icon: <Table2 size={16} /> },
              { key: "board" as const, label: "Board", icon: <Columns3 size={16} /> },
            ]}
            value={view}
            onChange={setViewKeep}
          />
        </span>
      </div>

      {canEdit && (
        <div className="flex items-center gap-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Add to the plan, then Enter (e.g. SMS for carts)" className="input-field h-9 flex-1 text-[15px]" />
          <button type="button" onClick={() => add()} className="btn-secondary inline-flex h-9 items-center gap-1"><Plus size={13} /> Add</button>
        </div>
      )}

      {view === "map" && map?.branches?.length ? (
        <PlanMap map={map} planPct={(id) => plan.find((p) => p.id === id)?.pct} onOpen={setOpenId} />
      ) : null}
      {view === "map" && !map?.branches?.length && (
        <div className={`${card} overflow-x-auto p-5`}>
          {/* The hub: the page itself, with its goal under it. */}
          <div className="flex flex-col items-center">
            <div className="rounded-xl border-2 border-dark-accent bg-dark-accent/10 px-5 py-3 text-center">
              <div className="text-[17px] font-semibold text-dark-text">{pageTitle}</div>
              {ws.goal && <div className="max-w-md text-[13px] text-dark-text3">{ws.goal}</div>}
              <div className="mt-1 flex justify-center gap-3 text-[13px] text-dark-text3">
                <span>{plan.length} on the plan</span>
                <span>{tasks.filter((t) => !taskIsDone(t)).length} open tasks</span>
                <span>{(ws.skills ?? []).length} skills · {routines} routines</span>
              </div>
            </div>
            <div className="h-6 w-px bg-dark-border" />
          </div>
          {/* The rail, then one branch per category. */}
          <div className="mx-auto h-px bg-dark-border" style={{ width: "calc(100% - 120px)" }} />
          <div className="mt-0 grid gap-4 pt-6" style={{ gridTemplateColumns: `repeat(${Math.max(areas.length, 1)}, minmax(220px, 1fr))` }}>
            {areas.map((a) => {
              const items = plan.filter((p) => (p.area ?? "") === a.label);
              return (
                <div key={a.label} className="relative">
                  <div className="absolute -top-6 left-1/2 h-6 w-px bg-dark-border" />
                  <div className={`${card} overflow-hidden`} style={{ borderTop: `3px solid ${a.color}` }}>
                    <div className="flex items-center gap-2 border-b border-dark-border px-3 py-2">
                      <span className="rounded-full px-2 py-0.5 text-[13px] font-bold text-white" style={{ background: a.color }}>{a.label}</span>
                      <span className="ml-auto whitespace-nowrap text-[13px] text-dark-text3">{openTasks(a.label)} open</span>
                    </div>
                    <div className="space-y-1.5 p-2">
                      {items.map((p) => (
                        <div key={p.id} className="rounded-lg border border-dark-border bg-dark-bg px-2.5 py-2">
                          <div className="flex items-start gap-1.5">
                            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: stage(stageOf(p)).color }} title={stage(stageOf(p)).label} />
                            <div className="min-w-0 flex-1">
                              <div className="text-[13px] font-medium text-dark-text">{p.t}</div>
                              {p.what && <div className="truncate text-[13px] text-dark-text3">{p.what}</div>}
                              {p.why && <div className="truncate text-[13px] italic text-dark-text3">💬 {p.why}</div>}
                            </div>
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-1">
                            <span className="text-[13px] text-dark-text3">{stage(stageOf(p)).label}</span>
                            {pushButtons(p)}
                          </div>
                        </div>
                      ))}
                      {items.length === 0 && <div className="px-2 py-3 text-center text-[13px] text-dark-text3">Nothing planned here</div>}
                      {canEdit && (
                        <button type="button" onClick={() => add(a.label)} className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-dark-border px-2 py-1.5 text-[13px] text-dark-text3 hover:text-dark-text">
                          <Plus size={12} /> Add here
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {view === "sheet" && (
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full border-collapse">
            <thead>
              <tr>{["Plan item", "Category", "Stage", "What it is", "Our talk — for / against", "Push", ""].map((h, i) => <th key={i} className="whitespace-nowrap border-b border-dark-border bg-dark-bg3/60 px-3 py-2 text-left text-[13px] font-bold uppercase tracking-wide text-dark-text3">{h}</th>)}</tr>
            </thead>
            <tbody>
              {plan.map((p) => (
                <tr key={p.id} className="border-b border-dark-border/60 hover:bg-dark-bg3/40">
                  <td className="max-w-[360px] px-3 py-1.5"><input value={p.t} disabled={!canEdit} onChange={(e) => patch(p.id, { t: e.target.value })} className={`${cell} w-full font-medium`} aria-label="Plan item" /></td>
                  <td className="px-3 py-1.5">
                    <select value={p.area ?? ""} disabled={!canEdit} onChange={(e) => patch(p.id, { area: e.target.value })} className={cell} aria-label="Category">
                      <option value="">—</option>
                      {areas.map((a) => <option key={a.label} value={a.label}>{a.label}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-1.5">
                    <select value={stageOf(p)} disabled={!canEdit} onChange={(e) => patch(p.id, { status: e.target.value })} className={cell} aria-label="Stage">
                      {STAGES.map((st) => <option key={st.key} value={st.key}>{st.label}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-1.5"><input value={p.what ?? ""} disabled={!canEdit} onChange={(e) => patch(p.id, { what: e.target.value })} className={`${cell} w-full`} placeholder="One line on what it is" aria-label="What it is" /></td>
                  <td className="px-3 py-1.5"><input value={p.why ?? ""} disabled={!canEdit} onChange={(e) => patch(p.id, { why: e.target.value })} className={`${cell} w-full`} placeholder="The case for it, the doubts, who said what" aria-label="Our talk" /></td>
                  <td className="whitespace-nowrap px-3 py-1.5"><span className="flex gap-1"><button type="button" onClick={() => setOpenId(p.id)} className="btn-secondary inline-flex h-7 items-center px-2 text-[13px]">Open</button>{pushButtons(p)}</span></td>
                  <td className="px-3 py-1.5">{canEdit && <button type="button" onClick={() => remove(p.id)} className="rounded p-1 text-red-600 hover:bg-dark-bg3" aria-label="Remove"><Trash2 size={13} /></button>}</td>
                </tr>
              ))}
              {plan.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-[15px] text-dark-text3">Nothing on the plan yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {view === "board" && (
        <OldBoard
          columns={areas.map((a) => ({ key: a.label, label: a.label, color: a.color, items: plan.filter((p) => (p.area ?? "") === a.label) }))}
          keyOf={(p) => p.id}
          onOpen={(p) => setOpenId(p.id)}
          onDropCard={canEdit ? (area, id) => patch(id, { area }) : undefined}
          empty="Nothing planned here"
          card={(p) => (
            <>
              <div className="flex items-start gap-1.5">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: stage(stageOf(p)).color }} />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-dark-text">{p.t}</div>
                  {p.what && <div className="truncate text-[13px] text-dark-text3">{p.what}</div>}
                </div>
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-1">
                <span className="text-[13px] text-dark-text3">{stage(stageOf(p)).label}</span>
                {pushButtons(p)}
              </div>
            </>
          )}
        />
      )}

      {/* The same pop-up as a task: Overview, Analytics, Tasks, Files, Activity — plus Push to task / Push to skills. */}
      <ItemPopup
        rows={popupRows}
        openId={openId}
        page={page}
        context={`${pageTitle} · Plan`}
        kind="Plan"
        onOpen={setOpenId}
        onClose={() => setOpenId(null)}
        headerExtra={(r) => {
          const p = plan.find((x) => x.id === r.id);
          const lone = leafOf(r.id);
          const item = p ?? (lone ? { id: lone.id, t: lone.leaf.t, what: lone.leaf.d, area: lone.branch.name } as PlanItem : null);
          if (!item || !canEdit) return null;
          return p && stageOf(p) === "pushed"
            ? <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[13px] font-semibold text-emerald-700 dark:text-emerald-300">📤 Pushed</span>
            : pushButtons(item);
        }}
        subtitle={(r) => {
          const p = plan.find((x) => x.id === r.id);
          if (p) return <span className="text-[13px] text-dark-text3">{stage(stageOf(p)).label}{p.area ? ` · ${p.area}` : ""}</span>;
          const lone = leafOf(r.id);
          return lone ? <span className="text-[13px] text-dark-text3">{lone.branch.name} · {LEAF_KIND[lone.leaf.k ?? "idea"] ?? ""}</span> : null;
        }}
        render={(r) => {
          const p = plan.find((x) => x.id === r.id);
          if (p) {
            const boxes = onMap(p.id);
            return (
              <div className="space-y-3">
                <input value={p.t} disabled={!canEdit} onChange={(e) => patch(p.id, { t: e.target.value })} className="input-field h-9 w-full text-[17px] font-semibold" aria-label="Plan item" />
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-[13px] font-semibold text-dark-text3">Category
                    <select value={p.area ?? ""} disabled={!canEdit} onChange={(e) => patch(p.id, { area: e.target.value })} className="input-field mt-1 h-9 w-full text-[15px]">
                      <option value="">—</option>
                      {areas.map((a) => <option key={a.label} value={a.label}>{a.label}</option>)}
                    </select>
                  </label>
                  <label className="text-[13px] font-semibold text-dark-text3">Stage
                    <select value={stageOf(p)} disabled={!canEdit} onChange={(e) => patch(p.id, { status: e.target.value })} className="input-field mt-1 h-9 w-full text-[15px]">
                      {STAGES.map((st) => <option key={st.key} value={st.key}>{st.label}</option>)}
                    </select>
                  </label>
                </div>
                <div>
                  <div className={`${h3} mb-1`}>What it is</div>
                  <textarea value={p.what ?? ""} disabled={!canEdit} onChange={(e) => patch(p.id, { what: e.target.value })} rows={2} className="input-field w-full text-[15px]" placeholder="One or two lines" />
                </div>
                <div>
                  <div className={`${h3} mb-1`}>💬 Our talk — for / against</div>
                  <textarea value={p.why ?? ""} disabled={!canEdit} onChange={(e) => patch(p.id, { why: e.target.value })} rows={3} className="input-field w-full text-[15px]" placeholder="The case for it, the doubts, who said what" />
                </div>
                <div>
                  <div className={`${h3} mb-1`}>How we'd do it</div>
                  <textarea value={(p.how ?? []).join("\n")} disabled={!canEdit} onChange={(e) => patch(p.id, { how: e.target.value.split("\n").filter(Boolean) })} rows={4} className="input-field w-full text-[15px]" placeholder="One step per line — these become the subtasks or the skill's steps when you push it" />
                </div>
                {boxes.length > 0 && (
                  <div>
                    <div className={`${h3} mb-1`}>On the map</div>
                    <div className="flex flex-wrap gap-1.5">
                      {boxes.map((x) => <span key={x.id} className="rounded-full bg-dark-bg3 px-2 py-0.5 text-[13px] text-dark-text2">{x.branch.name} · {LEAF_ICON[x.leaf.k ?? ""] ?? ""} {x.leaf.t}</span>)}
                    </div>
                  </div>
                )}
                <p className="text-[13px] text-dark-text3">This is the plan. The work happens after you push it — use the buttons at the top.</p>
              </div>
            );
          }
          const lone = leafOf(r.id);
          if (!lone) return null;
          return (
            <div className="space-y-3">
              <div className="text-[17px] font-semibold text-dark-text">{LEAF_ICON[lone.leaf.k ?? ""] ?? ""} {lone.leaf.t}</div>
              <div className="text-[13px] font-semibold text-dark-text3">{lone.branch.name} · {LEAF_KIND[lone.leaf.k ?? "idea"]}</div>
              {lone.leaf.d && <p className="text-[15px] text-dark-text2">{lone.leaf.d}</p>}
              {lone.leaf.link && <a href={lone.leaf.link} target="_blank" rel="noreferrer" className="text-[15px] font-semibold text-dark-accent">Open ↗</a>}
              {canEdit && (
                <button type="button" onClick={() => {
                  const id = newId();
                  const branches = (map?.branches ?? []).map((b) => b.id !== lone.branch.id ? b : { ...b, leaves: (b.leaves ?? []).map((l, i) => (leafId(b, i) === lone.id ? { ...l, plan: id } : l)) });
                  void onSave({ ...ws, map: { ...map, branches }, plan: [...plan, { id, t: lone.leaf.t, what: lone.leaf.d, area: lone.branch.name, status: "idea", priority: 2 }] }).then(() => setOpenId(id), () => setError("Could not save. Try again."));
                }} className="btn-secondary inline-flex h-8 items-center gap-1"><Plus size={13} /> Put it on the plan to discuss</button>
              )}
            </div>
          );
        }}
      />
    </div>
  );
}
