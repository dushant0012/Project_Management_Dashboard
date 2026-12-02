import { PopupHeader } from "../components/ui/PopupHeader";
import { PanelTitle } from "../components/products/PanelTitle";
import { FilterToolbar } from "../components/custom-pages/Filters";
import ColorableTable from "../components/table/ColorableTable";
import { useWorkspaceSubtabs } from "../lib/workspaceSubtabs";
import { teamMatchesSearch } from "../components/teamAutomationFilters";
import { useTeamSearch } from "../components/teamAutomationFilters";
import { OrdersToolbar as TeamToolbar, OrdersPageTitle as TeamPageTitle } from "../components/orders/OrdersToolbar";
import React, { lazy, useState, useEffect, useMemo, useCallback, useRef } from "react";
import { PanelColumnControls as PC } from "../components/panelColumns/PanelColumnControls";
import { useDashboardMenu } from "../context/DashboardMenuContext";
import { canUseDashboardFeature, isDashboardTabOn } from "../lib/dashboardMenu";
import type { SectionAccess } from "../types";
import { api } from "../lib/api";
import { PageLoadingBoundary } from "../components/ui/PageLoadingBoundary";
import { PageOverlay } from "../components/ui/PageOverlay";
import type { ViktorWorkflowTab } from "../components/ViktorWorkflowDetailsModal";
import { LazyPane } from "../lib/lazyPane";

const ViktorInvoiceWorkflow = lazy(() => import("../components/ViktorInvoiceWorkflow"));
const ViktorWorkflowDetailsModal = lazy(() => import("../components/ViktorWorkflowDetailsModal"));
const ViktorChatTab = lazy(() => import("../components/viktor/ViktorChatTab"));
const ViktorProcessView = lazy(() => import("../components/ViktorProcessView"));
import ViktorInputCell from "../components/viktor/ViktorInputCell";
import { useViktorInputAutosave } from "../components/viktor/useViktorInputAutosave";
import { readWorkflowOutput, type WorkflowExecution, isSuccessfulExecution } from "../components/viktor/workflowExecution";
import { isTerminalExecution } from "../components/viktor/processTracking";
import { showNotification } from "../components/GlobalNotifications";
import { clearExecution, loadPersistedExecutions, reconcileExecutions, saveExecution } from "../components/viktor/executionStore";
import {
  Search, RefreshCw, ExternalLink, Play, CheckCircle2,
  ShoppingCart, Package, Megaphone, Store, Sliders, Layers,
  ChevronLeft, ChevronRight, Info, History, ChevronDown, Filter, Check, X,
  Maximize2, Copy, FileText, Activity, AlertCircle, FileSpreadsheet, Image as ImageIcon,
  FileCode, Download, Archive, Eye, HardDrive, MessageSquare, Table as TableIcon
  , ArrowUpDown, ArrowUp, ArrowDown, Plus, GitCompareArrows, Sparkles
} from "lucide-react";

interface Props {
  auth: {
    user: any;
    canView: (s: string) => boolean;
    canEdit: (s: string) => boolean;
    sections?: SectionAccess | null;
  };
}

export interface WorkflowItem {
  sheetRow: number;
  category: string;
  task: string;
  whatItDoes: string;
  requirements: string;
  inputValue: string;
  customChanges: string;
  runIt: boolean;
  status: string;
  outputReport: string;
  resultLink: string;
}

export interface HistoryItem {
  sheetRow: number;
  requestedAt: string;
  task: string;
  requestedBy: string;
  status: string;
  resultLink: string;
  notes: string;
}

export interface PromptHistoryItem {
  sheetRow: number;
  requestId: string;
  taskGoal: string;
  detailedPrompt: string;
  linksFiles: string;
  requestedBy: string;
  runRequest: string;
  status: string;
  clarification: string;
  saveAsQuickRun: string;
  quickRunName: string;
  defaultPrompt: string;
  requiredInput: string;
  approvalRule: string;
  outputLink: string;
  resultNotes: string;
}

const isWholesaleInvoiceWorkflow = (item: WorkflowItem) =>
  item.category.trim().toLowerCase() === "wholesale" &&
  item.task.trim().toLowerCase() === "create wholesale invoice";

function withWorkflowInput(row: Record<string, unknown> | unknown[], value: string) {
  return Array.isArray(row)
    ? Object.assign([...row], row, { 4: value })
    : { ...row, "Input Value": value, __col_4: value, inputValue: value };
}

