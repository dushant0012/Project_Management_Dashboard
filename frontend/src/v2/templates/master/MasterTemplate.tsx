/**
 * Master template: a big catalogue (thousands of records, several stores),
 * searched, filtered, sorted and paged on the server — with the same audit,
 * pop-up, tasks, Plan / Audits / Skills and Customize as the Audit template.
 * Products is its first page.
 */
import { Check, ChevronDown, ChevronLeft, ChevronRight, LayoutDashboard, ListChecks, Palette, Plug, RefreshCw, Settings2, ShieldCheck, Sparkles, Star, Store, Tags, Target } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { OfficialBadge } from "../../ui/OfficialBadge";
import type { SortingState } from "@tanstack/react-table";
import { useGetLookQuery, useGetPageQuery, useGetWorkspaceQuery, useSaveLookMutation, useSaveWorkspaceMutation, useUpdateRowMetaMutation, useUpdateRowMutation } from "../../api/v2Api";
import { Popup, type PopupTab } from "../../popup/Popup";
import { BulkCreateTasks, type BulkItem } from "../../tasks/BulkCreateTasks";
import { FixBadge } from "../../tasks/FixBadge";
import { PageTaskViews } from "../../tasks/PageTaskViews";
import { fixStage, taskStyleFor, usePageTasks } from "../../tasks/recordTasks";
import type { PageData, PageLook, TreeRow, Workspace } from "../../types";
import { ColumnsMenu, useStoredVisibility } from "../../ui/ColumnsMenu";
import { ChoiceSelect, RangePicker, rangeForDays, SearchInput, Segmented, type SegmentOption } from "../../ui/Controls";
import { CustomizePanel } from "../../ui/CustomizePanel";
import { canSeeTab, PeopleList, useAddedColumns } from "../../ui/addedColumns";
import { withSharedTabs } from "../../popup/sharedTabs";
import { useV2Access } from "../../access/useV2Access";
import { assigneeChoices } from "../../../components/task_management/model";
import { PlanBoard } from "../../plan/PlanBoard";
import { categoriesOf } from "../../tasks/Categories";

import { DataTable, type ExtraColumn } from "../../ui/DataTable";
import { accentVars } from "../../ui/look";
import { OverviewParts } from "./OverviewParts";
import { keyNumbers, LayoutSwitch, RecordAudit, RecordBoard, type RecordLayout } from "./RecordViews";
import "./masterDesign.css";
import { MasterCustomize } from "../../../components/MasterTemplateControls";
import { setV2MasterDraft, useV2MasterDraft } from "./design";
import type { MasterLook } from "../../../lib/masterShared";
import { mergeMasterLook, MASTER_V2_PAGES } from "./sharedLook";
import { useGetMasterLookQuery, useSaveMasterLookMutation } from "../../api/v2Api";
import { PageHeader } from "../../ui/PageHeader";
import { LIVE_PAGES, SyncButton } from "../../ui/SyncButton";
import { VerdictPill } from "../../ui/Review";
import { SectionTabs, type Section } from "../../ui/SectionTabs";
import { useWorkspaceSubtabs } from "../../../lib/workspaceSubtabs";
import { StatCards } from "../../ui/StatCards";
import { TEMPLATE_NAME, useTopBlocks, type TopBlock } from "../../ui/topBlocks";
import { pageValue, PinnedCards, useColumnLookSaver, useOverviewLayout, useOverviewPins, type ColumnFilter } from "../../ui/columnTools";
import { RecordSubtasks } from "../../tasks/SubtaskWork";
import { TASK_TAB } from "../../popup/Popup";
import type { ColumnLook } from "../../types";
import { WorkLists } from "../../ui/WorkLists";
import { HEALTH_LABEL, HealthBadge, type Health } from "../../ui/StatusBadge";
import { AuditsSection, PlanSection, SkillsSection } from "../../workspace/WorkspaceSections";
import { ConnectionsSection } from "../../workspace/ConnectionsSection";
import { StarterTasks } from "../../tasks/StarterTasks";
import { auditRows, buildTree, HEALTH_RANK } from "../audit/audit";
import { AuditOverview, draftFor } from "../audit/AuditOverview";
import type { AuditConfig, AuditedRow } from "../audit/types";

type View = "audit" | "plan" | "tasks" | "audits" | "skills" | "connections";
type HealthFilter = "all" | Health;

export interface MasterConfig extends Omit<AuditConfig, "deriveTotals" | "stats"> {
  /** Headline numbers, read from the server's totals for everything that matches the filters. */
  stats: { label: string; key: string; type: "number" | "percent" | "currency"; hint?: string }[];
  /** Records per page. */
  pageSize?: number;
  /** Page-specific names for the section tabs (Customize can still override). */
  sectionLabels?: Partial<Record<"audit" | "plan" | "tasks" | "audits" | "skills", string>>;
  /** Which sections the page shows (default: all). Plan left out = its tasks show in Tasks: one place for tasks. */
  sections?: ("audit" | "plan" | "tasks" | "audits" | "skills" | "connections")[];
  /** Block at the top of the pop-up's Overview (e.g. every store's status and price). */
  overviewTop?: (row: TreeRow) => ReactNode;
  /** What a record is called, e.g. ["style", "styles"]. */
  noun?: [string, string];
  /** Page-specific cells for some fields (e.g. a sales bar), and extra columns (e.g. store dots). */
  renderers?: Record<string, (row: TreeRow) => ReactNode>;
  pageColumns?: ExtraColumn[];
  /** Column sets people switch between, like the old page's sub-tabs (e.g. Price, Google labels, Sync). */
  views?: { key: string; label: string; columns: string[] }[];
  /** Number columns people can change in place; changes wait in a push list. */
  editable?: { key: string; label: string }[];
  /** Sends the push list to the stores. Resolves with a message for each change. */
  push?: (changes: PendingChange[]) => Promise<{ ok: number; failed: string[] }>;
  /** Page buttons beside Customize / Refresh (e.g. Add line, Import CSV, Print). */
  headerActions?: (ctx: { data: PageData | undefined; canEdit: boolean; refetch: () => void }) => ReactNode;
  /** Pages whose numbers belong to a date range get the date picker; the default is this many days up to yesterday. */
  dateRange?: { defaultDays: number };
  /** A block under the headline numbers (e.g. where the money goes). */
  banner?: (ctx: { data: PageData | undefined }) => ReactNode;
  /** How the store filter reads each store (default "Live on TDO"). */
  storeLabel?: (store: string) => string;
  /** Where a record's name links to, e.g. the page it is about. */
  rowLink?: (row: TreeRow) => string | undefined;
  /** A field people tick when a record is finished: ticked ones drop to the bottom, nothing is deleted. */
  doneField?: { key: string; label: string };
  /** Keep the Tasks tab for work about the page itself; a record's own tasks stay in its pop-up. */
  pageTasksOnly?: boolean;
}

