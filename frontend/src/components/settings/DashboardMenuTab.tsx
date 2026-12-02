import "../ui/PageSkeleton.css";
import { useContext, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Eye, EyeOff, Layers3, LayoutGrid, List, Lock, PanelsTopLeft, RefreshCw, Search, X } from "lucide-react";
import DashboardTabsModal from "./DashboardTabsModal";
import { useDashboardMenu } from "../../context/DashboardMenuContext";
import { dashboardIcon } from "../../lib/dashboardMenuIcons";
import { filterSettingsMenu, settingsMenuLeaves, type SettingsMenuItem } from "../../lib/settingsMenuTree";
import { settingsWorkspaceMenu } from "./workspaceMenu";
import { CustomPageNavigationContext } from "../custom-pages/CustomPageNavigation";

type StatusFilter = "all" | "enabled" | "disabled";
type MenuView = "grid" | "list";

const SECTION_TONES: Readonly<Record<string, "emerald" | "blue" | "violet" | "orange" | "rose" | "neutral">> = {
  core: "emerald",
  operations: "blue",
  merchandising: "rose",
  tool: "violet",
  dashboard: "orange",
  "admin control panel": "violet",
  "generic template": "blue",
  "bot management": "violet",
  "ai usages": "violet",
};

/* Same order as the sidebar. */
const GROUP_ORDER = ["Admin control panel", "AI Usages", "Bot Management", "Core", "Dashboard", "Ecommerce Management", "Generic Template", "Merchandising", "Operations", "Tool"];

const ITEM_TONES = ["emerald", "blue", "violet", "orange", "rose", "amber"] as const;
const WORKSPACE_TONES: Readonly<Record<string, typeof ITEM_TONES[number]>> = {
  "workspace:orders": "amber",
  "workspace:customers": "violet",
  "workspace:team": "emerald",
  "workspace:inventory": "rose",
  "workspace:listing": "blue",
  "workspace:marketing": "orange",
  "workspace:admin": "violet",
};

function itemColor(id: string) {
  if (WORKSPACE_TONES[id]) return WORKSPACE_TONES[id];
  let hash = 0;
  for (let index = 0; index < id.length; index++) hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  return ITEM_TONES[hash % ITEM_TONES.length];
}

type GridSelection = { filter: string; group: string | null; open: boolean };

function resolveGridSelection(names: readonly string[], selection: GridSelection, filter: string, filtered: boolean): GridSelection {
  if (selection.filter === filter && (selection.group === null || names.includes(selection.group))) return selection;
  const group = filtered ? names[0] ?? null : null;
  return { filter, group, open: group !== null };
}

function sectionColor(group: string) {
  return SECTION_TONES[group.trim().toLowerCase()] ?? "neutral";
}

function GroupSummary({ group, enabled, total, matches, summaryId, compact = false }: {
  group: string;
  enabled: number;
  total: number;
  matches?: number;
  summaryId?: string;
  compact?: boolean;
}) {
  return (
    <span className="settings-group-content">
      <span aria-hidden="true" className="settings-group-symbol"><Layers3 size={16} /></span>
      <span className="settings-group-caption min-w-0 flex-1 text-left">
        <span title={group} className="settings-group-name block text-[13px] font-semibold text-dark-text">{group}</span>
        <span id={summaryId} className="settings-group-summary mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-normal tabular-nums text-dark-text2">
          <span>{enabled} {compact ? "on" : "enabled"}</span><span>{total - enabled} {compact ? "off" : "hidden"}</span>
          {matches !== undefined && <span className="text-dark-text3">{matches} matching</span>}
        </span>
      </span>
      <span className="settings-group-total" aria-label={`${total} dashboards`}>{total}</span>
      <ChevronRight size={16} aria-hidden="true" className="settings-group-chevron" />
    </span>
  );
}