const compactStatus = (value: string | null | undefined, fallback = "Ready") => {
  const status = (value || "").trim();
  if (!status) return fallback;
  const known = status.match(/\b(complete(?:d)?|running|processing|in[ -]?progress|pending|queued|ready|failed|failure|error|blocked|cancelled|canceled|waiting|review required|needs approval|approved)\b/i)?.[1];
  if (known) {
    const normalized = known.toLowerCase().replace(/[ -]+/g, " ");
    if (normalized === "completed") return "Complete";
    if (normalized === "failure") return "Failed";
    if (normalized === "canceled") return "Cancelled";
    return normalized.replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
  return status.split(/\r?\n|\s[-–—:]\s|[.!?](?:\s|$)/, 1)[0].trim() || fallback;
};

export default function ViktorLogsPage({ auth }: Props) {
  const [requestedTab, setActiveTab] = useState<"workflows" | "history" | "promptHistory" | "chat">("workflows");
  // Per-person keys (Settings → Access Control → Configure) and global tab switches (Settings → Menu).
  const { dashboards } = useDashboardMenu();
  const viktorDashboard = dashboards.find(item => item.id === "viktor_logs");
  const canUseViktor = (name: string) =>
    canUseDashboardFeature(viktorDashboard, `can_feature_viktor_${name}`, auth.user?.role, auth.sections?.viktor_logs, dashboards);
  const VIEW_KEYS = { history: "history", promptHistory: "prompt_history", chat: "chat" } as const;
  const viewAllowed = (view: keyof typeof VIEW_KEYS) =>
    canUseViktor(VIEW_KEYS[view]) && isDashboardTabOn(dashboards, "viktor_logs", VIEW_KEYS[view]);
  const activeTab = requestedTab === "workflows" || viewAllowed(requestedTab) ? requestedTab : "workflows";
  const inPanel = useWorkspaceSubtabs([{ key: "workflows", label: "Workflows" }, ...(viewAllowed("history") ? [{ key: "history", label: "Run History" }] : []), ...(viewAllowed("promptHistory") ? [{ key: "promptHistory", label: "Prompt History" }] : [])], activeTab, key => setActiveTab(key as never));
  const isFullHeightView = activeTab === "chat";
  const canOpenWorkflowDetails = canUseViktor("workflow_details");
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Centered Modal State for Workflow Details & Complete Output
  const [selectedWorkflow, setSelectedWorkflow] = useState<{
    item: WorkflowItem;
    initialFocusTab?: ViktorWorkflowTab;
  } | null>(null);
  const [invoiceWorkflow, setInvoiceWorkflow] = useState<WorkflowItem | null>(null);
  const [selectedHistory, setSelectedHistory] = useState<HistoryItem | null>(null);
  const [selectedPromptHistory, setSelectedPromptHistory] = useState<PromptHistoryItem | null>(null);
  const [isNewTaskOpen, setIsNewTaskOpen] = useState(false);
  const [newTaskGoal, setNewTaskGoal] = useState("");
  const [newTaskPrompt, setNewTaskPrompt] = useState("");
  const [newTaskLinks, setNewTaskLinks] = useState("");
  const [newTaskSubmitting, setNewTaskSubmitting] = useState(false);
  const submittingNewTask = useRef(false);
  const [newTaskError, setNewTaskError] = useState<string | null>(null);
  const [newTaskRun, setNewTaskRun] = useState<{
    requestId: string;
    sheetRow: number | null;
    requestInput: string;
    previousProcessRunIds: string[];
  } | null>(null);
  const [promptModalSize, setPromptModalSize] = useState<{ width: number; height: number } | null>(null);

  // Workflow & History State from Google Sheet
  const [rawWorkflowRows, setRawWorkflowRows] = useState<any[]>([]);
  const [rawHistoryRows, setRawHistoryRows] = useState<any[]>([]);
  const [rawPromptHistoryRows, setRawPromptHistoryRows] = useState<any[]>([]);
  const [sheetUrl, setSheetUrl] = useState<string>(
    "https://docs.google.com/spreadsheets/d/1XR_BzGwe_y7Qf1VdzK6ZWq0Ifq8MpKkLauwr_QSZcHo/edit?gid=0#gid=0"
  );
  const [lastSyncedTime, setLastSyncedTime] = useState<string>("Just now");

  // Interactive Inputs state per row
  const [inputValues, setInputValues] = useState<Record<number, string>>({});
  const [customChanges, setCustomChanges] = useState<Record<number, string>>({});
  const [runningRows, setRunningRows] = useState<Record<number, boolean>>({});
  const [workflowExecutions, setWorkflowExecutions] = useState<Record<number, WorkflowExecution>>({});
  const nextExecutionId = useRef(0);
  const inputVersions = useRef<Record<number, number>>({});
  const inputDrafts = useRef<Record<number, string>>({});
  const dashboardRequest = useRef(0);
  const pageRequest = useRef<AbortController | null>(null);
  const submittingRows = useRef(new Set<number>());
  const updateSavedInput = useCallback((sheetRow: number, value: string) => {
    inputVersions.current[sheetRow] = (inputVersions.current[sheetRow] ?? 0) + 1;
    setRawWorkflowRows(rows => rows.map((row, index) => {
      if ((row.sheet_row || index + 2) !== sheetRow) return row;
      return withWorkflowInput(row, value);
    }));
  }, []);
  const { states: inputSaveStates, save: saveInput, flush: flushInput, pendingValue, retry: retryInput } = useViktorInputAutosave(updateSavedInput);
  const changeInput = useCallback((sheetRow: number, value: string) => {
    inputVersions.current[sheetRow] = (inputVersions.current[sheetRow] ?? 0) + 1;
    inputDrafts.current[sheetRow] = value;
    setInputValues(current => ({ ...current, [sheetRow]: value }));
    saveInput(sheetRow, value);
  }, [saveInput]);

  const collapseSheetPanels = () => {
    window.dispatchEvent(new CustomEvent("tdo:sidebar-collapse"));
    window.dispatchEvent(new CustomEvent("collapseToolPanel"));
  };

  // Search, Filter & Pagination State
  const { search: searchTerm, setSearch: setSearchTerm, grouped } = useTeamSearch();
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [isCategoryOpen, setIsCategoryOpen] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [currentPage, setCurrentPage] = useState<number>(1);
  const pageSize = 50;
  type SortKey = "category" | "task" | "inputValue" | "status" | "outputReport" | "resultLink";
  const [sortConfig, setSortConfig] = useState<{ key: SortKey; direction: "asc" | "desc" } | null>(null);

  // Close custom category dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsCategoryOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);


  useEffect(() => {
    setPromptModalSize(null);
  }, [selectedPromptHistory?.sheetRow]);


  const startPromptModalResize = (
    event: React.MouseEvent,
    horizontal: "left" | "right",
    vertical: "top" | "bottom",
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const modal = event.currentTarget.parentElement;
    if (!modal) return;
    const rect = modal.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;

    const handleMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      const width = horizontal === "right" ? rect.width + deltaX : rect.width - deltaX;
      const height = vertical === "bottom" ? rect.height + deltaY : rect.height - deltaY;
      setPromptModalSize({
        width: Math.min((modal.parentElement?.clientWidth || window.innerWidth) - 32, Math.max(420, width)),
        height: Math.min(window.innerHeight * 0.94, Math.max(320, height)),
      });
    };
    const handleUp = () => {
      document.removeEventListener("mousemove", handleMove);
      document.removeEventListener("mouseup", handleUp);
    };
    document.addEventListener("mousemove", handleMove);
    document.addEventListener("mouseup", handleUp);
  };

  const refreshDashboard = useCallback(async (signal?: AbortSignal) => {
    const requestId = ++dashboardRequest.current;
    const versionsAtLoad = { ...inputVersions.current };
    const dashboardRes = await api.templateSheet.forSheet("viktor_logs", "Dashboard").get({ signal });
    signal?.throwIfAborted();
    let wfRows: any[] = [];
    if (dashboardRes && Array.isArray(dashboardRes.rows)) {
      wfRows = dashboardRes.rows;
    } else if (Array.isArray(dashboardRes)) {
      wfRows = dashboardRes;
    }
    if (requestId !== dashboardRequest.current) return wfRows;
    if (dashboardRes.source_url) setSheetUrl(dashboardRes.source_url);
    setLastSyncedTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

    // Initialize local input values from sheet
    const initialInputs: Record<number, string> = {};
    const initialCustomChanges: Record<number, string> = {};
    wfRows.forEach((row, idx) => {
      const sheetRow = row.sheet_row || idx + 2;
      let val = "";
      if (Array.isArray(row)) {
        val = (row[4] ?? "").toString();
      } else if (typeof row === "object" && row !== null) {
        val = (row["Input Value"] ?? row["__col_4"] ?? row.inputValue ?? "").toString();
      }
      initialInputs[sheetRow] = val;
      initialCustomChanges[sheetRow] = Array.isArray(row)
        ? (row[5] || "").toString()
        : (row?.["Custom changes"] || row?.["__col_5"] || row?.customChanges || "").toString();
    });
    const refreshedInputs = Object.fromEntries(Object.entries(initialInputs).map(([key, value]) => {
      const row = Number(key);
      const editedDuringLoad = inputVersions.current[row] !== versionsAtLoad[row];
      return [row, pendingValue(row) ?? (editedDuringLoad ? inputDrafts.current[row] ?? value : value)];
    }));
    setInputValues(refreshedInputs);
    inputDrafts.current = refreshedInputs;
    setRawWorkflowRows(wfRows.map((row, index) => withWorkflowInput(row, refreshedInputs[row.sheet_row || index + 2])));
    setCustomChanges(initialCustomChanges);
    setRunningRows(current => {
      const next = { ...current };
      const terminalRows: number[] = [];
      for (const [index, row] of wfRows.entries()) {
        const sheetRow = row.sheet_row || index + 2;
        const status = String(Array.isArray(row) ? row[7] ?? "" : row.Status ?? row.__col_7 ?? "");
        const runIt = String(Array.isArray(row) ? row[6] ?? "" : row["Run it"] ?? row.__col_6 ?? "").trim().toUpperCase();
        const isActive = runIt === "TRUE" || runIt === "1" || runIt === "YES";
        const isReady = status.trim().toLowerCase() === "ready";

        if (isActive) {
          // If Run it is checked, the workflow is queued/running regardless of any stale terminal status left over.
          next[sheetRow] = true;
        } else if (isTerminalExecution(status) || isReady) {
          // Both unchecked and terminal (or reset to Ready) -> definitely done.
          next[sheetRow] = false;
          terminalRows.push(sheetRow);
        }
      }
      // Purge completed rows from localStorage.
      reconcileExecutions(terminalRows);

      if (terminalRows.length > 0) {
        setWorkflowExecutions(prev => {
          const nextExecs = { ...prev };
          let changed = false;
          for (const tRow of terminalRows) {
            if (nextExecs[tRow]) {
              delete nextExecs[tRow];
              changed = true;
            }
          }
          return changed ? nextExecs : prev;
        });
      }

      return next;
    });
    return wfRows;
  }, [pendingValue]);

  const loadData = useCallback(async (forceRefresh = false) => {
    pageRequest.current?.abort();
    const controller = new AbortController();
    pageRequest.current = controller;
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [dashboard, history, requests] = await Promise.allSettled([
        refreshDashboard(controller.signal),
        api.templateSheet.forSheet("viktor_logs", "Run History").get({ signal: controller.signal }),
        api.templateSheet.forSheet("viktor_logs", "New Task Requests").get({ signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if (history.status === "fulfilled") setRawHistoryRows(history.value.rows ?? []);
      if (requests.status === "fulfilled") setRawPromptHistoryRows(requests.value.rows ?? []);
      if (dashboard.status === "rejected") throw dashboard.reason;
      const missing = [history.status === "rejected" && "Run History", requests.status === "rejected" && "New Task Requests"].filter(Boolean);
      if (missing.length) setError(`Unable to refresh ${missing.join(" and ")}. Refresh to try again.`);
      return dashboard.value;
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Unable to fetch Viktor workflows from Google Sheet.");
    } finally {
      if (pageRequest.current === controller) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [refreshDashboard]);

  useEffect(() => {
    // Restore any in-progress executions from the previous session (survives reload/modal close).
    const restored = loadPersistedExecutions();
    if (Object.keys(restored).length > 0) {
      setWorkflowExecutions(current => ({ ...restored, ...current }));
      setRunningRows(current => {
        const next = { ...current };
        for (const row of Object.keys(restored).map(Number)) {
          if (!next[row]) next[row] = true;
        }
        return next;
      });
    }
    void loadData();
    return () => { pageRequest.current?.abort(); dashboardRequest.current += 1; };
  }, [loadData]);

  const refreshCompletedWorkflow = useCallback(async (sheetRow: number, options?: { signal?: AbortSignal }) => {
    const rows = await refreshDashboard(options?.signal);
    return readWorkflowOutput(rows, sheetRow);
  }, [refreshDashboard]);

  // Parse Raw Dashboard Rows into WorkflowItem objects
  const workflows = useMemo<WorkflowItem[]>(() => {
    if (!rawWorkflowRows || rawWorkflowRows.length === 0) return [];

    const items: WorkflowItem[] = [];
    rawWorkflowRows.forEach((row, idx) => {
      let category = "";
      let task = "";
      let whatItDoes = "";
      let requirements = "";
      let inputValue = "";
      let customChanges = "";
      let runIt = false;
      let status = "";
      let outputReport = "";
      let resultLink = "";
      const sheetRow = row.sheet_row || idx + 2;

      if (Array.isArray(row)) {
        category = (row[0] || "").toString().trim();
        task = (row[1] || "").toString().trim();
        whatItDoes = (row[2] || "").toString().trim();
        requirements = (row[3] || "").toString().trim();
        inputValue = (row[4] || "").toString().trim();
        customChanges = (row[5] || "").toString().trim();
        const runVal = (row[6] || "").toString().trim().toUpperCase();
        runIt = runVal === "TRUE" || runVal === "1" || runVal === "YES";
        status = (row[7] || "").toString().trim();
        outputReport = (row[8] || "").toString().trim();
        resultLink = (row[9] || "").toString().trim();
      } else if (typeof row === "object" && row !== null) {
        category = (row["Category"] || row["__col_0"] || "").toString().trim();
        task = (row["Task"] || row["Task Name"] || row["__col_1"] || "").toString().trim();
        whatItDoes = (row["What it does"] || row["Purpose"] || row["__col_2"] || "").toString().trim();
        requirements = (row["Requirements"] || row["__col_3"] || "").toString().trim();
        inputValue = (row["Input Value"] || row["__col_4"] || "").toString().trim();
        customChanges = (row["Custom changes"] || row["__col_5"] || "").toString().trim();
        const runVal = (row["Run it"] || row["__col_6"] || "").toString().trim().toUpperCase();
        runIt = runVal === "TRUE" || runVal === "1" || runVal === "YES";
        status = (row["Status"] || row["__col_7"] || "").toString().trim();
        outputReport = (row["Output document / report"] || row["__col_8"] || "").toString().trim();
        resultLink = (row["What changed / result link"] || row["__col_9"] || "").toString().trim();
      }

      // Ignore empty or header rows
      if (!task && !category && !whatItDoes) return;
      if (category.toLowerCase() === "category" && task.toLowerCase() === "task") return;

      items.push({
        sheetRow,
        category: category || "General",
        task: task || "Untitled Workflow",
        whatItDoes,
        requirements,
        inputValue,
        customChanges,
        runIt,
        status: status || "Ready",
        outputReport,
        resultLink,
      });
    });

    return items;
  }, [rawWorkflowRows]);

  // Keep an open modal connected to refreshed sheet data after a workflow run.
  useEffect(() => {
    if (!selectedWorkflow) return;
    const refreshed = workflows.find((item) => item.sheetRow === selectedWorkflow.item.sheetRow);
    if (!refreshed) return;
    const current = selectedWorkflow.item;
    if (refreshed.status !== current.status || refreshed.outputReport !== current.outputReport || refreshed.resultLink !== current.resultLink || refreshed.inputValue !== current.inputValue) {
      setSelectedWorkflow((open) => open ? { ...open, item: refreshed } : null);
    }
  }, [workflows, selectedWorkflow]);

  // Parse Raw Run History Rows into HistoryItem objects
  const historyItems = useMemo<HistoryItem[]>(() => {
    if (!rawHistoryRows || rawHistoryRows.length === 0) return [];

    const items: HistoryItem[] = [];
    rawHistoryRows.forEach((row, idx) => {
      let requestedAt = "";
      let task = "";
      let requestedBy = "";
      let status = "";
      let resultLink = "";
      let notes = "";
      const sheetRow = row.sheet_row || idx + 2;

      if (Array.isArray(row)) {
        requestedAt = (row[0] || "").toString().trim();
        task = (row[1] || "").toString().trim();
        requestedBy = (row[2] || "").toString().trim();
        status = (row[3] || "").toString().trim();
        resultLink = (row[4] || "").toString().trim();
        notes = (row[5] || "").toString().trim();
      } else if (typeof row === "object" && row !== null) {
        requestedAt = (row["Requested at"] || row["__col_0"] || "").toString().trim();
        task = (row["Task"] || row["__col_1"] || "").toString().trim();
        requestedBy = (row["Requested by"] || row["__col_2"] || "").toString().trim();
        status = (row["Status"] || row["__col_3"] || "").toString().trim();
        resultLink = (row["Result / output link"] || row["__col_4"] || "").toString().trim();
        notes = (row["Notes"] || row["__col_5"] || "").toString().trim();
      }

      if (!requestedAt && !task && !status) return;
      if (requestedAt.toLowerCase() === "requested at" && task.toLowerCase() === "task") return;

      items.push({
        sheetRow,
        requestedAt,
        task: task || "Unnamed Task",
        requestedBy: requestedBy || "User",
        status: status || "Logged",
        resultLink,
        notes,
      });
    });

    return items.sort((a, b) => {
      const aTime = Date.parse(a.requestedAt);
      const bTime = Date.parse(b.requestedAt);
      if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) return bTime - aTime;
      return b.sheetRow - a.sheetRow;
    });
  }, [rawHistoryRows]);

  const promptHistoryItems = useMemo<PromptHistoryItem[]>(() => {
    if (!rawPromptHistoryRows || rawPromptHistoryRows.length === 0) return [];

    return rawPromptHistoryRows.flatMap((row, idx) => {
      const value = (header: string, colIndex: number) => {
        if (Array.isArray(row)) return (row[colIndex] ?? "").toString().trim();
        return (row?.[header] ?? row?.[`__col_${colIndex}`] ?? "").toString().trim();
      };
      const item: PromptHistoryItem = {
        sheetRow: row?.sheet_row || idx + 2,
        requestId: value("Request ID", 0),
        taskGoal: value("Task / Goal", 1),
        detailedPrompt: value("Detailed prompt / instructions", 2),
        linksFiles: value("Links / files", 3),
        requestedBy: value("Requested by", 4),
        runRequest: value("Run request", 5),
        status: value("Status", 6),
        clarification: value("Clarification / approval needed", 7),
        saveAsQuickRun: value("Save as Quick Run?", 8),
        quickRunName: value("Quick Run name", 9),
        defaultPrompt: value("Default prompt / instructions", 10),
        requiredInput: value("Required input each run", 11),
        approvalRule: value("Approval rule", 12),
        outputLink: value("Output link", 13),
        resultNotes: value("Result / notes", 14),
      };
      // Ignore the sheet's preformatted, unused checkbox rows.
      if (!item.requestId && !item.taskGoal && !item.detailedPrompt && !item.requestedBy) return [];
      return [item];
    }).sort((a, b) => b.sheetRow - a.sheetRow);
  }, [rawPromptHistoryRows]);

  // Summary Metrics derived STRICTLY from loaded Google Sheet data
  const summaryMetrics = useMemo(() => {
    const statusCounts: Record<string, number> = {};
    workflows.forEach((w) => {
      const s = compactStatus(w.status);
      statusCounts[s] = (statusCounts[s] || 0) + 1;
    });

    return {
      total: workflows.length,
      statusCounts,
    };
  }, [workflows]);

  // Dynamic Categories with item counts
  const categoriesWithCounts = useMemo(() => {
    const map: Record<string, number> = {};
    workflows.forEach((w) => {
      if (w.category) map[w.category] = (map[w.category] || 0) + 1;
    });
    return map;
  }, [workflows]);

  const categories = useMemo(() => {
    return Object.keys(categoriesWithCounts);
  }, [categoriesWithCounts]);

  // Filtered Workflows by Category and Search Term
  const searchedHistoryItems = useMemo(() => historyItems.filter(item => teamMatchesSearch(searchTerm, ...Object.values(item))), [historyItems, searchTerm]);
  const searchedPromptHistoryItems = useMemo(() => promptHistoryItems.filter(item => teamMatchesSearch(searchTerm, ...Object.values(item))), [promptHistoryItems, searchTerm]);
  const filteredWorkflows = useMemo(() => {
    let list = [...workflows];

    if (selectedCategory !== "all") {
      list = list.filter((w) => w.category.toLowerCase() === selectedCategory.toLowerCase());
    }

    const term = searchTerm.trim().toLowerCase();
    if (term) {
      list = list.filter(
        (w) =>
          w.task.toLowerCase().includes(term) ||
          w.category.toLowerCase().includes(term) ||
          w.whatItDoes.toLowerCase().includes(term) ||
          w.requirements.toLowerCase().includes(term) ||
          w.inputValue.toLowerCase().includes(term) ||
          w.customChanges.toLowerCase().includes(term) ||
          w.status.toLowerCase().includes(term) ||
          w.outputReport.toLowerCase().includes(term) ||
          w.resultLink.toLowerCase().includes(term)
      );
    }

    return list;
  }, [workflows, selectedCategory, searchTerm]);

  const sortedWorkflows = useMemo(() => {
    if (!sortConfig) {
      // Surface the existing guided invoice workflow without duplicating it or
      // changing explicit user-selected sorting.
      return [...filteredWorkflows].sort((a, b) =>
        Number(isWholesaleInvoiceWorkflow(b)) - Number(isWholesaleInvoiceWorkflow(a))
      );
    }
    return [...filteredWorkflows].sort((a, b) => {
      const comparison = a[sortConfig.key].localeCompare(b[sortConfig.key], undefined, {
        numeric: true,
        sensitivity: "base",
      });
      return sortConfig.direction === "asc" ? comparison : -comparison;
    });
  }, [filteredWorkflows, sortConfig]);

  const handleSort = (key: SortKey) => {
    setSortConfig((current) => ({
      key,
      direction: current?.key === key && current.direction === "asc" ? "desc" : "asc",
    }));
    setCurrentPage(1);
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortConfig?.key !== key) return <ArrowUpDown className="w-3.5 h-3.5 opacity-60" />;
    return sortConfig.direction === "asc"
      ? <ArrowUp className="w-3.5 h-3.5" />
      : <ArrowDown className="w-3.5 h-3.5" />;
  };

  // Reset pagination when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, selectedCategory]);

  // Paginated Workflows
  const totalPages = Math.ceil(sortedWorkflows.length / pageSize) || 1;
  const paginatedWorkflows = useMemo(() => {
    if (sortedWorkflows.length <= pageSize) return sortedWorkflows;
    const start = (currentPage - 1) * pageSize;
    return sortedWorkflows.slice(start, start + pageSize);
  }, [sortedWorkflows, currentPage, pageSize]);

  const handleRunWorkflow = async (item: WorkflowItem) => {
    if (!auth.canEdit("viktor_logs") || !canUseViktor("run") || runningRows[item.sheetRow] || submittingRows.current.has(item.sheetRow)) return;
    if (isWholesaleInvoiceWorkflow(item)) {
      setSelectedWorkflow(null);
      setInvoiceWorkflow(item);
      return;
    }
    const val = inputValues[item.sheetRow] ?? item.inputValue ?? "";
    const changes = customChanges[item.sheetRow] ?? item.customChanges ?? "";
    const attempt: WorkflowExecution = { id: ++nextExecutionId.current, input: val, excludedRunIds: [], phase: "submitting" };
    submittingRows.current.add(item.sheetRow);
    dashboardRequest.current += 1;
    setWorkflowExecutions(current => ({ ...current, [item.sheetRow]: attempt }));
    // Persist immediately so a reload during submission still blocks the button.
    saveExecution(item.sheetRow, attempt);
    try {
      setSelectedWorkflow({ item, initialFocusTab: "workflow" });
      setRunningRows((prev) => ({ ...prev, [item.sheetRow]: true }));

      // The Run endpoint also writes Input Value. Finish older cell writes first.
      await flushInput(item.sheetRow);

      const result = await api.templateSheet.forSheet("viktor_logs", "Dashboard").runWorkflow({
        sheet_row: item.sheetRow,
        input_value: val,
        custom_changes: changes,
      });

      const runningExecution: WorkflowExecution = { ...attempt, excludedRunIds: result.previous_process_run_ids ?? [], startedAt: result.started_at, phase: "running" };
      setWorkflowExecutions(current => ({ ...current, [item.sheetRow]: runningExecution }));
      // Update persisted state with the real run IDs so a reload can resume polling.
      saveExecution(item.sheetRow, runningExecution);

      await loadData(true);
    } catch (err: any) {
      console.error("Error triggering workflow:", err);
      const failed: WorkflowExecution = { ...attempt, phase: "failed", error: err?.message || "Unable to start this workflow." };
      setWorkflowExecutions(current => ({ ...current, [item.sheetRow]: failed }));
      setRunningRows((prev) => ({ ...prev, [item.sheetRow]: false }));
      // Don't persist failed state — allow the user to retry immediately.
      clearExecution(item.sheetRow);
    } finally {
      submittingRows.current.delete(item.sheetRow);
    }
  };

  const handleModalRunWorkflow = async (item: WorkflowItem) => {
    await handleRunWorkflow(item);
  };


  const closeNewTaskModal = () => {
    if (!newTaskSubmitting) setIsNewTaskOpen(false);
  };

  const openNewTaskModal = () => {
    if (!canUseViktor("new_task")) return;
    setNewTaskError(null);
    setNewTaskRun(null);
    setNewTaskGoal("");
    setNewTaskPrompt("");
    setNewTaskLinks("");
    setIsNewTaskOpen(true);
  };

  const resetNewTaskForm = () => {
    setNewTaskError(null);
    setNewTaskRun(null);
    setNewTaskGoal("");
    setNewTaskPrompt("");
    setNewTaskLinks("");
  };

  const handleCreateNewTaskRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!auth.canEdit("viktor_logs") || submittingNewTask.current || newTaskRun) return;
    const taskGoal = newTaskGoal.trim();
    const detailedPrompt = newTaskPrompt.trim();
    if (!taskGoal || !detailedPrompt) {
      setNewTaskError("Task / Goal and Detailed prompt / instructions are required.");
      return;
    }

    submittingNewTask.current = true;
    try {
      setNewTaskSubmitting(true);
      setNewTaskError(null);
      const result = await api.templateSheet.createNewTaskRequest({
        task_goal: taskGoal,
        detailed_prompt: detailedPrompt,
        links_files: newTaskLinks.trim(),
      });
      setNewTaskRun({
        requestId: result.request_id,
        sheetRow: result.sheet_row,
        requestInput: detailedPrompt,
        previousProcessRunIds: result.previous_process_run_ids || [],
      });
      await loadData(true);
    } catch (err: any) {
      setNewTaskError(err?.detail || err?.message || "Unable to create the task request.");
    } finally {
      submittingNewTask.current = false;
      setNewTaskSubmitting(false);
    }
  };

  // Helper to render Category Icon Box
  const renderCategoryIcon = (category: string) => {
    const lower = category.toLowerCase();
    if (lower.includes("orders") || lower.includes("customer")) {
      return (
        <div className="w-7 h-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/40 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
          <ShoppingCart className="w-3.5 h-3.5" />
        </div>
      );
    }
    if (lower.includes("inventory") || lower.includes("products")) {
      return (
        <div className="w-7 h-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/60 dark:border-emerald-800/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
          <Package className="w-3.5 h-3.5" />
        </div>
      );
    }
    if (lower.includes("marketing") || lower.includes("seo") || lower.includes("content")) {
      return (
        <div className="w-7 h-7 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200/60 dark:border-amber-800/40 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
          <Megaphone className="w-3.5 h-3.5" />
        </div>
      );
    }
    if (lower.includes("wholesale")) {
      return (
        <div className="w-7 h-7 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200/60 dark:border-blue-800/40 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
          <Store className="w-3.5 h-3.5" />
        </div>
      );
    }
    if (lower.includes("operations")) {
      return (
        <div className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
          <Sliders className="w-3.5 h-3.5" />
        </div>
      );
    }
    return (
      <div className="w-7 h-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/40 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
        <Layers className="w-3.5 h-3.5" />
      </div>
    );
  };

  // Compact File Chip & Known Link Rendering Helper
  const renderFileCardOrLink = (url: string) => {
    const lower = url.toLowerCase();

    // 1. Google Sheets / Excel / CSV
    if (lower.includes("docs.google.com/spreadsheets") || lower.endsWith(".xlsx") || lower.endsWith(".xls") || lower.endsWith(".csv")) {
      let label = "Google Sheet";
      if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) label = url.split("/").pop()?.split("?")[0] || "Excel Spreadsheet";
      if (lower.endsWith(".csv")) label = url.split("/").pop()?.split("?")[0] || "CSV File";

      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-emerald-200/80 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 text-xs cursor-pointer"
          onClick={(e) => e.stopPropagation()}
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">{label}</span>
          <ExternalLink className="w-3 h-3 text-emerald-600 dark:text-emerald-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 2. Google Docs / Word Document
    if (lower.includes("docs.google.com/document") || lower.endsWith(".docx") || lower.endsWith(".doc")) {
      let label = "Google Doc";
      if (lower.endsWith(".docx") || lower.endsWith(".doc")) label = url.split("/").pop()?.split("?")[0] || "Word Document";

      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-blue-200/80 dark:border-blue-800/50 bg-blue-50/70 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-800 dark:text-blue-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 cursor-pointer text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">{label}</span>
          <ExternalLink className="w-3 h-3 text-blue-600 dark:text-blue-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 3. Google Drive Resource
    if (lower.includes("drive.google.com")) {
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-indigo-200/80 dark:border-indigo-800/50 bg-indigo-50/70 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-800 dark:text-indigo-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 cursor-pointer text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <HardDrive className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">Google Drive Link</span>
          <ExternalLink className="w-3 h-3 text-indigo-600 dark:text-indigo-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 4. Slack Link
    if (lower.includes("slack.com")) {
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-purple-200/80 dark:border-purple-800/50 bg-purple-50/70 dark:bg-purple-950/40 hover:bg-purple-100 dark:hover:bg-purple-900/60 text-purple-800 dark:text-purple-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 cursor-pointer text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <MessageSquare className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">Slack Link</span>
          <ExternalLink className="w-3 h-3 text-purple-600 dark:text-purple-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 5. PDF File Compact Chip
    if (lower.endsWith(".pdf") || lower.includes(".pdf?")) {
      const fileName = url.split("/").pop()?.split("?")[0] || "PDF Document";
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-rose-200/80 dark:border-rose-800/50 bg-rose-50/70 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-800 dark:text-rose-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 cursor-pointer text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <FileText className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">{fileName}</span>
          <ExternalLink className="w-3 h-3 text-rose-600 dark:text-rose-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 6. Image File Compact Chip
    if (lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".gif") || lower.endsWith(".webp")) {
      const fileName = url.split("/").pop()?.split("?")[0] || "Image File";
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-violet-200/80 dark:border-violet-800/50 bg-violet-50/70 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/60 text-violet-800 dark:text-violet-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 cursor-pointer text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <ImageIcon className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">{fileName}</span>
          <ExternalLink className="w-3 h-3 text-violet-600 dark:text-violet-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 7. ZIP Archive Compact Chip
    if (lower.endsWith(".zip") || lower.endsWith(".rar") || lower.endsWith(".tar") || lower.endsWith(".gz")) {
      const fileName = url.split("/").pop()?.split("?")[0] || "Archive File";
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="my-0.5 px-2.5 py-1 rounded-lg border border-amber-200/80 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-300 font-semibold inline-flex items-center gap-1.5 transition-all shadow-2xs group shrink-0 cursor-pointer text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <Archive className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="font-mono text-xs truncate max-w-[220px]">{fileName}</span>
          <ExternalLink className="w-3 h-3 text-amber-600 dark:text-amber-400 opacity-70 group-hover:opacity-100 shrink-0 ml-0.5" />
        </a>
      );
    }

    // 8. General / Unknown Website Link -> Display full complete URL with external-link icon
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="text-indigo-600 dark:text-indigo-400 hover:underline font-normal inline-flex items-center gap-1 break-all"
        onClick={(e) => e.stopPropagation()}
      >
        {url}
        <ExternalLink className="w-3 h-3 inline shrink-0" />
      </a>
    );
  };

  // Helper to render pipe-separated text as a HTML Table
  const renderTableFromPipes = (tableLines: string[], keyPrefix: string) => {
    if (tableLines.length === 0) return null;
    const rows = tableLines.map((line) => line.split("|").map((cell) => cell.trim()));
    const headers = rows[0];
    const bodyRows = rows.slice(1);

    return (
      <div key={keyPrefix} className="my-2 overflow-x-auto rounded-xl border border-slate-200/80 dark:border-dark-border shadow-xs bg-white dark:bg-dark-bg2">
        <ColorableTable id="ViktorLogsPage-1"><table className="w-full text-left text-xs font-sans border-collapse">
          <thead className="bg-dark-bg2 border-b border-dark-border text-[10px] font-semibold tracking-tight text-indigo-900 dark:text-indigo-300">
            <tr>
              {headers.map((h, i) => (
                <th key={i} className="py-2.5 px-2 font-semibold uppercase tracking-tight">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-dark-border/50 text-slate-700 dark:text-slate-200">
            {bodyRows.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-dark-bg3/50 transition-colors h-10">
                {row.map((cell, cIdx) => (
                  <td key={cIdx} className="py-2 px-2 font-mono font-medium text-xs">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table></ColorableTable>
      </div>
    );
  };

  // Helper to render text with clickable URLs & structured table formatting
  const renderFormattedContent = (text: string) => {
    if (!text) return null;
    const urlRegex = /(https?:\/\/[^\s]+)/g;

    const lines = text.split("\n");
    const elements: React.ReactNode[] = [];
    let currentPipeLines: string[] = [];

    const flushPipeLines = (idxKey: number) => {
      if (currentPipeLines.length > 0) {
        elements.push(renderTableFromPipes(currentPipeLines, `tbl-${idxKey}`));
        currentPipeLines = [];
      }
    };

    lines.forEach((line, lineIdx) => {
      if (line.includes("|") && line.split("|").length >= 3) {
        currentPipeLines.push(line);
      } else {
        flushPipeLines(lineIdx);

        const parts = line.split(urlRegex);
        elements.push(
          <p key={`line-${lineIdx}`} className="break-words font-normal my-0.5">
            {parts.map((part, i) => {
              if (part.match(urlRegex)) {
                return <React.Fragment key={i}>{renderFileCardOrLink(part)}</React.Fragment>;
              }
              return part;
            })}
          </p>
        );
      }
    });

    flushPipeLines(lines.length);

    return <div className="space-y-1 leading-relaxed font-sans">{elements}</div>;
  };

  const frame = (children: React.ReactNode) => (
    <PageLoadingBoundary
      skeletonKey="viktor_logs"
      tab={activeTab}
      scope="page"
      name="Viktor Operations Console"
      variant="cards"
      loading={loading && rawWorkflowRows.length === 0}
      error={Boolean(error)}
    >
      {children}
    </PageLoadingBoundary>
  );

  if (error && rawWorkflowRows.length === 0) {
    return frame(
      <div className="h-full flex items-center justify-center p-8 bg-slate-50/50 dark:bg-dark-bg select-none">
        <div className="text-center space-y-4 max-w-md bg-white dark:bg-dark-bg2 border border-slate-200 dark:border-dark-border p-6 rounded-2xl shadow-lg">
          <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
          <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">{error}</p>
          <button
            onClick={() => loadData(true)}
            disabled={loading || refreshing}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-md transition-all flex items-center gap-2 mx-auto cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  return frame(
    <div className={`h-full min-h-0 w-full bg-slate-50/50 px-3 text-slate-900 dark:bg-dark-bg dark:text-dark-text sm:px-5 ${isFullHeightView
        ? "flex flex-col overflow-hidden"
        : "space-y-4 overflow-y-auto py-4 pb-16"
      }`}>
      {/* HEADER SECTION — fixed, does not scroll with content */}
      <header className={grouped ? "contents" : `z-30 -mx-3 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200/70 bg-slate-50/95 px-3 py-1.5 backdrop-blur-md dark:border-dark-border dark:bg-dark-bg/95 sm:-mx-5 sm:px-5 ${isFullHeightView ? "" : "sticky top-0 -mt-4"
        }`}>
        <TeamPageTitle><div className="min-w-0 flex-1">
          <PanelTitle className="flex items-center gap-2 text-xs font-bold leading-5 tracking-tight text-slate-900 dark:text-white">
            Viktor Logs
          </PanelTitle>
          <p className="hidden truncate text-[10px] font-normal leading-4 text-slate-500 dark:text-slate-400 sm:block">
            Run and monitor Viktor workflows in real-time. Provide required inputs and run workflows.
          </p>
        </div></TeamPageTitle>

        {/* Sync Status & Sheet Controls */}
        <TeamToolbar><FilterToolbar
          meta={<span className="tdo-updated">Last synced: {lastSyncedTime}</span>}
          refresh={{ onRefresh: () => loadData(true), refreshing, label: "Sync Sheet", busyLabel: "Syncing…" }}
          actions={<>
          <a
            href={sheetUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 shadow-xs transition-all hover:bg-slate-50 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text2 dark:hover:bg-dark-bg3"
          >
            <ExternalLink className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            Open Sheet
          </a>

          <div role="group" aria-label="Viktor views" className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 shadow-xs dark:border-dark-border dark:bg-dark-bg3">
            {viewAllowed("chat") && (
              <button
                type="button"
                onClick={() => setActiveTab(activeTab === "chat" ? "workflows" : "chat")}
                aria-pressed={activeTab === "chat"}
                title={activeTab === "chat" ? "Close Viktor" : "Open Viktor"}
                className={`inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded px-2 font-sans text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${activeTab === "chat"
                    ? "bg-white text-slate-900 shadow-sm ring-1 ring-inset ring-slate-200 dark:bg-slate-800 dark:text-white dark:ring-dark-border"
                    : "text-slate-500 hover:bg-white/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-white"
                  }`}
              >
                <Sparkles className={`h-3 w-3 ${activeTab === "chat" ? "text-indigo-600 dark:text-indigo-300" : ""}`} aria-hidden="true" />
                Viktor
              </button>
            )}
          </div>
        </>} /></TeamToolbar>
      </header>

      {error && <div role="alert" className={`flex shrink-0 items-center gap-2 rounded-md border border-dark-border bg-dark-bg2 px-3 py-2 text-xs text-dark-text2 ${isFullHeightView ? "mt-3" : ""}`}><AlertCircle className="h-4 w-4 shrink-0" />{error}</div>}

      {!isFullHeightView && (<>
        {/* SUMMARY CARDS */}
        <div className="grid grid-cols-2 gap-3 pt-3 sm:grid-cols-4">
          <div className="bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border rounded-2xl p-3.5 shadow-xs flex items-center justify-between">
            <div>
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">
                Total Workflows
              </span>
              <span className="text-xl font-bold text-slate-900 dark:text-white mt-0.5 block font-mono">
                {summaryMetrics.total}
              </span>
            </div>
            <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-800/40 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Layers className="w-4 h-4" />
            </div>
          </div>

          {/* Dynamically render actual status counts present in Col G data */}
          {Object.entries(summaryMetrics.statusCounts).map(([statusName, count]) => (
            <div
              key={statusName}
              className="bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border rounded-2xl p-3.5 shadow-xs flex items-center justify-between"
            >
              <div>
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 block">
                  {statusName}
                </span>
                <span className="text-xl font-bold text-slate-900 dark:text-white mt-0.5 block font-mono">
                  {count}
                </span>
              </div>
              <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-100 dark:border-emerald-800/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <Activity className="w-4 h-4" />
              </div>
            </div>
          ))}
        </div>

        {/* TOP OVER-CARD TOOLBAR */}
        <div className={grouped ? "contents" : "bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border rounded-2xl shadow-xs p-3 flex items-center justify-between flex-wrap xl:flex-nowrap gap-4 w-full"}>
          {/* Search Input */}
          {!grouped && <div className="relative w-full max-w-sm xl:min-w-0 xl:max-w-none xl:flex-1">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              placeholder="Search by task, category or keyword..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 dark:bg-dark-bg border border-slate-200 dark:border-dark-border rounded-xl text-slate-800 dark:text-dark-text placeholder-slate-400 focus:outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/10 font-medium transition-all"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>}

          {/* Right side: Segmented Navigation & Category Filter */}
          <div className="flex items-center gap-3 xl:shrink-0">
            {activeTab === "workflows" && auth.canEdit("viktor_logs") && canUseViktor("new_task") && (
              <TeamToolbar><button
                type="button"
                onClick={openNewTaskModal}
                className="shrink-0 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs transition-all inline-flex items-center gap-2"
              >
                <Plus className="w-3.5 h-3.5" />
                New Task Request
              </button></TeamToolbar>
            )}

            {/* Segmented Tabs */}
            {!inPanel && <div className="flex items-center p-1 bg-slate-100 dark:bg-dark-bg3 border border-slate-200/80 dark:border-dark-border rounded-xl">
              <button
                onClick={() => setActiveTab("workflows")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${activeTab === "workflows"
                    ? "bg-white dark:bg-dark-bg2 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  }`}
              >
                Workflows ({workflows.length})
              </button>
              {viewAllowed("history") && (
                <button
                  onClick={() => setActiveTab("history")}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${activeTab === "history"
                      ? "bg-white dark:bg-dark-bg2 text-indigo-600 dark:text-indigo-400 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                    }`}
                >
                  <History className="w-3.5 h-3.5" />
                  Run History ({historyItems.length})
                </button>
              )}
              {viewAllowed("promptHistory") && (
                <button
                  onClick={() => setActiveTab("promptHistory")}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${activeTab === "promptHistory"
                      ? "bg-white dark:bg-dark-bg2 text-indigo-600 dark:text-indigo-400 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                    }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Prompt History ({promptHistoryItems.length})
                </button>
              )}
            </div>}

            {/* Category Filter Dropdown */}
            <TeamToolbar><div className="relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setIsCategoryOpen((prev) => !prev)}
                className="bg-white dark:bg-dark-bg2 border border-slate-200 dark:border-dark-border hover:border-slate-300 dark:hover:border-slate-600 rounded-xl px-4 py-2 text-xs font-semibold text-slate-700 dark:text-dark-text shadow-xs transition-all flex items-center gap-2 cursor-pointer"
              >
                <Filter className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>
                  {selectedCategory === "all"
                    ? "All Categories"
                    : selectedCategory}
                </span>
                <span className="px-1.5 py-0.2 rounded-full bg-slate-100 dark:bg-dark-bg3 text-slate-500 dark:text-slate-400 text-[10px] font-mono">
                  {selectedCategory === "all" ? workflows.length : categoriesWithCounts[selectedCategory] || 0}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ml-1 ${isCategoryOpen ? "rotate-180 text-indigo-600 dark:text-indigo-400" : ""
                    }`}
                />
              </button>

              {/* Floating Dropdown Popover */}
              {isCategoryOpen && (
                <div className="absolute right-0 mt-2 w-64 bg-white dark:bg-dark-bg2 border border-slate-200 dark:border-dark-border rounded-2xl shadow-xl p-1.5 z-50 space-y-1 animate-fadeIn">
                  <button
                    onClick={() => {
                      setSelectedCategory("all");
                      setIsCategoryOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between transition-colors cursor-pointer ${selectedCategory === "all"
                        ? "bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 font-extrabold"
                        : "text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-dark-bg3"
                      }`}
                  >
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      <span>All Categories</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full bg-indigo-100/60 dark:bg-indigo-900/60 text-indigo-600 dark:text-indigo-300">
                        {workflows.length}
                      </span>
                      {selectedCategory === "all" && <Check className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />}
                    </div>
                  </button>

                  <div className="h-px bg-slate-100 dark:bg-dark-border my-1" />

                  <div className="max-h-60 overflow-y-auto space-y-1 pr-0.5">
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        onClick={() => {
                          setSelectedCategory(cat);
                          setIsCategoryOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between transition-colors cursor-pointer ${selectedCategory.toLowerCase() === cat.toLowerCase()
                            ? "bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 font-extrabold"
                            : "text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-dark-bg3"
                          }`}
                      >
                        <div className="flex items-center gap-2 truncate max-w-[160px]">
                          {renderCategoryIcon(cat)}
                          <span className="truncate">{cat}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-dark-bg3 text-slate-600 dark:text-slate-400">
                            {categoriesWithCounts[cat] || 0}
                          </span>
                          {selectedCategory.toLowerCase() === cat.toLowerCase() && (
                            <Check className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div></TeamToolbar>

          </div>
        </div>
      </>)}

      {/* 1. WORKFLOW TABLE */}
      {activeTab === "workflows" && (
        <PC.Provider panelKey="viktor_logs" user={auth.user}>
        <div onClickCapture={collapseSheetPanels} className="bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border rounded-2xl shadow-xs overflow-hidden flex flex-col w-full">
          <div className="flex justify-end border-b border-slate-100 px-4 py-2 empty:hidden dark:border-dark-border"><TeamToolbar><PC.Toolbar /></TeamToolbar></div>
          <div className="overflow-x-auto w-full">
            <ColorableTable id="ViktorLogsPage-2"><table className="w-full text-left table-fixed border-collapse min-w-[1400px]">
              <colgroup>
                <col className="w-[235px]" />
                <col className="w-[270px]" />
                <col className="w-[220px]" />
                <col className="w-[150px]" />
                <col className="w-[120px]" />
                <col className="w-[275px]" />
                <col className="w-[275px]" />
                <PC.Cols />
              </colgroup>
              <thead className="bg-dark-bg2 border-b border-dark-border text-[10px] font-semibold tracking-tight text-indigo-900 dark:text-indigo-300">
                <tr>
                  {([["category", "Category"], ["task", "Task"], ["inputValue", "Input Value"], ["status", "Status"], ["outputReport", "Output / Report"], ["resultLink", "What Changed / Result"]] as [SortKey, string][]).map(([key, label]) => (
                    <React.Fragment key={key}>
                      <th className={`${key === "category" ? "px-2" : "px-2"} py-2.5 ${key === "status" ? "text-center" : "text-left"}`}>
                        <button type="button" onClick={() => handleSort(key)} className={`inline-flex items-center gap-1.5 hover:text-indigo-600 dark:hover:text-indigo-200 transition-colors ${key === "status" ? "justify-center" : "justify-start"}`}>
                          {label}{renderSortIcon(key)}
                        </button>
                      </th>
                      {key === "status" && <th className="py-2.5 px-2 min-w-[90px] text-center">Run</th>}
                    </React.Fragment>
                  ))}
                  <PC.Headers />
                </tr>
              </thead>

              <tbody className="divide-y divide-dark-border/50 text-xs">
                {paginatedWorkflows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 dark:text-slate-500 text-xs font-sans">
                      No Viktor workflows match the search query or category selected.
                    </td>
                    <PC.Spacer />
                  </tr>
                ) : (
                  paginatedWorkflows.map((item) => {
                    const isRunning = runningRows[item.sheetRow] || false;
                    const isGuidedInvoice = isWholesaleInvoiceWorkflow(item);
                    const currentInputValue = inputValues[item.sheetRow] ?? item.inputValue ?? "";

                    const outputText = item.outputReport || "";
                    const outputPreview = outputText.length > 45 ? outputText.substring(0, 42) + "..." : outputText;

                    const resultText = item.resultLink || "";
                    const resultPreview = resultText.length > 45 ? resultText.substring(0, 42) + "..." : resultText;

                    return (
                      <tr
                        key={`wf-${item.sheetRow}-${item.task}`}
                        className={`${isGuidedInvoice ? "bg-indigo-50/70 dark:bg-indigo-950/20" : ""} hover:bg-dark-bg3/50 transition-colors h-10`}
                      >
                        {/* Category Column */}
                        <td className="py-2 px-2 align-middle">
                          <div className="flex items-center gap-3">
                            {renderCategoryIcon(item.category)}
                            <span className="font-bold text-slate-800 dark:text-slate-200 leading-snug text-xs">
                              {item.category}
                            </span>
                            {isGuidedInvoice && <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">Guided</span>}
                          </div>
                        </td>

                        {/* Task Column */}
                        <td className="py-2 px-2 align-middle text-slate-800 dark:text-slate-200 text-xs font-normal leading-snug">
                          <button
                            onClick={() => { if (!canOpenWorkflowDetails) return; if (isGuidedInvoice) setInvoiceWorkflow(item); else setSelectedWorkflow({ item, initialFocusTab: "info" }); }}
                            title={isGuidedInvoice ? "Open guided wholesale invoice form" : "Open workflow details"}
                            className="group inline-flex items-center gap-1.5 rounded-lg px-2 py-1 -ml-2 text-left font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-900 dark:hover:text-indigo-100 underline decoration-indigo-300 underline-offset-2 transition-all cursor-pointer"
                          >
                            <span>{item.task}</span>
                            {isGuidedInvoice ? <FileText className="w-3.5 h-3.5 shrink-0 opacity-75 group-hover:opacity-100" /> : <Maximize2 className="w-3.5 h-3.5 shrink-0 opacity-65 group-hover:opacity-100" />}
                          </button>
                        </td>

                        {/* Input Value Column */}
                        <td className="py-2 px-2 align-middle">
                          <ViktorInputCell
                            value={currentInputValue}
                            label={item.task}
                            canEdit={auth.canEdit("viktor_logs") && !isRunning}
                            saveState={inputSaveStates[item.sheetRow]}
                            onChange={value => changeInput(item.sheetRow, value)}
                            onRetry={() => retryInput(item.sheetRow)}
                          />
                        </td>

                        {/* Status Column */}
                        <td className="py-2 px-2 align-middle text-center">
                          <span className="inline-flex items-center justify-center gap-1 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/80 dark:border-emerald-800/40">
                            {item.runIt && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />}
                            {compactStatus(item.status)}
                          </span>
                        </td>

                        <td className="py-2 px-2 align-middle text-center">
                          <button aria-busy={Boolean(isRunning)} type="button" disabled={isRunning || !auth.canEdit("viktor_logs")} onClick={() => handleRunWorkflow(item)} className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-all inline-flex items-center justify-center gap-1.5 cursor-pointer">
                            <Play className="w-3.5 h-3.5" />
                            {isRunning ? "Running…" : "Run"}
                          </button>
                        </td>

                        {/* Column H: Output document / report */}
                        <td className="py-2 px-2 align-middle text-slate-600 dark:text-slate-300 text-xs">
                          {outputText ? (
                            <div className="space-y-1">
                              <p className="text-slate-700 dark:text-slate-300 text-xs truncate max-w-[190px]">
                                {outputPreview}
                              </p>
                              <button
                                onClick={() => { if (canOpenWorkflowDetails) setSelectedWorkflow({ item, initialFocusTab: "workflow" }); }}
                                className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 inline-flex items-center gap-1 transition-colors cursor-pointer"
                              >
                                [View Output]
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400 font-sans">—</span>
                          )}
                        </td>

                        {/* Column I: What changed / result link */}
                        <td className="py-2 px-2 align-middle text-slate-600 dark:text-slate-300 font-mono text-xs">
                          {resultText ? (
                            <div className="space-y-1">
                              <p className="text-slate-700 dark:text-slate-300 text-xs truncate max-w-[180px]">
                                {resultPreview}
                              </p>
                              <button
                                onClick={() => { if (canOpenWorkflowDetails) setSelectedWorkflow({ item, initialFocusTab: "workflow" }); }}
                                className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 inline-flex items-center gap-1 transition-colors cursor-pointer"
                              >
                                [View Result]
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400 font-sans">—</span>
                          )}
                        </td>
                        <PC.Cells rowId={item.task ? `${item.category}|${item.task}` : null} />
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table></ColorableTable>
          </div>

          {/* PAGINATION FOOTER */}
          {sortedWorkflows.length > pageSize && <div className="px-6 py-3.5 border-t border-slate-100 dark:border-dark-border bg-white dark:bg-dark-bg2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
            <div>
              Showing {(currentPage - 1) * pageSize + 1} to{" "}
              {Math.min(currentPage * pageSize, sortedWorkflows.length)} of {sortedWorkflows.length} workflows
            </div>

            <div className="flex items-center gap-1.5">
              <button
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                className="tdo-pager-btn"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
                <button
                  key={page}
                  onClick={() => setCurrentPage(page)}
                  className={`w-8 h-8 rounded-lg font-semibold text-xs transition-all cursor-pointer ${currentPage === page
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "border border-slate-200 dark:border-dark-border text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-dark-bg3"
                    }`}
                >
                  {page}
                </button>
              ))}

              <button
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                className="tdo-pager-btn"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>}
        </div>
        </PC.Provider>
      )}

      {/* RUN HISTORY TAB */}
      {activeTab === "history" && (
        <div className="bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border rounded-2xl shadow-xs overflow-hidden flex flex-col w-full">
          <div className="overflow-x-auto w-full">
            <ColorableTable id="ViktorLogsPage-3"><table className="w-full text-left border-collapse min-w-[1000px]">
              <thead className="bg-dark-bg2 border-b border-dark-border text-[10px] font-semibold tracking-tight text-indigo-900 dark:text-indigo-300">
                <tr>
                  <th className="py-2.5 px-2 w-[16%] min-w-[140px]">Requested At</th>
                  <th className="py-2.5 px-2 w-[24%] min-w-[200px]">Task</th>
                  <th className="py-2.5 px-2 w-[16%] min-w-[140px]">Requested By</th>
                  <th className="py-2.5 px-2 w-[12%] min-w-[100px]">Status</th>
                  <th className="py-2.5 px-2 w-[20%] min-w-[200px]">Result / Link</th>
                  <th className="py-2.5 px-2 w-[12%] min-w-[120px]">Notes</th>
                  <th className="py-2.5 px-2 w-[80px]">Details</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-dark-border/50 text-xs">
                {searchedHistoryItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 dark:text-slate-500 text-xs font-sans">
                      No historical execution records found in "Run History" sheet tab.
                    </td>
                  </tr>
                ) : (
                  searchedHistoryItems.map((h, i) => (
                    <tr
                      key={`hist-${h.sheetRow}-${i}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => { if (canUseViktor("history_details")) setSelectedHistory(h); }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          if (canUseViktor("history_details")) setSelectedHistory(h);
                        }
                      }}
                      className="hover:bg-dark-bg3/50 focus:bg-indigo-50/60 dark:focus:bg-indigo-950/20 focus:outline-none transition-colors cursor-pointer h-10"
                    >
                      <td className="py-2 px-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {h.requestedAt || "N/A"}
                      </td>
                      <td className="py-2 px-2 font-normal text-slate-900 dark:text-white text-xs">
                        {h.task}
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {h.requestedBy}
                      </td>
                      <td className="py-2 px-2">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/80 dark:border-emerald-800/40">
                          {compactStatus(h.status, "Logged")}
                        </span>
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px]">
                        <div className="line-clamp-2 max-w-[260px]">{renderFormattedContent(h.resultLink)}</div>
                      </td>
                      <td className="py-2 px-2 text-slate-500 dark:text-slate-400 text-[11px]">
                        <p className="line-clamp-2 max-w-[220px]">{h.notes || "—"}</p>
                      </td>
                      <td className="py-2 px-2">
                        <button onClick={() => { if (canUseViktor("history_details")) setSelectedHistory(h); }} className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer">View</button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      )}

      {selectedHistory && <PageOverlay>
        <div className="tdo-dialog-scrim fixed inset-0 z-[10000] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4" onMouseDown={() => setSelectedHistory(null)}>
          <div role="dialog" aria-modal="true" aria-label={`Run history: ${selectedHistory.task}`} onMouseDown={(event) => event.stopPropagation()} className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-dark-bg2 border border-slate-200 dark:border-dark-border shadow-2xl">
            <div className="sticky top-0 z-10 bg-dark-bg2"><PopupHeader crumbs="Run history" title={<h2 className="tm-ttl">{selectedHistory.task}</h2>} subtitle={selectedHistory.requestedAt || `Sheet row ${selectedHistory.sheetRow}`} review={{ kind: "run_history", label: "Run history" }} actions={<button type="button" aria-label="Close run history" onClick={() => setSelectedHistory(null)} className="rounded-md p-2"><X size={16} /></button>} /></div>
            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-dark-border p-3.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Requested by</div>
                <div className="mt-1 text-xs text-slate-800 dark:text-slate-200">{selectedHistory.requestedBy || "—"}</div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-dark-border p-3.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Status</div>
                <div className="mt-1 text-xs font-semibold text-indigo-700 dark:text-indigo-300">{selectedHistory.status || "—"}</div>
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-dark-border p-3.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Complete output / result</div>
                <div className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words">{selectedHistory.resultLink ? renderFormattedContent(selectedHistory.resultLink) : "—"}</div>
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-dark-border p-3.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Notes</div>
                <div className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words">{selectedHistory.notes ? renderFormattedContent(selectedHistory.notes) : "—"}</div>
              </div>
            </div>
          </div>
        </div>
      </PageOverlay>}

      {/* PROMPT HISTORY TAB — sourced from the New Task Requests sheet */}
      {activeTab === "promptHistory" && (
        <div className="bg-white dark:bg-dark-bg2 border border-slate-200/80 dark:border-dark-border rounded-2xl shadow-xs overflow-hidden flex flex-col w-full">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-dark-border flex items-center justify-between gap-4">
            <div><h2 className="text-xs font-bold text-slate-900 dark:text-white">Prompt History</h2><p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">Review previous requests and Viktor results.</p></div>
          </div>
          <div className="overflow-x-auto w-full">
            <ColorableTable id="ViktorLogsPage-4"><table className="w-full text-left border-collapse min-w-[1250px]">
              <thead className="bg-dark-bg2 border-b border-dark-border text-[10px] font-semibold tracking-tight text-indigo-900 dark:text-indigo-300">
                <tr>
                  <th className="py-2.5 px-2 min-w-[150px]">Request ID</th>
                  <th className="py-2.5 px-2 min-w-[220px]">Task / Goal</th>
                  <th className="py-2.5 px-2 min-w-[280px]">Prompt Given</th>
                  <th className="py-2.5 px-2 min-w-[150px]">Requested By</th>
                  <th className="py-2.5 px-2 min-w-[110px]">Status</th>
                  <th className="py-2.5 px-2 min-w-[220px]">What Got / Result</th>
                  <th className="py-2.5 px-2 w-[90px]">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-dark-border/50 text-xs">
                {searchedPromptHistoryItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 dark:text-slate-500 text-xs">
                      No prompt requests found in the "New Task Requests" sheet tab.
                    </td>
                  </tr>
                ) : (
                  searchedPromptHistoryItems.map((item) => {
                    const result = item.resultNotes || item.outputLink || item.clarification;
                    return (
                      <tr
                        key={`prompt-${item.sheetRow}-${item.requestId}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => { if (canUseViktor("prompt_history_details")) setSelectedPromptHistory(item); }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            if (canUseViktor("prompt_history_details")) setSelectedPromptHistory(item);
                          }
                        }}
                        className="hover:bg-dark-bg3/50 focus:bg-indigo-50/60 dark:focus:bg-indigo-950/20 focus:outline-none transition-colors cursor-pointer h-10"
                      >
                        <td className="py-2 px-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">{item.requestId || `Row ${item.sheetRow}`}</td>
                        <td className="py-2 px-2 text-slate-900 dark:text-white font-semibold">
                          <p className="line-clamp-2 max-w-[260px]">{item.taskGoal || "—"}</p>
                        </td>
                        <td className="py-2 px-2 text-slate-600 dark:text-slate-300">
                          <p className="line-clamp-2 max-w-[340px] whitespace-pre-wrap">{item.detailedPrompt || "—"}</p>
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">{item.requestedBy || "—"}</td>
                        <td className="py-2 px-2">
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/40">
                            {compactStatus(item.status, "Queued")}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-slate-600 dark:text-slate-300">
                          <p className="line-clamp-2 max-w-[280px] whitespace-pre-wrap">{result || "No result yet"}</p>
                        </td>
                        <td className="py-2 px-2">
                          <button onClick={() => { if (canUseViktor("prompt_history_details")) setSelectedPromptHistory(item); }} className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer">View</button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table></ColorableTable>
          </div>
        </div>
      )}

      {/* 1d. CHAT — AI Assistant wired to /api/ai-assistant */}
      {activeTab === "chat" && (
        <div className="my-3 min-h-0 flex-1 overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-sm dark:border-dark-border dark:bg-dark-bg2">
          <LazyPane label="viktor chat tab"><ViktorChatTab auth={auth} onClose={() => setActiveTab("workflows")} /></LazyPane>
        </div>
      )}

      {/* 2. DYNAMIC CONTENT-AWARE TWO-COLUMN MODAL (REAL GOOGLE SHEET DATA) */}
      {selectedWorkflow && (
        <LazyPane label="viktor workflow details modal"><ViktorWorkflowDetailsModal
          key={selectedWorkflow.item.sheetRow}
          item={workflows.find(w => w.sheetRow === selectedWorkflow.item.sheetRow) ?? selectedWorkflow.item}
          inputValue={inputValues[selectedWorkflow.item.sheetRow] ?? selectedWorkflow.item.inputValue}
          running={Boolean(runningRows[selectedWorkflow.item.sheetRow])}
          canEdit={auth.canEdit("viktor_logs")}
          categoryIcon={renderCategoryIcon(selectedWorkflow.item.category)}
          renderContent={renderFormattedContent}
          onInputChange={(value) => changeInput(selectedWorkflow.item.sheetRow, value)}
          onInputAppend={(value) => {
            const row = selectedWorkflow.item.sheetRow;
            const current = inputDrafts.current[row] ?? "";
            changeInput(row, `${current}${current && !/[\r\n]$/.test(current) ? "\n" : ""}${value}`);
          }}
          onRun={() => handleModalRunWorkflow(selectedWorkflow.item)}
          onClose={() => setSelectedWorkflow(null)}
          initialTab={selectedWorkflow.initialFocusTab}
          onComplete={refreshCompletedWorkflow}
          onSettled={(log?: any) => {
            const row = selectedWorkflow.item.sheetRow;
            setRunningRows(current => ({ ...current, [row]: false }));
            clearExecution(row);
            setWorkflowExecutions(curr => {
              const next = { ...curr };
              delete next[row];
              return next;
            });
          }}
          execution={workflowExecutions[selectedWorkflow.item.sheetRow]}
          inputSaveState={inputSaveStates[selectedWorkflow.item.sheetRow]}
          onRetryInput={() => retryInput(selectedWorkflow.item.sheetRow)}
        /></LazyPane>
      )}
      {invoiceWorkflow && (
        <PageOverlay><LazyPane label="viktor invoice workflow"><ViktorInvoiceWorkflow
          workflow={invoiceWorkflow}
          canEdit={auth.canEdit("viktor_logs")}
          onClose={() => setInvoiceWorkflow(null)}
          onQueued={() => loadData(true)}
        /></LazyPane></PageOverlay>
      )}
      {isNewTaskOpen && (
        <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[10000] flex items-center justify-center p-4" onMouseDown={closeNewTaskModal}>
          <form
            role="dialog" aria-modal="true" aria-label="New Task Request"
            onSubmit={handleCreateNewTaskRequest}
            onMouseDown={(event) => event.stopPropagation()}
            className="w-full max-w-6xl max-h-[92vh] overflow-hidden flex flex-col rounded-2xl bg-white dark:bg-dark-bg2 border border-slate-200 dark:border-dark-border shadow-2xl"
          >
            <PopupHeader crumbs="Viktor Logs" title={<h2 className="tm-ttl">New Task Request</h2>}
              subtitle="Submit a custom task and follow its live Viktor process."
              review={{ kind: "viktor_new_task", label: "New Task Request" }}
              actions={<button type="button" onClick={closeNewTaskModal} disabled={newTaskSubmitting} aria-label="Close new task request" className="tm-ibtn"><X size={18} /></button>} />

            <div className="flex-1 min-h-0 overflow-y-auto p-5">
              <div className="grid grid-cols-1 lg:grid-cols-[1.05fr_0.95fr] gap-4 items-stretch">
                <div className="space-y-4">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    Task / Goal <span className="text-rose-500">*</span>
                    <input value={newTaskGoal} onChange={(e) => setNewTaskGoal(e.target.value)} disabled={newTaskSubmitting || Boolean(newTaskRun)} placeholder="What should Viktor accomplish?" className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg text-xs font-normal focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 disabled:opacity-70" />
                  </label>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    Detailed prompt / instructions <span className="text-rose-500">*</span>
                    <textarea value={newTaskPrompt} onChange={(e) => setNewTaskPrompt(e.target.value)} disabled={newTaskSubmitting || Boolean(newTaskRun)} rows={7} placeholder="Include the context, requirements, constraints, and expected result." className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg text-xs font-normal resize-y focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 disabled:opacity-70" />
                  </label>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    Links / files
                    <textarea value={newTaskLinks} onChange={(e) => setNewTaskLinks(e.target.value)} disabled={newTaskSubmitting || Boolean(newTaskRun)} rows={3} placeholder="Paste relevant file or folder links, one per line." className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-dark-border bg-white dark:bg-dark-bg text-xs font-normal resize-y focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10 disabled:opacity-70" />
                  </label>
                  <div className="rounded-xl bg-slate-50 dark:bg-dark-bg3 border border-slate-200 dark:border-dark-border px-3.5 py-3 text-xs text-slate-600 dark:text-slate-300">
                    Requested by: <span className="font-bold">{auth.user?.name || auth.user?.email || "Current user"}</span>.
                    {newTaskRun ? <span className="ml-1">Request <span className="font-mono font-bold text-indigo-600 dark:text-indigo-300">{newTaskRun.requestId}</span> was submitted and is being tracked live.</span> : <span className="ml-1">Run request will be checked and status set to Ready.</span>}
                  </div>
                  {newTaskError && <div className="rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">{newTaskError}</div>}
                </div>

                <div className="min-h-[420px] lg:min-h-0">
                  <LazyPane label="viktor process view"><ViktorProcessView
                    key={newTaskRun?.requestId || "new-task-idle"}
                    dashboardRow={newTaskRun?.sheetRow ?? 0}
                    requestInput={newTaskRun?.requestInput ?? newTaskPrompt}
                    requestId={newTaskRun?.requestId}
                    excludeRunIds={newTaskRun?.previousProcessRunIds || []}
                    started={Boolean(newTaskRun)}
                  /></LazyPane>
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-dark-border flex items-center justify-end gap-2">
              <button type="button" onClick={closeNewTaskModal} disabled={newTaskSubmitting} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-dark-border text-xs font-semibold disabled:opacity-50">{newTaskRun ? "Close" : "Cancel"}</button>
              {newTaskRun && <button type="button" onClick={resetNewTaskForm} className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-2"><Plus className="w-3.5 h-3.5" />New request</button>}
              {!newTaskRun && <button aria-busy={newTaskSubmitting} type="submit" disabled={newTaskSubmitting || !newTaskGoal.trim() || !newTaskPrompt.trim()} className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-2">
                {newTaskSubmitting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {newTaskSubmitting ? "Submitting..." : "Run"}
              </button>}
            </div>
          </form>
        </div></PageOverlay>
      )}
      {selectedPromptHistory && (
        <PageOverlay><div className="tdo-dialog-scrim fixed inset-0 z-[10000] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4" onMouseDown={() => setSelectedPromptHistory(null)}>
          <div role="dialog" aria-modal="true" aria-label={`Prompt history: ${selectedPromptHistory.taskGoal || selectedPromptHistory.requestId}`}
            onMouseDown={(event) => event.stopPropagation()}
            className="relative w-full max-w-6xl h-auto min-w-0 min-h-[320px] max-h-[94vh] overflow-hidden flex flex-col rounded-2xl bg-white dark:bg-dark-bg2 border border-slate-200 dark:border-dark-border shadow-2xl"
            style={promptModalSize ? { width: promptModalSize.width, height: promptModalSize.height } : undefined}
          >
            <button title="Resize from top left" aria-label="Resize Prompt History from top left" onMouseDown={(event) => startPromptModalResize(event, "left", "top")} className="absolute top-1 left-1 z-[130] h-5 w-5 cursor-nwse-resize opacity-60 hover:opacity-100" style={{ backgroundImage: "repeating-linear-gradient(135deg, transparent 0 3px, rgb(99 102 241) 3px 5px)", clipPath: "polygon(0 0, 100% 0, 0 100%)" }} />
            <button title="Resize from top right" aria-label="Resize Prompt History from top right" onMouseDown={(event) => startPromptModalResize(event, "right", "top")} className="absolute top-1 right-1 z-[130] h-5 w-5 cursor-nesw-resize opacity-60 hover:opacity-100" style={{ backgroundImage: "repeating-linear-gradient(45deg, transparent 0 3px, rgb(99 102 241) 3px 5px)", clipPath: "polygon(0 0, 100% 0, 100% 100%)" }} />
            <button title="Resize from bottom left" aria-label="Resize Prompt History from bottom left" onMouseDown={(event) => startPromptModalResize(event, "left", "bottom")} className="absolute bottom-1 left-1 z-[130] h-5 w-5 cursor-nesw-resize opacity-60 hover:opacity-100" style={{ backgroundImage: "repeating-linear-gradient(45deg, transparent 0 3px, rgb(99 102 241) 3px 5px)", clipPath: "polygon(0 0, 0 100%, 100% 100%)" }} />
            <button title="Resize from bottom right" aria-label="Resize Prompt History from bottom right" onMouseDown={(event) => startPromptModalResize(event, "right", "bottom")} className="absolute bottom-1 right-1 z-[130] h-5 w-5 cursor-nwse-resize opacity-60 hover:opacity-100" style={{ backgroundImage: "repeating-linear-gradient(135deg, transparent 0 3px, rgb(99 102 241) 3px 5px)", clipPath: "polygon(100% 0, 100% 100%, 0 100%)" }} />
            <PopupHeader crumbs="Prompt history" title={<h2 className="tm-ttl">{selectedPromptHistory.taskGoal || "Prompt request details"}</h2>}
              subtitle={selectedPromptHistory.requestId || `Sheet row ${selectedPromptHistory.sheetRow}`} review={{ kind: "prompt_history", label: "Prompt history" }}
              actions={<button type="button" aria-label="Close prompt history" onClick={() => setSelectedPromptHistory(null)} className="tm-ibtn"><X size={18} /></button>} />
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
              <div className="rounded-xl border border-slate-200 dark:border-dark-border px-3.5 py-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Task / Goal</div>
                <div className="mt-0.5 text-xs font-semibold text-slate-800 dark:text-slate-200">{selectedPromptHistory.taskGoal || "—"}</div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
                {[
                  ["Request ID", selectedPromptHistory.requestId],
                  ["Requested by", selectedPromptHistory.requestedBy],
                  ["Status", selectedPromptHistory.status || "Queued"],
                  ["Run request", selectedPromptHistory.runRequest || "FALSE"],
                  ["Save as Quick Run?", selectedPromptHistory.saveAsQuickRun || "FALSE"],
                  ["Quick Run name", selectedPromptHistory.quickRunName],
                ].map(([label, content]) => (
                  <div key={label} className="rounded-xl border border-slate-200 dark:border-dark-border px-3 py-2 min-w-0">
                    <div className="text-[9px] font-bold uppercase text-slate-500 truncate">{label}</div>
                    <div className={`mt-0.5 text-xs truncate ${label === "Status" ? "font-bold text-indigo-700 dark:text-indigo-300" : "text-slate-800 dark:text-slate-200"}`} title={content || ""}>{content || "—"}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {[
                  ["Detailed prompt / instructions", selectedPromptHistory.detailedPrompt],
                  ["Default prompt / instructions", selectedPromptHistory.defaultPrompt],
                ].map(([label, content]) => (
                  <div key={label} className="rounded-xl border border-slate-200 dark:border-dark-border p-3">
                    <div className="text-[10px] font-bold uppercase text-slate-500">{label}</div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">{content ? renderFormattedContent(content) : "—"}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  ["Links / files", selectedPromptHistory.linksFiles],
                  ["Required input each run", selectedPromptHistory.requiredInput],
                  ["Approval rule", selectedPromptHistory.approvalRule],
                ].map(([label, content]) => (
                  <div key={label} className="rounded-xl border border-slate-200 dark:border-dark-border p-3 min-w-0">
                    <div className="text-[10px] font-bold uppercase text-slate-500">{label}</div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words max-h-28 overflow-y-auto">{content ? renderFormattedContent(content) : "—"}</div>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/10 p-3">
                <div className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-400">Clarification / approval needed</div>
                <div className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words max-h-28 overflow-y-auto">{selectedPromptHistory.clarification ? renderFormattedContent(selectedPromptHistory.clarification) : "—"}</div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {[
                  ["Output link", selectedPromptHistory.outputLink],
                  ["Result / notes", selectedPromptHistory.resultNotes],
                ].map(([label, content]) => (
                  <div key={label} className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/30 dark:bg-emerald-950/10 p-3">
                    <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">{label}</div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words max-h-32 overflow-y-auto">{content ? renderFormattedContent(content) : "—"}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div></PageOverlay>
      )}
    </div>
  );
}
