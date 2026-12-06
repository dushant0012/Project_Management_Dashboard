import { ChevronDown, ChevronsDownUp, ChevronsUpDown, CircleAlert, LayoutDashboard, ListChecks, Palette, Plug, RefreshCw, ShieldCheck, Sparkles, Store, Target } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useGetLookQuery, useGetMasterLookQuery, useGetPageQuery, useGetWorkspaceQuery, useSaveLookMutation, useSaveWorkspaceMutation } from "../../api/v2Api";
import { CustomizePanel } from "../../ui/CustomizePanel";
import { canSeeTab, PeopleList, useAddedColumns } from "../../ui/addedColumns";
import { withSharedTabs } from "../../popup/sharedTabs";
import { useV2Access } from "../../access/useV2Access";
import { assigneeChoices } from "../../../components/task_management/model";

import { accentVars } from "../../ui/look";
import { PageTaskViews } from "../../tasks/PageTaskViews";
import { SectionTabs, type Section } from "../../ui/SectionTabs";
import { AuditsSection, PlanSection, SkillsSection } from "../../workspace/WorkspaceSections";
import { ConnectionsSection } from "../../workspace/ConnectionsSection";
import { StarterTasks } from "../../tasks/StarterTasks";
import { Popup, type PopupTab } from "../../popup/Popup";
import { FixBadge } from "../../tasks/FixBadge";
import { fixStage, taskStyleFor, usePageTasks } from "../../tasks/recordTasks";
import type { DateRange, TreeRow, Workspace } from "../../types";
import { ColumnsMenu, useStoredVisibility } from "../../ui/ColumnsMenu";
import { ChoiceSelect, RangePicker, rangeForDays, SearchInput, Segmented, type SegmentOption } from "../../ui/Controls";
import { DataTable, type ExtraColumn } from "../../ui/DataTable";
import { PageHeader } from "../../ui/PageHeader";
import { LIVE_PAGES, SyncButton } from "../../ui/SyncButton";
import { VerdictPill } from "../../ui/Review";
import { Scorecard, type ScoreItem } from "../../ui/Scorecard";
import { StatCards } from "../../ui/StatCards";
import { TEMPLATE_NAME, useTopBlocks } from "../../ui/topBlocks";
import { pageValue, PinnedCards, useColumnLookSaver, useOverviewLayout, useOverviewPins } from "../../ui/columnTools";
import { keyNumbers, LayoutSwitch, RecordAudit, RecordBoard, type RecordLayout } from "../master/RecordViews";
import { RecordSubtasks } from "../../tasks/SubtaskWork";
import { TASK_TAB } from "../../popup/Popup";
import { HEALTH_LABEL, HealthBadge, type Health } from "../../ui/StatusBadge";
import { auditRows, buildTree, filterTree, HEALTH_RANK, rowMatchesText, sumTotals } from "./audit";
import { AuditOverview, draftFor } from "./AuditOverview";
import { BulkCreateTasks, type BulkItem } from "../../tasks/BulkCreateTasks";
import { Delta } from "../../ui/Delta";
import type { AuditConfig, AuditedRow } from "./types";
import { OfficialBadge } from "../../ui/OfficialBadge";

type HealthFilter = "all" | Health;
type View = "audit" | "plan" | "tasks" | "audits" | "skills" | "connections";

/**
 * Sample-numbers switch, remembered on this browser for every v2 page.
 * On by default while the rebuild is being designed; the banner says so.
 */
function useSampleMode(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem("v2:sample") !== "0";
    } catch {
      return true;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem("v2:sample", v ? "1" : "0");
    } catch {
      /* private mode: keep for this visit */
    }
  };
  return [on, set];
}

function useStoredFlag(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v === "1";
    } catch {
      return fallback;
    }
  });
  return [
    on,
    (v) => {
      setOn(v);
      try {
        localStorage.setItem(key, v ? "1" : "0");
      } catch {
        /* private mode */
      }
    },
  ];
}

