import { useLocation } from "react-router-dom";
import { useState, type ReactNode } from "react";
import { Bot, Search, X } from "lucide-react";
import type { DashboardMenuItem } from "../lib/dashboardMenu";
import OrdersPage, { type WorkspaceTab } from "./OrdersPage";
import { OrdersToolbar } from "./orders/OrdersToolbar";
import { calendarDateFilters, DateRangeCalendar, TemplateDateControls } from "./custom-pages/Filters";
import { currentTeamWeek, TeamAutomationFiltersProvider, useTeamSearch, useTeamWeek, shiftTeamDay, useTeamWeekControlsEnabled } from "./teamAutomationFilters";

export const TEAM_AUTOMATION_PATH = "/team-automation";
const SECTIONS = [
  { path: "/sop", label: "SOP" },
  { path: "/task-management", label: "Task Management" },
  { path: "/viktor-logs", label: "Viktor Logs" },
  { path: "/productivity", label: "Workfolio" },
];
export const isTeamAutomationPath = (path: string) => path === TEAM_AUTOMATION_PATH || SECTIONS.some(section => section.path === path);
// Keep the original menu, section and feature permissions; callers filter access.
export function teamAutomationTabs(dashboards: DashboardMenuItem[]) {
  return SECTIONS.flatMap(section => {
    const dashboard = dashboards.find(item => item.path === section.path);
    return dashboard ? [{ ...section, dashboard }] : [];
  });
}
export default function TeamAutomationWorkspace({ tabs, children }: { tabs: WorkspaceTab[]; children: ReactNode }) {
  const { pathname } = useLocation();
  // Task Management brings its own title, search and actions, so it takes neither the shared filters nor the top bar.
  const taskManagement = pathname === "/task-management";
  const sop = pathname === "/sop";
  const panelTabs = sop ? tabs.map(tab => tab.path === "/sop" ? { ...tab, defaultExpanded: tab.defaultExpanded ?? true } : tab) : tabs;
  return <TeamAutomationFiltersProvider><OrdersPage title="Team and Automation" icon={Bot} tabs={panelTabs} toolbarClassName="flex-1" pageOwnsHeader={taskManagement}>
    {!taskManagement && <TeamFilters key={pathname} showSearch={!sop} showWeekPresets={sop || pathname === "/tdo-sop"} showDatePresets={sop} />}
    {children}
  </OrdersPage></TeamAutomationFiltersProvider>;
}
function TeamFilters({ showSearch, showWeekPresets, showDatePresets }: { showSearch: boolean; showWeekPresets: boolean; showDatePresets: boolean }) {
  const { search, setSearch } = useTeamSearch();
  const [weekStart, setWeekStart] = useTeamWeek();
  const [selection, setSelection] = useState<{ startDate: string; endDate: string; week: string } | null>(null);
  const weekly = useTeamWeekControlsEnabled();
  const thisWeek = currentTeamWeek();
  const selectedRange = selection?.week === weekStart ? selection : null;
  const weekRange = selectedRange ?? { startDate: weekStart, endDate: shiftTeamDay(weekStart, 6) };
  const selectWeek = (start: string, end: string) => {
    if (start) {
      const week = currentTeamWeek(new Date(`${start}T12:00:00`));
      if (showDatePresets) setSelection({ startDate: start, endDate: end || start, week });
      setWeekStart(week);
    } else if (showWeekPresets) {
      setSelection(null);
      setWeekStart(thisWeek);
    }
  };
  const { period } = calendarDateFilters(weekRange.startDate, weekRange.endDate, selectWeek);
  return <OrdersToolbar>
    {showSearch && <div className="order-0 relative mr-auto w-56 max-w-full">
      <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dark-text3" />
      <input id="team-automation-search" type="search" aria-label="Search Team and Automation" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search this tab..." className="input-field h-9 text-xs w-full pl-8 pr-7" />
      {search && <button type="button" aria-label="Clear shared search" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-dark-text3"><X size={12} /></button>}
    </div>}
    {weekly && <div className="order-1">{showWeekPresets
      ? <TemplateDateControls
        period={showDatePresets ? { ...period, value: selectedRange ? period.value : null } : undefined}
        presets={([["This week", thisWeek], ["Last week", shiftTeamDay(thisWeek, -7)]] as const).map(([label, start]) => ({
          key: label, label, active: !selectedRange && start === weekStart, onSelect: () => { setSelection(null); setWeekStart(start); },
        }))}
        dateRange={{ ...weekRange, onChange: selectWeek, ariaLabel: "Reporting week", presetsInCalendar: true }}
      />
      : <DateRangeCalendar {...weekRange} placeholder="Reporting week" onChange={selectWeek} />}
    </div>}
  </OrdersToolbar>;
}