export interface PendingChange {
  rowId: string;
  title: string;
  field: string;
  label: string;
  from: number | null;
  to: number;
  /** A copy of the row's detail at the time of the change (links, ids…). */
  detail: TreeRow["detail"];
}

export function MasterTemplate({ config, canEdit, masterEditor }: { config: MasterConfig; canEdit: boolean; masterEditor?: { canEdit: boolean; panels: ReactNode; popupTabs: { id: string; label: string; desc: string }[] } }) {
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") ?? "audit") as View;
  const store = params.get("store") ?? "all";
  const vendor = params.get("vendor") ?? "";
  const group = params.get("group") ?? "all";
  const healthFilter = (params.get("status") ?? "all") as HealthFilter;
  const sortKey = params.get("sort") ?? config.initialSort?.id ?? "";
  const desc = (params.get("dir") ?? (config.initialSort?.desc === false ? "asc" : "desc")) === "desc";
  const pageNo = Number(params.get("p") ?? 0);
  const openId = params.get("row");
  const q = params.get("q") ?? "";
  const cols = params.get("cols") ?? "";
  const focus = params.get("focus") ?? "";
  const allVendors = params.get("allv") === "1";
  const layout = (params.get("layout") === "board" ? "board" : "sheet") as RecordLayout;
  // Column filters from the table headers, kept in the address so a link keeps them; the server applies them to every row.
  const colFilters = useMemo<Record<string, ColumnFilter>>(() => {
    try {
      return JSON.parse(params.get("f") ?? "{}");
    } catch {
      return {};
    }
  }, [params]);
  const [suggested, setSuggested] = useState<string[]>([]);
  const [editFocus, setEditFocus] = useState(false);
  const [updateMeta] = useUpdateRowMetaMutation();
  const windowKey = params.get("window") ?? "30";
  const [sample, setSample] = useState(() => {
    try {
      return localStorage.getItem("v2:sample") !== "0";
    } catch {
      return true;
    }
  });
  const [pending, setPending] = useState<PendingChange[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`v2:${config.key}:pending`) ?? "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`v2:${config.key}:pending`, JSON.stringify(pending));
    } catch {
      /* private mode */
    }
  }, [pending, config.key]);
  const [pushing, setPushing] = useState(false);
  const [pushNotice, setPushNotice] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const pageSize = config.pageSize ?? 100;
  const topBlock = useTopBlocks(config.key);
  // Only the sample Template/Pop-up previews show all blocks; real panels use their saved switches.
  const showBlock = (b: TopBlock) => (Boolean(masterEditor) && config.key === "template") || topBlock(b);
  const [noun, nouns] = config.noun ?? ["record", "records"];

  const update = useCallback(
    (changes: Record<string, string | null>, keepPage = false) => {
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          for (const [k, v] of Object.entries(changes)) {
            if (v === null || v === "" || v === "all" || (k === "view" && v === "audit")) next.delete(k);
            else next.set(k, v);
          }
          if (!keepPage && !("p" in changes) && !("row" in changes)) next.delete("p");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  // Search waits for typing to pause.
  const [search, setSearch] = useState(q);
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (search !== q) update({ q: search });
    }, 350);
    return () => window.clearTimeout(t);
  }, [search, q, update]);

  const { data: lookData } = useGetLookQuery(config.key);
  const localLook = lookData ?? {};
  const { data: sharedLook, isLoading: masterLoading, isError: masterError, refetch: refetchMaster } = useGetMasterLookQuery(undefined, { pollingInterval: 30000, refetchOnMountOrArgChange: true });
  const look = useMemo(() => mergeMasterLook(localLook, sharedLook ?? {}), [lookData, sharedLook]);
  const [saveLook] = useSaveLookMutation();
  const [saveMasterLook] = useSaveMasterLookMutation();
  const [customizing, setCustomizing] = useState(false);
  const [designOpen, setDesignOpen] = useState(false);
  const [templateError, setTemplateError] = useState("");
  const latestShared = useRef(sharedLook ?? {});
  useEffect(() => { latestShared.current = sharedLook ?? {}; }, [sharedLook]);
  const savedDesign = useMemo(() => sharedLook?.design ?? {}, [sharedLook?.design]);
  const savingTemplate = useRef(false);
  const draftDesign = useV2MasterDraft();
  const design = draftDesign ?? sharedLook?.design;
  const saveTemplate = async (patch: Partial<PageLook>) => {
    const { _updated_at, _updated_by, ...current } = latestShared.current;
    const saved = await saveMasterLook({ ...current, ...patch }).unwrap();
    latestShared.current = saved;
    return saved;
  };
  const savePins = async (pins: string[]) => {
    if (savingTemplate.current) return;
    savingTemplate.current = true; setTemplateError("");
    try { await saveTemplate({ pinnedColumns: pins }); }
    catch { setTemplateError("Could not save pinned columns. Please try again."); }
    finally { savingTemplate.current = false; }
  };
  const pins = useOverviewPins(config.key);
  const saveColumn = useColumnLookSaver(config.key);
  // Rename / colour a column: the AI master template saves for every page, a page saves for itself.
  const onColumnLook = (key: string, patch: ColumnLook) => {
    if (!masterEditor) return saveColumn(key, patch);
    const cols = latestShared.current.columns ?? {};
    const col: ColumnLook = { ...(cols[key] ?? {}), ...patch };
    for (const k of Object.keys(col) as (keyof ColumnLook)[]) if (col[k] === undefined) delete col[k];
    return saveTemplate({ columns: { ...cols, [key]: col } });
  };
  const canStyle = masterEditor ? masterEditor.canEdit : canEdit;
  const focusVendors = look.focusVendors ?? suggested;
  const [myVisibility, setVisibility] = useStoredVisibility(`v2:${config.key}:columns:mine`, {});
  const activeView = config.views?.find((v) => v.key === cols);
  const baseVisibility = useMemo(
    () => ({
      ...Object.fromEntries((config.hiddenColumns ?? []).map((k) => [k, false])),
      ...Object.fromEntries(Object.entries(look.columns ?? {}).filter(([, c]) => c.hidden !== undefined).map(([k, c]) => [k, !c.hidden])),
      ...myVisibility,
    }),
    [config.hiddenColumns, look.columns, myVisibility],
  );

  const storeKey = (label: string, keys?: Record<string, string>) => (label === "all" ? undefined : keys?.[label]);
  const [lastMeta, setLastMeta] = useState<Record<string, string> | undefined>(undefined);
  const range = useMemo(() => {
    if (!config.dateRange) return null;
    const y = new Date();
    y.setDate(y.getDate() - 1);
    const fallback = rangeForDays(config.dateRange.defaultDays, new Date(y.getTime() - y.getTimezoneOffset() * 60_000).toISOString().slice(0, 10));
    return { start: params.get("start") ?? fallback.start, end: params.get("end") ?? fallback.end };
  }, [config.dateRange, params]);
  const { data, isFetching, isError, refetch } = useGetPageQuery({
    page: config.key,
    start: range?.start,
    end: range?.end,
    sample: masterEditor ? false : sample,
    params: {
      q: q || undefined,
      store_key: storeKey(store, lastMeta),
      focus: focus || undefined,
      vendors: !allVendors && !vendor && focusVendors.length ? focusVendors.join("|") : undefined,
      vendor: vendor || undefined,
      group: group === "all" ? undefined : group,
      status: healthFilter === "all" ? undefined : healthFilter,
      sort: sortKey || undefined,
      desc,
      window: windowKey,
      filters: Object.keys(colFilters).length ? JSON.stringify(colFilters) : undefined,
      offset: pageNo * pageSize,
      limit: pageSize,
    },
  });
  useEffect(() => {
    if (data?.meta.store_keys) setLastMeta(data.meta.store_keys);
  }, [data?.meta.store_keys]);
  useEffect(() => {
    if (data?.meta.suggested_focus && suggested.length === 0) setSuggested(data.meta.suggested_focus);
  }, [data?.meta.suggested_focus, suggested.length]);

  const fields = data?.fields ?? [];
  // A column view shows only its own columns (plus the name and status).
  const visibility = useMemo(() => {
    if (!activeView) return baseVisibility;
    const keep = new Set(["name", "_star", "_health", ...activeView.columns]);
    return Object.fromEntries([...fields.map((f) => f.key), "_star", "_health", "_review", "_owner", "_fix", ...(config.pageColumns ?? []).map((c) => c.id), ...(look.addedColumns ?? []).map((c) => `added:${c.key}`)].map((k) => [k, keep.has(k)]));
  }, [activeView, baseVisibility, fields]);
  const columnOrder = activeView ? { ...look, order: activeView.columns } : look;
  const serverTotal = data?.meta.total ?? 0;
  const tasks = usePageTasks(config.key);
  const [updateRow] = useUpdateRowMutation();
  const { data: ws } = useGetWorkspaceQuery(config.key);
  const [saveWorkspace] = useSaveWorkspaceMutation();
  const onSaveWorkspace = (next: Workspace) => saveWorkspace({ page: config.key, data: next }).unwrap();

  const allTree = useMemo(() => {
    const built = buildTree(data?.rows ?? []);
    // Ticked-off records stay on the list, at the bottom.
    return config.doneField ? [...built].sort((a, b) => Number(Boolean(a.fields[config.doneField!.key])) - Number(Boolean(b.fields[config.doneField!.key]))) : built;
  }, [data, config.doneField]);
  const audited = useMemo(() => auditRows(allTree, config as AuditConfig), [allTree, config]);
  // Pages whose status comes from their checks (not the server) filter by status here.
  const clientStatus = Boolean(data?.meta.client_status);
  const tree = useMemo(
    () => (clientStatus && healthFilter !== "all" ? allTree.filter((r) => audited.get(r.id)?.health === healthFilter) : allTree),
    [allTree, audited, clientStatus, healthFilter],
  );
  const total = clientStatus && healthFilter !== "all" ? tree.length : serverTotal;
  const auditOf = useCallback((r: TreeRow): AuditedRow => audited.get(r.id) ?? { health: "good", findings: [], dismissed: [] }, [audited]);
  const [order, setOrder] = useState<TreeRow[]>([]);
  // Board and Audit keep the pop-up's previous / next in the page order.
  useEffect(() => {
    if (layout !== "sheet") setOrder(tree);
  }, [layout, tree]);
  const [requestedTab, setRequestedTab] = useState<{ key: string; nonce: number } | null>(null);
  const openRow = openId ? tree.find((r) => r.id === openId) ?? null : null;

  const healthLabel = (h: Health) => look.statuses?.[h]?.label || (h === "idle" ? config.idleLabel ?? HEALTH_LABEL.idle : HEALTH_LABEL[h]);
  const badge = (h: Health) => <HealthBadge health={h} label={healthLabel(h)} color={look.statuses?.[h]?.color || undefined} />;
  const counts = useMemo(() => {
    if (!clientStatus) return data?.meta.health_counts ?? {};
    const out: Record<string, number> = {};
    for (const r of allTree) { const h = audited.get(r.id)?.health ?? "good"; out[h] = (out[h] ?? 0) + 1; }
    return out;
  }, [clientStatus, data?.meta.health_counts, allTree, audited]);
  const healthOptions: SegmentOption<HealthFilter>[] = [
    { key: "all", label: "Any status" },
    { key: "problem", label: healthLabel("problem"), count: counts.problem ?? 0, tone: "red" },
    { key: "attention", label: healthLabel("attention"), count: counts.attention ?? 0, tone: "amber" },
    { key: "good", label: healthLabel("good"), count: counts.good ?? 0, tone: "green" },
  ];
  const groupOptions: SegmentOption<string>[] = [{ key: "all", label: "All" }, ...(data?.meta.groups ?? []).map((g) => ({ key: g.key, label: look.groups?.[g.key] || g.label }))];

  // The Plan is a planning area (the map), not a task list, so every task — plan-born
  // ones included — lives in Tasks: one place where work gets done.
  const fixTasks = tasks.tasks;
  // With pageTasksOnly, the Tasks tab holds the page's own work and each record keeps its tasks in its pop-up.
  const taskList = config.pageTasksOnly
    ? tasks.tasks.filter((t) => (t.style ?? "").toLowerCase().endsWith(`:${config.key}:page`.toLowerCase()) || (t.style ?? "").toLowerCase() === `audit: ${config.key}:page`)
    : tasks.tasks;
  const openCount = (list: typeof fixTasks) => list.filter((t) => fixStage(t) !== "fixed").length;
  const sections: Section<View>[] = [
    { key: "audit", label: look.sections?.audit || config.sectionLabels?.audit || "Overview", icon: <LayoutDashboard size={15} /> },
    { key: "plan", label: look.sections?.plan || "Plan", icon: <Target size={15} />, count: ws?.plan?.length ?? 0 },
    { key: "tasks", label: look.sections?.tasks || "Tasks", icon: <ListChecks size={15} />, count: openCount(taskList) },
    { key: "audits", label: look.sections?.audits || config.sectionLabels?.audits || "Audits", icon: <ShieldCheck size={15} />, count: ws?.audits?.length ?? 0 },
    { key: "skills", label: look.sections?.skills || "Skills", icon: <Sparkles size={15} />, count: ws?.skills?.length ?? 0 },
    { key: "connections", label: look.sections?.connections || "Connections", icon: <Plug size={15} /> },
  ];

  const added = useAddedColumns(config.key, look, canEdit);
  const people = useMemo(() => (tasks.board ? assigneeChoices(tasks.board) : []), [tasks.board]);
  const lockedTabs = useV2Access().hiddenTabs(config.key);
  const shownSections = sections.filter((x) => (!config.sections || config.sections.includes(x.key)) && canSeeTab(look, x.key, tasks.board?.me, lockedTabs));
  // Inside an old workspace (Marketing › Email / Klaviyo) the side panel lists these tabs too; elsewhere this does nothing.
  useWorkspaceSubtabs(shownSections.map(({ key, label, count }) => ({ key, label, count })), view, (v) => update({ view: v as View }, true));
  // A tab this person may not see never shows, even from an old link.
  const first = shownSections[0]?.key;
  useEffect(() => {
    if (first && !shownSections.some((x) => x.key === view)) update({ view: first }, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, view, shownSections.length]);

  const extraColumns: ExtraColumn[] = useMemo(
    () => [
      ...(config.doneField
        ? [{
            id: "_done",
            header: config.doneField.label,
            sortValue: (r: TreeRow) => (r.fields[config.doneField!.key] ? 1 : 0),
            render: (r: TreeRow) => {
              const on = Boolean(r.fields[config.doneField!.key]);
              return (
                <button
                  type="button"
                  disabled={!canEdit}
                  title={on ? "Not done after all" : "Mark it done — it drops to the bottom, nothing is deleted"}
                  onClick={(e) => { e.stopPropagation(); void updateRow({ page: config.key, row: r.id, changes: { [config.doneField!.key]: on ? "" : "Done" } }); }}
                  className={`grid h-5 w-5 place-items-center rounded-md border disabled:cursor-not-allowed ${on ? "border-emerald-500 bg-emerald-500 text-white" : "border-dark-border text-transparent hover:border-emerald-400"}`}
                >
                  <Check size={13} />
                </button>
              );
            },
          }]
        : []),
      {
        id: "_star",
        header: "★",
        render: (r) => (
          <button
            type="button"
            disabled={!canEdit}
            onClick={(e) => {
              e.stopPropagation();
              void updateMeta({ page: config.key, row: r.id, change: { pinned: !r.meta?.pinned } });
            }}
            className={`rounded p-1 ${r.meta?.pinned ? "text-amber-500" : "text-dark-text3/50 hover:text-amber-500"}`}
            title={r.meta?.pinned ? "Important: tracked in Launches. Click to remove." : "Mark as important (adds it to Launches)"}
          >
            <Star size={16} className={r.meta?.pinned ? "fill-current" : ""} />
          </button>
        ),
      },
      ...(config.pageColumns ?? []),
      ...added,
      { id: "_health", header: "Health", render: (r) => badge(auditOf(r).health), sortValue: (r) => HEALTH_RANK[auditOf(r).health] },
      { id: "_review", header: "Our take", render: (r) => <VerdictPill review={r.review} /> },
      { id: "_owner", header: "Owner", render: (r) => (r.meta?.owner ? <span className="text-dark-text2">{r.meta.owner}</span> : <span className="text-dark-text3">–</span>) },
      { id: "_fix", header: "Fix · whose turn", render: (r) => <FixBadge fix={tasks.fixFor(r.id)} /> },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auditOf, tasks.tasks, look.statuses, canEdit, config.pageColumns, config.doneField, config.key, updateRow, added],
  );

  const bulkItems: BulkItem[] = useMemo(() => {
    const out: BulkItem[] = [];
    for (const r of tree) for (const f of auditOf(r).findings) if (f.check.severity === "problem") out.push({ row: r, finding: f, draft: draftFor(f, r) });
    return out;
  }, [tree, auditOf]);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);

  const overviewTab: PopupTab = {
    key: "overview",
    label: "Overview",
    render: (ctx) => <AuditOverview ctx={ctx} config={config as AuditConfig} audit={auditOf(ctx.row)} idleLabel={healthLabel("idle")} tasks={tasks} canEdit={canEdit} top={<>{config.overviewTop?.(ctx.row)}<OverviewParts ctx={ctx} design={design} /></>} pins={{ keys: pins.second, look, onLook: canStyle ? onColumnLook : undefined, onUnpin: pins.canEdit ? (k) => void pins.toggle("second", k) : undefined }} />,
  };

  // The 1st overview: numbers and whole pop-up tabs switched on from a pop-up.
  const [firstLayout, setFirstLayout] = useOverviewLayout(`v2:${config.key}:overview1:layout`);
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (openId) setFocusId(openId);
  }, [openId]);
  const focusRow = tree.find((r) => r.id === focusId) ?? tree[0];
  const pageTabs = withSharedTabs(config.popup.tabs);
  const TASK_LABEL: Record<string, string> = { [TASK_TAB.subtasks]: "Subtasks", [TASK_TAB.checklist]: "Checklist", [TASK_TAB.files]: "Files & Sheets", [TASK_TAB.activity]: "Activity" };
  const firstTab = (id: string, r: TreeRow): { label: string; body: ReactNode } => {
    if (id === TASK_TAB.subtasks) return { label: "Subtasks", body: <RecordSubtasks style={taskStyleFor(config.key, r.id)} title={r.title} /> };
    const tab = pageTabs.find((t) => t.key === id);
    if (!tab) return { label: TASK_LABEL[id] ?? id, body: <p className="text-[15px] text-dark-text3">Open the pop-up to see this tab.</p> };
    const ctx = { page: config.key, row: r, fields, range: { start: range?.start ?? "", end: range?.end ?? "" }, extras: { rowStatus: (x: TreeRow) => badge(auditOf(x).health), badge, meta: data?.meta, rows: data?.rows, noun }, openRow: (x: TreeRow) => update({ row: x.id }, true), openTab: () => undefined };
    return { label: tab.label, body: tab.render(ctx) };
  };

  const sorting: SortingState = sortKey ? [{ id: sortKey, desc }] : [];
  const totals = data?.meta.totals ?? {};
  const from = total ? pageNo * pageSize + 1 : 0;
  const to = Math.min(total, (pageNo + 1) * pageSize);
  const vendors = data?.meta.vendors ?? [];

  const select = (icon: ReactNode, value: string, onChange: (v: string) => void, label: string, options: [string, string][]) => (
    <label className="relative inline-flex h-9 items-center">
      <span className="pointer-events-none absolute left-3 text-dark-text3">{icon}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="h-9 max-w-[220px] appearance-none rounded-lg border border-dark-border bg-dark-bg2 pl-9 pr-8 text-[15px] font-medium text-dark-text outline-none hover:border-dark-border2 focus:border-dark-accent/60">
        {options.map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2.5 text-dark-text3" />
    </label>
  );

  return (
    <div className="v2-master-workspace space-y-5 p-6" style={accentVars(design?.buttonColor ?? look.accent)}>
      <PageHeader
        badge={<OfficialBadge iconOnly />}
        title={masterEditor ? TEMPLATE_NAME.master : look.title || config.title}
        description={masterEditor ? `${config.title} - Live workspace` : look.description || config.description}
        actions={
          <>
            {range && <RangePicker value={range} onChange={(r) => update({ start: r.start, end: r.end })} />}
            {config.headerActions?.({ data, canEdit, refetch })}
            {(masterEditor ? masterEditor.canEdit : canEdit) && (
              <button disabled={Boolean(masterEditor && (masterLoading || masterError))} type="button" onClick={() => masterEditor ? setDesignOpen(true) : setCustomizing(true)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2" title="Names, colours and columns, for everyone">
                <Palette size={15} className="text-dark-text3" />
                Customize
              </button>
            )}
            {LIVE_PAGES.includes(config.key) && <SyncButton page={config.key} start={range?.start} end={range?.end} onProgress={() => refetch()} />}
            <button type="button" onClick={() => { void refetch(); if (masterEditor) void refetchMaster(); }} className="inline-flex h-9 items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text hover:border-dark-border2">
              <RefreshCw size={15} className={`text-dark-text3 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </>
        }
      />

      {masterEditor?.panels}
      {templateError && <p role="alert" className="text-red-500">{templateError}</p>}
      {masterEditor && masterError && <p role="alert" className="text-[15px] text-red-500">Shared settings could not be loaded. Use Refresh to retry.</p>}
      <SectionTabs sections={shownSections} value={shownSections.some((x) => x.key === view) ? view : shownSections[0]?.key ?? view} onChange={(v) => update({ view: v }, true)} />
      <PeopleList people={people} />

      {view === "audit" && (
        <>
          {showBlock("lists") && data?.meta.lists && <WorkLists lists={data.meta.lists} value={focus} onChange={(k) => update({ focus: k })} />}
          {showBlock("stats") && <StatCards stats={config.stats.map((s) => ({ ...s, value: typeof totals[s.key] === "number" ? (totals[s.key] as number) : null }))} />}
          {pins.first.length > 0 && <LayoutSwitch value={firstLayout} onChange={setFirstLayout} />}
          {pins.first.length > 0 && (
            <PinnedCards
              layout={firstLayout}
              keys={pins.first}
              fields={fields}
              valueOf={(f) => pageValue(f, totals, data?.rows ?? []).value}
              hint={(f) => pageValue(f, totals, data?.rows ?? []).how}
              look={look}
              onLook={canStyle ? onColumnLook : undefined}
              onUnpin={pins.canEdit ? (k) => void pins.toggle("first", k) : undefined}
            />
          )}
          {focusRow && pins.firstTabs.map((id) => {
            const t = firstTab(id, focusRow);
            return (
              <section key={id} className="rounded-xl border border-dark-border bg-dark-bg2 p-4">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-dark-text">{t.label}</span>
                  <span className="text-[15px] text-dark-text3">brought from the pop-up · for</span>
                  <select value={focusRow.id} onChange={(e) => setFocusId(e.target.value)} aria-label={`Record for ${t.label}`} className="h-8 max-w-[240px] rounded-lg border border-dark-border bg-dark-bg px-2 text-[15px] text-dark-text">
                    {tree.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
                  </select>
                  {pins.canEdit && <button type="button" onClick={() => void pins.toggleTab("first", id)} className="ml-auto text-[15px] text-dark-text3 hover:text-red-500">Remove from 1st overview</button>}
                </div>
                {t.body}
              </section>
            );
          })}
          {showBlock("banner") && config.banner?.({ data })}
          {(data?.meta.windows || (!masterEditor && data?.meta.supports_sample)) && (
            <div data-v2-design-controls className="flex flex-wrap items-center gap-2">
              {data?.meta.windows && (
                <span className="ml-auto inline-flex items-center gap-2 text-[15px] text-dark-text3">
                  Sold &amp; views over
                  <Segmented options={data.meta.windows.map((w) => ({ key: w.key, label: w.label }))} value={windowKey} onChange={(v) => update({ window: v === "30" ? null : v }, true)} />
                </span>
              )}
              {!masterEditor && data?.meta.supports_sample && (
                <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-dark-border bg-dark-bg2 px-3 text-[15px] text-dark-text" title="Fill missing numbers (e.g. cost) with made-up ones to try the page. Nothing is saved.">
                  <input
                    type="checkbox"
                    checked={sample}
                    onChange={(e) => {
                      setSample(e.target.checked);
                      try {
                        localStorage.setItem("v2:sample", e.target.checked ? "1" : "0");
                      } catch {
                        /* private mode */
                      }
                    }}
                    className="accent-amber-500"
                  />
                  Sample numbers
                </label>
              )}
            </div>
          )}
          {pending.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-[15px] text-dark-text">
              <b>{pending.length} change{pending.length === 1 ? "" : "s"} ready to push</b>
              <span className="text-dark-text3">
                {pending
                  .slice(0, 4)
                  .map((c) => `${c.title} ${c.label} → ${c.to}`)
                  .join(" · ")}
                {pending.length > 4 ? " · …" : ""}
              </span>
              <span className="ml-auto flex gap-2">
                <button type="button" onClick={() => setPending([])} className="btn-secondary h-8">
                  Clear
                </button>
                {config.push && canEdit && (
                  <button
                    type="button"
                    disabled={pushing}
                    onClick={async () => {
                      setPushing(true);
                      const res = await config.push!(pending);
                      setPushing(false);
                      if (res.failed.length === 0) {
                        setPending([]);
                        setPushNotice({ text: `Pushed ${res.ok} change${res.ok === 1 ? "" : "s"} to the stores.`, tone: "ok" });
                        refetch();
                      } else setPushNotice({ text: res.failed[0], tone: "error" });
                    }}
                    className="btn-primary h-8"
                  >
                    {pushing ? "Pushing…" : "Push to stores"}
                  </button>
                )}
              </span>
            </div>
          )}
          {pushNotice && (
            <div role="status" className={`flex items-center justify-between rounded-xl border px-4 py-2 text-[15px] ${pushNotice.tone === "error" ? "border-red-500/30 bg-red-500/5 text-red-700 dark:text-red-300" : "border-emerald-500/30 bg-emerald-500/5 text-dark-text"}`}>
              <span>{pushNotice.text}</span>
              <button type="button" onClick={() => setPushNotice(null)} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
          <div data-v2-design-controls className="flex flex-wrap items-center gap-2">
            {config.views && config.views.length > 0 && (
              <Segmented options={[{ key: "", label: "Overview" }, ...config.views.map((v) => ({ key: v.key, label: v.label }))]} value={cols} onChange={(v) => update({ cols: v }, true)} />
            )}
            <LayoutSwitch value={layout} onChange={(v) => update({ layout: v === "sheet" ? null : v }, true)} />
            {select(<Store size={15} />, store, (v) => update({ store: v }), "Store", [["all", "Stores"], ...(data?.meta.stores ?? []).map((s) => [s, config.storeLabel ? config.storeLabel(s) : s] as [string, string])])}
            {focusVendors.length > 0 && !vendor && (
              <span className="relative inline-flex items-center gap-1">
                <Segmented
                  options={[
                    { key: "focus", label: focusVendors.length === 1 ? focusVendors[0] : `Our ${focusVendors.length} vendors` },
                    { key: "all", label: "All vendors" },
                  ]}
                  value={allVendors ? "all" : "focus"}
                  onChange={(v) => update({ allv: v === "all" ? "1" : null })}
                />
                {canEdit && (
                  <button type="button" onClick={() => setEditFocus((o) => !o)} className="grid h-9 w-9 place-items-center rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text" title="Choose the vendors we work on">
                    <Settings2 size={15} />
                  </button>
                )}
                {editFocus && (
                  <div className="absolute left-0 top-full z-30 mt-1 max-h-[60vh] w-72 overflow-auto rounded-xl border border-dark-border bg-dark-bg2 p-2 shadow-xl">
                    <div className="px-2 pb-1 text-[13px] font-bold uppercase tracking-wide text-dark-text3">Vendors we work on · saved for everyone</div>
                    {vendors.slice(0, 60).map(([v, n]) => (
                      <label key={v} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[15px] text-dark-text2 hover:bg-dark-bg3">
                        <input
                          type="checkbox"
                          checked={focusVendors.includes(v)}
                          onChange={(e) => void saveLook({ page: config.key, data: { ...localLook, focusVendors: e.target.checked ? [...focusVendors, v] : focusVendors.filter((x) => x !== v) } })}
                          className="accent-indigo-500"
                        />
                        <span className="flex-1 truncate">{v}</span>
                        <span className="text-[13px] text-dark-text3">{n.toLocaleString()}</span>
                      </label>
                    ))}
                    <button type="button" onClick={() => setEditFocus(false)} className="btn-secondary mt-1 h-8 w-full">
                      Done
                    </button>
                  </div>
                )}
              </span>
            )}
            {vendors.length > 0 && select(<Tags size={15} />, vendor, (v) => update({ vendor: v }), "Vendor", [["", "All vendors"], ...vendors.map(([v, n]) => [v, `${v} (${n.toLocaleString()})`] as [string, string])])}
            {groupOptions.length > 1 && <ChoiceSelect label="Type" width="w-[128px]" options={groupOptions} value={group} onChange={(g) => update({ group: g })} />}
            <ChoiceSelect label="Status" options={healthOptions} value={healthFilter} onChange={(h) => update({ status: h })} />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {tasks.board && tasks.canCreate && bulkItems.length > 0 && (
                <BulkCreateTasks page={config.key} botId={config.bot} board={tasks.board} connectionKey={tasks.connectionKey} items={bulkItems} existing={tasks.tasks} onDone={(n) => setBulkNotice(`${n} fix${n === 1 ? "" : "es"} approved and handed out. See the Tasks tab.`)} />
              )}
              <div className="w-32"><SearchInput value={search} onChange={setSearch} placeholder="Search…" /></div>
              <ColumnsMenu fields={fields} value={visibility} onChange={setVisibility} />
              {masterEditor?.canEdit && (
                <button type="button" onClick={() => setCustomizing(true)} title="Add column / column settings" aria-label="Column settings" className="grid h-9 w-9 place-items-center rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text">
                  <Settings2 size={15} />
                </button>
              )}
            </div>
          </div>
          {bulkNotice && (
            <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-2 text-[15px] text-dark-text">
              <span>{bulkNotice}</span>
              <button type="button" onClick={() => setBulkNotice(null)} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
          {isError ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-6 text-center text-[15px] text-dark-text">
              Couldn't load this page.{" "}
              <button type="button" onClick={() => refetch()} className="font-medium text-dark-accent underline">
                Try again
              </button>
            </div>
          ) : (
            <>
              {layout === "board" && (
                <RecordBoard rows={tree} auditOf={auditOf} healthLabel={healthLabel} numbers={keyNumbers(fields, visibility)} look={look} activeId={openRow?.id}
                  onOpen={(r) => { setRequestedTab({ key: "overview", nonce: Date.now() }); update({ row: r.id }, true); }}
                  empty={!data ? "Loading…" : `No ${nouns} match these filters.`} />
              )}
              {layout === "audit" && (
                <RecordAudit rows={tree} groups={data?.meta.groups ?? []} auditOf={auditOf} badge={badge} numbers={keyNumbers(fields, visibility, 4)} look={look}
                  onOpen={(r) => { setRequestedTab({ key: "overview", nonce: Date.now() }); update({ row: r.id }, true); }}
                  empty={!data ? "Loading…" : `No ${nouns} match these filters.`} />
              )}
              {layout === "sheet" && <DataTable
                rows={tree}
                rowHref={config.rowLink}
                fields={fields}
                extraColumns={extraColumns}
                nameLabel={config.nameLabel}
                columnVisibility={visibility}
                sorting={sorting}
                onSortingChange={(s) => update({ sort: s[0]?.id ?? null, dir: s[0] ? (s[0].desc ? "desc" : "asc") : null })}
                activeRowId={openRow?.id}
                onOrderChange={setOrder}
                onRowClick={(r) => {
                  setRequestedTab({ key: "overview", nonce: Date.now() });
                  update({ row: r.id }, true);
                }}
                look={columnOrder}
                pinnedColumns={look.pinnedColumns}
                renderers={config.renderers}
                onColumnLook={canStyle ? onColumnLook : undefined}
                filters={colFilters}
                onFiltersChange={(next) => update({ f: Object.keys(next).length ? JSON.stringify(next) : null })}
                editable={canEdit && config.editable ? Object.fromEntries(config.editable.map((e) => [e.key, {
                  pending: (r: TreeRow) => pending.find((c) => c.rowId === r.id && c.field === e.key)?.to,
                  onEdit: (r: TreeRow, to: number) =>
                    setPending((list) => [
                      ...list.filter((c) => !(c.rowId === r.id && c.field === e.key)),
                      { rowId: r.id, title: r.title, field: e.key, label: e.label, from: typeof r.fields[e.key] === "number" ? (r.fields[e.key] as number) : null, to, detail: r.detail },
                    ]),
                }])) : undefined}
                empty={!data ? "Loading…" : `No ${nouns} match these filters.`}
              />}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[15px] text-dark-text3">
                <span>
                  {total ? `${from.toLocaleString()}–${to.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? noun : nouns}` : `0 ${nouns}`}
                  {isFetching && " · loading…"}
                </span>
                <span className="flex items-center gap-1">
                  <button type="button" disabled={pageNo === 0} onClick={() => update({ p: String(pageNo - 1) }, true)} className="btn-secondary h-8 disabled:opacity-40">
                    <ChevronLeft size={14} /> Previous
                  </button>
                  <button type="button" disabled={to >= total} onClick={() => update({ p: String(pageNo + 1) }, true)} className="btn-secondary h-8 disabled:opacity-40">
                    Next <ChevronRight size={14} />
                  </button>
                </span>
              </div>
            </>
          )}
        </>
      )}

      {view === "tasks" && tasks.board && <StarterTasks page={config.key} board={tasks.board} connectionKey={tasks.connectionKey} />}
      {view === "tasks" &&
        (tasks.board ? (
          <PageTaskViews board={tasks.board} connectionKey={tasks.connectionKey} tasks={taskList} newTaskStyle={`Audit: ${config.key}:page`} storageKey={`v2:${config.key}:tasks`} emptyText={`No tasks yet. Open a ${noun} with a problem and press “Create task” on a finding.`} />
        ) : (
          <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-10 text-center text-[15px] text-dark-text3">{tasks.unavailable ? "Task Management couldn't be reached." : "Loading tasks…"}</div>
        ))}
      {/* The Plan: the whole page in one picture (map, sheet or board); pieces get pushed to Tasks or Skills. */}
      {view === "plan" && <PlanBoard ws={ws ?? {}} onSave={onSaveWorkspace} page={config.key} pageTitle={look.title || config.title} canEdit={canEdit} categories={categoriesOf(lookData)} board={tasks.board} connectionKey={tasks.connectionKey} tasks={tasks.tasks} newTaskStyle={`Audit: ${config.key}:plan:new`} />}
      {view === "audits" && <AuditsSection ws={ws ?? {}} checks={config.checks} canEdit={canEdit} onSave={onSaveWorkspace} page={config.key} context={look.title || config.title} />}
      {view === "skills" && <SkillsSection ws={ws ?? {}} canEdit={canEdit} onSave={onSaveWorkspace} page={config.key} context={look.title || config.title} allStores={data?.meta.stores ?? []} people={people} />}
      {view === "connections" && <ConnectionsSection page={config.key} />}

      {designOpen && masterEditor && <MasterCustomize
        live={savedDesign} updatedAt={sharedLook?._updated_at} onClose={() => setDesignOpen(false)}
        pins={{
          columns: [{ key: "name", label: config.nameLabel ?? "Name" }, ...extraColumns.map(c => ({ key: c.id, label: c.header })), ...fields.filter(f => f.key !== "name").map(f => ({ key: f.key, label: f.label }))].filter(c => visibility[c.key] !== false),
          pinned: look.pinnedColumns ?? ["name"], max: 2, shared: true,
          onToggle: key => { const pins = latestShared.current.pinnedColumns ?? ["name"]; void savePins(pins.includes(key) ? pins.filter(id => id !== key) : [...pins, key].slice(0, 2)); },
          onClear: () => { void savePins([]); },
        }}
        adapter={{ title: TEMPLATE_NAME.master, subject: "AI master template pages", linkedCount: MASTER_V2_PAGES.length,
          onPublish: (next: MasterLook) => saveTemplate({ design: next }), onDraft: setV2MasterDraft,
          popupTabs: masterEditor.popupTabs,
        }}
      />}

      {customizing && (
        <CustomizePanel
          sharedTemplate={Boolean(masterEditor)}
          look={masterEditor ? sharedLook ?? {} : localLook}
          defaultTitle={config.title}
          defaultDescription={config.description}
          columns={[
            { key: "name", label: config.nameLabel ?? "Name" },
            ...extraColumns.map((c) => ({ key: c.id, label: c.header })),
            ...fields.filter((f) => f.key !== "name").map((f) => ({ key: f.key, label: f.label, values: f.type === "status" ? [...new Set(tree.map((r) => String(r.fields[f.key] ?? "")).filter(Boolean))].sort() : undefined })),
          ]}
          sections={sections.map((x) => ({ key: x.key, label: { audit: config.sectionLabels?.audit || "Overview", plan: "Plan", tasks: "Tasks", audits: config.sectionLabels?.audits || "Audits", skills: "Skills" }[x.key] }))}
          groups={masterEditor ? [] : (data?.meta.groups ?? []).map((g) => ({ key: g.key, label: g.label }))}
          statuses={(["problem", "attention", "good", "idle"] as Health[]).map((h) => ({ key: h, label: h === "idle" ? config.idleLabel ?? HEALTH_LABEL.idle : HEALTH_LABEL[h], color: true }))}
          onSave={(next) => {
            if (!masterEditor) return saveLook({ page: config.key, data: next }).unwrap();
            const { _updated_at, _updated_by, ...settings } = next;
            return saveMasterLook(settings).unwrap();
          }}
          people={people}
          onClose={() => setCustomizing(false)}
        />
      )}

      <Popup
        design={design}
        ctx={openRow ? { page: config.key, row: openRow, fields, range: { start: "", end: "" }, extras: { rowStatus: (r: TreeRow) => badge(auditOf(r).health), badge, meta: data?.meta, rows: data?.rows, noun } } : null}
        tabs={[overviewTab, ...withSharedTabs(config.popup.tabs)]}
        sequence={order}
        context={look.title || config.title}
        kindOf={config.popup.kindOf}
        subtitle={(r) => (
          tasks.fixFor(r.id) ? <FixBadge fix={tasks.fixFor(r.id)} /> : null
        )}
        imageOf={(r) => (typeof r.fields.image === "string" && r.fields.image ? r.fields.image : undefined)}
        taskStyle={(r) => taskStyleFor(config.key, r.id)}
        requestedTab={requestedTab}
        onOpen={(r) => update({ row: r.id }, true)}
        onClose={() => update({ row: null }, true)}
      />
    </div>
  );
}