const FIX_RANK = { stuck: 6, sent_back: 5, open: 4, doing: 3, review: 2, fixed: 1 } as const;

/**
 * Audit template: pull the data, judge every row against the page's checks
 * (Problem / Needs attention / Good), and turn what's wrong into tasks in
 * Task Management — with the fix steps, an owner (person or bot) and a due
 * date — then follow them in the Tasks view until they're fixed.
 */
export function AuditTemplate({ config, canEdit }: { config: AuditConfig; canEdit: boolean }) {
  const [params, setParams] = useSearchParams();
  const range: DateRange = useMemo(() => {
    const start = params.get("start");
    const end = params.get("end");
    return start && end ? { start, end } : rangeForDays(config.defaultDays ?? 30);
  }, [params, config.defaultDays]);
  const group = params.get("group") ?? "all";
  const store = params.get("store") ?? "all";
  const healthFilter = (params.get("status") ?? "all") as HealthFilter;
  const view = (params.get("view") ?? "audit") as View;
  const openId = params.get("row");
  const layout = (params.get("layout") === "board" ? "board" : "sheet") as RecordLayout;

  const update = useCallback(
    (changes: Record<string, string | null>) => {
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          for (const [k, v] of Object.entries(changes)) {
            if (v === null || v === "" || v === "all" || (k === "view" && v === "audit")) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const [search, setSearch] = useState("");
  const [expandAll, setExpandAll] = useState<boolean | undefined>(undefined);
  const [order, setOrder] = useState<TreeRow[]>([]);
  const [requestedTab, setRequestedTab] = useState<{ key: string; nonce: number } | null>(null);
  const [showChange, setShowChange] = useStoredFlag(`v2:${config.key}:showChange`, false);
  // Hidden columns: the page's defaults, then what the team hid in Customize, then each person's own choice.
  const { data: lookData } = useGetLookQuery(config.key);
  // Same pop-up as the AI master template: its tab names, order and hidden tabs.
  const { data: masterLook } = useGetMasterLookQuery(undefined);
  const look = lookData ?? {};
  const showBlock = useTopBlocks(config.key);
  const pins = useOverviewPins(config.key);
  const saveColumn = useColumnLookSaver(config.key);
  const [saveLook] = useSaveLookMutation();
  const [customizing, setCustomizing] = useState(false);
  const [myVisibility, setVisibility] = useStoredVisibility(`v2:${config.key}:columns:mine`, {});
  const visibility = useMemo(
    () => ({
      ...Object.fromEntries((config.hiddenColumns ?? []).map((k) => [k, false])),
      ...Object.fromEntries(Object.entries(look.columns ?? {}).filter(([, c]) => c.hidden !== undefined).map(([k, c]) => [k, !c.hidden])),
      ...myVisibility,
    }),
    [config.hiddenColumns, look.columns, myVisibility],
  );

  const [sample, setSample] = useSampleMode();
  const { data, isFetching, isError, refetch } = useGetPageQuery({ page: config.key, start: range.start, end: range.end, sample });
  const fields = data?.fields ?? [];
  const tasks = usePageTasks(config.key);
  const { data: ws } = useGetWorkspaceQuery(config.key);
  const [saveWorkspace] = useSaveWorkspaceMutation();
  const onSaveWorkspace = (next: Workspace) => saveWorkspace({ page: config.key, data: next }).unwrap();
  const isPlanTask = (t: { style: string | null }) => /^audit:\s*[^:]+:plan:/i.test(t.style ?? "");

  const tree = useMemo(() => buildTree(data?.rows ?? []), [data]);
  const audited = useMemo(() => auditRows(tree, config), [tree, config]);
  const auditOf = useCallback((r: TreeRow): AuditedRow => audited.get(r.id) ?? { health: "good", findings: [], dismissed: [] }, [audited]);

  const inStore = useMemo(() => (store === "all" ? tree : tree.filter((r) => r.fields.store === store)), [tree, store]);
  const inGroup = useMemo(() => (group === "all" ? inStore : inStore.filter((r) => r.group === group)), [inStore, group]);
  const shown = useMemo(() => {
    let rows = inGroup;
    if (healthFilter !== "all") rows = filterTree(rows, (r) => auditOf(r).health === healthFilter);
    if (search.trim()) rows = filterTree(rows, (r) => rowMatchesText(r, search));
    return rows;
  }, [inGroup, healthFilter, search, auditOf]);

  const totals = useMemo(() => {
    const t = sumTotals(shown, fields, config.deriveTotals);
    for (const k of data?.meta.unavailable ?? []) t[k] = null;
    return t;
  }, [shown, fields, config.deriveTotals, data]);

  const rowsById = useMemo(() => {
    const map = new Map<string, TreeRow>();
    const walk = (r: TreeRow) => {
      map.set(r.id.toLowerCase(), r);
      r.children.forEach(walk);
    };
    tree.forEach(walk);
    return map;
  }, [tree]);
  const openRow = openId ? rowsById.get(openId.toLowerCase()) ?? null : null;
  const rowForTask = (t: { style: string | null }) => rowsById.get((t.style ?? "").replace(/^audit:\s*[^:]+:/i, "").trim().toLowerCase()) ?? null;

  const healthLabel = (h: Health) => look.statuses?.[h]?.label || (h === "idle" ? config.idleLabel ?? HEALTH_LABEL.idle : HEALTH_LABEL[h]);
  const badge = (h: Health) => <HealthBadge health={h} label={healthLabel(h)} color={look.statuses?.[h]?.color || undefined} />;
  const countHealth = (h: Health) => inGroup.filter((r) => auditOf(r).health === h).length;

  const groupOptions: SegmentOption<string>[] = [
    { key: "all", label: "All", count: inStore.length },
    ...(data?.meta.groups ?? []).map((g) => ({ key: g.key, label: look.groups?.[g.key] || g.label, count: inStore.filter((r) => r.group === g.key).length })),
  ];
  const stores = data?.meta.stores ?? [];
  const healthOptions: SegmentOption<HealthFilter>[] = [
    { key: "all", label: "Any status" },
    { key: "problem", label: healthLabel("problem"), count: countHealth("problem"), tone: "red" },
    { key: "attention", label: healthLabel("attention"), count: countHealth("attention"), tone: "amber" },
    { key: "good", label: healthLabel("good"), count: countHealth("good"), tone: "green" },
  ];
  // Every problem finding on a shown top-level row that has no task yet.
  const bulkItems: BulkItem[] = useMemo(() => {
    const out: BulkItem[] = [];
    for (const r of shown) {
      for (const f of auditOf(r).findings) {
        if (f.check.severity !== "problem" || f.check.key.startsWith("children-")) continue;
        out.push({ row: r, finding: f, draft: draftFor(f, r) });
      }
    }
    return out;
  }, [shown, auditOf]);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const planTasks = tasks.tasks.filter(isPlanTask);
  const fixTasks = tasks.tasks.filter((t) => !isPlanTask(t) && (store === "all" || rowForTask(t)?.fields.store === store));
  // With no Plan section, plan tasks live in Tasks too: one place for every task.
  const oneTaskList = Boolean(config.sections && !config.sections.includes("plan"));
  const taskList = oneTaskList ? tasks.tasks : fixTasks;
  const openCount = (list: typeof fixTasks) => list.filter((t) => fixStage(t) !== "fixed").length;
  const sections: Section<View>[] = [
    { key: "audit", label: look.sections?.audit || "Overview", icon: <LayoutDashboard size={15} /> },
    { key: "plan", label: look.sections?.plan || "Plan", icon: <Target size={15} />, count: openCount(planTasks) },
    { key: "tasks", label: look.sections?.tasks || "Tasks", icon: <ListChecks size={15} />, count: openCount(taskList) },
    { key: "audits", label: look.sections?.audits || "Audits", icon: <ShieldCheck size={15} />, count: (ws?.audits?.length ?? 0) + config.checks.length },
    { key: "skills", label: look.sections?.skills || "Skills", icon: <Sparkles size={15} />, count: ws?.skills?.length ?? 0 },
    { key: "connections", label: look.sections?.connections || "Connections", icon: <Plug size={15} /> },
  ];

  const added = useAddedColumns(config.key, look, canEdit);
  const people = useMemo(() => (tasks.board ? assigneeChoices(tasks.board) : []), [tasks.board]);
  const lockedTabs = useV2Access().hiddenTabs(config.key);
  const shownSections = sections.filter((x) => (!config.sections || config.sections.includes(x.key)) && canSeeTab(look, x.key, tasks.board?.me, lockedTabs));
  // A tab this person may not see never shows, even from an old link.
  const first = shownSections[0]?.key;
  useEffect(() => {
    if (first && !shownSections.some((x) => x.key === view)) update({ view: first });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, view, shownSections.length]);

  const extraColumns: ExtraColumn[] = useMemo(
    () => [
      {
        id: "_health",
        header: "Status",
        render: (r) => badge(auditOf(r).health),
        sortValue: (r) => HEALTH_RANK[auditOf(r).health],
      },
      {
        id: "_review",
        header: "Our take",
        render: (r) => <VerdictPill review={r.review} />,
        sortValue: (r) => (r.review ? { bad: 3, warn: 2, good: 1, neutral: 0 }[r.review.tone] : null),
      },
      {
        id: "_owner",
        header: "Owner",
        render: (r) => (r.meta?.owner ? <span className="text-dark-text2">{r.meta.owner}</span> : <span className="text-dark-text3">–</span>),
        sortValue: (r) => r.meta?.owner || null,
      },
      {
        id: "_fix",
        header: "Fix · whose turn",
        render: (r) => <FixBadge fix={tasks.fixFor(r.id)} />,
        sortValue: (r) => {
          const fix = tasks.fixFor(r.id);
          return fix ? FIX_RANK[fix.stage] : null;
        },
      },
      ...added,
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auditOf, tasks.tasks, added],
  );

  const overviewTab: PopupTab = {
    key: "overview",
    label: "Overview",
    render: (ctx) => <AuditOverview ctx={ctx} config={config} audit={auditOf(ctx.row)} idleLabel={healthLabel("idle")} tasks={tasks} canEdit={canEdit} pins={{ keys: pins.second, look, onLook: canEdit ? saveColumn : undefined, onUnpin: pins.canEdit ? (k) => void pins.toggle("second", k) : undefined }} />,
  };

  const openWithTab = (row: TreeRow, tab?: string) => {
    if (tab) setRequestedTab({ key: tab, nonce: Date.now() });
    update({ row: row.id });
  };

  // The 1st overview: numbers and whole pop-up tabs switched on from a pop-up (same as the AI master template).
  const [firstLayout, setFirstLayout] = useOverviewLayout(`v2:${config.key}:overview1:layout`);
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (openId) setFocusId(openId);
  }, [openId]);
  const focusRow = (focusId ? rowsById.get(focusId.toLowerCase()) : undefined) ?? shown[0];
  const pageTabs = withSharedTabs(config.popup.tabs);
  const firstTab = (id: string, r: TreeRow): { label: string; body: ReactNode } => {
    if (id === TASK_TAB.subtasks) return { label: "Subtasks", body: <RecordSubtasks style={taskStyleFor(config.key, r.id)} title={r.title} /> };
    const tab = pageTabs.find((t) => t.key === id);
    if (!tab) return { label: id, body: <p className="text-[15px] text-dark-text3">Open the pop-up to see this tab.</p> };
    const ctx = { page: config.key, row: r, fields, range, extras: { rows: data?.rows, previous: data?.meta.previous }, openRow: (x: TreeRow) => update({ row: x.id }), openTab: () => undefined };
    return { label: tab.label, body: tab.render(ctx) };
  };

  const storeSelect = stores.length > 0 && (
    <label className="relative inline-flex h-9 items-center">
            <Store size={15} className="pointer-events-none absolute left-3 text-dark-text3" />
            <select
              value={store}
              onChange={(e) => update({ store: e.target.value })}
              aria-label="Store"
              className="h-9 appearance-none rounded-lg border border-dark-border bg-dark-bg2 pl-9 pr-8 text-[15px] font-medium text-dark-text outline-none hover:border-dark-border2 focus:border-dark-accent/60"
            >
              <option value="all">Stores</option>
              {stores.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <ChevronDown size={14} className="pointer-events-none absolute right-2.5 text-dark-text3" />
          </label>
  );

  return (
    <div className="space-y-5 p-6" style={accentVars(look.accent)}>
      <PageHeader
        title={look.title || config.title}
        description={look.description || config.description}
        lastSyncedAt={data?.meta.last_synced_at}
        actions={
          <>
            {data?.meta.supports_sample && (
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text" title="Fill missing numbers with made-up ones to try the page. Nothing is saved.">
                <input type="checkbox" checked={sample} onChange={(e) => setSample(e.target.checked)} className="accent-amber-500" />
                Sample numbers
              </label>
            )}
            {canEdit && (
              <button type="button" onClick={() => setCustomizing(true)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2" title="Names, colours and columns, for everyone">
                <Palette size={15} className="text-dark-text3" />
                Customize
              </button>
            )}
            {LIVE_PAGES.includes(config.key) && <SyncButton page={config.key} start={range.start} end={range.end} onProgress={() => refetch()} />}
            <button type="button" onClick={() => refetch()} className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2">
              <RefreshCw size={15} className={`text-dark-text3 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </>
        }
      />


      {typeof data?.meta.notice === "string" && data.meta.notice && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-[15px] text-dark-text">
          <CircleAlert size={15} className="mt-0.5 shrink-0 text-amber-600" />
          <span className="min-w-0 break-words">{data.meta.notice}</span>
        </div>
      )}

      <SectionTabs sections={shownSections} value={shownSections.some((x) => x.key === view) ? view : shownSections[0]?.key ?? view} onChange={(v) => update({ view: v })} />
      <PeopleList people={people} />

      {view === "audit" && (
        <>
          {showBlock("banner") && Array.isArray(data?.meta.scorecard) && <Scorecard items={data.meta.scorecard as ScoreItem[]} />}
          {showBlock("stats") && <StatCards stats={config.stats.map((s) => ({ ...s, value: typeof totals[s.key] === "number" ? (totals[s.key] as number) : null }))} />}
          {pins.first.length > 0 && <LayoutSwitch value={firstLayout} onChange={setFirstLayout} />}
          {pins.first.length > 0 && (
            <PinnedCards
              layout={firstLayout}
              keys={pins.first}
              fields={fields}
              valueOf={(f) => pageValue(f, totals, shown).value}
              hint={(f) => pageValue(f, totals, shown).how}
              look={look}
              onLook={canEdit ? saveColumn : undefined}
              onUnpin={pins.canEdit ? (k) => void pins.toggle("first", k) : undefined}
            />
          )}
          {focusRow && pins.firstTabs.map((id) => {
            const t = firstTab(id, focusRow);
            return (
              <section key={id} className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-dark-text">{t.label}</span>
                  <span className="text-[15px] text-dark-text3">for</span>
                  <select value={focusRow.id} onChange={(e) => setFocusId(e.target.value)} aria-label={`Row for ${t.label}`} className="h-8 max-w-[260px] rounded-lg border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text">
                    {shown.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
                  </select>
                  {pins.canEdit && <button type="button" onClick={() => void pins.toggleTab("first", id)} className="ml-auto text-[15px] text-dark-text3 hover:text-red-500">Remove</button>}
                </div>
                {t.body}
              </section>
            );
          })}
          <div className="flex flex-wrap items-center gap-2">
            <LayoutSwitch value={layout} onChange={(v) => update({ layout: v === "sheet" ? null : v })} />
            {storeSelect}
            {groupOptions.length > 1 && <ChoiceSelect label="Type" width="w-[128px]" options={groupOptions} value={group} onChange={(g) => update({ group: g })} />}
            <ChoiceSelect label="Status" options={healthOptions} value={healthFilter} onChange={(h) => update({ status: h })} />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {tasks.board && tasks.canCreate && bulkItems.length > 0 && (
                <BulkCreateTasks page={config.key} botId={config.bot} board={tasks.board} connectionKey={tasks.connectionKey} items={bulkItems} existing={tasks.tasks} onDone={(n) => setBulkNotice(`${n} fix${n === 1 ? "" : "es"} approved and handed out. See the Tasks tab.`)} />
              )}
              <div className="w-32"><SearchInput value={search} onChange={setSearch} placeholder="Search…" /></div>
              {layout === "sheet" && (
                <button type="button" onClick={() => setExpandAll((e) => !e)} title={expandAll ? "Collapse all" : "Expand all"} aria-label={expandAll ? "Collapse all" : "Expand all"} className="grid h-9 w-9 place-items-center rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text">
                  {expandAll ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                </button>
              )}
              {!data?.meta.no_range && <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text" title="Show how each number changed against the previous period">
                <input type="checkbox" checked={showChange} onChange={(e) => setShowChange(e.target.checked)} className="accent-indigo-500" />
                Change
              </label>}
              <ColumnsMenu fields={fields} value={visibility} onChange={setVisibility} />
              {!data?.meta.no_range && <RangePicker value={range} onChange={(r) => update({ start: r.start, end: r.end })} />}
            </div>
          </div>
          {bulkNotice && (
            <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-2 text-[15px] text-dark-text">
              <span>{bulkNotice}</span>
              <button type="button" onClick={() => setBulkNotice(null)} aria-label="Dismiss">×</button>
            </div>
          )}
          {isError ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-6 text-center text-[15px] text-dark-text">
              Couldn't load this page. <button type="button" onClick={() => refetch()} className="font-medium text-dark-accent underline">Try again</button>
            </div>
          ) : layout === "board" ? (
            <RecordBoard rows={shown} auditOf={auditOf} healthLabel={healthLabel} numbers={keyNumbers(fields, visibility)} look={look} activeId={openRow?.id} onOpen={(r) => openWithTab(r, "overview")} empty={!data ? "Loading…" : "No rows match these filters."} />
          ) : layout === "audit" ? (
            <RecordAudit rows={shown} groups={(data?.meta.groups ?? []).map((g) => ({ key: g.key, label: look.groups?.[g.key] || g.label }))} auditOf={auditOf} badge={badge} numbers={keyNumbers(fields, visibility, 4)} look={look} onOpen={(r) => openWithTab(r, "overview")} empty={!data ? "Loading…" : "No rows match these filters."} />
          ) : (
            <DataTable
          rows={shown}
          fields={fields}
          extraColumns={extraColumns}
          nameLabel={config.nameLabel}
          columnVisibility={visibility}
          totals={totals}
          initialSort={config.initialSort ? [config.initialSort] : []}
          activeRowId={openRow?.id}
          showChange={showChange}
          look={look}
          expandAll={expandAll}
          onOrderChange={setOrder}
          onRowClick={(r) => openWithTab(r, "overview")}
          onColumnLook={canEdit ? saveColumn : undefined}
          empty={!data ? "Loading…" : search || healthFilter !== "all" ? "No rows match these filters." : "Nothing in this date range."}
        />
      )}
        </>
      )}

      {view === "tasks" && tasks.board && <StarterTasks page={config.key} board={tasks.board} connectionKey={tasks.connectionKey} />}
      {view === "tasks" &&
        (tasks.board ? (
          <PageTaskViews
            board={tasks.board}
            connectionKey={tasks.connectionKey}
            tasks={taskList}
            newTaskStyle={`Audit: ${config.key}:page`}
            storageKey={`v2:${config.key}:tasks`}
            toolbar={storeSelect}
            emptyText="No tasks yet. Open a campaign or flow with a problem and press “Create task” on a finding."
          />
        ) : (
          <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-10 text-center text-[15px] text-dark-text3">{tasks.unavailable ? "Task Management couldn't be reached." : "Loading tasks…"}</div>
        ))}

      {view === "plan" && <PlanSection ws={ws ?? {}} board={tasks.board} connectionKey={tasks.connectionKey} planTasks={planTasks} page={config.key} canEdit={canEdit} onSave={onSaveWorkspace} />}
      {view === "audits" && <AuditsSection ws={ws ?? {}} checks={config.checks} canEdit={canEdit} onSave={onSaveWorkspace} page={config.key} context={look.title || config.title} />}
      {view === "skills" && <SkillsSection ws={ws ?? {}} canEdit={canEdit} onSave={onSaveWorkspace} page={config.key} context={look.title || config.title} />}
      {view === "connections" && <ConnectionsSection page={config.key} />}

      {customizing && (
        <CustomizePanel
          look={look}
          defaultTitle={config.title}
          defaultDescription={config.description}
          columns={[
            { key: "name", label: config.nameLabel ?? "Name" },
            ...extraColumns.map((c) => ({ key: c.id, label: c.header })),
            ...fields
              .filter((f) => f.key !== "name")
              .map((f) => ({
                key: f.key,
                label: f.label,
                values: f.type === "status" ? [...new Set(tree.flatMap((r) => [r, ...r.children]).map((r) => String(r.fields[f.key] ?? "")).filter(Boolean))].sort() : undefined,
              })),
          ]}
          sections={sections.map((x) => ({ key: x.key, label: { audit: "Overview", plan: "Plan", tasks: "Tasks", audits: "Audits", skills: "Skills" }[x.key] }))}
          groups={(data?.meta.groups ?? []).map((g) => ({ key: g.key, label: g.label }))}
          statuses={(["problem", "attention", "good", "idle"] as Health[]).map((h) => ({ key: h, label: h === "idle" ? config.idleLabel ?? HEALTH_LABEL.idle : HEALTH_LABEL[h], color: true }))}
          onSave={(next) => saveLook({ page: config.key, data: next }).unwrap()}
          people={people}
          onClose={() => setCustomizing(false)}
        />
      )}

      <Popup
        ctx={
          openRow
            ? {
                page: config.key,
                row: openRow,
                fields,
                range,
                extras: {
                  rowStatus: (r: TreeRow) => badge(auditOf(r).health),
                  badge,
                  previous: data?.meta.previous,
                  rows: data?.rows,
                },
              }
            : null
        }
        tabs={[overviewTab, ...withSharedTabs(config.popup.tabs)]}
        design={masterLook?.design}
        sequence={view === "audit" ? order : []}
        context={look.title || config.title}
        kindOf={config.popup.kindOf}
        subtitle={(r) => (
          tasks.fixFor(r.id) ? <FixBadge fix={tasks.fixFor(r.id)} /> : null
        )}
        taskStyle={(r) => taskStyleFor(config.key, r.id)}
        requestedTab={requestedTab}
        onOpen={(r) => update({ row: r.id })}
        onClose={() => update({ row: null })}
      />
    </div>
  );
}