function DashboardRows({ rows, busy, disabled, onToggle, onOpenTabs, expand = false }: {
  rows: SettingsMenuItem[];
  busy: string | null;
  disabled: boolean;
  onToggle: (item: SettingsMenuItem, control: HTMLButtonElement) => void;
  onOpenTabs: (item: SettingsMenuItem) => void;
  expand?: boolean;
}) {
  return (
    <ul className="settings-card settings-group-list divide-y divide-dark-border">
      {rows.map(item => {
        const Icon = dashboardIcon(item.icon);
        if (item.children) return (
          <li key={item.id} className="settings-menu-item" data-tone={itemColor(item.id)}>
            <details open={expand || undefined} className="[&[open]>summary>.settings-workspace-chevron]:rotate-90">
              <summary className="settings-menu-row flex cursor-pointer list-none items-center gap-3 px-3 py-3">
                <ChevronRight size={14} className="settings-workspace-chevron shrink-0 text-dark-text3 transition-transform" aria-hidden="true" />
                <span className="settings-dashboard-symbol flex h-7 w-7 shrink-0 items-center justify-center text-dark-text2"><Icon size={16} /></span>
                <span className="settings-workspace-label min-w-0 flex-1 text-[13px] font-semibold text-dark-text">{item.label}</span>
                <span className="settings-tabs-pill"><PanelsTopLeft size={12} />{item.children.length} tabs</span>
              </summary>
              <div className="mb-3 ml-5 mr-3 border-l border-dark-border pl-3">
                <DashboardRows rows={item.children} busy={busy} disabled={disabled} onToggle={onToggle} onOpenTabs={onOpenTabs} expand={expand} />
              </div>
            </details>
          </li>
        );
        return (
          <li key={item.id} className="settings-menu-item" data-tone={itemColor(item.id)} data-disabled={!item.enabled || undefined}>
            <div className="settings-menu-row flex items-center gap-3 px-3 py-2">
              <span className="settings-dashboard-symbol flex h-7 w-7 shrink-0 items-center justify-center text-dark-text2"><Icon size={16} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 break-words text-[13px] font-medium text-dark-text">{item.label}</span>
                  {item.admin_only && <span className="text-xs text-dark-text3">Admin only</span>}
                </div>
              </div>
              {item.tabs.length > 0 && !(item.tabKey && item.tabs.length === 1) && (
                <button type="button" onClick={() => onOpenTabs(item)} className="settings-tabs-pill" aria-label={`Manage ${item.label} tabs`} title="Show or hide this dashboard's tabs">
                  <PanelsTopLeft size={12} /> Tabs <span className="tabular-nums">{item.tabs.filter(tab => tab.enabled).length}/{item.tabs.length}</span>
                </button>
              )}
              <span className="settings-menu-status settings-chip settings-chip-filled hidden shrink-0 sm:inline-flex" data-tone={item.locked ? "violet" : item.enabled ? "emerald" : "neutral"}>
                {item.locked ? <Lock size={12} /> : item.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                {item.template ? "Template" : item.locked ? (item.dashboardId ? "Required" : "Always on") : item.enabled ? "Enabled" : "Disabled"}
              </span>
              {item.path && <Link to={item.path} className="settings-tabs-pill">Open template</Link>}
              {item.dashboardId && <button
                type="button"
                role="switch"
                aria-checked={item.enabled}
                aria-label={`${item.label} dashboard`}
                disabled={item.locked || disabled}
                onClick={event => onToggle(item, event.currentTarget)}
                title={item.locked ? "Settings is required" : `Turn ${item.enabled ? "off" : "on"} ${item.label}`}
                className="settings-menu-switch"
               aria-busy={busy === item.id}>
                <span aria-hidden="true" className="settings-switch-track" />
                <span aria-hidden="true" className="settings-switch-thumb">{busy === item.id && <RefreshCw size={11} />}</span>
              {busy === item.id && <span className="sr-only">Working…</span>}</button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export default function DashboardMenuTab() {
  const { dashboards, loading, error, refresh, setEnabled, setTabEnabled } = useDashboardMenu();
  const customNavigation = useContext(CustomPageNavigationContext);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [view, setView] = useState<MenuView>("list");
  const [busy, setBusy] = useState<string | null>(null);
  const [tabsFor, setTabsFor] = useState<SettingsMenuItem | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [disclosure, setDisclosure] = useState<{ filter: string; groups: ReadonlyMap<string, boolean> }>({ filter: "", groups: new Map() });
  const [gridSelection, setGridSelection] = useState<GridSelection>({ filter: "", group: null, open: false });
  const menuId = useId();
  const searchInput = useRef<HTMLInputElement | null>(null);
  const pending = useRef(false);
  const [feedback, setFeedback] = useState<{ text: string; failed: boolean } | null>(null);
  const menu = useMemo(() => settingsWorkspaceMenu(dashboards, customNavigation?.pages), [dashboards, customNavigation?.pages]);
  const menuLeaves = useMemo(() => settingsMenuLeaves(menu).filter(item => !item.mirror), [menu]);
  const enabledCount = menuLeaves.filter(item => item.enabled).length;
  // Spaces and punctuation are ignored, so "wlist" finds "W List".
  const search = query.toLowerCase().replace(/[^a-z0-9]/g, "");
  const filtered = search !== "" || status !== "all";
  const filterKey = JSON.stringify([status, search]);
  const groups = useMemo(() => {
    const result = new Map<string, { rows: SettingsMenuItem[]; enabled: number; total: number }>();
    for (const item of menu) {
      const group = result.get(item.group) || { rows: [], enabled: 0, total: 0 };
      const leaves = settingsMenuLeaves([item]);
      group.total += leaves.length;
      group.enabled += leaves.filter(leaf => leaf.enabled).length;
      result.set(item.group, group);
      group.rows.push(...filterSettingsMenu([item], search, status));
    }
    const rank = (name: string) => { const index = GROUP_ORDER.indexOf(name); return index < 0 ? 99 : index; };
    return [...result].filter(([, group]) => group.rows.length > 0).sort(([a], [b]) => rank(a) - rank(b));
  }, [menu, search, status]);
  const groupNames = groups.map(([name]) => name);
  const allExpanded = groups.length > 0 && groups.every(([group]) =>
    disclosure.filter === filterKey ? (disclosure.groups.get(group) ?? filtered) : filtered
  );
  const allCollapsed = groups.length > 0 && groups.every(([group]) =>
    !(disclosure.filter === filterKey ? (disclosure.groups.get(group) ?? filtered) : filtered)
  );
  const resolvedGrid = resolveGridSelection(groupNames, gridSelection, filterKey, filtered);
  const activeGridGroup = resolvedGrid.open ? resolvedGrid.group : null;
  // A collapsed selection retains its current rows for the CSS closing transition.
  const gridContent = groups.find(([name]) => name === resolvedGrid.group);
  const gridPanelId = `${menuId}-grid-panel`;

  function toggleGridGroup(group: string) {
    setGridSelection(previous => {
      const current = resolveGridSelection(groupNames, previous, filterKey, filtered);
      return { filter: filterKey, group, open: !current.open || current.group !== group };
    });
  }

  function toggleGroup(group: string) {
    setDisclosure(previous => {
      // Search results open automatically; manual disclosure choices belong to that filter.
      const next = new Map(previous.filter === filterKey ? previous.groups : []);
      next.set(group, !(next.get(group) ?? filtered));
      return { filter: filterKey, groups: next };
    });
  }

  async function update(item: SettingsMenuItem, control: HTMLButtonElement) {
    // Switches move at once and saves queue in order, so other rows stay clickable.
    if (item.locked) return;
    const source = dashboards.find(dashboard => dashboard.id === item.dashboardId);
    if (!source) return;
    // Status-filtered rows disappear after a toggle; keep keyboard focus on a stable control.
    if (status !== "all" && document.activeElement === control) searchInput.current?.focus();
    setBusy(item.id);
    setFeedback(null);
    try {
      if (item.tabKey) await setTabEnabled(source, item.tabKey, !item.enabled);
      else await setEnabled(source, !item.enabled);
      setFeedback({ text: `${item.label} ${item.enabled ? "turned off" : "turned on"}.`, failed: false });
    } catch (cause) {
      setFeedback({ text: cause instanceof Error ? cause.message : "The dashboard could not be updated. Please retry.", failed: true });
    } finally {
      setBusy(current => current === item.id ? null : current);
    }
  }

  async function reload() {
    if (pending.current) return;
    pending.current = true;
    setRefreshing(true);
    setFeedback(null);
    try { await refresh(); }
    catch (cause) { setFeedback({ text: cause instanceof Error ? cause.message : "The menu could not be refreshed.", failed: true }); }
    finally {
      pending.current = false;
      setRefreshing(false);
    }
  }

  return (
    <section aria-label="Dashboard menu" data-view={view} className="settings-menu space-y-3 pb-3">
      <div className="settings-toolbar">
        <div className="flex flex-wrap items-center gap-2">
          <span className="settings-stat" data-tone="neutral">Pages <strong>{menuLeaves.length}</strong></span>
          <span className="settings-stat" data-tone="accent"><Eye size={14} /> Enabled <strong>{enabledCount}</strong></span>
          <span className="settings-stat" data-tone="neutral"><EyeOff size={14} /> Disabled <strong>{menuLeaves.length - enabledCount}</strong></span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Search stays mounted (focus rules depend on it) but folds to an icon until used. */}
          <div className="settings-search-fold" data-filled={query ? "true" : undefined}>
            <label htmlFor={`${menuId}-search`} className="settings-search-fold-icon" title="Search dashboards"><Search size={14} /></label>
            <input id={`${menuId}-search`} ref={searchInput} aria-label="Search dashboards" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { setQuery(""); searchInput.current?.blur(); } }} placeholder="Search dashboards…" />
            {query && <button type="button" onClick={() => { setQuery(""); searchInput.current?.focus(); }} aria-label="Clear dashboard search"><X size={13} /></button>}
          </div>
          {view === "list" && (
            <div role="group" aria-label="Section disclosure" className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={allExpanded}
                title="Expand all sections"
                onClick={() => setDisclosure({ filter: filterKey, groups: new Map(groupNames.map(name => [name, true])) })}
                className="settings-filter-pill"
              >
                <ChevronsUpDown size={13} />
                <span>Expand all</span>
              </button>
              <button
                type="button"
                aria-pressed={allCollapsed}
                title="Collapse all sections"
                onClick={() => setDisclosure({ filter: filterKey, groups: new Map(groupNames.map(name => [name, false])) })}
                className="settings-filter-pill"
              >
                <ChevronsDownUp size={13} />
                <span>Collapse all</span>
              </button>
            </div>
          )}
          <div aria-label="Dashboard status" role="group" className="settings-segment settings-segment-text">
            {(["all", "enabled", "disabled"] as const).map(value => (
              <button type="button" key={value} aria-pressed={status === value} onClick={() => setStatus(value)}>{value === "all" ? "All" : value === "enabled" ? "Enabled" : "Disabled"}</button>
            ))}
          </div>
          <div role="group" aria-label="Menu layout" className="settings-segment">
            <button type="button" aria-label="List view" title="List view" aria-pressed={view === "list"} onClick={() => setView("list")}><List size={15} /></button>
            <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={view === "grid"} onClick={() => setView("grid")}><LayoutGrid size={15} /></button>
          </div>
          <button type="button" onClick={() => void reload()} disabled={loading || refreshing || busy !== null} aria-label={refreshing ? "Refreshing" : "Refresh"} title="Refresh" className="settings-icon-tool" aria-busy={loading || refreshing}><RefreshCw size={14} /></button>
        </div>
      </div>

      {(feedback || error) && (
        <div role={feedback?.failed || error ? "alert" : "status"} className="flex items-center justify-between gap-3 rounded-md border border-dark-border bg-dark-bg2 px-3 py-2 text-[13px] text-dark-text">
          <span>{feedback?.text || error}</span>
          {feedback && <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss message" className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-dark-text2 transition-colors hover:bg-dark-bg3"><X size={15} /></button>}
        </div>
      )}

      {loading && !menu.length ? (
        <div role="status" aria-label="Loading dashboards" className="space-y-2 rounded-md border border-dark-border bg-dark-bg2 p-3">{[0, 1, 2, 3].map(row => <div key={row} className="h-12 rounded-md bg-dark-bg3 tdo-skeleton-surface"  role="status" aria-live="polite" aria-busy="true" aria-label="Loading content" />)}</div>
      ) : !groups.length ? (
        <div className="rounded-md border border-dark-border bg-dark-bg2 px-4 py-14 text-center">
          <Search size={23} className="mx-auto mb-3 text-dark-text3" />
          <p className="text-sm font-medium text-dark-text">{menu.length ? "No dashboards match" : error ? "The menu is unavailable" : "No dashboards available"}</p>
        </div>
      ) : <>
      <div className="settings-menu-groups">{groups.map(([group, { rows, enabled, total }]) => {
        const expanded = view === "grid" ? activeGridGroup === group : disclosure.filter === filterKey ? disclosure.groups.get(group) ?? filtered : filtered;
        const sectionId = `${menuId}-${encodeURIComponent(group)}`;
        return (
          <div key={group} className="settings-menu-group" data-expanded={expanded} data-color={sectionColor(group)}>
            <h3>
              <button
                type="button"
                id={`${sectionId}-trigger`}
                aria-label={`${group} dashboards`}
                aria-expanded={expanded}
                aria-controls={view === "grid" ? gridPanelId : `${sectionId}-panel`}
                aria-describedby={`${sectionId}-summary`}
                onClick={() => view === "grid" ? toggleGridGroup(group) : toggleGroup(group)}
                className="settings-group-trigger"
              >
                <span className="settings-group-card">
                  <span className="settings-group-front">
                    <GroupSummary group={group} enabled={enabled} total={total} matches={filtered && view === "list" ? rows.length : undefined} summaryId={`${sectionId}-summary`} compact={view === "grid"} />
                  </span>
                  <span className="settings-group-back" aria-hidden="true">
                    <GroupSummary group={group} enabled={enabled} total={total} matches={filtered && view === "list" ? rows.length : undefined} compact={view === "grid"} />
                  </span>
                </span>
              </button>
            </h3>
            {view === "list" && <div
              id={`${sectionId}-panel`}
              role="region"
              aria-labelledby={`${sectionId}-trigger`}
              aria-hidden={!expanded}
              inert={!expanded}
              className="settings-group-panel"
            >
              <div className="settings-group-clip">
                <DashboardRows rows={rows} busy={busy} disabled={loading || refreshing} onToggle={(item, control) => void update(item, control)} onOpenTabs={setTabsFor} expand={filtered || allExpanded} />
              </div>
            </div>}
          </div>
        );
      })}</div>
      {view === "grid" && <div className="settings-menu-group settings-grid-detail" data-expanded={activeGridGroup !== null} data-color={gridContent ? sectionColor(gridContent[0]) : undefined}>
        <div id={gridPanelId} role="region" aria-labelledby={activeGridGroup ? `${menuId}-${encodeURIComponent(activeGridGroup)}-trigger` : undefined} aria-label={activeGridGroup ? undefined : "Selected dashboards"} aria-hidden={activeGridGroup === null} inert={activeGridGroup === null} className="settings-group-panel">
          <div className="settings-group-clip">
            {gridContent && <div key={gridContent[0]} className="settings-grid-content">
              <div className="settings-grid-detail-heading">
                <h3 className="settings-chip">{gridContent[0]}</h3>
                <span className="text-xs tabular-nums text-dark-text2">{gridContent[1].rows.length} {filtered ? "matching dashboards" : "dashboards"}</span>
              </div>
              <DashboardRows rows={gridContent[1].rows} busy={busy} disabled={loading || refreshing} onToggle={(item, control) => void update(item, control)} onOpenTabs={setTabsFor} expand={filtered} />
            </div>}
          </div>
        </div>
      </div>}
      </>}
      {tabsFor?.dashboardId && <DashboardTabsModal dashboardId={tabsFor.dashboardId} title={tabsFor.label} tabKeys={tabsFor.tabs.map(tab => tab.key)} onClose={() => setTabsFor(null)} />}
    </section>
  );
}
